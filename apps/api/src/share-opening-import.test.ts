import assert from 'node:assert/strict';
import test from 'node:test';
import {
  importShareOpening,
  prepareShareOpening,
} from './share-opening-import.js';
import type { Fineract } from './fineract.js';

const source = () => ({
  tenant: 'test-sacco',
  namespace: 'legacy-share-register',
  officeId: '2',
  productId: '3',
  bridgeId: '4',
  suspenseId: '5',
  equityId: '6',
  currency: 'UGX',
  digits: 2,
  cutoff: '2026-11-02',
  unitPrice: '1000.05',
  expectedTotalShares: '2',
  expectedCapitalMinor: '200010',
  rows: [
    {
      sourceRef: 'legacy-A',
      clientId: '7',
      savingsId: '8',
      shares: '2',
      capital: '2000.10',
    },
  ],
});

test('share opening reconciles both quantities and capital without rounding', () => {
  const input = source();
  const plan = prepareShareOpening(input);
  const moved = prepareShareOpening({ ...input, cutoff: '2026-12-01' });
  assert.equal(plan.rows[0]?.externalId, moved.rows[0]?.externalId);
  assert.equal(plan.rows[0]?.accountNo, moved.rows[0]?.accountNo);
  assert.notEqual(plan.fingerprint, moved.fingerprint);
  assert.throws(
    () => prepareShareOpening({ ...input, unitPrice: '1000.06' }),
    /reviewed unit price/,
  );
  assert.throws(
    () => prepareShareOpening({ ...input, expectedTotalShares: '3' }),
    /holding and capital totals/,
  );
  assert.throws(
    () => prepareShareOpening({ ...input, expectedCapitalMinor: '200009' }),
    /holding and capital totals/,
  );
  assert.throws(
    () =>
      prepareShareOpening({ ...input, rows: [...input.rows, ...input.rows] }),
    /unique source/,
  );
});
test('share import blocks a mismatched linked account or existing holding before any write', async () => {
  const input = source();
  const plan = prepareShareOpening(input);
  let existing = false;
  const currency = { code: 'UGX', decimalPlaces: '2' };
  const engine: Pick<Fineract, 'tenant' | 'request'> = {
    tenant: plan.tenant,
    request: async (method, path) => {
      assert.equal(method, 'GET');
      if (path === 'products/share/3')
        return {
          id: '3',
          currency,
          unitPrice: '1000.050000',
          accountingRule: { id: '2' },
          accountingMappings: {
            shareReferenceId: { id: '4' },
            shareSuspenseId: { id: '5' },
            shareEquityId: { id: '6' },
          },
        };
      if (path === 'clients/7') return { id: '7', officeId: '2', active: true };
      if (path === 'clients/7/accounts')
        return { shareAccounts: existing ? [{ productId: '3' }] : [] };
      assert.equal(path, 'savingsaccounts/8');
      return { id: '8', clientId: '9', currency, status: { active: true } };
    },
  };
  await assert.rejects(
    () => importShareOpening(engine, input, plan.fingerprint),
    /member’s active savings/,
  );
  existing = true;
  await assert.rejects(
    () => importShareOpening(engine, input, plan.fingerprint),
    /Existing share holding/,
  );
});
