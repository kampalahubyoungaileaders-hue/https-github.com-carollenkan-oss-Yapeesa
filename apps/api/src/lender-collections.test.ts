import assert from 'node:assert/strict';
import test from 'node:test';
import {
  lenderCollectionsReport,
  readLenderCollections,
} from './lender-collections.js';
import type { Fineract } from './fineract.js';

const permission = `READ_${lenderCollectionsReport.name}`;
const paths = {
  list: 'reports?fields=id%2CreportName',
  definition: 'reports/35',
  rows: 'runreports/Yapesa%20Collections%20Due?R_officeId=11&R_currencyCode=UGX',
};
const name = lenderCollectionsReport.name;
const definition = {
  id: '35',
  reportName: name,
  reportCategory: 'Loans',
  reportSql: lenderCollectionsReport.sql,
  reportType: 'Table',
  useReport: true,
  reportParameters: [
    { reportParameterName: 'officeId' },
    { reportParameterName: 'currencyCode' },
  ],
};
const columnHeaders = [
  'loan_reference',
  'account_number',
  'member_reference',
  'due_date',
  'principal_due',
  'interest_due',
  'fees_due',
  'penalties_due',
  'as_of_date',
].map((columnName) => ({ columnName }));

test('lender collections use the verified native office and exact component balances', async () => {
  const calls: string[] = [];
  const native: Pick<Fineract, 'request'> = {
    async request(method, path) {
      assert.equal(method, 'GET');
      calls.push(path);
      if (path === paths.list) return [{ id: '35', reportName: name }];
      if (path === paths.definition) return definition;
      assert.equal(path, paths.rows);
      return {
        columnHeaders,
        data: [
          {
            row: [
              '1',
              'L-01',
              '20',
              '2026-11-01',
              '9007199254740993.02',
              '0.08',
              '25',
              '0.00',
              '2026-11-03',
            ],
          },
          {
            row: [
              '2',
              'L-02',
              '21',
              '2026-11-03',
              '0',
              '0.09',
              '0',
              '1',
              '2026-11-03',
            ],
          },
        ],
      };
    },
  };
  const result = await readLenderCollections(native, '11', 'UGX', [permission]);
  assert.equal(result.total, '9007199254741019.19');
  assert.deepEqual(
    result.rows.map((row) => [row.overdue, row.total]),
    [
      [true, '9007199254741018.1'],
      [false, '1.09'],
    ],
  );
  assert.deepEqual(calls, [paths.list, paths.definition, paths.rows]);
});

test('lender report execution requires its own permission and exact reviewed query', async () => {
  const native: Pick<Fineract, 'request'> = {
    async request(_method, path) {
      if (path === paths.list) return [{ id: '35', reportName: name }];
      if (path === paths.definition)
        return { ...definition, reportSql: 'select 1' };
      assert.fail('Unreviewed report must never be executed');
    },
  };
  await assert.rejects(
    () => readLenderCollections(native, '11', 'UGX', ['ALL_FUNCTIONS_READ']),
    /PERMISSION_DENIED/,
  );
  await assert.rejects(
    () => readLenderCollections(native, '11', 'UGX', [permission]),
    /LENDER_COLLECTIONS_REPORT_REQUIRED/,
  );
});
