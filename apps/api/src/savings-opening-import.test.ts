import assert from 'node:assert/strict';
import test from 'node:test';
import {
  importSavingsOpening,
  prepareSavingsOpening,
} from './savings-opening-import.js';
import type { Fineract } from './fineract.js';

const currency = { code: 'UGX', decimalPlaces: '2' };
const fixture = () => ({
  tenant: 'test-sacco',
  namespace: 'legacy-a',
  officeId: '2',
  productId: '10',
  paymentTypeId: '3',
  bridgeId: '4',
  liabilityId: '5',
  currency: 'UGX',
  digits: 2,
  cutoff: '2026-11-01',
  expectedTotalMinor: '150',
  rows: [
    { sourceRef: 'old-a', clientId: '8', status: 'active', amount: '1.50' },
  ],
});

test('balances, stable source identifiers and reviewed metadata are bound separately', () => {
  const input = fixture();
  const first = prepareSavingsOpening(input);
  const later = prepareSavingsOpening({ ...input, cutoff: '2026-11-02' });
  assert.equal(later.rows[0]?.externalId, first.rows[0]?.externalId);
  assert.notEqual(later.fingerprint, first.fingerprint);
  assert.equal(
    prepareSavingsOpening({
      ...input,
      rows: input.rows.map((row) => ({ ...row, amount: '1.5' })),
    }).fingerprint,
    first.fingerprint,
  );
  assert.throws(
    () =>
      prepareSavingsOpening({ ...input, rows: [...input.rows, ...input.rows] }),
    /Duplicate/,
  );
  assert.throws(
    () => prepareSavingsOpening({ ...input, expectedTotalMinor: '151' }),
    /control total/,
  );
  assert.throws(
    () =>
      prepareSavingsOpening({
        ...input,
        rows: input.rows.map((row) => ({ ...row, amount: '-1.50' })),
      }),
    /nonnegative/,
  );
  assert.throws(
    () => prepareSavingsOpening({ ...input, digits: 0 }),
    /FRACTIONAL_MINOR_UNIT/,
  );
});

test('savings opening preflight refuses the whole batch before the first write on a conflict', async () => {
  const input = fixture();
  const plan = prepareSavingsOpening(input);
  const engine: Pick<Fineract, 'tenant' | 'request'> = {
    tenant: plan.tenant,
    request: async (method, path) => {
      assert.equal(method, 'GET');
      if (path === 'savingsproducts/10')
        return {
          id: '10',
          currency,
          accountingRule: { id: '2' },
          accountingMappings: {
            savingsReferenceAccountId: { id: '1' },
            savingsControlAccountId: { id: '5' },
          },
          paymentChannelToFundSourceMappings: [
            { paymentType: { id: '3' }, fundSourceAccount: { id: '4' } },
          ],
        };
      if (path === 'clients/8') return { id: '8', officeId: '2', active: true };
      assert.match(path, /^savingsaccounts\?externalId=YPS-/);
      return { totalFilteredRecords: '1', pageItems: [{ id: '16' }] };
    },
  };
  await assert.rejects(
    () => importSavingsOpening(engine, input, plan.fingerprint),
    /Existing savings import reference/,
  );
  await assert.rejects(
    () => importSavingsOpening(engine, input, 'stale'),
    /review fingerprint/,
  );
  const other = { ...input, bridgeId: '6' };
  await assert.rejects(
    () =>
      importSavingsOpening(
        engine,
        other,
        prepareSavingsOpening(other).fingerprint,
      ),
    /reviewed bridge/,
  );
});
