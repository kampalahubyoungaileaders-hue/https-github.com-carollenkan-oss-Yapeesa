import { fineractMinor } from './fineract.js';
import { ApiError, object } from './backend.js';
export const cashierCashReport = {
  name: 'Yapesa Cashier Cash v1',
  sql: `with drawer as (
select c.id,c.teller_id,c.staff_id,c.start_date,c.end_date from m_cashiers c
join m_tellers t on t.id=c.teller_id join m_office o on o.id=t.office_id
where c.id=\${cashierId} and o.hierarchy like '\${currentUserHierarchy}%'
), movements as (
select 'cashier' source,x.id txn_id,x.txn_date txn_date,x.txn_type kind,x.txn_amount amount,coalesce(x.txn_note,'') note
from m_cashier_transactions x join drawer d on d.id=x.cashier_id
where x.currency_code='\${currencyCode}' and x.txn_type in (101,102,103,104)
union all
select 'savings',x.id,x.transaction_date,case when e.enum_value='withdrawal' then 104 else 103 end,x.amount,''
from m_savings_account_transaction x join m_savings_account a on a.id=x.savings_account_id
join m_appuser u on u.id=x.created_by join drawer d on d.staff_id=u.staff_id
join r_enum_value e on e.enum_id=x.transaction_type_enum and e.enum_name='savings_transaction_type_enum'
left join m_payment_detail p on p.id=x.payment_detail_id left join m_payment_type pt on pt.id=p.payment_type_id
where x.is_reversed=false and a.currency_code='\${currencyCode}' and x.transaction_date between d.start_date and d.end_date
and e.enum_value in ('deposit','withdrawal')
and (x.payment_detail_id is null or pt.is_cash_payment=true)
and not exists(select 1 from m_account_transfer_transaction t where t.from_savings_transaction_id=x.id or t.to_savings_transaction_id=x.id)
union all
select 'loan',x.id,x.transaction_date,case when e.enum_value='DISBURSEMENT' then 104 else 103 end,x.amount,''
from m_loan_transaction x join m_loan a on a.id=x.loan_id join m_appuser u on u.id=x.created_by join drawer d on d.staff_id=u.staff_id
join r_enum_value e on e.enum_id=x.transaction_type_enum and e.enum_name='loan_transaction_type_enum'
left join m_payment_detail p on p.id=x.payment_detail_id left join m_payment_type pt on pt.id=p.payment_type_id
where x.is_reversed=false and a.currency_code='\${currencyCode}' and x.transaction_date between d.start_date and d.end_date
and e.enum_value in ('DISBURSEMENT','REPAYMENT_AT_DISBURSEMENT','REPAYMENT','RECOVERY_REPAYMENT','CHARGE_PAYMENT')
and (x.payment_detail_id is null or pt.is_cash_payment=true)
and not exists(select 1 from m_account_transfer_transaction t where t.from_loan_transaction_id=x.id or t.to_loan_transaction_id=x.id)
union all
select 'client',x.id,x.transaction_date,103,x.amount,'' from m_client_transaction x
join m_appuser u on u.id=x.created_by join drawer d on d.staff_id=u.staff_id
join r_enum_value e on e.enum_id=x.transaction_type_enum and e.enum_name='client_transaction_type_enum'
left join m_payment_detail p on p.id=x.payment_detail_id left join m_payment_type pt on pt.id=p.payment_type_id
where x.is_reversed=false and x.currency_code='\${currencyCode}' and x.transaction_date between d.start_date and d.end_date
and e.enum_value='PAY_CHARGE' and (x.payment_detail_id is null or pt.is_cash_payment=true)
), totals as (
select count(*) total_count,coalesce(sum(amount) filter(where kind=101),0) allocated,
coalesce(sum(amount) filter(where kind=103),0) inward,coalesce(sum(amount) filter(where kind=104),0) outward,
coalesce(sum(amount) filter(where kind=102),0) settled from movements
), page as (select * from movements order by txn_date,source,txn_id limit 50 offset \${offset})
select d.teller_id,d.id cashier_id,'\${currencyCode}' currency,t.allocated,t.inward,t.outward,t.settled,
t.allocated+t.inward-t.outward-t.settled net_cash,t.total_count,
p.source||':'||cast(p.txn_id as varchar) transaction_reference,cast(p.txn_date as varchar) txn_date,
case p.kind when 101 then 'Allocation' when 102 then 'Return' when 103 then 'Cash received' when 104 then 'Cash paid out' end txn_type,
p.amount txn_amount,p.note txn_note from drawer d cross join totals t left join page p on true
order by p.txn_date,p.source,p.txn_id`,
} as const;
const columns = [
  'teller_id',
  'cashier_id',
  'currency',
  'allocated',
  'inward',
  'outward',
  'settled',
  'net_cash',
  'total_count',
  'transaction_reference',
  'txn_date',
  'txn_type',
  'txn_amount',
  'txn_note',
];
type Read = (path: string) => Promise<unknown>;
export async function readCashierCash(
  read: Read,
  permissions: string[],
  teller: string,
  cashier: string,
  currency: string,
  offset: string,
) {
  if (
    !/^[1-9]\d{0,18}$/.test(teller) ||
    !/^[1-9]\d{0,18}$/.test(cashier) ||
    !/^[A-Z]{3}$/.test(currency) ||
    !/^(0|[1-9]\d{0,6})$/.test(offset)
  )
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  if (
    !permissions.includes('READ_REPORT') ||
    !permissions.some((p) =>
      [
        `READ_${cashierCashReport.name}`,
        'REPORTING_SUPER_USER',
        'ALL_FUNCTIONS_READ',
      ].includes(p),
    )
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
  const list = await read('reports?fields=id%2CreportName');
  if (!Array.isArray(list))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const matches = list
    .map(object)
    .filter((r) => r['reportName'] === cashierCashReport.name);
  if (
    matches.length !== 1 ||
    typeof matches[0]?.['id'] !== 'string' ||
    !/^[1-9]\d{0,18}$/.test(matches[0]['id'])
  )
    throw new ApiError(503, 'SACCO_TELLER_REPORT_REQUIRED');
  const definition = object(await read(`reports/${matches[0]['id']}`));
  if (
    definition['reportName'] !== cashierCashReport.name ||
    definition['reportSql'] !== cashierCashReport.sql ||
    definition['reportType'] !== 'Table' ||
    definition['useReport'] !== true
  )
    throw new ApiError(503, 'SACCO_TELLER_REPORT_REQUIRED');
  const q = new URLSearchParams({
    R_cashierId: cashier,
    R_currencyCode: currency,
    R_offset: offset,
  });
  return cashierCashResult(
    await read(`runreports/${encodeURIComponent(cashierCashReport.name)}?${q}`),
    teller,
    cashier,
    currency,
    offset,
  );
}
export function cashierCashResult(
  raw: unknown,
  teller: string,
  cashier: string,
  currency: string,
  offset: string,
) {
  const r = object(raw),
    headers = r['columnHeaders'],
    data = r['data'];
  const invalid = () => {
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  };
  if (
    !Array.isArray(headers) ||
    headers.length !== columns.length ||
    headers.some((h, i) => object(h)['columnName'] !== columns[i]) ||
    !Array.isArray(data) ||
    data.length < 1 ||
    data.length > 50
  )
    return invalid();
  const rows = data.map((v) => {
    const row = object(v)['row'];
    if (
      !Array.isArray(row) ||
      row.length !== columns.length ||
      row.some((x) => x !== null && (typeof x !== 'string' || x.length > 1000))
    )
      return invalid();
    return row as (string | null)[];
  });
  const first = rows[0]!;
  if (
    first[0] !== teller ||
    first[1] !== cashier ||
    first[2] !== currency ||
    !/^(0|[1-9]\d{0,18})$/.test(first[8] ?? '')
  )
    return invalid();
  for (const v of first.slice(3, 8))
    if (
      typeof v !== 'string' ||
      !/^-?(?:0|[1-9]\d{0,29})(?:\.\d{1,6})?$/.test(v)
    )
      return invalid();
  if (first.slice(3, 7).some((v) => v!.startsWith('-'))) return invalid();
  if (
    BigInt(fineractMinor(first[3]!, 6)) +
      BigInt(fineractMinor(first[4]!, 6)) -
      BigInt(fineractMinor(first[5]!, 6)) -
      BigInt(fineractMinor(first[6]!, 6)) !==
    BigInt(fineractMinor(first[7]!, 6))
  )
    return invalid();
  const count = BigInt(first[8]!),
    remaining = count - BigInt(offset),
    expected = remaining > 0n ? (remaining > 50n ? 50n : remaining) : 0n;
  if (
    rows.some((row) => row.slice(0, 9).some((v, i) => v !== first[i])) ||
    (expected === 0n && rows.length !== 1) ||
    BigInt(first[9] === null ? 0 : rows.length) !== expected
  )
    return invalid();
  const pageItems = rows.flatMap((row) => {
    if (row[9] === null) {
      if (row.slice(9).some((v) => v !== null)) return invalid();
      return [];
    }
    if (
      !/^(cashier|savings|loan|client):[1-9]\d{0,18}$/.test(row[9] ?? '') ||
      !/^\d{4}-\d{2}-\d{2}$/.test(row[10] ?? '') ||
      !['Allocation', 'Return', 'Cash received', 'Cash paid out'].includes(
        row[11] ?? '',
      ) ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(row[12] ?? '') ||
      typeof row[13] !== 'string'
    )
      return invalid();
    return [
      {
        reference: row[9],
        txnDate: row[10],
        txnType: { value: row[11] },
        txnAmount: row[12],
        txnNote: row[13],
      },
    ];
  });
  if (new Set(pageItems.map((r) => r.reference)).size !== pageItems.length)
    return invalid();
  return {
    tellerId: teller,
    cashierId: cashier,
    currency,
    sumCashAllocation: first[3],
    sumInwardCash: first[4],
    sumOutwardCash: first[5],
    sumCashSettlement: first[6],
    netCash: first[7],
    cashierTransactions: { pageItems, totalFilteredRecords: first[8] },
    source: 'verified-native-cash-report-v1',
  };
}
