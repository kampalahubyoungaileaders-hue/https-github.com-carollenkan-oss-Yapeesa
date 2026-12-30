import assert from 'node:assert/strict';
import test from 'node:test';
import { reconcileTransactionHistory } from '../scripts/reconcile-transaction-history.mjs';

function history() {
  return {
    currency: 'UGX',
    digits: 0,
    from: '2026-12-01',
    through: '2026-12-31',
    accounts: [
      {
        ref: 'savings-1',
        openingMinor: '9007199254740993',
        closingMinor: '9007199254741003',
        events: [
          {
            ref: 'deposit-1',
            date: '2026-12-07',
            type: 'deposit',
            deltaMinor: '30',
            corrects: null,
          },
          {
            ref: 'refund-1',
            date: '2026-12-07',
            type: 'refund',
            deltaMinor: '-20',
            corrects: 'deposit-1',
          },
        ],
      },
    ],
  };
}

test('history matches exact minor units, order and correction links', () => {
  assert.equal(reconcileTransactionHistory(history(), history()).matched, true);
  const changed = history();
  changed.accounts[0].events[1].corrects = null;
  assert.deepEqual(
    reconcileTransactionHistory(history(), changed).differences,
    [
      {
        account: 'savings-1',
        position: 2,
        sourceRef: 'refund-1',
        destinationRef: 'refund-1',
        reason: 'event_changed',
      },
    ],
  );
});

test('offsetting changes differ even when opening and closing balances match', () => {
  const changed = history();
  changed.accounts[0].events[0].deltaMinor = '31';
  changed.accounts[0].events[1].deltaMinor = '-21';
  const result = reconcileTransactionHistory(history(), changed);
  assert.equal(result.matched, false);
  assert.equal(result.differences.length, 2);
});

test('invalid cutoffs, balances and out-of-order corrections fail closed', () => {
  const changed = history();
  changed.accounts[0].events.reverse();
  assert.throws(
    () => reconcileTransactionHistory(history(), changed),
    /out-of-order/,
  );
  changed.accounts[0].events.reverse();
  changed.accounts[0].closingMinor = '0';
  assert.throws(
    () => reconcileTransactionHistory(history(), changed),
    /closing balance/,
  );
  changed.through = '2026-02-30';
  assert.throws(
    () => reconcileTransactionHistory(history(), changed),
    /envelope/,
  );
});

test('an extra account with no activity still appears in the comparison', () => {
  const changed = history();
  changed.accounts.push({
    ref: 'savings-2',
    openingMinor: '0',
    closingMinor: '0',
    events: [],
  });
  assert.deepEqual(
    reconcileTransactionHistory(history(), changed).differences,
    [{ account: 'savings-2', reason: 'extra_account' }],
  );
});
