import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lenderLoanPath,
  lenderLoanPayload,
  lenderSchedule,
  loanHash,
  requireWriteoffBalance,
  verifyLoanAudit,
  writeoffDetails,
  type LoanInput,
} from './lender-loan-native.js';

const loan = {
  currency: { code: 'UGX', decimalPlaces: '0' },
  summary: { totalOutstanding: '81000.00' },
};
const proposal: LoanInput = {
  operation: 'writeoff',
  request_id: '00000000-0000-4000-8000-000000000011',
  link: '00000000-0000-4000-8000-000000000012',
  date: '2026-12-21',
  amount: '81000',
  reason: 'Approved loss assessment',
};

test('the checked write-off binds the amount and reason to the selected loan', () => {
  const body = lenderLoanPayload(proposal, '1', 'UGX', undefined, loan);
  const audit = {
    entityName: 'LOAN',
    actionName: 'WRITEOFF',
    loanId: '2',
    commandAsJson: JSON.stringify(body),
  };
  const hash = loanHash(body);
  assert.equal(
    lenderLoanPath('writeoff', '2'),
    'loans/2/transactions?command=writeoff',
  );
  assert.deepEqual(writeoffDetails(body), {
    currency: 'UGX',
    amount: '81000',
    reason: proposal.reason,
  });
  assert.deepEqual(
    verifyLoanAudit('writeoff', audit, hash, proposal.link, '2'),
    body,
  );
  assert.equal(
    verifyLoanAudit('writeoff', audit, hash, proposal.link, '3'),
    null,
  );
  assert.equal(
    verifyLoanAudit(
      'writeoff',
      { ...audit, commandAsJson: JSON.stringify({ ...body, note: 'Changed' }) },
      hash,
      proposal.link,
      '2',
    ),
    null,
  );
  assert.throws(
    () =>
      requireWriteoffBalance(
        body,
        { ...loan, summary: { totalOutstanding: '80000' } },
        'UGX',
      ),
    { code: 'LENDER_LOAN_REVIEW_CHANGED' },
  );
});

test('write-offs cannot include a payment method or an empty reason', () => {
  assert.throws(
    () =>
      lenderLoanPayload(
        { ...proposal, payment: '3' },
        '1',
        'UGX',
        undefined,
        loan,
      ),
    { code: 'INVALID_LENDER_LOAN_INPUT' },
  );
  assert.throws(
    () =>
      lenderLoanPayload(
        { ...proposal, reason: ' ' },
        '1',
        'UGX',
        undefined,
        loan,
      ),
    { code: 'INVALID_LENDER_WRITEOFF_REASON' },
  );
});

test('lender schedules preserve precise outstanding amounts and validate due dates', () => {
  const installment = {
    period: '1',
    dueDate: ['2026', '12', '28'],
    totalOutstandingForPeriod: '9007199254740993',
  };
  const snapshot = {
    ...loan,
    repaymentSchedule: { periods: [{ period: '0' }, installment] },
  };
  assert.deepEqual(lenderSchedule(snapshot, 'UGX'), [
    { installment: '1', due_on: '2026-12-28', outstanding: '9007199254740993' },
  ]);
  assert.deepEqual(lenderSchedule(loan, 'UGX'), []);
  assert.throws(() => lenderSchedule(snapshot, 'KES'));
  assert.throws(() =>
    lenderSchedule(
      {
        ...loan,
        repaymentSchedule: {
          periods: [{ ...installment, dueDate: ['2026', '2', '30'] }],
        },
      },
      'UGX',
    ),
  );
});

test('repayment correction review binds the original transaction and loan', () => {
  const body = lenderLoanPayload(
    {
      ...proposal,
      operation: 'correct',
      amount: '20000',
      payment: '3',
      transaction: '9',
    },
    '1',
    'UGX',
    undefined,
    loan,
  );
  assert.equal(lenderLoanPath('correct', '2', '9'), 'loans/2/transactions/9');
  const audit = {
    entityName: 'LOAN',
    actionName: 'ADJUST',
    loanId: '2',
    resourceId: '9',
    commandAsJson: JSON.stringify(body),
  };
  const hash = loanHash(body);
  assert.deepEqual(
    verifyLoanAudit('correct', audit, hash, proposal.link, '2'),
    body,
  );
  assert.equal(
    verifyLoanAudit(
      'correct',
      { ...audit, resourceId: '8' },
      hash,
      proposal.link,
      '2',
    ),
    null,
  );
  assert.equal(
    verifyLoanAudit('correct', audit, hash, proposal.link, '7'),
    null,
  );
});

test('a lender reschedule postpones an instalment without changing its rate', () => {
  const input: LoanInput = {
    request_id: proposal.request_id,
    link: proposal.link,
    operation: 'reschedule',
    date: '2026-12-21',
    installment_date: '2026-12-28',
    new_due_date: '2027-01-15',
    reason_code: '6',
    reason: 'Delayed earnings',
  };
  const body = lenderLoanPayload(input, '1', 'UGX', undefined, {
    ...loan,
    id: '2',
  });
  assert.equal(body['recalculateInterest'], false);
  assert.equal(body['loanId'], '2');
  assert.equal(body['adjustedDueDate'], '2027-01-15');
  assert.equal(lenderLoanPath('reschedule', '2'), 'rescheduleloans');
  assert.throws(() =>
    lenderLoanPayload(
      { ...input, new_due_date: input.installment_date! },
      '1',
      'UGX',
      undefined,
      { ...loan, id: '2' },
    ),
  );
});
