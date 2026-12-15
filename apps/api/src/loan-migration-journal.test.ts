import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  LoanMigrationJournal,
  LoanMigrationUncertain,
} from './loan-migration-journal.js';

const scope = {
  instance: 'private-engine',
  tenant: 'test-lender',
  maker: '10',
  checker: '11',
};
const batch = {
  tenant: scope.tenant,
  fingerprint: 'synthetic-batch',
  rows: [{ externalId: 'synthetic-loan' }],
};
const step = {
  externalId: 'synthetic-loan',
  fingerprint: batch.fingerprint,
  key: 'synthetic-key',
  path: 'loans/12/transactions?command=repayment',
  body: { transactionAmount: '20.00' },
  action: 'repayment:submit',
};

test('a native acknowledgement survives reopen and binds the reviewed payload and actors', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yapesa-loan-checkpoint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'checkpoint.sqlite');
  const first = new LoanMigrationJournal(file, scope);
  first.bind(batch);
  const ack = await first.dispatch(step, async () => ({
    commandId: '42',
    resourceId: '12',
    privateValue: 'ignored',
  }));
  assert.deepEqual(ack, { commandId: '42', resourceId: '12' });
  first.close();
  const reopened = new LoanMigrationJournal(file, scope);
  try {
    assert.deepEqual(
      await reopened.dispatch(step, async () =>
        assert.fail('A confirmed write must not be resent'),
      ),
      ack,
    );
    assert.throws(
      () => reopened.get({ ...step, body: { transactionAmount: '21.00' } }),
      /checkpoint request differs/,
    );
    assert.throws(
      () => reopened.bind({ ...batch, fingerprint: 'changed-plan' }),
      /different migration batch/,
    );
    assert.throws(
      () => new LoanMigrationJournal(file, { ...scope, checker: '13' }),
      /different native actors/,
    );
  } finally {
    reopened.close();
  }
});

test('a competing executor and a reopened database both block an unacknowledged write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'yapesa-loan-pending-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'checkpoint.sqlite');
  const first = new LoanMigrationJournal(file, scope);
  const concurrent = new LoanMigrationJournal(file, scope);
  first.bind(batch);
  let failRequest: (error: Error) => void = () =>
    assert.fail('Expected the first dispatch');
  const pending = first.dispatch(
    step,
    () =>
      new Promise((_resolve, reject) => {
        failRequest = reject;
      }),
  );
  await assert.rejects(
    () =>
      concurrent.dispatch(step, async () => assert.fail('Write was reserved')),
    LoanMigrationUncertain,
  );
  failRequest(new Error('Simulated lost native reply'));
  await assert.rejects(pending, LoanMigrationUncertain);
  concurrent.close();
  first.close();
  const reopened = new LoanMigrationJournal(file, scope);
  try {
    assert.deepEqual(
      reopened.pending().map((entry) => ({ ...entry })),
      [{ requestKey: step.key, action: step.action }],
    );
    await assert.rejects(
      () =>
        reopened.dispatch(step, async () =>
          assert.fail('Outcome is uncertain'),
        ),
      (error) =>
        error instanceof LoanMigrationUncertain &&
        error.requestKey === step.key,
    );
  } finally {
    reopened.close();
  }
});
