import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type SaccoJson,
} from '@yapesa/api-client';
import { saccoTellerText as s } from '@yapesa/i18n';

function record(value: SaccoJson | undefined): Record<string, SaccoJson> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : {};
}
function text(value: SaccoJson | undefined) {
  return typeof value === 'string' ? value : '';
}
export default function CashierDayReview({
  org,
  teller,
  cashier,
  currency,
}: {
  org: string;
  teller: string;
  cashier: string;
  currency: string;
}) {
  const [review, setReview] = useState<Record<string, SaccoJson>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closeConfirmed, setCloseConfirmed] = useState(false);
  const [consent, setConsent] = useState(false);
  const [holdMessage, setHoldMessage] = useState('');
  const [hold, setHold] = useState<Record<string, SaccoJson>>({});
  const [canControl, setCanControl] = useState(false);
  const startId = useRef<string | null>(null);
  const expires = text(hold['expires_at']);
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(
      () => {
        setHold({ status: 'open' });
        setReview(undefined);
        setConsent(false);
        setCloseConfirmed(false);
      },
      Math.max(0, new Date(expires).getTime() - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [expires]);
  async function refreshReview() {
    const fresh = record(
      await api.saccoCashDayReview(org, teller, cashier, currency),
    );
    setHold(record(fresh['hold']));
    setCanControl(fresh['can_control_hold'] === true);
    if (fresh['evidence_available'] === false) {
      setReview(undefined);
      setError(s.dayError);
      return;
    }
    setReview(fresh);
  }
  async function load() {
    setBusy(true);
    setError('');
    setReview(undefined);
    try {
      await refreshReview();
    } catch (e) {
      setError(
        e instanceof ClientError && e.code === 'SACCO_CASH_DAY_LIMIT'
          ? s.dayLimit
          : e instanceof ClientError &&
              e.code === 'SACCO_DAILY_ASSIGNMENT_REQUIRED'
            ? s.dayDailyAssignment
            : s.dayError,
      );
    } finally {
      setBusy(false);
    }
  }
  async function updateHold(action: 'start' | 'release') {
    const id =
      action === 'start'
        ? (startId.current ??= newTransactionId())
        : text(hold['id']);
    setBusy(true);
    setError('');
    setHoldMessage('');
    try {
      const outcome = record(
        await api.saccoCashReviewHold(org, teller, cashier, { action, id }),
      );
      startId.current = null;
      setConsent(false);
      const status = text(outcome['status']);
      setHold(
        status === 'held' || status === 'busy' ? outcome : { status: 'open' },
      );
      setHoldMessage(
        status === 'unsettled'
          ? s.holdUnsettled
          : status === 'future_day'
            ? s.holdFutureDay
            : status === 'busy'
              ? s.holdBusy
              : '',
      );
      setReview(undefined);
      await refreshReview().catch(() => setError(s.dayError));
    } catch {
      setError(s.holdError);
    } finally {
      setBusy(false);
    }
  }
  async function saveFigures() {
    const id = text(hold['id']);
    const evidence_hash = text(review?.['held_evidence_hash']);
    if (!id || !evidence_hash) return;
    setBusy(true);
    setError('');
    setHoldMessage('');
    try {
      await api.saccoHeldCashCount(org, teller, cashier, {
        id,
        action: 'save',
        currency,
        evidence_hash,
      });
      setHoldMessage(s.heldFiguresSaved);
    } catch {
      setError(s.heldCountError);
    } finally {
      setBusy(false);
    }
  }
  async function closeDay() {
    const id = text(hold['id']);
    const evidence_hash = text(review?.['held_evidence_hash']);
    if (!id || !evidence_hash || !closeConfirmed) return;
    setBusy(true);
    setError('');
    try {
      const receipt = record(
        await api.saccoCashReviewHold(org, teller, cashier, {
          action: 'close',
          id,
          currency,
          evidence_hash,
        }),
      );
      if (receipt['closed'] !== true) throw Error('Missing closing receipt');
      setHold({});
      setHoldMessage('');
      setReview({ closed: true, receipt });
    } catch {
      setError(s.closeFailed);
    } finally {
      setCloseConfirmed(false);
      setBusy(false);
    }
  }
  const receipt = record(review?.['receipt']);
  const closeStatus = text(review?.['close_status']) as
    keyof typeof s.closeReasons | 'complete';
  const confirmed = Array.isArray(review?.['movements'])
    ? review['movements'].map(record)
    : [];
  const unresolved = Array.isArray(review?.['unresolved'])
    ? review['unresolved'].map(record)
    : [];
  const journal = record(review?.['cash_journal']);
  const journalExceptions = Array.isArray(journal['exceptions'])
    ? journal['exceptions'].map(record)
    : [];
  return (
    <section aria-label={s.dayTitle}>
      <h3>{s.dayTitle}</h3>
      <button className="button" disabled={busy} onClick={() => void load()}>
        {busy ? s.working : s.dayLoad}
      </button>
      {error && <p role="alert">{error}</p>}
      {holdMessage && <p role="status">{holdMessage}</p>}
      {hold['status'] === 'busy' && !holdMessage && <p>{s.holdBusy}</p>}
      {hold['status'] === 'held' && (
        <div>
          <p>
            {s.holdUntil} {new Date(expires).toLocaleTimeString()}
          </p>
          {review?.['held_evidence_hash'] && <p>{s.holdSnapshot}</p>}
          {closeStatus === 'complete' && (
            <div>
              <label>
                <input
                  type="checkbox"
                  checked={closeConfirmed}
                  disabled={busy}
                  onChange={(event) => setCloseConfirmed(event.target.checked)}
                />
                {s.closeConfirm}
              </label>
              <button
                className="button"
                disabled={busy || !closeConfirmed}
                onClick={() => void closeDay()}
              >
                {s.closeDay}
              </button>
            </div>
          )}
          {canControl && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void updateHold('release')}
            >
              {s.holdRelease}
            </button>
          )}
          {canControl && review?.['held_evidence_hash'] && (
            <button
              className="button"
              disabled={busy}
              onClick={() => void saveFigures()}
            >
              {s.saveHeldFigures}
            </button>
          )}
        </div>
      )}
      {hold['status'] === 'open' && canControl && (
        <div>
          <label>
            <input
              type="checkbox"
              checked={consent}
              disabled={busy}
              onChange={(e) => setConsent(e.target.checked)}
            />
            {s.holdConfirm}
          </label>
          <button
            className="button"
            disabled={busy || !consent}
            onClick={() => void updateHold('start')}
          >
            {s.holdStart}
          </button>
        </div>
      )}
      {receipt['closed'] === true && (
        <section aria-label={s.closeReceipt}>
          <h4>{s.closeReceipt}</h4>
          <p>
            {text(receipt['day'])} · {text(receipt['amount'])}{' '}
            {text(receipt['currency'])}
          </p>
          <p>
            {s.closeReference} {text(receipt['id'])}
          </p>
          {typeof receipt['drawer_count'] === 'number' &&
            receipt['drawer_count'] > 1 && (
              <p>
                {s.closedDrawers} {receipt['drawer_count']}
              </p>
            )}
        </section>
      )}
      {review && review['closed'] !== true && (
        <>
          <p>
            {text(review['day'])} · {currency}
          </p>
          {closeStatus !== 'complete' && (
            <p>
              {s.closeReasons[closeStatus] ?? s.dayBlocked}
              {typeof review['close_cashier'] === 'string' && (
                <>
                  {' '}
                  {s.closeCashier} {review['close_cashier']}.
                </>
              )}
            </p>
          )}
          <dl className="sacco-facts">
            {(
              [
                [s.allocation, 'allocated'],
                [s.dayReceived, 'received'],
                [s.dayPaid, 'paid'],
                [s.settlement, 'returned'],
                [s.daySubtotal, 'confirmed_subtotal'],
              ] as const
            ).map(([label, field]) => (
              <div key={field}>
                <dt>{label}</dt>
                <dd>{text(review[field])}</dd>
              </div>
            ))}
          </dl>
          {canControl && (
            <section aria-label={s.journalTitle}>
              <h4>{s.journalTitle}</h4>
              {typeof journal['journal_count'] === 'number' ? (
                <>
                  {journal['mapping_ready'] !== true && (
                    <p>{s.journalMapping}</p>
                  )}
                  <dl className="sacco-facts">
                    <div>
                      <dt>{s.journalEntries}</dt>
                      <dd>{journal['journal_count']}</dd>
                    </div>
                    {typeof journal['unmatched_transfers'] === 'number' &&
                      journal['unmatched_transfers'] > 0 && (
                        <div>
                          <dt>{s.journalUnmatchedTransfers}</dt>
                          <dd>{journal['unmatched_transfers']}</dd>
                        </div>
                      )}
                  </dl>
                  {journalExceptions.length > 0 && (
                    <details>
                      <summary>
                        {s.journalExceptions} ({journalExceptions.length})
                      </summary>
                      <ul>
                        {journalExceptions.map((entry) => {
                          const reason = text(
                            entry['reason'],
                          ) as keyof typeof s.journalReasons;
                          return (
                            <li key={`${text(entry['reference'])}/${reason}`}>
                              {text(entry['reference'])} ·{' '}
                              {s.journalReasons[reason]}
                            </li>
                          );
                        })}
                      </ul>
                    </details>
                  )}
                </>
              ) : (
                <p>{s.journalUnavailable}</p>
              )}
            </section>
          )}
          {confirmed.length > 0 && (
            <details>
              <summary>{s.dayConfirmed}</summary>
              <ul>
                {confirmed.map((row) => (
                  <li key={text(row['reference'])}>
                    {text(row['reference'])}
                    {row['posting_office'] && (
                      <>
                        {' '}
                        · {s.dayPostingOffice} {text(row['posting_office'])}
                      </>
                    )}{' '}
                    · {row['direction'] === 'in' ? '+' : '−'}
                    {text(row['amount'])}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {unresolved.length > 0 && (
            <details open>
              <summary>
                {s.dayUnresolved} ({unresolved.length})
              </summary>
              <ul>
                {unresolved.map((row) => (
                  <li key={text(row['reference'])}>
                    {text(row['reference'])}
                    {row['posting_office'] && (
                      <>
                        {' '}
                        · {s.dayPostingOffice} {text(row['posting_office'])}
                      </>
                    )}{' '}
                    ·{' '}
                    {row['reason'] === 'original_drawer'
                      ? s.dayDrawerEvidence
                      : s.dayNativeEvidence}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
