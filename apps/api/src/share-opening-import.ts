import { createHash } from 'node:crypto';
import { fineractMinor } from './fineract.js';
import type { Fineract } from './fineract.js';

type Row = Record<string, unknown>;
type Engine = Pick<Fineract, 'tenant' | 'request'>;
const nativeId = /^[1-9]\d{0,17}$/;
const reference = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Missing share import record');
  return value as Row;
}
function field(value: unknown, pattern: RegExp, label: string) {
  if (typeof value !== 'string' || !pattern.test(value))
    throw new Error(`Invalid share import ${label}`);
  return value;
}
function id(value: unknown) {
  return field(value, nativeId, 'native ID');
}
function decimalMinor(value: unknown, digits: number) {
  return fineractMinor(
    field(value, /^(?:0|[1-9]\d{0,12})(?:\.\d{1,6})?$/, 'amount'),
    digits,
  );
}
function nativeMinor(value: unknown, digits: number) {
  if (typeof value !== 'string')
    throw new Error('Missing native share import amount');
  return fineractMinor(value, digits);
}
function hash(value: unknown, encoding: 'hex' | 'base64url') {
  return createHash('sha256').update(JSON.stringify(value)).digest(encoding);
}

export function prepareShareOpening(input: unknown) {
  const data = record(input);
  const tenant = field(data.tenant, /^[a-z][a-z0-9_-]{0,62}$/, 'tenant');
  const namespace = field(data.namespace, reference, 'namespace');
  const officeId = id(data.officeId);
  const productId = id(data.productId);
  const bridgeId = id(data.bridgeId);
  const suspenseId = id(data.suspenseId);
  const equityId = id(data.equityId);
  if (new Set([bridgeId, suspenseId, equityId]).size !== 3)
    throw new Error(
      'Share import needs distinct bridge, suspense and equity accounts',
    );
  const currency = field(data.currency, /^[A-Z]{3}$/, 'currency');
  const cutoff = field(data.cutoff, /^\d{4}-\d{2}-\d{2}$/, 'cutoff');
  const date = new Date(`${cutoff}T00:00:00Z`);
  if (
    !Number.isFinite(date.getTime()) ||
    date.toISOString().slice(0, 10) !== cutoff
  )
    throw new Error('Invalid share import cutoff');
  const digits = data.digits;
  if (
    typeof digits !== 'number' ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6
  )
    throw new Error('Invalid share import currency precision');
  const unitMinor = decimalMinor(data.unitPrice, digits);
  if (unitMinor === '0')
    throw new Error('Share import unit price must be positive');
  if (!Array.isArray(data.rows) || !data.rows.length || data.rows.length > 500)
    throw new Error('Share import requires 1–500 reviewed holdings');
  const sources = new Set<string>();
  const members = new Set<string>();
  const rows = data.rows
    .map((value) => {
      const row = record(value);
      const sourceRef = field(row.sourceRef, reference, 'source reference');
      const clientId = id(row.clientId);
      const savingsId = id(row.savingsId);
      const shares = field(
        row.shares,
        /^[1-9]\d{0,8}$/,
        'positive whole share count',
      );
      if (sources.has(sourceRef) || members.has(clientId))
        throw new Error(
          'Share import requires a unique source and one holding per member and product',
        );
      sources.add(sourceRef);
      members.add(clientId);
      const capitalMinor = decimalMinor(row.capital, digits);
      if (BigInt(capitalMinor) !== BigInt(shares) * BigInt(unitMinor))
        throw new Error(
          'Share capital differs from the shares at the reviewed unit price',
        );
      const identity = ['yapesa-share-opening-v1', namespace, sourceRef];
      return {
        sourceRef,
        clientId,
        savingsId,
        shares,
        capitalMinor,
        accountNo: `YS${hash(identity, 'hex').slice(0, 18)}`,
        externalId: `YPSH-${hash(identity, 'base64url')}`,
      };
    })
    .sort((a, b) => (a.sourceRef < b.sourceRef ? -1 : 1));
  const totalShares = rows
    .reduce((sum, row) => sum + BigInt(row.shares), 0n)
    .toString();
  const totalCapitalMinor = rows
    .reduce((sum, row) => sum + BigInt(row.capitalMinor), 0n)
    .toString();
  if (
    data.expectedTotalShares !== totalShares ||
    data.expectedCapitalMinor !== totalCapitalMinor
  )
    throw new Error(
      'Share import differs from the reviewed holding and capital totals',
    );
  const reviewed = {
    tenant,
    namespace,
    officeId,
    productId,
    bridgeId,
    suspenseId,
    equityId,
    currency,
    cutoff,
    digits,
    unitMinor,
    totalShares,
    totalCapitalMinor,
    rows,
  };
  return { ...reviewed, fingerprint: hash(reviewed, 'hex') };
}

export async function importShareOpening(
  engine: Engine,
  input: unknown,
  approvedFingerprint: string,
) {
  const plan = prepareShareOpening(input);
  if (plan.tenant !== engine.tenant || plan.fingerprint !== approvedFingerprint)
    throw new Error('Share import tenant or review fingerprint does not match');
  const get = async (path: string) => record(await engine.request('GET', path));
  const product = await get(`products/share/${plan.productId}`);
  const sameCurrency = (value: unknown) => {
    const currency = record(value);
    return (
      currency.code === plan.currency &&
      currency.decimalPlaces === String(plan.digits)
    );
  };
  const mappings = record(product.accountingMappings);
  if (
    product.id !== plan.productId ||
    !sameCurrency(product.currency) ||
    nativeMinor(product.unitPrice, plan.digits) !== plan.unitMinor ||
    record(product.accountingRule).id !== '2' ||
    record(mappings.shareReferenceId).id !== plan.bridgeId ||
    record(mappings.shareSuspenseId).id !== plan.suspenseId ||
    record(mappings.shareEquityId).id !== plan.equityId ||
    (product.charges != null &&
      (!Array.isArray(product.charges) || product.charges.length)) ||
    (product.marketPrice != null &&
      (!Array.isArray(product.marketPrice) || product.marketPrice.length))
  )
    throw new Error(
      'Share import requires the reviewed fixed-price accounting configuration',
    );

  const approvedSavings = new Map<string, string>();
  const savingsBalance = (savings: Row) =>
    nativeMinor(record(savings.summary).accountBalance, plan.digits);
  for (const row of plan.rows) {
    const member = await get(`clients/${row.clientId}`);
    if (
      member.id !== row.clientId ||
      member.officeId !== plan.officeId ||
      member.active !== true
    )
      throw new Error(
        'Share import member is unavailable in the reviewed office',
      );
    const accounts = await get(`clients/${row.clientId}/accounts`);
    if (
      accounts.shareAccounts != null &&
      !Array.isArray(accounts.shareAccounts)
    )
      throw new Error('Invalid native share account inventory');
    if (
      Array.isArray(accounts.shareAccounts) &&
      accounts.shareAccounts
        .map(record)
        .some(
          (account) =>
            account.accountNo === row.accountNo ||
            account.productId === plan.productId,
        )
    )
      throw new Error('Existing share holding requires reconciliation');
    const savings = await get(`savingsaccounts/${row.savingsId}`);
    if (
      savings.id !== row.savingsId ||
      savings.clientId !== row.clientId ||
      record(savings.status).active !== true ||
      !sameCurrency(savings.currency)
    )
      throw new Error(
        'Share import requires the member’s active savings account in the reviewed currency',
      );
    approvedSavings.set(row.savingsId, savingsBalance(savings));
  }

  const receipts = [];
  for (const row of plan.rows) {
    const post = async (step: string, path: string, body: Row) =>
      record(
        await engine.request(
          'POST',
          path,
          { ...body, dateFormat: 'yyyy-MM-dd', locale: 'en' },
          hash([plan.fingerprint, row.externalId, step], 'base64url'),
        ),
      );
    const opened = await post('submit', 'accounts/share', {
      clientId: row.clientId,
      productId: plan.productId,
      savingsAccountId: row.savingsId,
      accountNo: row.accountNo,
      externalId: row.externalId,
      submittedDate: plan.cutoff,
      applicationDate: plan.cutoff,
      requestedShares: row.shares,
    });
    const shareId = id(opened.resourceId);
    const path = `accounts/share/${shareId}`;
    await post('approve', `${path}?command=approve`, {
      approvedDate: plan.cutoff,
    });
    await post('activate', `${path}?command=activate`, {
      activatedDate: plan.cutoff,
    });
    const holding = await get(path);
    if (
      holding.id !== shareId ||
      holding.accountNo !== row.accountNo ||
      holding.externalId !== row.externalId ||
      holding.clientId !== row.clientId ||
      holding.productId !== plan.productId ||
      holding.savingsAccountId !== row.savingsId ||
      record(holding.status).code !== 'shareAccountStatusType.active' ||
      record(holding.summary).totalApprovedShares !== row.shares ||
      savingsBalance(await get(`savingsaccounts/${row.savingsId}`)) !==
        approvedSavings.get(row.savingsId)
    )
      throw new Error(
        'Native share holding or linked savings differs from the reviewed opening',
      );
    receipts.push({
      sourceRef: row.sourceRef,
      shareId,
      externalId: row.externalId,
      shares: row.shares,
      capitalMinor: row.capitalMinor,
    });
  }
  return {
    fingerprint: plan.fingerprint,
    totalShares: plan.totalShares,
    totalCapitalMinor: plan.totalCapitalMinor,
    receipts,
  };
}
