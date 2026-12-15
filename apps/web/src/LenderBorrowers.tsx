import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type LenderBorrowers as BorrowerView,
  type LenderEnrollment,
} from '@yapesa/api-client';

const labels: Record<string, string> = {
  submitting: 'Awaiting confirmation',
  pending: 'Awaiting independent review',
  failed: 'Enrollment rejected by the financial system',
  reviewing: 'Awaiting confirmation of review',
  approved: 'Borrower profile created · Pending activation',
  declined: 'Enrollment declined',
  uncertain: 'Outcome needs reconciliation',
};
function message(error: unknown) {
  if (error instanceof ClientError) {
    if (error.code === 'FINERACT_APPROVAL_CONTROLS_REQUIRED')
      return 'The financial system must require independent approval for borrower enrollment.';
    if (error.code === 'LENDER_BORROWER_REVIEW_CHANGED')
      return 'This enrollment changed. Refresh the list before reviewing it.';
    if (error.code === 'RATE_LIMITED' || error.status === 429)
      return 'Too many requests. Try again shortly.';
  }
  return 'Unable to confirm the outcome. Refresh the enrollment list before trying again.';
}

export default function LenderBorrowers({ org }: { org: string }) {
  const [data, setData] = useState<BorrowerView | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const uncertain = useRef<LenderEnrollment | null>(null);
  useEffect(() => {
    let current = true;
    void api
      .lenderBorrowers(org)
      .then((result) => {
        if (current) setData(result);
      })
      .catch(() => {
        if (current)
          setError(
            'Borrower enrollments are unavailable. Refresh the list to try again.',
          );
      });
    return () => {
      current = false;
    };
  }, [org, revision]);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fields = new FormData(e.currentTarget);
    const input = uncertain.current ?? {
      request_id: newTransactionId(),
      first_name: String(fields.get('first_name') ?? ''),
      last_name: String(fields.get('last_name') ?? ''),
      enrollment_date: String(fields.get('enrollment_date') ?? ''),
    };
    uncertain.current = input;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.lenderEnroll(org, input);
      uncertain.current = null;
      form.current?.reset();
      setNotice(
        `${labels[result.status] ?? 'Enrollment recorded'}. Request ${result.id}.`,
      );
    } catch (cause) {
      if (
        cause instanceof ClientError &&
        [400, 403, 422].includes(cause.status)
      )
        uncertain.current = null;
      setError(message(cause));
    } finally {
      refresh((value) => value + 1);
      setBusy(false);
    }
  }

  async function review(
    id: string,
    action: 'approve' | 'reject',
    hash: string,
  ) {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.lenderReviewBorrower(org, id, {
        action,
        review_hash: hash,
      });
      setNotice(
        `${labels[result.status] ?? 'Review recorded'}${result.borrower_id ? ` · Borrower ${result.borrower_id}` : ''}.`,
      );
    } catch (cause) {
      setError(message(cause));
    } finally {
      refresh((value) => value + 1);
      setBusy(false);
    }
  }

  return (
    <section aria-label="Borrower enrollments">
      <h2>Borrower enrollments</h2>
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={() => {
          setError('');
          refresh((value) => value + 1);
        }}
      >
        Refresh enrollments
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && !error && <p role="status">Loading borrower enrollments…</p>}
      {data?.can_enroll && (
        <form ref={form} onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy || uncertain.current !== null}>
            <legend>Enroll a borrower</legend>
            <label>
              First name
              <input name="first_name" maxLength={50} required />
            </label>
            <label>
              Last name
              <input name="last_name" maxLength={50} required />
            </label>
            <label>
              Enrollment date
              <input type="date" name="enrollment_date" required />
            </label>
          </fieldset>
          <button className="button primary" disabled={busy}>
            {uncertain.current ? 'Check this submission' : 'Submit for review'}
          </button>
        </form>
      )}
      {data?.enrollments.length === 0 && <p>No recent enrollments.</p>}
      {data?.enrollments.map((row) => (
        <article key={row.id} className="admin-card">
          <p>
            <strong>{labels[row.status] ?? row.status}</strong>
            {row.borrower_id && ` · Borrower ${row.borrower_id}`}
          </p>
          <p>Request {row.id}</p>
          {row.review &&
            (() => {
              const details = row.review;
              return (
                <>
                  <p>
                    {details.first_name} {details.last_name} ·{' '}
                    {details.enrollment_date}
                  </p>
                  <button
                    type="button"
                    className="button primary"
                    disabled={busy}
                    onClick={() =>
                      void review(row.id, 'approve', details.review_hash)
                    }
                  >
                    Approve enrollment
                  </button>
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    onClick={() =>
                      void review(row.id, 'reject', details.review_hash)
                    }
                  >
                    Decline enrollment
                  </button>
                </>
              );
            })()}
        </article>
      ))}
    </section>
  );
}
