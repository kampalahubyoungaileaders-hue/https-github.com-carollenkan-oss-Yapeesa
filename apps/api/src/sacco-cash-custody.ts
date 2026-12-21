import { createHash, randomUUID } from 'node:crypto';
import { ApiError, object } from './backend.js';
import type { FineractInstance } from './config.js';
import {
  cashJournalReport,
  compareCashJournals,
  type CashJournalMovement,
} from './sacco-cash-journal.js';

/** Match every row of every linked batch before classifying a movement as noncash. */
function noncashJournal(
  source: 'client' | 'share',
  office: string,
  currency: string,
) {
  const foreignKey =
    source === 'client' ? 'client_transaction_id' : 'share_transaction_id';
  return `exists(select 1 from acc_gl_journal_entry linked where linked.${foreignKey}=x.id)
and not exists(
 select from (
  select distinct j.transaction_id from acc_gl_journal_entry j where j.${foreignKey}=x.id
 ) batch
 where batch.transaction_id is null or btrim(batch.transaction_id)='' or not exists (
  select from acc_gl_journal_entry j
  left join acc_gl_account a on a.id=j.account_id
  where j.transaction_id=batch.transaction_id
  group by j.transaction_id
  having bool_and(
   j.${foreignKey} is not distinct from x.id
   and j.${source === 'client' ? 'share_transaction_id' : 'client_transaction_id'} is null
   and j.loan_transaction_id is null and j.savings_transaction_id is null
   and j.office_id is not distinct from ${office}
   and j.currency_code is not distinct from ${currency}
   and j.entry_date is not distinct from x.transaction_date
   and j.manual_entry is false and j.reversed is false and j.reversal_id is null
   and j.amount is not null and j.amount>0
   and j.type_enum is not null and j.type_enum in (1,2)
   and a.classification_enum is not null and a.classification_enum<>1
   and not exists(select 1 from acc_gl_financial_activity_account f
      where f.gl_account_id=j.account_id and f.financial_activity_type in (101,102,103))
   and not exists(select 1 from acc_product_mapping m
      where m.gl_account_id=j.account_id and m.product_type in (1,2,4) and m.financial_account_type=1)
  ) and sum(case j.type_enum when 2 then j.amount else -j.amount end)=0
 )
)`;
}

/** Pinned command/domain linkage shared by the individual and daily reports. */
function custodySql(
  day: boolean,
  includeOtherOffices = false,
  checkNoncash = false,
) {
  const rootScope = `exists(select 1 from m_office where parent_id is null and hierarchy='\${currentUserHierarchy}')`;
  const officeScope = (office: string) => {
    const branch = `${office} = (select t.office_id from m_cashiers a join m_tellers t on t.id=a.teller_id where a.id=\${cashierId})`;
    return includeOtherOffices ? `(${branch} or ${rootScope})` : branch;
  };
  const dayFilter = `where x.transaction_date = (select start_date from m_cashiers where id=\${cashierId})
and ${officeScope('x.office_id')}
and a.currency_code='\${currencyCode}' and (pt.is_cash_payment is distinct from false or x.is_reversed)`;
  const proof = (
    source: 'client' | 'share',
    currency: string,
    extra = 'true',
  ) =>
    checkNoncash
      ? `left join lateral (select (${extra}) and (${noncashJournal(source, 'c.office_id', currency)}) verified) noncash on true`
      : '';
  const payment = (unverified: string) =>
    checkNoncash
      ? `case when noncash.verified then false else ${unverified} end`
      : unverified;
  const classification = checkNoncash
    ? "case when noncash.verified then 'NON_CASH' end"
    : 'null';
  const dayMovements = `
union all
select 'cashier',x.id,x.cashier_id,t.office_id,x.currency_code,cast(x.txn_date as date),x.txn_amount,false,null,true,false,
case x.txn_type when 101 then 'ALLOCATION' when 102 then 'RETURN' end
from m_cashier_transactions x join m_cashiers a on a.id=x.cashier_id
join m_tellers t on t.id=a.teller_id
where x.cashier_id=\${cashierId} and cast(x.txn_date as date)=a.start_date and x.currency_code='\${currencyCode}'
union all
select 'client',x.id,x.client_id,c.office_id,x.currency_code,x.transaction_date,x.amount,x.is_reversed,x.created_by,
${payment('pt.is_cash_payment')},false,${classification}
from m_client_transaction x join m_client c on c.id=x.client_id
left join m_payment_detail pd on pd.id=x.payment_detail_id left join m_payment_type pt on pt.id=pd.payment_type_id
${proof('client', 'x.currency_code', 'x.is_reversed is false and pt.is_cash_payment is not true')}
where x.transaction_date = (select start_date from m_cashiers where id=\${cashierId})
and ${officeScope('c.office_id')}
and x.currency_code='\${currencyCode}' and (pt.is_cash_payment is distinct from false or x.is_reversed)
union all
select 'share',x.id,x.account_id,c.office_id,p.currency_code,x.transaction_date,x.amount,false,null,${payment('null')},false,${classification}
from m_share_account_transactions x join m_share_account a on a.id=x.account_id
join m_share_product p on p.id=a.product_id join m_client c on c.id=a.client_id
${proof('share', 'p.currency_code')}
where x.transaction_date = (select start_date from m_cashiers where id=\${cashierId})
and ${officeScope('c.office_id')}
and p.currency_code='\${currencyCode}'`;
  return `with movement as (
select 'savings' source,x.id txn_id,x.savings_account_id account_id,x.office_id,a.currency_code currency,
x.transaction_date as txn_day,x.amount,x.is_reversed,x.created_by,
${day ? 'pt.is_cash_payment' : 'coalesce(pt.is_cash_payment,false)'} cash_payment,
exists(select 1 from m_account_transfer_transaction t where t.from_savings_transaction_id=x.id or t.to_savings_transaction_id=x.id) transferred,
case e.enum_value when 'deposit' then 'DEPOSIT' when 'withdrawal' then 'WITHDRAWAL' end action
from m_savings_account_transaction x join m_savings_account a on a.id=x.savings_account_id
${day ? 'left join' : 'join'} r_enum_value e on e.enum_id=x.transaction_type_enum and e.enum_name='savings_transaction_type_enum'
left join m_payment_detail pd on pd.id=x.payment_detail_id left join m_payment_type pt on pt.id=pd.payment_type_id
${day ? dayFilter : `where '\${source}'='savings' and x.id=\${transactionId}`}
union all
select 'loan',x.id,x.loan_id,x.office_id,a.currency_code,x.transaction_date,x.amount,x.is_reversed,x.created_by,
${day ? 'pt.is_cash_payment' : 'coalesce(pt.is_cash_payment,false)'},
exists(select 1 from m_account_transfer_transaction t where t.from_loan_transaction_id=x.id or t.to_loan_transaction_id=x.id),
case e.enum_value when 'DISBURSEMENT' then 'DISBURSE' when 'REPAYMENT' then 'REPAYMENT' end
from m_loan_transaction x join m_loan a on a.id=x.loan_id
${day ? 'left join' : 'join'} r_enum_value e on e.enum_id=x.transaction_type_enum and e.enum_name='loan_transaction_type_enum'
left join m_payment_detail pd on pd.id=x.payment_detail_id left join m_payment_type pt on pt.id=pd.payment_type_id
${day ? dayFilter : `where '\${source}'='loan' and x.id=\${transactionId}`}
${day ? dayMovements : ''}), drawer as (
select c.id,c.staff_id,c.start_date,c.end_date from m_cashiers c
join m_tellers t on t.id=c.teller_id join m_office o on o.id=t.office_id
where c.id=\${cashierId} and o.hierarchy like '\${currentUserHierarchy}%'
)
select m.source,cast(m.txn_id as varchar) transaction_id,cast(m.account_id as varchar) account_id,m.currency,
cast(m.txn_day as varchar) as "day",cast(m.amount as varchar) amount,cast(m.is_reversed as varchar) reversed,
cast(m.cash_payment as varchar) cash_payment,cast(m.transferred as varchar) transferred,m.action,
cast(d.id as varchar) cashier_id,cast(d.staff_id as varchar) drawer_staff,
cast(d.start_date as varchar) assignment_start,cast(d.end_date as varchar) assignment_end,
cast(c.id as varchar) audit_id,cast(c.status as varchar) command_status,cast(c.result_status_code as varchar) http_status,
cast(c.resource_id as varchar) resource_id,cast(c.subresource_id as varchar) subresource_id,
cast(case when m.source='savings' then c.savings_account_id else c.loan_id end as varchar) native_account,
c.result::jsonb->>'resourceId' result_resource,c.result::jsonb->>'subResourceId' result_subresource,
case when m.source='savings' then c.result::jsonb->>'savingsId' else c.result::jsonb->>'loanId' end result_account,
cast(c.maker_id as varchar) maker_id,cast(u.staff_id as varchar) maker_staff,
concat_ws(' ',s.firstname,s.lastname) maker_name,cast(c.checker_id as varchar) checker_id,
concat_ws(' ',cs.firstname,cs.lastname) checker_name,cast(m.created_by as varchar) transaction_creator${includeOtherOffices ? ',cast(m.office_id as varchar) posting_office' : ''}
from movement m join m_office o on o.id=m.office_id cross join drawer d
left join m_portfolio_command_source c on c.action_name=m.action and c.office_id=m.office_id and (
(m.source='savings' and c.entity_name='SAVINGSACCOUNT' and c.savings_account_id=m.account_id and c.resource_id=m.txn_id)
or (m.source='loan' and c.entity_name='LOAN' and c.loan_id=m.account_id and (
(m.action='DISBURSE' and c.resource_id=m.account_id and c.subresource_id=m.txn_id)
or (m.action='REPAYMENT' and c.resource_id=m.txn_id))))
left join m_appuser u on u.id=c.maker_id left join m_staff s on s.id=u.staff_id
left join m_appuser cu on cu.id=c.checker_id left join m_staff cs on cs.id=cu.staff_id
where o.hierarchy like '\${currentUserHierarchy}%'
${day ? `and ${includeOtherOffices ? '(not m.transferred or m.is_reversed or m.cash_payment is true)' : 'not m.transferred'} order by m.source,m.txn_id,c.id limit 201` : 'order by c.id limit 2'}`;
}

export const cashCustodyReport = {
  name: 'Yapesa Cash Custody v1',
  sql: custodySql(false),
} as const;
const branchCashierDayReport = {
  name: 'Yapesa Cashier Day Evidence v1',
  sql: custodySql(true),
} as const;
const officeCashierDayReport = {
  name: 'Yapesa Cashier Day Evidence v2',
  sql: custodySql(true, true),
} as const;
export const cashierDayReport = {
  name: 'Yapesa Cashier Day Evidence v3',
  sql: custodySql(true, true, true),
} as const;
export const cashierDayReports = [
  cashierDayReport,
  officeCashierDayReport,
  branchCashierDayReport,
];
export function allowedCashierDayReport(permissions: string[]) {
  return cashierDayReports.find(({ name }) =>
    permissions.includes(`READ_${name}`),
  );
}
function cashCloseSql(inventory: boolean) {
  const drawerScope = `(c.start_date is null or c.start_date<=d.business_day)
   and (c.end_date is null or c.end_date>=d.business_day)`;
  const drawers = inventory
    ? `cast(coalesce((select jsonb_agg(to_jsonb(a) order by a.cashier) from (
      select c.id::text cashier,c.teller_id::text teller,c.staff_id::text staff,
      (c.full_day is true and c.start_date=d.business_day and c.end_date=d.business_day) full_day
      from m_cashiers c where ${drawerScope} order by c.id limit 21
    ) a),'[]'::jsonb) as varchar)`
    : `cast((select count(*) from m_cashiers c where ${drawerScope}) as varchar)`;
  return `with root_office as (
 select id from m_office where parent_id is null and hierarchy='\${currentUserHierarchy}'
), book_date as (
 select cast('\${cashDate}' as date) as business_day
), accounts as (
 select gl_account_id id from acc_gl_financial_activity_account where financial_activity_type in (101,102,103)
 union
 select gl_account_id from acc_product_mapping where product_type in (1,2,4) and financial_account_type=1
)
select ${drawers} drawers,
 cast((select count(*) from m_office o where not exists (
   select 1 from acc_gl_closure l where l.office_id=o.id and l.is_deleted=false and l.closing_date>=d.business_day
 )) as varchar) open_offices,
 cast((select count(*) from acc_gl_journal_entry j join acc_gl_account a on a.id=j.account_id
   where j.entry_date=d.business_day and (
     j.currency_code<>'\${currencyCode}' or
     (a.classification_enum=1 and not exists(select 1 from accounts where id=j.account_id))
   )
 ) as varchar) unexpected_journals,
 cast((select count(*) from m_cashier_transactions x where cast(x.txn_date as date)=d.business_day
   and x.currency_code<>'\${currencyCode}') as varchar) other_currency
from root_office cross join book_date d`;
}
const legacyCashCloseReport = {
  name: 'Yapesa Cash Close Evidence v1',
  sql: cashCloseSql(false),
} as const;
export const cashCloseReport = {
  name: 'Yapesa Cash Close Evidence v2',
  sql: cashCloseSql(true),
} as const;
export const cashCloseReports = [cashCloseReport, legacyCashCloseReport];
export function allowedCashCloseReport(permissions: string[]) {
  return cashCloseReports.find(({ name }) =>
    permissions.includes(`READ_${name}`),
  );
}

export function cashCloseContract(
  endpoint: FineractInstance | undefined,
  tenant: string,
  permissions: string[],
  privateGateway: boolean,
  managedStaff: boolean,
) {
  const contract = allowedCashCloseReport(permissions);
  if (endpoint?.localTest) return contract;
  if (
    privateGateway &&
    managedStaff &&
    endpoint?.cashDayCloseTenants?.includes(tenant) &&
    contract?.name === cashCloseReport.name &&
    allowedCashierDayReport(permissions)?.name === cashierDayReport.name
  )
    return contract;
}

export const cashPostingQueueReport = {
  name: 'Yapesa Cash Posting Queue v1',
  sql: `select cast((select count(*) from m_portfolio_command_source where status not in (1,3,5)) as varchar) unsettled
where exists(select 1 from m_office where parent_id is null and hierarchy='\${currentUserHierarchy}')`,
} as const;
export const cashCustodyColumns = [
  'source',
  'transaction_id',
  'account_id',
  'currency',
  'day',
  'amount',
  'reversed',
  'cash_payment',
  'transferred',
  'action',
  'cashier_id',
  'drawer_staff',
  'assignment_start',
  'assignment_end',
  'audit_id',
  'command_status',
  'http_status',
  'resource_id',
  'subresource_id',
  'native_account',
  'result_resource',
  'result_subresource',
  'result_account',
  'maker_id',
  'maker_staff',
  'maker_name',
  'checker_id',
  'checker_name',
  'transaction_creator',
];
const columns = cashCustodyColumns;
const reference = (v: unknown): v is string =>
  typeof v === 'string' && /^[1-9]\d{0,18}$/.test(v);
const date = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + 'T00:00:00Z')) &&
  new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v;
const truth = (v: string | null | undefined) => v === 'true' || v === 't';
const falsity = (v: string | null | undefined) => v === 'false' || v === 'f';
export function cashCustodyResult(
  raw: unknown,
  source: string,
  transaction: string,
  cashier: string,
) {
  const r = object(raw),
    headers = r['columnHeaders'],
    data = r['data'];
  const unavailable = () => {
    throw new ApiError(409, 'SACCO_CASH_CUSTODY_UNVERIFIED');
  };
  if (
    !Array.isArray(headers) ||
    headers.length !== columns.length ||
    headers.some((v, i) => object(v)['columnName'] !== columns[i]) ||
    !Array.isArray(data) ||
    data.length !== 1
  )
    return unavailable();
  const row = object(data[0])['row'];
  if (
    !Array.isArray(row) ||
    row.length !== columns.length ||
    row.some((v) => v !== null && (typeof v !== 'string' || v.length > 500))
  )
    return unavailable();
  const v = Object.fromEntries(
    columns.map((key, i) => [key, row[i] as string | null]),
  );
  if (
    v['source'] !== source ||
    v['transaction_id'] !== transaction ||
    v['cashier_id'] !== cashier ||
    !reference(v['account_id']) ||
    !/^[A-Z]{3}$/.test(v['currency'] ?? '') ||
    !date(v['day']) ||
    !date(v['assignment_start']) ||
    !date(v['assignment_end']) ||
    v['assignment_start'] > v['day'] ||
    v['assignment_end'] < v['day'] ||
    !/^(?:0|[1-9]\d{0,29})(?:\.\d{1,6})?$/.test(v['amount'] ?? '') ||
    !falsity(v['reversed']) ||
    !truth(v['cash_payment']) ||
    !falsity(v['transferred']) ||
    v['command_status'] !== '1' ||
    v['http_status'] !== '200'
  )
    return unavailable();
  for (const key of [
    'audit_id',
    'drawer_staff',
    'maker_id',
    'maker_staff',
    'checker_id',
    'transaction_creator',
  ])
    if (!reference(v[key])) return unavailable();
  if (
    v['maker_id'] === v['checker_id'] ||
    ![v['maker_id'], v['checker_id']].includes(v['transaction_creator']) ||
    !v['maker_name']?.trim() ||
    !v['checker_name']?.trim() ||
    v['native_account'] !== v['account_id'] ||
    v['result_account'] !== v['account_id']
  )
    return unavailable();
  const disbursement = source === 'loan' && v['action'] === 'DISBURSE';
  if (
    !(
      (source === 'savings' &&
        ['DEPOSIT', 'WITHDRAWAL'].includes(v['action'] ?? '')) ||
      (source === 'loan' &&
        ['DISBURSE', 'REPAYMENT'].includes(v['action'] ?? ''))
    ) ||
    v['resource_id'] !== (disbursement ? v['account_id'] : transaction) ||
    v['result_resource'] !== v['resource_id'] ||
    (disbursement &&
      (v['subresource_id'] !== transaction ||
        v['result_subresource'] !== transaction))
  )
    return unavailable();
  const evidence = {
    source,
    transaction,
    account: v['account_id']!,
    currency: v['currency']!,
    day: v['day']!,
    amount: v['amount']!,
    cashier,
    drawer_staff: v['drawer_staff']!,
    assignment_start: v['assignment_start']!,
    assignment_end: v['assignment_end']!,
    audit: v['audit_id']!,
    action: v['action']!,
    maker: v['maker_id']!,
    maker_staff: v['maker_staff']!,
    maker_name: v['maker_name']!,
    checker: v['checker_id']!,
    checker_name: v['checker_name']!,
    transaction_creator: v['transaction_creator']!,
    belongs_to_drawer: v['maker_staff'] === v['drawer_staff'],
  };
  return {
    ...evidence,
    evidence_hash: createHash('sha256')
      .update(JSON.stringify(evidence))
      .digest('hex'),
    source_contract: 'verified-native-cash-custody-v1',
    closed: false,
  };
}
type Request = (
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  requestId?: string,
) => Promise<unknown>;
async function definition(
  request: Request,
  contract = cashCustodyReport as { name: string; sql: string },
) {
  const list = await request('GET', 'reports?fields=id%2CreportName');
  if (!Array.isArray(list))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const found = list
    .map(object)
    .filter((r) => r['reportName'] === contract.name);
  if (!found.length) return null;
  if (found.length !== 1 || !reference(found[0]?.['id']))
    throw new ApiError(409, 'SACCO_REPORT_SETUP_CONFLICT');
  const id = found[0]['id'],
    r = object(await request('GET', `reports/${id}`));
  if (
    r['reportSql'] !== contract.sql ||
    r['reportName'] !== contract.name ||
    r['reportType'] !== 'Table' ||
    r['useReport'] !== true
  )
    throw new ApiError(409, 'SACCO_REPORT_SETUP_CONFLICT');
  return id;
}
async function installReport(
  request: Request,
  contract: { name: string; sql: string },
) {
  const current = await definition(request, contract);
  if (current)
    return { id: current, status: 'current' as const, created: false };
  await request(
    'POST',
    'reports',
    {
      reportName: contract.name,
      reportType: 'Table',
      reportCategory: 'Teller',
      reportSql: contract.sql,
      useReport: true,
      reportParameters: [],
      description:
        'Read-only command and transaction custody evidence; does not close a day',
    },
    randomUUID(),
  );
  const id = await definition(request, contract);
  if (!id) throw new ApiError(409, 'SACCO_REPORT_SETUP_UNCONFIRMED');
  return { id, status: 'current' as const, created: true };
}
async function inspectReport(
  request: Request,
  contract: { name: string; sql: string },
) {
  const id = await definition(request, contract);
  return id
    ? { id, status: 'current' as const }
    : { status: 'missing' as const };
}
export const inspectCashCustodyReport = (request: Request) =>
  inspectReport(request, cashCustodyReport);
export const installCashCustodyReport = (request: Request) =>
  installReport(request, cashCustodyReport);
export const inspectCashierDayReport = (request: Request) =>
  inspectReport(request, cashierDayReport);
export const installCashierDayReport = (request: Request) =>
  installReport(request, cashierDayReport);
export const inspectCashPostingQueueReport = (request: Request) =>
  inspectReport(request, cashPostingQueueReport);
export const installCashPostingQueueReport = (request: Request) =>
  installReport(request, cashPostingQueueReport);

export const inspectCashJournalReport = (request: Request) =>
  inspectReport(request, cashJournalReport);
export const installCashJournalReport = (request: Request) =>
  installReport(request, cashJournalReport);

export async function readCashJournalEvidence(
  request: Request,
  day: string,
  currency: string,
  movements: CashJournalMovement[],
) {
  if (!date(day) || !/^[A-Z]{3}$/.test(currency))
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  if (!(await definition(request, cashJournalReport)))
    throw new ApiError(503, 'SACCO_CASH_JOURNAL_REPORT_REQUIRED');
  const query = new URLSearchParams({
    R_cashDate: day,
    R_currencyCode: currency,
  });
  return compareCashJournals(
    await request(
      'GET',
      `runreports/${encodeURIComponent(cashJournalReport.name)}?${query}`,
    ),
    movements,
  );
}

export const inspectCashCloseReport = (request: Request) =>
  inspectReport(request, cashCloseReport);
export const installCashCloseReport = (request: Request) =>
  installReport(request, cashCloseReport);

export type CashCloseDrawer = {
  teller: string;
  cashier: string;
  staff: string;
};

export async function readCashCloseEvidence(
  request: Request,
  day: string,
  currency: string,
  contract: NonNullable<ReturnType<typeof allowedCashCloseReport>>,
) {
  if (!date(day) || !/^[A-Z]{3}$/.test(currency))
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  if (!(await definition(request, contract)))
    throw new ApiError(503, 'SACCO_CASH_CLOSE_REPORT_REQUIRED');
  const query = new URLSearchParams({
    R_cashDate: day,
    R_currencyCode: currency,
  });
  const report = object(
    await request(
      'GET',
      `runreports/${encodeURIComponent(contract.name)}?${query}`,
    ),
  );
  const headers = report['columnHeaders'];
  const rows = report['data'];
  const columns = [
    'drawers',
    'open_offices',
    'unexpected_journals',
    'other_currency',
  ];
  if (
    !Array.isArray(headers) ||
    headers.length !== columns.length ||
    headers.some((h, i) => object(h)['columnName'] !== columns[i]) ||
    !Array.isArray(rows) ||
    rows.length !== 1
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const row = object(rows[0])['row'];
  if (
    !Array.isArray(row) ||
    row.length !== columns.length ||
    typeof row[0] !== 'string' ||
    row
      .slice(1)
      .some((v) => typeof v !== 'string' || !/^(0|[1-9]\d{0,18})$/.test(v))
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  let drawers: CashCloseDrawer[] | null = null;
  if (contract.name === cashCloseReport.name) {
    if (row[0].length > 5000)
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    let values: unknown;
    try {
      values = JSON.parse(row[0]);
    } catch {
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    }
    if (!Array.isArray(values) || values.length === 0 || values.length > 20)
      return { status: 'drawer_scope' as const };
    drawers = [];
    const seen = new Set<string>();
    for (const raw of values) {
      const { teller, cashier, staff, full_day } = object(raw);
      if (
        !reference(teller) ||
        !reference(cashier) ||
        !reference(staff) ||
        full_day !== true ||
        seen.has(cashier)
      )
        return { status: 'drawer_scope' as const };
      seen.add(cashier);
      drawers.push({ teller, cashier, staff });
    }
  } else if (row[0] !== '1') {
    return { status: 'drawer_scope' as const };
  }

  if (row[1] !== '0') return { status: 'native_period' as const };
  if (row[2] !== '0' || row[3] !== '0')
    return { status: 'journal_scope' as const };
  return {
    status: 'complete' as const,
    drawers,
    hash: createHash('sha256')
      .update(JSON.stringify([contract.name, day, currency, row]))
      .digest('hex'),
  };
}

export async function readCashPostingQueue(
  request: Request,
  permissions: string[],
) {
  if (
    !permissions.includes('READ_REPORT') ||
    !permissions.includes(`READ_${cashPostingQueueReport.name}`)
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
  if (!(await definition(request, cashPostingQueueReport)))
    throw new ApiError(503, 'SACCO_CASH_POSTING_QUEUE_REQUIRED');
  const report = object(
    await request(
      'GET',
      `runreports/${encodeURIComponent(cashPostingQueueReport.name)}`,
    ),
  );
  const headers = report['columnHeaders'];
  const rows = report['data'];
  if (
    !Array.isArray(headers) ||
    headers.length !== 1 ||
    object(headers[0])['columnName'] !== 'unsettled' ||
    !Array.isArray(rows) ||
    rows.length !== 1
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const row = object(rows[0])['row'];
  if (
    !Array.isArray(row) ||
    row.length !== 1 ||
    typeof row[0] !== 'string' ||
    !/^(0|[1-9]\d{0,18})$/.test(row[0])
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return row[0];
}

export async function readCashierDayRows(
  request: Request,
  permissions: string[],
  cashier: string,
  currency: string,
) {
  if (!reference(cashier) || !/^[A-Z]{3}$/.test(currency))
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  const contract = allowedCashierDayReport(permissions);
  if (!permissions.includes('READ_REPORT') || !contract)
    throw new ApiError(403, 'PERMISSION_DENIED');
  if (!(await definition(request, contract)))
    throw new ApiError(503, 'SACCO_CASH_DAY_REPORT_REQUIRED');
  const query = new URLSearchParams({
    R_cashierId: cashier,
    R_currencyCode: currency,
  });
  const rows = await request(
    'GET',
    `runreports/${encodeURIComponent(contract.name)}?${query}`,
  );
  return {
    rows,
    hasPostingOffice: contract.name !== branchCashierDayReport.name,
    hasNoncashEvidence: contract.name === cashierDayReport.name,
  };
}

export async function requireCashCustodyReport(
  request: Request,
  permissions: string[],
) {
  if (
    !permissions.includes('READ_REPORT') ||
    !permissions.includes(`READ_${cashCustodyReport.name}`)
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
  if (!(await definition(request)))
    throw new ApiError(503, 'SACCO_CASH_CUSTODY_REPORT_REQUIRED');
}

export async function readCashCustody(
  request: Request,
  permissions: string[],
  source: string,
  transaction: string,
  cashier: string,
) {
  if (
    !['savings', 'loan'].includes(source) ||
    !reference(transaction) ||
    !reference(cashier)
  )
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  await requireCashCustodyReport(request, permissions);
  const q = new URLSearchParams({
    R_source: source,
    R_transactionId: transaction,
    R_cashierId: cashier,
  });
  return cashCustodyResult(
    await request(
      'GET',
      `runreports/${encodeURIComponent(cashCustodyReport.name)}?${q}`,
    ),
    source,
    transaction,
    cashier,
  );
}

/** The drawer scope alone does not authorise arbitrary customer transactions. */
export function scopedCashCustody(
  evidence: Awaited<ReturnType<typeof readCashCustody>>,
  roles: string[],
  userId: string,
  staffId: unknown,
) {
  if (roles.includes('manager')) return evidence;
  if (
    !roles.includes('teller') ||
    !reference(userId) ||
    !reference(staffId) ||
    evidence.drawer_staff !== staffId ||
    !(
      evidence.maker === userId ||
      evidence.transaction_creator === userId ||
      evidence.belongs_to_drawer
    )
  )
    throw new ApiError(403, 'PERMISSION_DENIED');
  return evidence;
}
