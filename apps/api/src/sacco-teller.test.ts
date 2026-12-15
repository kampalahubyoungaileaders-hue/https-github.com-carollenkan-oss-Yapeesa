import test from 'node:test';
import assert from 'node:assert/strict';
import {
  scopedTeller,
  tellerOfficeScope,
  cashierSummaryScope,
  cashierStaffScope,
} from './sacco-teller.js';
const rows: Record<string, unknown> = {
  'offices/1': { id: '1', hierarchy: '.1.' },
  'offices/2': { id: '2', hierarchy: '.1.2.' },
  'offices/3': { id: '3', hierarchy: '.10.' },
  'tellers/7': { id: '7', officeId: '2' },
  'tellers/7/cashiers/8': {
    id: '8',
    tellerId: '7',
    staffId: '9007199254740993',
  },
};
const read = async (path: string) => rows[path];
test('cashier reads bind native parent, current office hierarchy and actual staff identity', async () => {
  const result = await scopedTeller(
    read,
    '1',
    ['teller'],
    '9007199254740993',
    '7',
    '8',
  );
  assert.equal(result.cashier?.['id'], '8');
  await assert.rejects(() =>
    scopedTeller(read, '1', ['teller'], '9', '7', '8'),
  );
  await assert.rejects(() =>
    scopedTeller(read, '1', ['accountant'], '9007199254740993', '7', '8'),
  );
  await assert.rejects(() =>
    scopedTeller(
      async (p) =>
        p.endsWith('/8')
          ? { id: '8', tellerId: '99', staffId: '9007199254740993' }
          : read(p),
      '1',
      ['manager'],
      undefined,
      '7',
      '8',
    ),
  );
  await assert.rejects(() => tellerOfficeScope(read, '1', '3'));
  await assert.rejects(() => tellerOfficeScope(read, undefined, '2'));
});
test('native cashier summary cannot relabel a different drawer or pass rounded numeric amounts', () => {
  const raw = {
    tellerId: '7',
    cashierId: '8',
    sumCashAllocation: '100.25',
    sumInwardCash: '10.00',
    sumOutwardCash: '5.25',
    sumCashSettlement: '100.00',
    netCash: '5.00',
  };
  assert.equal(cashierSummaryScope(raw, '7', '8')['netCash'], '5.00');
  assert.throws(() =>
    cashierSummaryScope({ ...raw, cashierId: '9' }, '7', '8'),
  );
  assert.throws(() => cashierSummaryScope({ ...raw, netCash: 5 }, '7', '8'));
});

test('cashier assignment independently scopes the chosen employee to the current office hierarchy', async () => {
  const staff =
    (officeId: string, id = '9') =>
    async (path: string) =>
      path === 'staff/9' ? { id, officeId } : read(path);
  await cashierStaffScope(staff('2'), '1', '9');
  await assert.rejects(() => cashierStaffScope(staff('3'), '1', '9'), {
    code: 'PERMISSION_DENIED',
  });
  await assert.rejects(() => cashierStaffScope(staff('2', '10'), '1', '9'), {
    code: 'INVALID_FINERACT_RESPONSE',
  });
  await assert.rejects(() => cashierStaffScope(staff('2'), '1', '../9'), {
    code: 'INVALID_SACCO_REFERENCE',
  });
});
