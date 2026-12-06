import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import {
  cashierCashReport,
  cashierCashResult,
} from '../apps/api/src/sacco-cash-report.js';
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
