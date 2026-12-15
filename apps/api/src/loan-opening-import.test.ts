import assert from 'node:assert/strict';
import test from 'node:test';
import {
  importLoanOpening,
  prepareLoanOpening,
} from './loan-opening-import.js';
import type { Fineract } from './fineract.js';

const source = () => ({
  tenant: 'test-sacco',
  namespace: 'legacy-loans',
  officeId: '2',
  productId: '3',
  bridgeId: '4',
  portfolioId: '5',
  currency: 'UGX',
  digits: 2,
  cutoff: '2026-11-10',
  expectedOutstandingMinor: '7500250',
  rows: [
    {
      sourceRef: 'legacy-loan-a',
      clientId: '7',
      disbursedOn: '2026-11-02',
      principal: '100000.50',
      outstanding: '75002.50',
      payments: [{ date: '2026-11-09', amount: '24998.00' }],
      schedule: [
        { dueOn: '2026-11-09', due: '50000.25', outstanding: '25002.25' },
        { dueOn: '2026-11-16', due: '50000.25', outstanding: '50000.25' },
      ],
    },
  ],
});

test('reconciles dated loan payments and each reviewed principal instalment exactly', () => {
  const input = source();
  const initial = prepareLoanOpening(input);
  const later = prepareLoanOpening({ ...input, cutoff: '2026-11-11' });
  assert.equal(later.rows[0]?.externalId, initial.rows[0]?.externalId);
  assert.notEqual(later.fingerprint, initial.fingerprint);
  assert.throws(
    () => prepareLoanOpening({ ...input, cutoff: '2026-11-08' }),
    /in source order/,
  );
  assert.throws(
    () => prepareLoanOpening({ ...input, expectedOutstandingMinor: '7500249' }),
    /reviewed outstanding/,
  );
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        rows: input.rows.map((row) => ({ ...row, payments: [] })),
      }),
    /source schedule do not reconcile/,
  );
});

test('blocks an existing source reference before quoting or dispatching the loan', async () => {
  const input = source();
  const approved = prepareLoanOpening(input);
  const maker: Pick<Fineract, 'tenant' | 'request'> = {
    tenant: approved.tenant,
    request: async (method, path) => {
      assert.equal(method, 'GET');
      if (path === 'loanproducts/3')
        return {
          id: '3',
          currency: { code: 'UGX', decimalPlaces: '2' },
          accountingRule: { id: '2' },
          accountingMappings: {
            fundSourceAccount: { id: '4' },
            loanPortfolioAccount: { id: '5' },
          },
          interestRatePerPeriod: '0',
          multiDisburseLoan: false,
          repaymentEvery: '1',
          repaymentFrequencyType: { id: '1' },
          amortizationType: { id: '1' },
          interestType: { id: '1' },
          interestCalculationPeriodType: { id: '1' },
          transactionProcessingStrategyCode: 'mifos-standard-strategy',
        };
      if (path === 'clients/7') return { id: '7', officeId: '2', active: true };
      assert.match(path, /^loans\?externalId=YPL-/);
      return { totalFilteredRecords: '1', pageItems: [{ id: '20' }] };
    },
  };
  const checker = {
    tenant: maker.tenant,
    request: async () => {
      assert.fail('No writes expected');
    },
  };
  await assert.rejects(
    () =>
      importLoanOpening(maker, checker, input, approved.fingerprint, {
        tenant: maker.tenant,
        get: () => undefined,
        bind: () =>
          assert.fail('An unowned native loan must not reserve a batch'),
        dispatch: async () =>
          assert.fail('An unowned native loan must not be written'),
      }),
    /Existing loan migration reference/,
  );
});

test('reconciles principal and interest separately and derives an exact bridge total', () => {
  const base = source();
  const interest = {
    rate: '1',
    incomeAccountId: '6',
    expectedOutstandingMinor: '100025',
  };
  const input = {
    ...base,
    interest,
    rows: base.rows.map((row) => ({
      ...row,
      outstanding: '76002.75',
      interestOutstanding: '1000.25',
      payments: [
        { date: '2026-11-09', amount: '24998.00', interestPaid: '1000.25' },
      ],
      schedule: [
        {
          dueOn: '2026-11-09',
          due: '50000.25',
          outstanding: '26002.50',
          interestDue: '1000.25',
          interestOutstanding: '0',
        },
        {
          dueOn: '2026-11-16',
          due: '50000.25',
          outstanding: '50000.25',
          interestDue: '1000.25',
          interestOutstanding: '1000.25',
        },
      ],
    })),
    expectedOutstandingMinor: '7600275',
  };
  const checked = prepareLoanOpening(input);
  assert.equal(checked.bridgeMinor, '7500250');
  assert.equal(checked.total, '7600275');
  assert.equal(checked.interest?.expectedOutstandingMinor, '100025');
  assert.equal(
    checked.rows[0]?.externalId,
    prepareLoanOpening(base).rows[0]?.externalId,
  );
  assert.notEqual(checked.fingerprint, prepareLoanOpening(base).fingerprint);
  const explicitFlat = prepareLoanOpening({
    ...input,
    interest: { ...interest, method: 'flat' },
  });
  const declining = prepareLoanOpening({
    ...input,
    interest: { ...interest, method: 'declining' },
  });
  assert.equal(explicitFlat.fingerprint, checked.fingerprint);
  assert.notEqual(declining.fingerprint, checked.fingerprint);
  assert.equal(declining.rows[0]?.externalId, checked.rows[0]?.externalId);
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        interest: { ...interest, method: 'recalculating' },
      }),
    /Invalid loan migration interest method/,
  );
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        interest: { ...interest, expectedOutstandingMinor: '100024' },
      }),
    /reviewed outstanding interest total/,
  );
  assert.throws(
    () => prepareLoanOpening({ ...input, interest: undefined }),
    /reviewed interest terms/,
  );
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        rows: input.rows.map((row) => ({
          ...row,
          interestOutstanding: '1001.25',
        })),
      }),
    /Source loan interest due/,
  );
});

test('keeps the reviewed scheduled charge out of principal and reconciles partial fee payment', () => {
  const base = source();
  const input = {
    ...base,
    fee: {
      chargeId: '23',
      incomeAccountId: '24',
      amount: '500',
      expectedOutstandingMinor: '10000',
    },
    expectedOutstandingMinor: '7540250',
    rows: base.rows.map((row) => ({
      ...row,
      outstanding: '75402.50',
      feeDueOn: '2026-11-09',
      feeOutstanding: '100',
      payments: [{ date: '2026-11-09', amount: '24998.00', feePaid: '400' }],
      schedule: [
        {
          dueOn: '2026-11-09',
          due: '50000.25',
          outstanding: '25402.25',
          feeDue: '500',
          feeOutstanding: '100',
        },
        {
          dueOn: '2026-11-16',
          due: '50000.25',
          outstanding: '50000.25',
          feeDue: '0',
          feeOutstanding: '0',
        },
      ],
    })),
  };
  const plan = prepareLoanOpening(input);
  assert.equal(plan.bridgeMinor, '7500250');
  assert.equal(plan.total, '7540250');
  assert.equal(plan.fee?.expectedOutstandingMinor, '10000');
  assert.equal(
    plan.rows[0]?.externalId,
    prepareLoanOpening(base).rows[0]?.externalId,
  );
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        fee: { ...input.fee, expectedOutstandingMinor: '0' },
      }),
    /reviewed outstanding fee total/,
  );
  assert.throws(
    () =>
      prepareLoanOpening({
        ...input,
        rows: input.rows.map((row) => ({ ...row, feeDueOn: '2026-11-08' })),
      }),
    /scheduled fee, payments and outstanding/,
  );
});
