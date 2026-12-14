import { createHash } from 'node:crypto';
import { fineractMinor } from './fineract.js';
import type { Fineract } from './fineract.js';

type Row = Record<string, unknown>;
type Engine = Pick<Fineract, 'tenant' | 'request'>;
const idPattern = /^[1-9]\d{0,17}$/;
const refPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Missing savings import record');
  return value as Row;
}
function field(value: unknown, rule: RegExp, name: string) {
  if (typeof value !== 'string' || !rule.test(value))
    throw new Error(`Invalid savings import ${name}`);
  return value;
}
function id(value: unknown) {
  return field(value, idPattern, 'native ID');
}
function digest(value: unknown, encoding: 'hex' | 'base64url') {
  return createHash('sha256').update(JSON.stringify(value)).digest(encoding);
}

export function prepareSavingsOpening(input: unknown) {
  const entry = record(input);
  const tenant = field(entry.tenant, /^[a-z][a-z0-9_-]{0,62}$/, 'tenant');
  const namespace = field(entry.namespace, refPattern, 'source namespace');
  const officeId = id(entry.officeId);
  const productId = id(entry.productId);
  const paymentTypeId = id(entry.paymentTypeId);
  const bridgeId = id(entry.bridgeId);
  const liabilityId = id(entry.liabilityId);
  if (bridgeId === liabilityId)
    throw new Error(
      'Savings opening requires distinct bridge and liability accounts',
    );
  const currency = field(entry.currency, /^[A-Z]{3}$/, 'currency');
  const cutoff = field(entry.cutoff, /^\d{4}-\d{2}-\d{2}$/, 'cutoff date');
  const date = new Date(`${cutoff}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== cutoff
  )
    throw new Error('Invalid savings import cutoff date');
  const digits = entry.digits;
  if (
    typeof digits !== 'number' ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6
  )
    throw new Error('Invalid savings import precision');
  if (
    !Array.isArray(entry.rows) ||
    !entry.rows.length ||
    entry.rows.length > 500
  )
    throw new Error('Savings import requires 1–500 reviewed accounts');
  const seen = new Set<string>();
  const rows = entry.rows
    .map((value) => {
      const row = record(value);
      const sourceRef = field(row.sourceRef, refPattern, 'account reference');
      if (seen.has(sourceRef))
        throw new Error('Duplicate savings import account reference');
      seen.add(sourceRef);
      const clientId = id(row.clientId);
      const sourceStatus = field(row.status, /^active$/, 'account status');
      const amount = field(
        row.amount,
        /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/,
        'nonnegative balance',
      );
      const minor = fineractMinor(amount, digits);
      const decimal = minor.padStart(digits + 1, '0');
      return {
        sourceRef,
        clientId,
        sourceStatus,
        minor,
        amount: digits
          ? `${decimal.slice(0, -digits)}.${decimal.slice(-digits)}`
          : decimal,
        externalId: `YPS-${digest([namespace, sourceRef], 'base64url')}`,
      };
    })
    .sort((left, right) => (left.sourceRef < right.sourceRef ? -1 : 1));
  const totalMinor = rows
    .reduce((sum, row) => sum + BigInt(row.minor), 0n)
    .toString();
  if (entry.expectedTotalMinor !== totalMinor)
    throw new Error(
      'Savings import balances differ from the reviewed control total',
    );
  const config = {
    tenant,
    namespace,
    officeId,
    productId,
    paymentTypeId,
    bridgeId,
    liabilityId,
    currency,
    cutoff,
    digits,
    totalMinor,
    rows,
  };
  return {
    ...config,
    fingerprint: digest(['yapesa-savings-opening-v1', config], 'hex'),
  };
}

type Plan = ReturnType<typeof prepareSavingsOpening>;

function matchesCurrency(value: unknown, plan: Plan) {
  const currency = record(value);
  return (
    currency.code === plan.currency &&
    currency.decimalPlaces === String(plan.digits)
  );
}
function minorBalance(account: Row, plan: Plan) {
  const amount = record(account.summary).accountBalance;
  if (typeof amount !== 'string')
    throw new Error('Missing native savings balance');
  return fineractMinor(amount, plan.digits);
}
function transactions(account: Row) {
  const rows = account.transactions;
  if (rows == null) return [];
  if (!Array.isArray(rows)) throw new Error('Invalid native savings history');
  return rows.map(record);
}
function matchesDate(value: unknown, cutoff: string) {
  const expected = cutoff.split('-').map(Number).map(String);
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    expected.every((part, index) => value[index] === part)
  );
}

export async function importSavingsOpening(
  engine: Engine,
  input: unknown,
  approvedFingerprint: string,
) {
  const plan = prepareSavingsOpening(input);
  if (plan.tenant !== engine.tenant || plan.fingerprint !== approvedFingerprint)
    throw new Error(
      'Savings import tenant or review fingerprint does not match',
    );
  const product = record(
    await engine.request('GET', `savingsproducts/${plan.productId}`),
  );
  if (
    product.id !== plan.productId ||
    !matchesCurrency(product.currency, plan) ||
    record(product.accountingRule).id !== '2'
  )
    throw new Error('Savings import product or currency does not match');

  const nativeMappings = record(product.accountingMappings);
  const primaryCash = id(record(nativeMappings.savingsReferenceAccountId).id);
  const paymentMappings = product.paymentChannelToFundSourceMappings;
  if (
    id(record(nativeMappings.savingsControlAccountId).id) !==
      plan.liabilityId ||
    primaryCash === plan.bridgeId ||
    primaryCash === plan.liabilityId ||
    !Array.isArray(paymentMappings)
  )
    throw new Error('Savings import accounting configuration does not match');
  const migrationMapping = paymentMappings
    .map(record)
    .filter((mapping) => record(mapping.paymentType).id === plan.paymentTypeId);
  if (
    migrationMapping.length !== 1 ||
    record(migrationMapping[0]?.fundSourceAccount).id !== plan.bridgeId
  )
    throw new Error(
      'Savings import payment type must route to the reviewed bridge',
    );

  // Preflight the entire batch before making its first change. An existing
  // reference is evidence for manual reconciliation after an interrupted run.
  for (const clientId of new Set(plan.rows.map((row) => row.clientId))) {
    const client = record(await engine.request('GET', `clients/${clientId}`));
    if (
      client.id !== clientId ||
      client.officeId !== plan.officeId ||
      client.active !== true
    )
      throw new Error(
        'Savings import member is unavailable in the reviewed office',
      );
  }
  for (const row of plan.rows) {
    const list = record(
      await engine.request(
        'GET',
        `savingsaccounts?externalId=${row.externalId}&limit=1&offset=0`,
      ),
    );
    if (
      list.totalFilteredRecords !== '0' ||
      !Array.isArray(list.pageItems) ||
      list.pageItems.length
    )
      throw new Error(
        'Existing savings import reference requires reconciliation',
      );
  }

  const dateFields = { dateFormat: 'yyyy-MM-dd', locale: 'en' };
  const receipts = [];
  for (const row of plan.rows) {
    const post = (action: string, path: string, values: Row) =>
      engine.request(
        'POST',
        path,
        { ...values, ...dateFields },
        digest([plan.fingerprint, row.externalId, action], 'base64url'),
      );
    const opened = record(
      await post('create', 'savingsaccounts', {
        clientId: row.clientId,
        productId: plan.productId,
        externalId: row.externalId,
        submittedOnDate: plan.cutoff,
      }),
    );
    const savingsId = id(opened.resourceId);
    const path = `savingsaccounts/${savingsId}`;
    await post('approve', `${path}?command=approve`, {
      approvedOnDate: plan.cutoff,
    });
    await post('activate', `${path}?command=activate`, {
      activatedOnDate: plan.cutoff,
    });
    async function readAccount() {
      const saved = record(
        await engine.request('GET', `${path}?associations=transactions`),
      );
      if (
        saved.id !== savingsId ||
        saved.externalId !== row.externalId ||
        saved.clientId !== row.clientId ||
        saved.savingsProductId !== plan.productId ||
        record(saved.status).active !== true ||
        !matchesCurrency(saved.currency, plan)
      )
        throw new Error('Unexpected native savings import account');
      return saved;
    }
    const before = await readAccount();
    if (minorBalance(before, plan) !== '0' || transactions(before).length)
      throw new Error(
        'New savings import account already has financial activity',
      );

    let transactionId: string | null = null;
    if (row.minor !== '0') {
      const posted = record(
        await post('deposit', `${path}/transactions?command=deposit`, {
          transactionDate: plan.cutoff,
          transactionAmount: row.amount,
          paymentTypeId: plan.paymentTypeId,
        }),
      );
      transactionId = id(posted.resourceId);
      const saved = await readAccount();
      const [transaction, ...other] = transactions(saved);
      if (
        !transaction ||
        other.length ||
        transaction.id !== transactionId ||
        transaction.reversed !== false ||
        record(transaction.transactionType).deposit !== true ||
        !matchesDate(transaction.date, plan.cutoff) ||
        record(record(transaction.paymentDetailData).paymentType).id !==
          plan.paymentTypeId ||
        typeof transaction.amount !== 'string' ||
        fineractMinor(transaction.amount, plan.digits) !== row.minor ||
        minorBalance(saved, plan) !== row.minor
      )
        throw new Error(
          'Native savings balance or opening transaction differs from the reviewed record',
        );
    }
    receipts.push({
      sourceRef: row.sourceRef,
      externalId: row.externalId,
      savingsId,
      clientId: row.clientId,
      transactionId,
      balanceMinor: row.minor,
    });
  }
  return {
    fingerprint: plan.fingerprint,
    totalMinor: plan.totalMinor,
    receipts,
  };
}
