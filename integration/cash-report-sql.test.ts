import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  cashierCashReport,
  cashierCashResult,
} from '../apps/api/src/sacco-cash-report.js';
import { cashierDayReport } from '../apps/api/src/sacco-cash-custody.js';
import { reviewCashierDay } from '../apps/api/src/sacco-cashier-day.js';
const url = process.env['TEST_DB_URL'];
assert(
  url && ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
  'Disposable local PostgreSQL only',
);
// Synthetic CTEs shadow every native relation. No native or Yapesa table is
// created, read or modified: this exercises the report SQL on PostgreSQL.
const fixture = (extra = false) => `with
m_cashiers(id,teller_id,staff_id,start_date,end_date) as (values(8::bigint,7::bigint,9::bigint,date '2026-12-06',date '2026-12-06')),
m_tellers(id,office_id) as (values(7::bigint,2::bigint)),
m_office(id,hierarchy) as (values(2::bigint,'.1.2.')),
m_cashier_transactions(id,cashier_id,txn_date,txn_type,txn_amount,txn_note,currency_code,created_date) as (
 values(1::bigint,8::bigint,date '2026-12-06',101,100::numeric,'Allocation','UGX',timestamp '2026-12-06 12:00:00'),
 (2::bigint,8::bigint,date '2026-12-06',102,40::numeric,'Return','UGX',timestamp '2026-12-06 13:00:00')
 ${extra ? "union all select i::bigint,8::bigint,date '2026-12-06',101,1::numeric,'Extra allocation','UGX',timestamp '2026-12-06 12:00:00' from generate_series(10,69) i" : ''}
),
m_appuser(id,staff_id) as (values(3::bigint,9::bigint)),
m_savings_account(id,currency_code) as (values(4::bigint,'UGX')),
m_savings_account_transaction(id,savings_account_id,created_by,transaction_type_enum,payment_detail_id,is_reversed,transaction_date,amount) as (
 values (1::bigint,4::bigint,3::bigint,1,null::bigint,false,date '2026-12-06',20::numeric),
 (2,4,3,2,null,false,date '2026-12-06',3),
 (3,4,3,3,null,false,date '2026-12-06',999),
 (4,4,3,4,null,false,date '2026-12-06',999),
 (5,4,3,1,null,true,date '2026-12-06',999),
 (6,4,3,1,1,false,date '2026-12-06',999),
 (7,4,3,1,null,false,date '2026-12-06',999),
 (8,4,3,1,null,false,date '2026-12-07',999)
),
r_enum_value(enum_id,enum_name,enum_value) as (values
 (1,'savings_transaction_type_enum','deposit'),(2,'savings_transaction_type_enum','withdrawal'),
 (3,'savings_transaction_type_enum','Interest Posting'),(4,'savings_transaction_type_enum','Annual Fee'),
 (1,'loan_transaction_type_enum','DISBURSEMENT'),(2,'loan_transaction_type_enum','REPAYMENT'),(3,'loan_transaction_type_enum','WAIVE_INTEREST'),
 (1,'client_transaction_type_enum','PAY_CHARGE'),(2,'client_transaction_type_enum','WAIVE_CHARGE')
),
m_payment_detail(id,payment_type_id) as (values(1::bigint,1::bigint)),
m_payment_type(id,is_cash_payment) as (values(1::bigint,false)),
m_account_transfer_transaction(from_savings_transaction_id,to_savings_transaction_id,from_loan_transaction_id,to_loan_transaction_id) as (values(7::bigint,null::bigint,7::bigint,null::bigint)),
m_loan(id,currency_code) as (values(5::bigint,'UGX')),
m_loan_transaction(id,loan_id,created_by,transaction_type_enum,payment_detail_id,is_reversed,transaction_date,amount) as (
 values(1::bigint,5::bigint,3::bigint,1,null::bigint,false,date '2026-12-06',10::numeric),
 (2,5,3,2,null,false,date '2026-12-06',4),
 (3,5,3,3,null,false,date '2026-12-06',999),
 (6,5,3,2,1,false,date '2026-12-06',999),
 (7,5,3,2,null,false,date '2026-12-06',999)
),
m_client_transaction(id,created_by,transaction_type_enum,payment_detail_id,is_reversed,transaction_date,amount,currency_code) as (
 values(1::bigint,3::bigint,1,null::bigint,false,date '2026-12-06',2::numeric,'UGX'),
 (2,3,2,null,false,date '2026-12-06',999,'UGX'),(3,3,1,1,false,date '2026-12-06',999,'UGX')
)
`;
async function run(extra = false, offset = '0', hierarchy = '.1.') {
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    const sql = cashierCashReport.sql
      .replaceAll('${cashierId}', '8')
      .replaceAll('${currencyCode}', 'UGX')
      .replaceAll('${offset}', offset)
      .replaceAll('${currentUserHierarchy}', hierarchy);
    const result = await db.query(
      fixture(extra) + `select * from (${sql}) report`,
    );
    return {
      columnHeaders: result.fields.map((f) => ({ columnName: f.name })),
      data: result.rows.map((row) => ({
        row: result.fields.map((f) => row[f.name] as string | null),
      })),
    };
  } finally {
    await db.end();
  }
}
test('PostgreSQL counts same-day returns and only cash movements, excluding reversals, transfers and noncash charges', async () => {
  const result = cashierCashResult(await run(), '7', '8', 'UGX', '0');
  assert.equal(result.sumCashAllocation, '100');
  assert.equal(result.sumCashSettlement, '40');
  assert.equal(result.sumInwardCash, '26');
  assert.equal(result.sumOutwardCash, '13');
  assert.equal(result.netCash, '73');
  assert.equal(result.cashierTransactions.totalFilteredRecords, '7');
  assert(
    result.cashierTransactions.pageItems.some(
      (r) => r.reference === 'cashier:2' && r.txnType.value === 'Return',
    ),
  );
  assert.equal((await run(false, '0', '.10.')).data.length, 0);
});
test('PostgreSQL pages transactions while retaining complete assignment totals', async () => {
  const result = cashierCashResult(
    await run(true, '50'),
    '7',
    '8',
    'UGX',
    '50',
  );
  assert.equal(result.cashierTransactions.totalFilteredRecords, '67');
  assert.equal(result.cashierTransactions.pageItems.length, 17);
  assert.equal(result.sumCashAllocation, '160');
  assert.equal(result.sumCashSettlement, '40');
  assert.equal(result.netCash, '133');
});

test('cashier day only clears share and fee records proved to be noncash by their complete native journals', async () => {
  const ctes = `with
m_cashiers(id,teller_id,staff_id,start_date,end_date) as (values(8::bigint,7::bigint,9::bigint,date '2026-12-06',date '2026-12-06')),
m_tellers(id,office_id) as (values(7::bigint,2::bigint)),
m_office(id,hierarchy,parent_id) as (values(2::bigint,'.1.2.',1::bigint)),
m_cashier_transactions(id,cashier_id,txn_date,txn_type,txn_amount,currency_code) as (select null::bigint,null::bigint,null::date,null::integer,null::numeric,null::text where false),
m_appuser(id,staff_id) as (values(3::bigint,9::bigint)),
m_staff(id,firstname,lastname) as (values(9::bigint,'Example','Teller')),
m_client(id,office_id) as (values(1::bigint,2::bigint)),
m_client_transaction(id,client_id,office_id,currency_code,transaction_date,amount,is_reversed,created_by,payment_detail_id) as (
 values(21::bigint,1::bigint,2::bigint,'UGX',date '2026-12-06',10::numeric,false,3::bigint,null::bigint),
 (22,1,2,'UGX',date '2026-12-06',10,false,3,1)
),
m_payment_detail(id,payment_type_id) as (values(1::bigint,1::bigint)),
m_payment_type(id,is_cash_payment) as (values(1::bigint,true)),
m_share_account(id,product_id,client_id) as (values(1::bigint,1::bigint,1::bigint)),
m_share_product(id,currency_code) as (values(1::bigint,'UGX')),
m_share_account_transactions(id,account_id,transaction_date,amount) as (
 select i::bigint,1::bigint,date '2026-12-06',50::numeric from generate_series(10,16) i
),
m_savings_account(id,currency_code) as (values(4::bigint,'UGX')),
m_loan(id,currency_code) as (values(5::bigint,'UGX')),
m_savings_account_transaction(id,savings_account_id,office_id,transaction_date,amount,is_reversed,created_by,payment_detail_id,transaction_type_enum) as (
 select null::bigint,null::bigint,null::bigint,null::date,null::numeric,null::boolean,null::bigint,null::bigint,null::integer where false
),
m_loan_transaction(id,loan_id,office_id,transaction_date,amount,is_reversed,created_by,payment_detail_id,transaction_type_enum) as (select * from m_savings_account_transaction),
r_enum_value(enum_id,enum_name,enum_value) as (values(1,'savings_transaction_type_enum','deposit')),
m_account_transfer_transaction(from_savings_transaction_id,to_savings_transaction_id,from_loan_transaction_id,to_loan_transaction_id) as (
 select null::bigint,null::bigint,null::bigint,null::bigint where false
),
m_portfolio_command_source(id,action_name,office_id,status,result_status_code,resource_id,subresource_id,savings_account_id,loan_id,result,maker_id,checker_id,entity_name) as (
 select null::bigint,null::text,null::bigint,null::int,null::int,null::bigint,null::bigint,null::bigint,null::bigint,null::text,null::bigint,null::bigint,null::text where false
),
acc_gl_account(id,classification_enum) as (values(101::bigint,2),(102,2),(103,1)),
acc_gl_financial_activity_account(gl_account_id,financial_activity_type) as (values(102::bigint,101)),
acc_product_mapping(gl_account_id,product_type,financial_account_type) as (select null::bigint,null::int,null::int where false),
acc_gl_journal_entry(share_transaction_id,client_transaction_id,loan_transaction_id,savings_transaction_id,transaction_id,office_id,currency_code,entry_date,manual_entry,reversed,reversal_id,amount,type_enum,account_id) as (
 select case when f.id<20 and (f.id<>14 or sides.side=1) then f.id end::bigint,case when f.id>20 then f.id end::bigint,
   null::bigint,null::bigint,'J-'||f.id,2::bigint,'UGX',
   case when f.id=13 and sides.side=1 then date '2026-12-05' else date '2026-12-06' end,
   false,f.id=16,null::bigint,case when f.id=12 and sides.side=1 then 9 else 10 end::numeric,sides.side,
   case when f.id=11 and sides.side=1 then 102 else 101 end::bigint
 from (values(10),(11),(12),(13),(14),(16),(21),(22)) f(id) cross join (values(1),(2)) sides(side)
)
`;
  const sql = cashierDayReport.sql
    .replaceAll('${cashierId}', '8')
    .replaceAll('${currencyCode}', 'UGX')
    .replaceAll('${currentUserHierarchy}', '.1.2.');
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    const result = await db.query(ctes + `select * from (${sql}) evidence`);
    const report = {
      columnHeaders: result.fields.map((field) => ({ columnName: field.name })),
      data: result.rows.map((row) => ({
        row: result.fields.map((f) => row[f.name]),
      })),
    };
    const review = async (enabled: boolean) =>
      reviewCashierDay(
        {
          teller: '7',
          cashier: '8',
          staff: '9',
          currency: 'UGX',
          day: '2026-12-06',
        },
        report,
        async () => {
          throw new Error('No cash admission lookup is warranted');
        },
        true,
        enabled,
      );
    const accepted = await review(true);
    assert.deepEqual(
      accepted.unresolved.map((event) => event.reference),
      [
        'client:22',
        'share:11',
        'share:12',
        'share:13',
        'share:14',
        'share:15',
        'share:16',
      ],
    );
    assert.equal(accepted.confirmed_subtotal, '0');
    assert.equal(
      (await review(false)).unresolved.length,
      9,
      'Older report versions cannot attest to noncash batches',
    );
  } finally {
    await db.end();
  }
});
