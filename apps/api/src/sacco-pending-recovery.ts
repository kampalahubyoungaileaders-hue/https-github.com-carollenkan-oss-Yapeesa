import { createHash, randomUUID } from 'node:crypto';
import { ApiError, object } from './backend.js';
import { fineractJson, type Fineract } from './fineract.js';
import { canonical, commandFingerprint } from './sacco-admission.js';
import { saccoOperations } from './sacco-catalog.js';

const limit = 100;
const reference = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const uuid = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v);
const supported = saccoOperations.filter((op) =>
  [
    'savings.deposit',
    'savings.withdraw',
    'loan.disburse',
    'loan.repay',
  ].includes(op.id),
);
const columns = [
  'audit_id',
  'request_id',
  'maker_id',
  'maker_office',
  'account_id',
  'permission',
];

// Fineract's public maker-checker data omits the saved request key. This report
// returns metadata only for pending commands on individual accounts within the
// current native user's hierarchy. Transaction wrappers use the dedicated
// savings/loan account columns while resource_id is still null (except for
// loan disbursement, whose resource_id already identifies the loan).
// Application scope is checked separately.
export const pendingApprovalReport = {
  name: 'Yapesa Pending Approval Recovery v1',
  sql: `select cast(c.id as varchar) audit_id,lower(c.idempotency_key) request_id,
cast(c.maker_id as varchar) maker_id,cast(maker.office_id as varchar) maker_office,
cast(coalesce(s.id,l.id) as varchar) account_id,c.action_name||'_'||c.entity_name permission
from m_portfolio_command_source c
join m_appuser maker on maker.id=c.maker_id
join m_office maker_office on maker_office.id=maker.office_id
left join m_savings_account s on c.entity_name='SAVINGSACCOUNT' and s.id=c.savings_account_id
left join m_loan l on c.entity_name='LOAN' and l.id=c.loan_id
join m_client client on client.id=coalesce(s.client_id,l.client_id)
join m_office account_office on account_office.id=client.office_id
where c.status=2 and c.checker_id is null and c.is_sanitized=false
and c.idempotency_key ~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
and ((s.id is not null and c.action_name in ('DEPOSIT','WITHDRAWAL') and c.resource_id is null)
or (l.id is not null and (
 (c.action_name='DISBURSE' and c.resource_id=l.id)
 or (c.action_name='REPAYMENT' and c.resource_id is null)
)))
and maker_office.hierarchy like '\${currentUserHierarchy}%'
and account_office.hierarchy like '\${currentUserHierarchy}%'
order by c.id limit ${limit + 1}`,
} as const;
export const pendingApprovalPermission = `READ_${pendingApprovalReport.name}`;
type Request = Fineract['request'];

export async function inspectPendingApprovalReport(request: Request) {
  const rows = await request('GET', 'reports?fields=id%2CreportName');
  if (!Array.isArray(rows))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const found = rows
    .map(object)
    .filter((r) => r['reportName'] === pendingApprovalReport.name);
  if (!found.length) return { status: 'missing' as const };
  const id = found[0]?.['id'];
  if (found.length !== 1 || !reference(id))
    throw new ApiError(409, 'SACCO_REPORT_SETUP_CONFLICT');
  const report = object(await request('GET', `reports/${id}`));
  if (
    report['reportName'] !== pendingApprovalReport.name ||
    report['reportSql'] !== pendingApprovalReport.sql ||
    report['reportType'] !== 'Table' ||
    report['useReport'] !== true
  )
    throw new ApiError(409, 'SACCO_REPORT_SETUP_CONFLICT');
  return { status: 'current' as const, id };
}

export async function installPendingApprovalReport(request: Request) {
  const before = await inspectPendingApprovalReport(request);
  if (before.status === 'current') return { ...before, created: false };
  await request(
    'POST',
    'reports',
    {
      reportName: pendingApprovalReport.name,
      reportType: 'Table',
      reportCategory: 'Accounting',
      reportSql: pendingApprovalReport.sql,
      useReport: true,
      reportParameters: [],
      description: 'Read-only metadata for interrupted pending Yapesa commands',
    },
    randomUUID(),
  );
  const after = await inspectPendingApprovalReport(request);
  if (after.status !== 'current')
    throw new ApiError(409, 'SACCO_REPORT_SETUP_UNCONFIRMED');
  return { ...after, created: true };
}

export async function recoverPendingApprovals(
  request: Request,
  permissions: string[],
  unbound: Record<string, unknown>[],
  own: { person: string; engineUser: string },
  loadAdmissions: (references: string[]) => Promise<unknown>,
) {
  if (
    !unbound.length ||
    !permissions.includes('READ_REPORT') ||
    !permissions.includes(pendingApprovalPermission)
  )
    return [];
  if ((await inspectPendingApprovalReport(request)).status !== 'current')
    return [];
  const report = object(
    await request(
      'GET',
      `runreports/${encodeURIComponent(pendingApprovalReport.name)}`,
    ),
  );
  const headers = report['columnHeaders'];
  const data = report['data'];
  if (
    !Array.isArray(headers) ||
    headers.length !== columns.length ||
    headers.some((v, i) => object(v)['columnName'] !== columns[i]) ||
    !Array.isArray(data) ||
    data.length > limit
  )
    throw new ApiError(409, 'SACCO_PENDING_RECOVERY_UNVERIFIED');
  const candidates = data.map((item) => {
    const row = object(item)['row'];
    if (!Array.isArray(row) || row.length !== columns.length)
      throw new ApiError(409, 'SACCO_PENDING_RECOVERY_UNVERIFIED');
    const [audit, key, maker, office, account, permission] = row as unknown[];
    const op = supported.find((o) => o.permission === permission);
    if (
      !reference(audit) ||
      !uuid(key) ||
      !reference(maker) ||
      !reference(office) ||
      !reference(account) ||
      !op
    )
      throw new ApiError(409, 'SACCO_PENDING_RECOVERY_UNVERIFIED');
    return { audit, key, maker, office, account, op };
  });
  const usable = candidates.filter(
    (r) =>
      candidates.filter((c) => c.key === r.key || c.audit === r.audit)
        .length === 1 &&
      unbound.filter((item) => item['id'] === r.audit).length === 1 &&
      permissions.includes(`${r.op.permission}_CHECKER`),
  );
  if (!usable.length) return [];
  const saved = await loadAdmissions(usable.map((r) => r.key));
  if (!Array.isArray(saved))
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  const admissions = saved.map(object);
  return usable.flatMap(({ audit, key, maker, office, account, op }) => {
    const matches = admissions.filter((r) => r['request_id'] === key);
    const admission = matches[0];
    const item = unbound.find((r) => r['id'] === audit);
    if (
      matches.length !== 1 ||
      !admission ||
      !item ||
      admission['maker'] !== maker ||
      admission['office'] !== office ||
      admission['account'] !== account ||
      admission['operation'] !== op.id ||
      !uuid(admission['actor_id']) ||
      typeof admission['actor_name'] !== 'string' ||
      typeof item['commandAsJson'] !== 'string'
    )
      return [];
    const body = object(fineractJson(item['commandAsJson']));
    const expected = commandFingerprint(
      op.id,
      op.path.replace('{id}', account),
      body,
      null,
    );
    if (expected !== admission['request_hash']) return [];
    return [
      {
        id: audit,
        name: admission['actor_name'],
        operation: op.id,
        status: item['processingResult'],
        date: item['madeOnDate'],
        review_hash: createHash('sha256')
          .update(canonical(['pending-recovery-v1', key, audit, expected]))
          .digest('hex'),
        values: body,
        recovered: true,
        original_request: key,
        can_check:
          maker !== own.engineUser && admission['actor_id'] !== own.person,
      },
    ];
  });
}
