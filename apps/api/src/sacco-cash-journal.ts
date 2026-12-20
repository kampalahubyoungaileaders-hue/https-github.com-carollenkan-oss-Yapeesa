import { createHash } from 'node:crypto';
import { ApiError, object } from './backend.js';
import { fineractMinor } from './fineract.js';
import { canonical } from './sacco-admission.js';

// These are native cash-reference accounts and teller/vault mappings. A posting
// on one of these accounts is evidence to reconcile, not proof of physical custody.
export const cashJournalReport = {
  name: 'Yapesa Cash Journal Evidence v1',
  sql: `with root_office as (
 select id from m_office where parent_id is null and hierarchy='\${currentUserHierarchy}'
), cash_accounts as (
 select gl_account_id as id from acc_gl_financial_activity_account where financial_activity_type in (101,102,103)
 union
 select gl_account_id from acc_product_mapping where product_type in (1,2,4) and financial_account_type=1
), cash_moves as (
 select j.id::text id,j.account_id::text account,j.office_id::text office,j.transaction_id batch,
 j.savings_transaction_id::text savings,j.loan_transaction_id::text loan,
 j.client_transaction_id::text client,j.share_transaction_id::text share,
 j.type_enum::text direction,j.amount::text amount,j.manual_entry manual,
 (j.reversed or j.reversal_id is not null) correction
 from acc_gl_journal_entry j join cash_accounts a on a.id=j.account_id
 where exists(select 1 from root_office)
 and j.entry_date=cast('\${cashDate}' as date) and j.currency_code='\${currencyCode}'
 order by j.id limit 501
), transfers as (
 select x.id::text id,t.office_id::text office,x.txn_amount::text amount,x.txn_type::text direction
 from m_cashier_transactions x join m_cashiers c on c.id=x.cashier_id join m_tellers t on t.id=c.teller_id
 where exists(select 1 from root_office)
 and cast(x.txn_date as date)=cast('\${cashDate}' as date) and x.currency_code='\${currencyCode}'
 order by x.id limit 501
)
select (select gl_account_id::text from acc_gl_financial_activity_account where financial_activity_type=101) vault,
       (select gl_account_id::text from acc_gl_financial_activity_account where financial_activity_type=102) teller,
       cast(coalesce((select jsonb_agg(to_jsonb(m) order by m.id) from cash_moves m),'[]'::jsonb) as varchar) journal_rows,
       cast(coalesce((select jsonb_agg(to_jsonb(t) order by t.id) from transfers t),'[]'::jsonb) as varchar) transfer_rows
from root_office`,
} as const;

const id = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value);

function invalid(): never {
  throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
}

function parseRows(value: unknown) {
  if (typeof value !== 'string' || value.length > 350_000) return invalid();
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return invalid();
  }
  if (!Array.isArray(parsed)) return invalid();
  if (parsed.length > 500) throw new ApiError(422, 'SACCO_CASH_JOURNAL_LIMIT');
  const rows = parsed.map(object);
  const identifiers = rows.map((row) => row['id']);
  if (
    identifiers.some((value) => !id(value)) ||
    new Set(identifiers).size !== rows.length
  )
    return invalid();
  return rows;
}

function amount(value: unknown) {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9]\d{0,29})(\.\d{1,6})?$/.test(value)
  )
    return invalid();
  return BigInt(fineractMinor(value, 6));
}

export type CashJournalMovement = {
  reference: string;
  posting_office: string;
  amount: string;
  direction: 'in' | 'out';
};

export function compareCashJournals(
  raw: unknown,
  movements: CashJournalMovement[],
) {
  const response = object(raw);
  const columns = ['vault', 'teller', 'journal_rows', 'transfer_rows'];
  const headers = response['columnHeaders'];
  const data = response['data'];
  if (
    !Array.isArray(headers) ||
    headers.length !== columns.length ||
    headers.some(
      (column, index) => object(column)['columnName'] !== columns[index],
    ) ||
    !Array.isArray(data) ||
    data.length !== 1
  )
    return invalid();
  const result = object(data[0])['row'];
  if (!Array.isArray(result) || result.length !== columns.length)
    return invalid();

  const [vault, teller, journals, transfers] = result as unknown[];
  const mappingReady = id(vault) && id(teller) && vault !== teller;
  if ((vault !== null && !id(vault)) || (teller !== null && !id(teller)))
    return invalid();
  const journalRows = parseRows(journals);
  const transferRows = parseRows(transfers);
  const exceptions: { reference: string; reason: string }[] = [];
  const movementJournals = new Map<string, bigint>();
  const unlinked = new Map<
    string,
    {
      key: string;
      account: string;
      office: string;
      side: string;
      net: bigint;
    }[]
  >();
  for (const row of journalRows) {
    const {
      id: journal,
      office,
      account,
      batch,
      manual,
      correction,
      direction,
    } = row;
    const sources = (['savings', 'loan', 'client', 'share'] as const).flatMap(
      (source) => {
        const reference = row[source];
        if (reference === null) return [];
        if (!id(reference)) return invalid();
        return [`${source}:${reference}`];
      },
    );
    if (
      !id(office) ||
      !id(account) ||
      typeof batch !== 'string' ||
      !batch ||
      batch.length > 100 ||
      typeof manual !== 'boolean' ||
      typeof correction !== 'boolean' ||
      (direction !== '1' && direction !== '2')
    )
      return invalid();
    const recorded = amount(row['amount']);
    const net = direction === '2' ? recorded : -recorded;
    const reference = `journal:${String(journal)}`;
    if (manual || correction || sources.length > 1) {
      exceptions.push({
        reference,
        reason: correction ? 'correction' : manual ? 'manual' : 'ambiguous',
      });
    } else if (sources.length) {
      const source = sources[0]!;
      if (source.startsWith('share:') || source.startsWith('client:')) {
        exceptions.push({ reference, reason: 'share_or_fee' });
      } else {
        const key = `${office}/${source}`;
        movementJournals.set(key, (movementJournals.get(key) ?? 0n) + net);
      }
    } else {
      const key = canonical([office, batch]);
      const group = unlinked.get(key) ?? [];
      group.push({ key: reference, account, office, side: direction, net });
      unlinked.set(key, group);
    }
  }

  // The native vault/drawer journal has no cashier transaction foreign key.
  // Compare a multiset by office, direction and exact amount. A match supplies
  // group-level corroboration only, never a one-to-one cashier attribution.
  const observedTransfers = new Map<string, number>();
  for (const group of unlinked.values()) {
    const debit = group.find((row) => row.side === '2');
    const credit = group.find((row) => row.side === '1');
    if (
      mappingReady &&
      group.length === 2 &&
      debit &&
      credit &&
      debit.account !== credit.account &&
      [vault, teller].includes(debit.account) &&
      [vault, teller].includes(credit.account) &&
      debit.net > 0n &&
      debit.net === -credit.net
    ) {
      const transfer = canonical([
        debit.office,
        debit.account === teller ? '101' : '102',
        debit.net.toString(),
      ]);
      observedTransfers.set(
        transfer,
        (observedTransfers.get(transfer) ?? 0) + 1,
      );
    } else {
      exceptions.push(
        ...group.map((row) => ({ reference: row.key, reason: 'unlinked' })),
      );
    }
  }

  for (const row of transferRows) {
    const { office, direction } = row;
    if (
      !id(office) ||
      typeof direction !== 'string' ||
      !/^\d{1,5}$/.test(direction)
    )
      return invalid();
    const key = canonical([
      office,
      direction,
      amount(row['amount']).toString(),
    ]);
    const matches = observedTransfers.get(key) ?? 0;
    if (matches > 0) observedTransfers.set(key, matches - 1);
    else
      exceptions.push({
        reference: `cashier:${String(row['id'])}`,
        reason: 'transfer_missing',
      });
  }
  const unmatched_transfers = [...observedTransfers.values()].reduce(
    (sum, count) => sum + count,
    0,
  );

  for (const movement of movements) {
    const value = amount(movement.amount);
    const net = movement.direction === 'in' ? value : -value;
    const key = `${movement.posting_office}/${movement.reference}`;
    if (!movementJournals.has(key) || movementJournals.get(key) !== net)
      exceptions.push({
        reference: movement.reference,
        reason: 'amount_mismatch',
      });
    movementJournals.delete(key);
  }
  for (const reference of movementJournals.keys())
    exceptions.push({ reference, reason: 'custody_missing' });
  const unmatched_portfolio = movementJournals.size;
  return {
    mapping_ready: mappingReady,
    journal_count: journalRows.length,
    unmatched_transfers,
    unmatched_portfolio,
    exceptions,
    evidence_hash: createHash('sha256')
      .update(canonical([vault, teller, journalRows, transferRows]))
      .digest('hex'),
  };
}
