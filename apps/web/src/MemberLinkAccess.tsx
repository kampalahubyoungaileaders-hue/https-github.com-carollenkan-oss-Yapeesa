import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type MemberBinding,
  type MemberCandidate,
  type MemberPreview,
  type MemberProposal,
  type MemberReview,
} from '@yapesa/api-client';
import { memberText as s } from '@yapesa/i18n';
import { memberText as valueText } from './MemberAccounts';
function Profile({ data }: { data: MemberPreview['profile'] }) {
  return (
    <dl className="sacco-facts">
      {Object.entries(data)
        .filter(([k, v]) => s.labels[k] && valueText(v))
        .map(([k, v]) => (
          <div key={k}>
            <dt>{s.labels[k]}</dt>
            <dd>{valueText(v)}</dd>
          </div>
        ))}
    </dl>
  );
}
function LinkForm({ org }: { org: string }) {
  const [rows, setRows] = useState<MemberBinding[]>([]),
    [phone, setPhone] = useState(''),
    [client, setClient] = useState(''),
    [candidate, setCandidate] = useState<MemberCandidate | null>(null),
    [preview, setPreview] = useState<MemberPreview | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [reason, setReason] = useState(''),
    [pending, setPending] = useState<MemberProposal | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [review, setReview] = useState<MemberReview | null>(null),
    [reviewConfirmed, setReviewConfirmed] = useState(false),
    [reviewReason, setReviewReason] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function perform(task: (n: number) => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    try {
      await task(n);
    } catch {
      if (n === serial.current) setError(s.accessError);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function load(n: number) {
    const data = await api.memberBindings(org);
    if (n === serial.current) setRows(data);
  }
  async function propose(body: MemberProposal, n: number) {
    try {
      await api.memberPropose(org, body);
      if (n !== serial.current) return;
      setPending(null);
      setMessage(s.saved);
      await load(n);
    } catch (e) {
      if (
        n === serial.current &&
        e instanceof ClientError &&
        e.status >= 400 &&
        e.status < 500
      )
        setPending(null);
      throw e;
    }
  }
  async function decision(
    action: 'approve' | 'reject' | 'activate' | 'revoke',
    row: MemberBinding,
    n: number,
  ) {
    const identityConfirmed = reviewConfirmed;
    setReview(null);
    setReviewConfirmed(false);
    await api.memberAccessDecision(org, row.id, {
      action,
      review_hash: row.review_hash,
      reason: reviewReason,
      identity_confirmed: identityConfirmed,
    });
    if (n !== serial.current) return;
    setReview(null);
    setReviewConfirmed(false);
    setReviewReason('');
    await load(n);
  }
  const disabled = busy || !!pending;
  return (
    <>
      <h2>{s.access}</h2>
      <p>{s.accessHelp}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <label>
        {s.phone}
        <input
          aria-label={s.phone}
          type="tel"
          value={phone}
          maxLength={16}
          disabled={disabled}
          onChange={(e) => {
            setPhone(e.target.value);
            setCandidate(null);
            setConfirmed(false);
          }}
        />
      </label>
      <button
        className="button"
        disabled={disabled || !/^\+[1-9]\d{6,14}$/.test(phone)}
        onClick={() => {
          setCandidate(null);
          setConfirmed(false);
          void perform(async (n) => {
            const c = await api.memberCandidate(org, phone);
            if (n === serial.current) {
              setCandidate(c);
              if (!c) setError(s.missing);
            }
          });
        }}
      >
        {s.find}
      </button>
      {candidate && (
        <p>
          {candidate.name} · {candidate.phone}
        </p>
      )}
      <label>
        {s.client}
        <input
          aria-label={s.client}
          inputMode="numeric"
          maxLength={19}
          value={client}
          disabled={disabled}
          onChange={(e) => {
            setClient(e.target.value);
            setPreview(null);
            setConfirmed(false);
          }}
        />
      </label>
      <button
        className="button"
        disabled={disabled || !/^[1-9]\d{0,18}$/.test(client)}
        onClick={() => {
          setPreview(null);
          setConfirmed(false);
          void perform(async (n) => {
            const p = await api.memberPreview(org, client);
            if (n === serial.current) setPreview(p);
          });
        }}
      >
        {s.preview}
      </button>
      {preview && <Profile data={preview.profile} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (!candidate || !preview || !confirmed) return;
          const body: MemberProposal = {
            request_id: newTransactionId(),
            person: candidate.id,
            client,
            reason,
            identity_confirmed: true,
            evidence_hash: preview.evidence,
          };
          setPending(body);
          setMessage('');
          void perform((n) => propose(body, n));
        }}
      >
        <label>
          <input
            type="checkbox"
            disabled={disabled || !candidate || !preview}
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          {s.confirmed}
        </label>
        <label>
          {s.reason}
          <input
            aria-label={s.reason}
            required
            maxLength={500}
            value={reason}
            disabled={disabled}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button
          className="button primary"
          disabled={disabled || !confirmed || !candidate || !preview}
        >
          {s.propose}
        </button>
      </form>
      {pending && (
        <>
          <p>{pending.request_id}</p>
          <button
            className="button"
            disabled={busy}
            onClick={() => void perform((n) => propose(pending, n))}
          >
            {s.retry}
          </button>
        </>
      )}
      <button
        className="button"
        disabled={disabled}
        onClick={() => void perform(load)}
      >
        {s.history}
      </button>
      {rows.map((row) => (
        <section className="board-source" key={row.id}>
          <h3>
            {row.name} · {s.status[row.status]}
          </h3>
          <p>{row.id}</p>
          <p>{row.reason}</p>
          <button
            className="button"
            disabled={disabled}
            onClick={() => {
              setReview(null);
              setReviewConfirmed(false);
              setReviewReason('');
              void perform(async (n) => {
                const r = await api.memberReview(org, row.id);
                if (n === serial.current) setReview(r);
              });
            }}
          >
            {s.review}
          </button>
          {review?.id === row.id && (
            <>
              <p>
                {review.person_name} · {review.person_phone}
              </p>
              <Profile data={review.profile} />
              {review.current_evidence !== row.evidence_hash && (
                <p role="alert">{s.changed}</p>
              )}
              <label>
                {s.reviewReason}
                <input
                  aria-label={s.reviewReason}
                  maxLength={500}
                  value={reviewReason}
                  disabled={disabled}
                  onChange={(e) => setReviewReason(e.target.value)}
                />
              </label>
              {row.can_review && (
                <>
                  <label>
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={reviewConfirmed}
                      onChange={(e) => setReviewConfirmed(e.target.checked)}
                    />
                    {s.confirmed}
                  </label>
                  <button
                    className="button"
                    disabled={
                      disabled ||
                      !reviewReason.trim() ||
                      !reviewConfirmed ||
                      review.current_evidence !== row.evidence_hash
                    }
                    onClick={() =>
                      void perform((n) => decision('approve', row, n))
                    }
                  >
                    {s.approve}
                  </button>
                  <button
                    className="button"
                    disabled={disabled || !reviewReason.trim()}
                    onClick={() =>
                      void perform((n) => decision('reject', row, n))
                    }
                  >
                    {s.reject}
                  </button>
                </>
              )}
              {row.status === 'approved' && (
                <button
                  className="button"
                  disabled={disabled}
                  onClick={() =>
                    void perform((n) => decision('activate', row, n))
                  }
                >
                  {s.activate}
                </button>
              )}
              {(['active', 'approved', 'awaiting_review'].includes(
                row.status,
              ) ||
                (row.status === 'revoked' && !row.native_cleanup)) && (
                <button
                  className="button"
                  disabled={disabled || !reviewReason.trim()}
                  onClick={() =>
                    void perform((n) => decision('revoke', row, n))
                  }
                >
                  {row.status === 'revoked' ? s.cleanup : s.revoke}
                </button>
              )}
            </>
          )}
        </section>
      ))}
    </>
  );
}
export default function MemberLinkAccess({ org }: { org: string }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel member-access-panel" aria-label={s.access}>
      <button
        className="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? s.closeAccess : s.access}
      </button>
      {open && <LinkForm key={org} org={org} />}
    </section>
  );
}
