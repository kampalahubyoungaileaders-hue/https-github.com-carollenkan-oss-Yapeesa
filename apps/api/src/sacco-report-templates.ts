// Operator-owned configuration for unmodified Fineract 1.12 / PostgreSQL 17.
// Install with the native reports API. Never accept SQL from a public client.
// Native JournalEntryType: CREDIT=1, DEBIT=2. Include both originals and
// reversing entries so cutoff dates retain their historical meaning.
const scope = `join m_office o on o.id=j.office_id
where j.currency_code='\${currencyCode}'
and o.hierarchy like '\${currentUserHierarchy}%'
and (\${officeId}=-1 or j.office_id=\${officeId})`;
const cutoff = `and j.entry_date<=cast('\${asOfDate}' as date)`;
const signed = 'case when j.type_enum=2 then j.amount else -j.amount end';
const balances = `select a.classification_enum classification,sum(${signed}) balance
from acc_gl_journal_entry j join acc_gl_account a on a.id=j.account_id
${scope} ${cutoff} group by a.classification_enum`;
export const accountingReportTemplates = [
  {
    key: 'trial-balance',
    name: 'Yapesa Trial Balance',
    parameters: ['officeId', 'currencyCode', 'asOfDate'],
    sql: `select a.gl_code account_code,a.name account_name,
case a.classification_enum when 1 then 'Asset' when 2 then 'Liability' when 3 then 'Equity' when 4 then 'Income' when 5 then 'Expense' end classification,
j.currency_code currency,
greatest(sum(${signed}),0) debit_balance,
greatest(-sum(${signed}),0) credit_balance
from acc_gl_journal_entry j join acc_gl_account a on a.id=j.account_id
${scope} ${cutoff}
group by a.gl_code,a.name,a.classification_enum,j.currency_code order by a.gl_code`,
  },
  {
    key: 'income-statement',
    name: 'Yapesa Income Statement',
    parameters: ['officeId', 'currencyCode', 'startDate', 'endDate'],
    sql: `with movement as (
select a.classification_enum classification,sum(${signed}) balance
from acc_gl_journal_entry j join acc_gl_account a on a.id=j.account_id
${scope} and j.entry_date between cast('\${startDate}' as date) and cast('\${endDate}' as date)
and a.classification_enum in (4,5) group by a.classification_enum)
select 'Income' category,coalesce(-sum(balance) filter(where classification=4),0) amount from movement
union all select 'Expenses',coalesce(sum(balance) filter(where classification=5),0) from movement
union all select 'Surplus / deficit',coalesce(-sum(balance),0) from movement`,
  },
  {
    key: 'balance-sheet',
    name: 'Yapesa Balance Sheet',
    parameters: ['officeId', 'currencyCode', 'asOfDate'],
    sql: `with balances as (${balances})
select 'Assets' category,coalesce(sum(balance) filter(where classification=1),0) amount from balances
union all select 'Liabilities',coalesce(-sum(balance) filter(where classification=2),0) from balances
union all select 'Capital and reserves',coalesce(-sum(balance) filter(where classification=3),0) from balances
union all select 'Unclosed income less expenses',coalesce(-sum(balance) filter(where classification in (4,5)),0) from balances
union all select 'Balance check',coalesce(sum(balance),0) from balances`,
  },
] as const;
