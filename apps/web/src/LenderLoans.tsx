import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type LenderLoanBalance,
  type LenderLoanInput,
  type LenderLoanView,
} from '@yapesa/api-client';

type Operation = LenderLoanInput['operation'];
const actionLabel: Record<Operation, string> = {
  apply: 'Loan application',
  approve: 'Loan approval',
  disburse: 'Disbursement',
  repay: 'Repayment',
  correct: 'Repayment correction',
  reschedule: 'Loan reschedule',
  writeoff: 'Write-off',
};
const frequency: Record<string, string> = {
  '0': 'days',
  '1': 'weeks',
  '2': 'months',
  '3': 'years',
};
const receiptLabel: Record<string, string> = {
  sending: 'Awaiting confirmation',
  pending: 'Awaiting independent review',
  reviewing: 'Review in progress',
  posted: 'Recorded in Fineract',
  failed: 'Rejected by Fineract',
  declined: 'Declined',
  uncertain: 'Needs reconciliation',
};
function errorMessage(error: unknown) {
  if (error instanceof ClientError) {
    if (error.code === 'FINERACT_APPROVAL_CONTROLS_REQUIRED')
      return 'Independent approval must be enabled for this operation in Fineract.';
    if (error.code === 'LENDER_RESCHEDULE_DATE_REQUIRED')
      return 'Use the current institution date and verify access to native rescheduling.';
    if (error.code === 'LENDER_REPAYMENT_CORRECTION_UNAVAILABLE')
      return 'Use an unreversed noncash repayment on this loan, with its original date and payment method and a different valid amount.';
    if (error.code === 'LENDER_PAYMENT_METHOD_REQUIRED')
      return 'Select a configured payment method.';
    if (error.code === 'LENDER_CASH_CURRENT_DAY_REQUIRED')
      return 'Use today’s branch date for cash loans and repayments.';
    if (error.code === 'LENDER_CASH_DRAWER_REQUIRED')
      return 'Cash requires a full-day drawer assigned to your staff account.';
    if (error.code === 'LENDER_CASH_DRAWER_CHANGED')
      return 'The original drawer has changed, or the reviewer needs a different drawer.';
    if (error.code === 'LENDER_CASH_DISBURSEMENT_UNAVAILABLE')
      return 'Cash disbursement requires the verified cashier patch on this institution’s engine.';
    if (error.code === 'LENDER_CASH_INSUFFICIENT')
      return 'A drawer does not have enough assigned cash for this disbursement.';
    if (error.code === 'LENDER_CASH_DISBURSEMENT_NET_CHANGED')
      return 'The cash payout must match the approved principal for this loan.';
    if (
      error.code === 'LENDER_CASH_REPORTS_REQUIRED' ||
      error.code.startsWith('SACCO_CASH_CUSTODY_REPORT') ||
      error.code === 'SACCO_TELLER_REPORT_REQUIRED'
    )
      return 'The verified drawer and custody reports must be configured for cash posting.';

    if (error.code === 'INVALID_LENDER_WRITEOFF_REASON')
      return 'Enter a reason for the write-off.';
    if (error.code === 'LENDER_REPAYMENT_EXCEEDS_BALANCE')
      return 'The repayment exceeds the current balance.';
    if (
      error.code === 'LENDER_LOAN_STATE_CHANGED' ||
      error.code === 'LENDER_LOAN_REVIEW_CHANGED'
    )
      return 'The loan has changed. Refresh the workspace before continuing.';
    if (error.code === 'DUPLICATE_REFERENCE')
      return 'This loan already has a request for review or the request details changed.';
    if (error.status === 403)
      return 'You do not have permission to perform this action.';
    if (error.status === 400 || error.status === 422)
      return 'Check the dates, amount, and loan product.';
  }
  return 'Unable to confirm the outcome. Refresh the workspace before submitting another request.';
}

export default function LenderLoans({ org }: { org: string }) {
  const [view, setView] = useState<LenderLoanView | null>(null);
  const [revision, reload] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [application, setApplication] = useState('');
  const [balance, setBalance] = useState<LenderLoanBalance | null>(null);
  const retry = useRef<LenderLoanInput | null>(null);

  useEffect(() => {
    let current = true;
    void api
      .lenderLoans(org)
      .then((result) => {
        if (current) setView(result);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [org, revision]);

  useEffect(() => {
    if (!application) return;
    let current = true;
    void api
      .lenderLoanBalance(org, application)
      .then((result) => {
        if (current) setBalance(result);
      })
      .catch((cause) => {
        if (current) setError(errorMessage(cause));
      });
    return () => {
      current = false;
    };
  }, [org, application, revision]);

  async function send(input: LenderLoanInput) {
    setBusy(true);
    setError('');
    setNotice('');
    retry.current = input;
    try {
      const result = await api.lenderLoanSubmit(org, input);
      retry.current = null;
      setBalance(null);
      setNotice(
        `${actionLabel[input.operation]} · ${receiptLabel[result.status] ?? result.status}`,
      );
    } catch (cause) {
      if (
        cause instanceof ClientError &&
        [400, 403, 409, 422].includes(cause.status)
      )
        retry.current = null;
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      reload((value) => value + 1);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, operation: Operation) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const get = (name: string) => String(fields.get(name) ?? '');
    const input = {
      request_id: newTransactionId(),
      operation,
      date: get('date'),
      link: get('borrower') || application,
    };
    if (operation === 'apply') {
      void send({
        ...input,
        product: get('product'),
        amount: get('amount'),
        disbursement_date: get('disbursement'),
      });
    } else if (operation === 'writeoff' && balance) {
      void send({
        ...input,
        amount: balance.outstanding,
        reason: get('reason'),
      });
    } else if (operation === 'reschedule') {
      void send({
        ...input,
        installment_date: get('installment_date'),
        new_due_date: get('new_due_date'),
        reason_code: get('reason_code'),
        reason: get('reason'),
      });
    } else if (operation === 'correct') {
      void send({
        ...input,
        transaction: get('transaction'),
        payment: get('payment'),
        amount: get('amount'),
        reason: get('reason'),
      });
    } else if (operation === 'approve') {
      void send(input);
    } else {
      void send({
        ...input,
        payment: get('payment'),
        ...(operation === 'repay' ? { amount: get('amount') } : {}),
      });
    }
  }

  async function review(
    command: string,
    decision: 'approve' | 'reject',
    hash: string,
  ) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.lenderLoanReview(org, command, {
        decision,
        hash,
      });
      setBalance(null);
      setNotice(receiptLabel[result.status] ?? result.status);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      reload((value) => value + 1);
    }
  }

  const accounts =
    view?.commands.filter(
      (row) => row.operation === 'apply' && row.status === 'posted',
    ) ?? [];
  const account = accounts.find((row) => row.id === application);
  const stage = account?.last_stage;
  let next: Operation | null = null;
  if (account && !account.blocked && balance && !retry.current) {
    if (!stage && view?.can_approve) next = 'approve';
    if (stage === 'approve' && view?.can_disburse) next = 'disburse';
    if (stage === 'disburse' && balance.active && view?.can_repay)
      next = 'repay';
  }

  const canWriteoff =
    stage === 'disburse' &&
    !account?.blocked &&
    balance?.active &&
    view?.can_writeoff &&
    !retry.current;

  return (
    <section aria-label="Branch loans">
      <h2>Branch loans</h2>
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={() => {
          setError('');
          reload((value) => value + 1);
        }}
      >
        Refresh loans
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!view && !error && <p role="status">Loading loans…</p>}
      {retry.current && (
        <button
          type="button"
          className="button primary"
          disabled={busy}
          onClick={() => {
            if (retry.current) void send(retry.current);
          }}
        >
          Check original request
        </button>
      )}
      {view?.can_apply && !retry.current && (
        <form
          onSubmit={(event) => submit(event, 'apply')}
          className="admin-card"
        >
          <h3>New loan application</h3>
          <fieldset
            disabled={busy || !view.borrowers.length || !view.products.length}
          >
            <label>
              Active borrower
              <select name="borrower" required defaultValue="">
                <option value="">Select a borrower</option>
                {view.borrowers.map((row) => (
                  <option key={row.id} value={row.id}>
                    Borrower {row.borrower_id}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Loan product
              <select name="product" required defaultValue="">
                <option value="">Select a product</option>
                {view.products.map((row) => (
                  <option key={row.id} value={row.id}>
                    {row.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Principal ({view.currency})
              <input name="amount" inputMode="decimal" required />
            </label>
            <label>
              Application date
              <input name="date" type="date" required />
            </label>
            <label>
              Expected disbursement date
              <input name="disbursement" type="date" required />
            </label>
            <button type="submit" className="button primary">
              Submit loan application
            </button>
          </fieldset>
          {!view.borrowers.length && (
            <p>Activate a borrower before applying.</p>
          )}
          {!view.products.length && (
            <p>No loan products available in {view.currency}.</p>
          )}
        </form>
      )}
      {accounts.length > 0 && (
        <section className="admin-card" aria-label="Loan balance and actions">
          <label htmlFor="lender-loan-account">Loan account</label>
          <select
            id="lender-loan-account"
            value={application}
            onChange={(event) => {
              setBalance(null);
              setApplication(event.target.value);
            }}
          >
            <option value="">Select a loan</option>
            {accounts.map((row) => (
              <option key={row.id} value={row.id}>
                Loan {row.resource_id}
              </option>
            ))}
          </select>
          {balance && (
            <p>
              Outstanding {balance.currency} {balance.outstanding} · Repaid{' '}
              {balance.currency} {balance.repaid}
            </p>
          )}
          {!!balance?.schedule?.length && (
            <details>
              <summary>Repayment schedule</summary>
              <table>
                <thead>
                  <tr>
                    <th>Instalment</th>
                    <th>Due date</th>
                    <th>Outstanding ({balance.currency})</th>
                  </tr>
                </thead>
                <tbody>
                  {balance.schedule.map((row) => (
                    <tr key={row.installment}>
                      <td>{row.installment}</td>
                      <td>{row.due_on}</td>
                      <td>{row.outstanding}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </details>
          )}
          {account?.blocked && (
            <p>
              Another action for this loan is awaiting confirmation or review.
            </p>
          )}
          {stage === 'approve' &&
            view?.payments.every(
              (item) => item.cash && !view.can_disburse_cash,
            ) && <p>No payment method is enabled for disbursements.</p>}
          {stage === 'disburse' && view?.payments.length === 0 && (
            <p>
              A configured payment method is required to record a repayment.
            </p>
          )}
          {next && (
            <form
              key={`${application}/${next}`}
              onSubmit={(event) => {
                if (next) submit(event, next);
              }}
            >
              <fieldset disabled={busy}>
                <legend>{actionLabel[next]}</legend>
                <label>
                  {actionLabel[next]} date
                  <input name="date" type="date" required />
                </label>
                {next === 'repay' && (
                  <label>
                    Payment amount ({view?.currency})
                    <input name="amount" inputMode="decimal" required />
                  </label>
                )}
                {next !== 'approve' && (
                  <label>
                    Payment method
                    <select name="payment" required defaultValue="">
                      <option value="">Select a payment method</option>
                      {view?.payments
                        .filter(
                          (row) =>
                            next === 'repay' ||
                            !row.cash ||
                            view.can_disburse_cash,
                        )
                        .map((row) => (
                          <option key={row.id} value={row.id}>
                            {row.name}
                            {row.cash ? ' · Cash drawer' : ''}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
                <button type="submit" className="button primary">
                  Request {actionLabel[next].toLowerCase()}
                </button>
              </fieldset>
            </form>
          )}
          {!!view?.reschedule_reasons?.length &&
            balance?.active &&
            !account?.blocked &&
            balance.schedule?.some((item) =>
              /[1-9]/.test(item.outstanding.split(/[eE]/)[0] ?? ''),
            ) && (
              <form
                key={`${application}/reschedule`}
                onSubmit={(event) => submit(event, 'reschedule')}
              >
                <fieldset disabled={busy}>
                  <legend>Move an unpaid instalment</legend>
                  <label>
                    Current due date
                    <select name="installment_date" required defaultValue="">
                      <option value="">Select an unpaid instalment</option>
                      {balance.schedule
                        .filter((item) =>
                          /[1-9]/.test(item.outstanding.split(/[eE]/)[0] ?? ''),
                        )
                        .map((item) => (
                          <option key={item.installment} value={item.due_on}>
                            {item.due_on} · {balance.currency}{' '}
                            {item.outstanding} outstanding
                          </option>
                        ))}
                    </select>
                  </label>
                  <label>
                    New due date
                    <input name="new_due_date" type="date" required />
                  </label>
                  <label>
                    Request date
                    <input name="date" type="date" required />
                  </label>
                  <label>
                    Rescheduling reason
                    <select name="reason_code" required defaultValue="">
                      <option value="">Select a reason</option>
                      {view.reschedule_reasons.map((reason) => (
                        <option key={reason.id} value={reason.id}>
                          {reason.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Reason details
                    <input name="reason" maxLength={200} required />
                  </label>
                  <button type="submit" className="button secondary">
                    Request loan reschedule
                  </button>
                </fieldset>
              </form>
            )}
          {view?.can_correct && balance?.active && !account?.blocked && (
            <form
              key={`${application}/correction`}
              onSubmit={(event) => submit(event, 'correct')}
            >
              <fieldset disabled={busy}>
                <legend>Correct a noncash repayment</legend>
                <label>
                  Original repayment receipt
                  <input
                    name="transaction"
                    inputMode="numeric"
                    pattern="[1-9][0-9]{0,18}"
                    required
                  />
                </label>
                <label>
                  Original repayment date
                  <input name="date" type="date" required />
                </label>
                <label>
                  Original payment method
                  <select name="payment" required defaultValue="">
                    <option value="">Select payment method</option>
                    {view.payments
                      .filter(({ cash }) => !cash)
                      .map((payment) => (
                        <option key={payment.id} value={payment.id}>
                          {payment.name}
                        </option>
                      ))}
                  </select>
                </label>
                <label>
                  Corrected amount ({balance.currency})
                  <input name="amount" inputMode="decimal" required />
                </label>
                <label>
                  Reason for correction
                  <input name="reason" maxLength={200} required />
                </label>
                <button type="submit" className="button secondary">
                  Request repayment correction
                </button>
              </fieldset>
            </form>
          )}
          {canWriteoff && balance && (
            <form
              key={application}
              onSubmit={(event) => submit(event, 'writeoff')}
            >
              <fieldset disabled={busy}>
                <legend>Loan write-off</legend>
                <p>
                  Amount proposed for write-off {balance.currency}{' '}
                  {balance.outstanding}
                </p>
                <label>
                  Write-off date
                  <input name="date" type="date" required />
                </label>
                <label>
                  Reason for write-off
                  <input name="reason" maxLength={200} required />
                </label>
                <button type="submit" className="button secondary">
                  Request write-off
                </button>
              </fieldset>
            </form>
          )}
        </section>
      )}
      {view?.commands.length ? (
        <section aria-label="Loan requests">
          <h3>Loan requests</h3>
          {view.commands.map((row) => {
            const detail = row.review;
            const loan = accounts.find(
              (item) => item.id === row.application,
            )?.resource_id;
            return (
              <article key={row.id} className="admin-card">
                <p>
                  <strong>{actionLabel[row.operation]}</strong>
                  {loan && ` · Loan ${loan}`} ·{' '}
                  {receiptLabel[row.status] ?? row.status}
                </p>
                {row.cashier && <p>Original cash drawer {row.cashier}</p>}
                {row.cash_transaction && (
                  <p>Verified cash transaction {row.cash_transaction}</p>
                )}
                {row.operation === 'repay' && row.resource_id && (
                  <p>Repayment receipt {row.resource_id}</p>
                )}
                {row.operation === 'reschedule' && row.resource_id && (
                  <p>Approved reschedule {row.resource_id}</p>
                )}
                {row.operation === 'correct' && row.resource_id && (
                  <p>Corrected repayment receipt {row.resource_id}</p>
                )}
                {row.operation === 'writeoff' && row.resource_id && (
                  <p>Write-off receipt {row.resource_id}</p>
                )}
                {detail && (
                  <>
                    <p>
                      {detail.date}
                      {detail.amount && ` · ${view.currency} ${detail.amount}`}
                      {detail.borrower && ` · Borrower ${detail.borrower}`}
                    </p>
                    {detail.previous_due && detail.new_due && (
                      <p>
                        Move instalment from {detail.previous_due} to{' '}
                        {detail.new_due}
                      </p>
                    )}
                    {detail.reason_code && (
                      <p>Reason code {detail.reason_code}</p>
                    )}
                    {detail.transaction && (
                      <p>Original repayment receipt {detail.transaction}</p>
                    )}
                    {detail.reason && <p>Reason {detail.reason}</p>}
                    {detail.product && (
                      <p>
                        Product{' '}
                        {view.products.find(
                          (item) => item.id === detail.product,
                        )?.name ?? detail.product}
                      </p>
                    )}
                    {detail.repayments && (
                      <p>
                        {detail.repayments} instalments every{' '}
                        {detail.repayment_every}{' '}
                        {frequency[detail.repayment_period ?? ''] ?? 'periods'}{' '}
                        · {detail.interest_rate}% interest per product rate
                        period (
                        {detail.interest_type === '1'
                          ? 'flat'
                          : 'declining balance'}
                        ) · Expected disbursement {detail.expected_disbursement}
                      </p>
                    )}
                    {detail.payment && (
                      <p>
                        Payment method{' '}
                        {view.payments.find(
                          (item) => item.id === detail.payment,
                        )?.name ?? detail.payment}
                      </p>
                    )}
                    <button
                      type="button"
                      className="button primary"
                      disabled={busy}
                      onClick={() =>
                        void review(row.id, 'approve', detail.hash)
                      }
                    >
                      Approve {actionLabel[row.operation].toLowerCase()} request
                    </button>
                    <button
                      type="button"
                      className="button secondary"
                      disabled={busy}
                      onClick={() => void review(row.id, 'reject', detail.hash)}
                    >
                      Decline request
                    </button>
                  </>
                )}
              </article>
            );
          })}
        </section>
      ) : null}
    </section>
  );
}
