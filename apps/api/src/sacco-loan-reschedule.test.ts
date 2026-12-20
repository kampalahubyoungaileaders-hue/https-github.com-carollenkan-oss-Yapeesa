import assert from 'node:assert/strict';
import test from 'node:test';
import { saccoOperations, saccoPayload } from './sacco-catalog.js';
import { verifyReschedule } from './sacco-loan-reschedule.js';

const requestOperation = saccoOperations.find(
  ({ id }) => id === 'loan.reschedule.request',
)!;
const request = {
  loanId: '31',
  rescheduleFromDate: '2026-12-09',
  adjustedDueDate: '2026-12-23',
  submittedOnDate: '2026-12-10',
  rescheduleReasonId: '2',
  rescheduleReasonComment: 'Reviewed member circumstances',
};

function engine({ office = '1', outstanding = '43000', cash = true } = {}) {
  const rows: Record<string, unknown> = {
    'loans/31?associations=repaymentSchedule': {
      id: '31',
      clientId: '41',
      loanProductId: '71',
      status: { active: true },
      repaymentSchedule: {
        periods: [
          {
            dueDate: ['2026', '12', '9'],
            totalOutstandingForPeriod: outstanding,
          },
        ],
      },
    },
    'clients/41': { id: '41', officeId: office },
    'offices/1': { id: '1', hierarchy: '.1.' },
    'offices/3': { id: '3', hierarchy: '.3.' },
    'loanproducts/71': {
      accountingRule: { id: cash ? '2' : '3' },
      isInterestRecalculationEnabled: false,
      multiDisburseLoan: false,
    },
  };
  return async (path: string) => {
    assert(path in rows, path);
    return rows[path];
  };
}

test('rescheduling can postpone an unpaid instalment but cannot change the rate', async () => {
  const body = saccoPayload(requestOperation, request);
  assert.equal(body['recalculateInterest'], false);
  await verifyReschedule(engine(), '1', requestOperation.id, body, undefined);
  assert.throws(() =>
    saccoPayload(requestOperation, { ...request, newInterestRate: '9' }),
  );
  assert.throws(() =>
    saccoPayload(requestOperation, {
      ...request,
      adjustedDueDate: '2026-12-08',
    }),
  );
});

test('rescheduling requires branch scope, a cash product and a live unpaid instalment', async () => {
  const body = saccoPayload(requestOperation, request);
  await assert.rejects(
    () =>
      verifyReschedule(
        engine({ office: '3' }),
        '1',
        requestOperation.id,
        body,
        undefined,
      ),
    /PERMISSION_DENIED/,
  );
  await assert.rejects(
    () =>
      verifyReschedule(
        engine({ cash: false }),
        '1',
        requestOperation.id,
        body,
        undefined,
      ),
    /SACCO_RESCHEDULE_PRODUCT_NOT_SUPPORTED/,
  );
  await assert.rejects(
    () =>
      verifyReschedule(
        engine({ outstanding: '0.00' }),
        '1',
        requestOperation.id,
        body,
        undefined,
      ),
    /SACCO_RESCHEDULE_INSTALLMENT_REQUIRED/,
  );
});
