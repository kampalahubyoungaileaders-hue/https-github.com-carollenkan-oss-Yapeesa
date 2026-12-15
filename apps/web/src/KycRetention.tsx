import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type KycScope,
  type KycRetentionView,
  type KycRetentionReview,
  type KycRetentionCommand,
  type KycBundle,
} from '@yapesa/api-client';
import { kycRetentionText as s } from '@yapesa/i18n';
function Bundle({ data }: { data: KycBundle }) {
  return (
    <div>
      <p>
        {s.documents}: {data.documents.length} · {s.profiles}:{' '}
        {data.profiles.length}
      </p>
      <p>
        {s.activity}: {data.last_activity}
      </p>
      {[...data.documents, ...data.profiles].map((row) => (
        <p key={row.id} className="kyc-evidence">
          <code>{row.id}</code>
          <code>{row.hash}</code>
        </p>
      ))}
    </div>
  );
}
function RetentionForm({ scope }: { scope: KycScope }) {
  const [view, setView] = useState<KycRetentionView | null>(null),
    [review, setReview] = useState<KycRetentionReview | null>(null),
    [reason, setReason] = useState(''),
    [note, setNote] = useState(''),
    [confirmed, setConfirmed] = useState(false),
    [reviewConfirmed, setReviewConfirmed] = useState(false),
    [pending, setPending] = useState<KycRetentionCommand | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function act(task: (n: number) => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task(n);
    } catch {
      if (n === serial.current) setError(s.error);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function load(n: number) {
    setReview(null);
    setConfirmed(false);
    setReviewConfirmed(false);
    setNote('');
    const data = await api.kycRetention(scope);
    if (n === serial.current) setView(data);
  }
  async function send(body: KycRetentionCommand, n: number) {
    try {
      await api.kycRetentionCommand(scope, body);
      if (n !== serial.current) return;
      setPending(null);
      setReview(null);
      setConfirmed(false);
      setReviewConfirmed(false);
      setReason('');
      setNote('');
      setMessage(s.saved);
      await load(n);
    } catch (e) {
      if (
        n === serial.current &&
        e instanceof ClientError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 429
      )
        setPending(null);
      throw e;
    }
  }
  function submit(body: KycRetentionCommand) {
    setPending(body);
    setConfirmed(false);
    setReviewConfirmed(false);
    void act((n) => send(body, n));
  }
  const disabled = busy || !!pending;
  return (
    <section className="panel kyc-workspace" aria-label={s.title}>
      <p>{s.help}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button
        className="button"
        disabled={disabled}
        onClick={() => void act(load)}
      >
        {s.refresh}
      </button>
      {pending && (
        <div role="status">
          <p>{s.pending}</p>
          <button
            className="button"
            disabled={busy}
            onClick={() => void act((n) => send(pending, n))}
          >
            {s.retry}
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              setPending(null);
              setView(null);
              setReview(null);
            }}
          >
            {s.clear}
          </button>
        </div>
      )}
      {view && (
        <>
          <h3>{s.currentPolicy}</h3>
          {view.policy ? (
            <p>
              {view.policy.policy_reference} · {s.days}:{' '}
              {view.policy.minimum_days}
            </p>
          ) : (
            <p>{s.noPolicy}</p>
          )}
          <p>
            {s.closed}: {view.closed_on || s.activeClient}
          </p>
          <p>
            {s.eligible}: {view.eligible_on || '—'}
          </p>
          <Bundle data={view.bundle} />
          {view.held && <p role="status">{s.held}</p>}
          {view.native_pending && <p role="status">{s.unsettled}</p>}
          <label>
            {s.reason}
            <textarea
              aria-label={s.reason}
              disabled={disabled}
              value={reason}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
            />
          </label>
          <p>{s.reasonHelp}</p>
          <button
            className="button"
            disabled={disabled || !reason.trim()}
            onClick={() =>
              submit({ action: 'hold', request_id: newTransactionId(), reason })
            }
          >
            {s.hold}
          </button>
          <h3>{s.holds}</h3>
          {!view.holds.length && <p>{s.noHolds}</p>}
          {view.holds.map((h) => (
            <article key={h.id}>
              <p>
                {h.reason} · {h.recorded_at} ·{' '}
                {h.released ? s.released : s.activeHold}
              </p>
              {h.release_reason && <p>{h.release_reason}</p>}
              {h.can_release && (
                <button
                  className="button"
                  disabled={disabled || !reason.trim()}
                  onClick={() =>
                    submit({ action: 'release_hold', request_id: h.id, reason })
                  }
                >
                  {s.release}
                </button>
              )}
            </article>
          ))}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={disabled || !view.can_propose}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            {s.proposalConfirm}
          </label>
          <button
            className="button"
            disabled={
              disabled || !reason.trim() || !view.can_propose || !confirmed
            }
            onClick={() =>
              submit({
                action: 'propose',
                request_id: newTransactionId(),
                reason,
                view_hash: view.view_hash,
                confirmed: true,
              })
            }
          >
            {s.propose}
          </button>
          <h3>{s.proposals}</h3>
          {view.proposals.map((p) => (
            <article className="kyc-evidence" key={p.id}>
              <p>
                {p.reason} · {p.recorded_at} · {s.statuses[p.status]}
              </p>
              {p.note && <p>{p.note}</p>}
              {p.status === 'approved' && (
                <p>
                  {s.removed}: {p.documents_removed} / {p.profiles_removed}
                </p>
              )}
              {p.can_review && (
                <button
                  className="button"
                  disabled={disabled}
                  onClick={() => {
                    setReview(null);
                    setReviewConfirmed(false);
                    setNote('');
                    void act(async (n) => {
                      const r = await api.kycRetentionReview(scope, p.id);
                      if (n === serial.current) setReview(r);
                    });
                  }}
                >
                  {s.review}
                </button>
              )}
            </article>
          ))}
        </>
      )}
      {review && (
        <section aria-label={s.review}>
          <h3>{s.metadata}</h3>
          <p>
            {review.policy.policy_reference} · {s.days}:{' '}
            {review.policy.minimum_days}
          </p>
          <p>
            {s.closed}: {review.closed_on} · {s.eligible}: {review.eligible_on}
          </p>
          <p>{review.reason}</p>
          <Bundle data={review.bundle} />
          <p className="kyc-evidence">
            {s.verified}: <code>{review.review_hash}</code>
          </p>
          {!review.can_approve && <p role="alert">{s.changed}</p>}
          <label>
            {s.reason}
            <textarea
              aria-label={s.reviewNote}
              maxLength={500}
              disabled={disabled}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              disabled={disabled || !review.can_approve}
              checked={reviewConfirmed}
              onChange={(e) => setReviewConfirmed(e.target.checked)}
            />
            {s.reviewConfirm}
          </label>
          {[true, false].map((approved) => (
            <button
              key={String(approved)}
              className="button"
              disabled={
                disabled ||
                !note.trim() ||
                (approved && (!reviewConfirmed || !review.can_approve))
              }
              onClick={() => {
                const body: KycRetentionCommand = {
                  action: 'decide',
                  request_id: review.id,
                  reason: note,
                  review_hash: review.review_hash,
                  approved,
                  confirmed: reviewConfirmed,
                };
                setReview(null);
                submit(body);
              }}
            >
              {approved ? s.approve : s.reject}
            </button>
          ))}
        </section>
      )}
    </section>
  );
}
export default function KycRetention({ scope }: { scope: KycScope }) {
  const [open, setOpen] = useState(false);
  return (
    <section>
      <button
        className="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? s.close : s.open}
      </button>
      {open && <RetentionForm scope={scope} />}
    </section>
  );
}
