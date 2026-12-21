import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type LenderBorrowers as BorrowerView,
  type LenderBorrowerProfile,
  type LenderEnrollment,
} from '@yapesa/api-client';

const activationLabels: Record<string, string> = {
  submitting: 'Awaiting activation confirmation',
  pending: 'Activation awaiting independent review',
  failed: 'Activation rejected by the financial system',
  reviewing: 'Awaiting confirmation of activation review',
  approved: 'Borrower is active',
  declined: 'Activation declined',
  uncertain: 'Activation needs reconciliation',
};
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
      return 'The financial system must require independent approval for this borrower action.';
    if (error.code === 'LENDER_BORROWER_STATE_CHANGED')
      return 'The borrower status has changed. Refresh the list before continuing.';
    if (error.code === 'DUPLICATE_REFERENCE')
      return 'An activation request already exists or the original request changed. Refresh the list.';
    if (error.code === 'LENDER_BORROWER_REVIEW_CHANGED')
      return 'This enrollment changed. Refresh the list before reviewing it.';
    if (error.code === 'RATE_LIMITED' || error.status === 429)
      return 'Too many requests. Try again shortly.';
  }
  return 'Unable to confirm the outcome. Refresh the enrollment list before trying again.';
}

export default function LenderBorrowers({ org }: { org: string }) {
  const [data, setData] = useState<BorrowerView | null>(null);
  const [profile, setProfile] = useState<{
    enrollment: string;
    data: LenderBorrowerProfile;
  } | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const uncertain = useRef<LenderEnrollment | null>(null);
  const activationRequests = useRef(
    new Map<string, { request_id: string; activation_date: string }>(),
  );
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
    const mobile = String(fields.get('mobile_number') ?? '').trim();
    const input = uncertain.current ?? {
      request_id: newTransactionId(),
      first_name: String(fields.get('first_name') ?? ''),
      last_name: String(fields.get('last_name') ?? ''),
      enrollment_date: String(fields.get('enrollment_date') ?? ''),
      ...(mobile ? { mobile_number: mobile } : {}),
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

  async function viewProfile(enrollment: string) {
    setBusy(true);
    setError('');
    setProfile(null);
    try {
      setProfile({
        enrollment,
        data: await api.lenderBorrowerProfile(org, enrollment),
      });
    } catch (cause) {
      setError(
        cause instanceof ClientError &&
          cause.code === 'LENDER_BORROWER_STATE_CHANGED'
          ? message(cause)
          : 'Unable to open this borrower profile. Refresh the list and try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  async function activate(
    event: FormEvent<HTMLFormElement>,
    enrollment: string,
  ) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const input = activationRequests.current.get(enrollment) ?? {
      request_id: newTransactionId(),
      activation_date: String(fields.get('activation_date') ?? ''),
    };
    activationRequests.current.set(enrollment, input);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await api.lenderActivateBorrower(org, enrollment, input);
      activationRequests.current.delete(enrollment);
      setNotice(
        `${activationLabels[result.status] ?? 'Activation request recorded'}.`,
      );
    } catch (cause) {
      if (
        cause instanceof ClientError &&
        [400, 403, 409, 422].includes(cause.status)
      )
        activationRequests.current.delete(enrollment);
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
    activation: boolean,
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
        `${(activation ? activationLabels : labels)[result.status] ?? 'Review recorded'}${result.borrower_id ? ` · Borrower ${result.borrower_id}` : ''}.`,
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
          setProfile(null);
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
              Mobile number (optional)
              <input
                type="tel"
                name="mobile_number"
                pattern={String.raw`\+[1-9]\d{6,14}`}
                maxLength={16}
                placeholder="+256700123456"
              />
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
      {data?.enrollments.map((row) => {
        const details = row.review;
        const isActivation = row.activation_of != null;
        const activationStatus = row.activation_status;
        const activationInput = activationRequests.current.get(row.id);
        const status = isActivation
          ? activationLabels[row.status]
          : activationStatus
            ? activationLabels[activationStatus]
            : labels[row.status];
        return (
          <article key={row.id} className="admin-card">
            <p>
              <strong>{status ?? row.status}</strong>
              {row.borrower_id && ` · Borrower ${row.borrower_id}`}
            </p>
            <p>Request {row.id}</p>
            {row.can_view_profile && (
              <button
                type="button"
                className="button secondary"
                aria-expanded={profile?.enrollment === row.id}
                disabled={busy}
                onClick={() => {
                  if (profile?.enrollment === row.id) setProfile(null);
                  else void viewProfile(row.id);
                }}
              >
                {profile?.enrollment === row.id
                  ? 'Close borrower profile'
                  : 'View borrower profile'}
              </button>
            )}
            {row.can_view_profile && profile?.enrollment === row.id && (
              <dl>
                <dt>Borrower name</dt>
                <dd>
                  {profile.data.first_name} {profile.data.last_name}
                </dd>
                <dt>Mobile number</dt>
                <dd>{profile.data.mobile_number ?? 'Not recorded'}</dd>
              </dl>
            )}
            {row.can_activate && (
              <form onSubmit={(event) => void activate(event, row.id)}>
                <label>
                  Activation date
                  <input
                    type="date"
                    name="activation_date"
                    required
                    disabled={busy || !!activationInput}
                    defaultValue={activationInput?.activation_date}
                  />
                </label>
                <button
                  type="submit"
                  className="button primary"
                  disabled={busy}
                >
                  {activationInput
                    ? 'Check this activation request'
                    : 'Request activation'}
                </button>
              </form>
            )}
            {details && (
              <>
                <p>
                  {'activation_date' in details
                    ? `Activation date ${details.activation_date}`
                    : `${details.first_name} ${details.last_name} · ${details.enrollment_date}`}
                </p>
                {'mobile_number' in details && details.mobile_number && (
                  <p>Mobile number {details.mobile_number}</p>
                )}
                <button
                  type="button"
                  className="button primary"
                  disabled={busy}
                  onClick={() =>
                    void review(
                      row.id,
                      'approve',
                      details.review_hash,
                      isActivation,
                    )
                  }
                >
                  {isActivation ? 'Approve activation' : 'Approve enrollment'}
                </button>
                <button
                  type="button"
                  className="button secondary"
                  disabled={busy}
                  onClick={() =>
                    void review(
                      row.id,
                      'reject',
                      details.review_hash,
                      isActivation,
                    )
                  }
                >
                  {isActivation ? 'Decline activation' : 'Decline enrollment'}
                </button>
              </>
            )}
          </article>
        );
      })}
    </section>
  );
}
