import { useEffect, useState, type FormEvent } from 'react';
import { api, ClientError, type SaccoJson } from '@yapesa/api-client';
import { saccoTellerText as s } from '@yapesa/i18n';

const statuses = {
  unavailable: s.heldCountUnavailable,
  awaiting_count: s.heldCountAwaiting,
  awaiting_recount: s.heldRecountAwaiting,
  hold_ended: s.heldCountEnded,
  counts_agree: s.heldCountAgree,
  counts_differ: s.heldCountDiffer,
} as const;

function amount(value: SaccoJson | undefined, digits: SaccoJson | undefined) {
  if (
    typeof value !== 'string' ||
    !/^\d+$/.test(value) ||
    typeof digits !== 'number' ||
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 4
  )
    return '';
  if (digits === 0) return value;
  const padded = value.padStart(digits + 1, '0');
  return `${padded.slice(0, -digits)}.${padded.slice(-digits)}`;
}

export default function HeldCashCounts({
  org,
  teller,
  cashier,
}: {
  org: string;
  teller: string;
  cashier: string;
}) {
  const [review, setReview] = useState<Record<string, SaccoJson>>();
  const [cash, setCash] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [expired, setExpired] = useState(false);
  const status = review?.['status'];
  const expires = review?.['expires_at'];
  const currency =
    typeof review?.['currency'] === 'string' ? review['currency'] : '';
  const action =
    !expired && review?.['can_count'] === true
      ? 'count'
      : !expired && review?.['can_recount'] === true
        ? 'recount'
        : null;
  useEffect(() => {
    setExpired(false);
    if (typeof expires !== 'string') return;
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, new Date(expires).getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expires]);
  async function run(request: () => Promise<SaccoJson>) {
    setBusy(true);
    setError('');
    try {
      const result = await request();
      if (!result || Array.isArray(result) || typeof result !== 'object')
        throw Error('Invalid cash counts');
      setReview(result);
      setCash('');
    } catch (e) {
      setError(
        e instanceof ClientError && e.code === 'SACCO_CASH_COUNT_CHANGED'
          ? s.heldCountChanged
          : s.heldCountError,
      );
    } finally {
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    const id = review?.['hold_id'];
    if (typeof id !== 'string' || !action) return;
    void run(() =>
      api.saccoHeldCashCount(org, teller, cashier, {
        id,
        action,
        amount: cash,
      }),
    );
  }
  return (
    <section aria-label={s.heldCountTitle}>
      <h3>{s.heldCountTitle}</h3>
      <button
        className="button"
        disabled={busy}
        onClick={() =>
          void run(() => api.saccoHeldCashCount(org, teller, cashier))
        }
      >
        {busy ? s.working : s.heldCountLoad}
      </button>
      {error && <p role="alert">{error}</p>}
      {typeof status === 'string' && (
        <>
          <p role="status">
            {expired && ['awaiting_count', 'awaiting_recount'].includes(status)
              ? s.heldCountEnded
              : statuses[status as keyof typeof statuses]}
          </p>
          {status !== 'unavailable' && <p>{s.heldCountOpen}</p>}
        </>
      )}
      {action && (
        <form onSubmit={submit}>
          <label>
            {s.heldCountAmount}
            <input
              required
              inputMode="decimal"
              pattern={'[0-9]+(\\.[0-9]{1,6})?'}
              maxLength={26}
              value={cash}
              onChange={(event) => setCash(event.target.value)}
              disabled={busy}
            />
          </label>
          <button className="button" disabled={busy}>
            {action === 'count' ? s.heldCountSubmit : s.heldRecountSubmit}
          </button>
        </form>
      )}
      {review && typeof review['recount_minor'] === 'string' && (
        <dl className="sacco-facts">
          <div>
            <dt>{s.heldCountTeller}</dt>
            <dd>
              {amount(review['count_minor'], review['digits'])} {currency}
            </dd>
          </div>
          <div>
            <dt>{s.heldCountManager}</dt>
            <dd>
              {amount(review['recount_minor'], review['digits'])} {currency}
            </dd>
          </div>
        </dl>
      )}
    </section>
  );
}
