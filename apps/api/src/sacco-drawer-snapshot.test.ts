import test from 'node:test';
import assert from 'node:assert/strict';
import { observeDrawer } from './sacco-drawer-snapshot.js';
import { saccoOperations } from './sacco-catalog.js';
const deposit = saccoOperations.find((op) => op.id === 'savings.deposit')!;
const actor = { officeId: '5', staffId: '9007199254740993' },
  values = { transactionDate: '2026-12-12' };
const assignment = {
  id: '8',
  tellerId: '7',
  officeId: null,
  staffId: actor.staffId,
  startDate: ['2026', '12', '12'],
  endDate: ['2026', '12', '12'],
  isFullDay: true,
};
function reader(rows: unknown[], list: unknown = [{ id: '7', officeId: '5' }]) {
  return async (path: string) => {
    if (path === 'tellers?officeId=5') return list;
    assert.equal(path, 'tellers/7/cashiers');
    return { tellerId: '7', officeId: '5', cashiers: rows };
  };
}
test('admission observes the exact dated full-day drawer using the maker employee, including large references', async () => {
  assert.deepEqual(
    await observeDrawer(reader([assignment]), actor, deposit, values),
    {
      status: 'observed',
      teller: '7',
      cashier: '8',
      staff: actor.staffId,
      office: '5',
      day: '2026-12-12',
      start: '2026-12-12',
      end: '2026-12-12',
    },
  );
});
test('ambiguous, partial, unrelated, historical and unavailable assignments are never guessed', async () => {
  assert.deepEqual(
    await observeDrawer(
      reader([assignment, { ...assignment, id: '9' }]),
      actor,
      deposit,
      values,
    ),
    { status: 'ambiguous' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([{ ...assignment, isFullDay: false }]),
      actor,
      deposit,
      values,
    ),
    { status: 'unknown' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([{ ...assignment, staffId: '2' }]),
      actor,
      deposit,
      values,
    ),
    { status: 'unassigned' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([
        { ...assignment, startDate: '2026-12-11', endDate: '2026-12-11' },
      ]),
      actor,
      deposit,
      values,
    ),
    { status: 'unassigned' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([{ ...assignment, tellerId: '99' }]),
      actor,
      deposit,
      values,
    ),
    { status: 'unknown' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([{ ...assignment, officeId: '99' }]),
      actor,
      deposit,
      values,
    ),
    { status: 'unknown' },
  );
  assert.deepEqual(
    await observeDrawer(
      async () => {
        throw Error('denied');
      },
      actor,
      deposit,
      values,
    ),
    { status: 'unknown' },
  );
  assert.deepEqual(
    await observeDrawer(
      reader([assignment]),
      { ...actor, staffId: null },
      deposit,
      values,
    ),
    { status: 'unknown' },
  );
  assert.equal(
    await observeDrawer(
      reader([assignment]),
      actor,
      saccoOperations.find((op) => op.id === 'checker.approve')!,
      {},
    ),
    undefined,
  );
});
