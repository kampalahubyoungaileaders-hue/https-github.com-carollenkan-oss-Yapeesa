import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  lenderLoanPath,
  lenderLoanPayload,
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
