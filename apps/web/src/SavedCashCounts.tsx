import { useEffect, useRef, useState } from 'react';
import { api, ClientError, type SaccoCashCount } from '@yapesa/api-client';
import { saccoTellerText as s } from '@yapesa/i18n';
import { formatSnapshotAmount } from './import-reconciliation';
import { exportRows } from './workspace';
export function countAmount(value: string, digits: number) {
  try {
    if (!Number.isInteger(digits) || digits < 0 || digits > 6)
      throw new Error('precision');
    return formatSnapshotAmount(BigInt(value), digits);
  } catch {
    return s.countUnavailable;
  }
}
export function downloadSavedCount(
  row: SaccoCashCount,
  org: string,
  teller: string,
  cashier: string,
) {
  const rows = [
    ['field', 'value'],
    ['count_reference', row.id],
    ['organisation', org],
    ['teller', teller],
    ['cashier', cashier],
    ['assignment_day', row.day],
    ['currency', row.currency],
    ['decimal_places', String(row.digits)],
    ['expected', countAmount(row.expected_minor, row.digits)],
    ['counted', countAmount(row.counted_minor, row.digits)],
    ['variance', countAmount(row.variance_minor, row.digits)],
    ['status', row.status],
    ['recorded_at', row.recorded_at],
    ['original_counter', row.actor],
    ['original_note', row.note],
    ['review_hash', row.review_hash],
    ['reviewer', row.review_actor ?? ''],
    [
      'recounted',
      row.recounted_minor === null
        ? ''
        : countAmount(row.recounted_minor, row.digits),
    ],
    ['review_note', row.review_note ?? ''],
    ['reviewed_at', row.reviewed_at ?? ''],
    ['scope', 'Count evidence only. This record does not close or lock a day.'],
  ];
  const url = URL.createObjectURL(
      new Blob([exportRows(rows)], { type: 'text/csv;charset=utf-8' }),
    ),
    link = document.createElement('a');
  link.href = url;
  link.download = 'yapesa-saved-cash-count.csv';
  link.click();
  URL.revokeObjectURL(url);
}
export default function SavedCashCounts({
  org,
  teller,
  cashier,
}: {
  org: string;
  teller: string;
  cashier: string;
}) {
  const [rows, setRows] = useState<SaccoCashCount[]>([]),
    [loaded, setLoaded] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<SaccoCashCount | null>(null),
    [physical, setPhysical] = useState(''),
    [note, setNote] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function load(next = 0) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    setSelected(null);
    setPhysical('');
    setNote('');
    try {
      const result = await api.saccoCashCounts(org, teller, cashier, next);
      if (n === serial.current) {
        setRows(result);
        setOffset(next);
        setLoaded(true);
      }
    } catch {
      if (n === serial.current) setError(s.savedCountError);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function review(verify: boolean) {
    if (!selected || !note.trim() || (verify && !physical)) {
      setError(s.reviewRequired);
      return;
    }
    const n = ++serial.current;
    setBusy(true);
    setError('');
    try {
      const base = {
        id: selected.id,
        note: note.trim(),
        review_hash: selected.review_hash,
      };
      const result = await api.saccoCashCount(
        org,
        teller,
        cashier,
        verify
          ? { ...base, action: 'verify', physical }
          : { ...base, action: 'reject' },
      );
      if (n === serial.current) {
        setRows((old) => old.map((r) => (r.id === result.id ? result : r)));
        setSelected(null);
        setPhysical('');
        setNote('');
      }
    } catch (e) {
      if (n === serial.current)
        setError(
          e instanceof ClientError && e.code === 'SACCO_CASH_COUNT_CHANGED'
            ? s.countChanged
            : e instanceof ClientError && e.code === 'SACCO_CASH_COUNT_VARIANCE'
              ? s.zeroVariance
              : s.savedCountError,
        );
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  return (
    <section aria-label={s.savedTitle}>
      <h3>{s.savedTitle}</h3>
      <p>{s.savedHelp}</p>
      <button className="button" disabled={busy} onClick={() => void load()}>
        {busy ? s.working : s.loadSaved}
      </button>
      {error && <p role="alert">{error}</p>}
      {loaded && rows.length === 0 && <p>{s.noSaved}</p>}
      {rows.map((row) => (
        <article
          className="panel"
          key={row.id}
          aria-label={`${s.savedRecord} ${row.id}`}
        >
          <p>
            {row.day} · {row.currency} · <span>{s[row.status]}</span>
          </p>
          <p>{row.recorded_at}</p>
          <dl className="sacco-facts">
            {[
              [s.remaining, countAmount(row.expected_minor, row.digits)],
              [s.physical, countAmount(row.counted_minor, row.digits)],
              [s.variance, countAmount(row.variance_minor, row.digits)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p>{row.note}</p>
          {row.reviewed_at && (
            <p>
              {s.reviewedAt}: {row.reviewed_at}
            </p>
          )}
          {row.review_note && (
            <p>
              {s.reviewNote}: {row.review_note}
            </p>
          )}
          {row.recounted_minor !== null && (
            <p>
              {s.independentCount}:{' '}
              {countAmount(row.recounted_minor, row.digits)}
            </p>
          )}
          <p>{s.notClosed}</p>
          <button
            className="button"
            onClick={() => downloadSavedCount(row, org, teller, cashier)}
          >
            {s.savedCsv}
          </button>
          {row.can_review && (
            <button
              className="button"
              disabled={busy}
              onClick={() => {
                setSelected(row);
                setPhysical('');
                setNote('');
                setError('');
              }}
            >
              {s.reviewCount}
            </button>
          )}
        </article>
      ))}
      {selected && (
        <form
          aria-label={s.reviewCount}
          onSubmit={(e) => {
            e.preventDefault();
            void review(true);
          }}
        >
          <p>
            {selected.day} · {selected.currency} · {s.zeroVariance}
          </p>
          <label>
            {s.independentCount}
            <input
              required
              inputMode="decimal"
              maxLength={40}
              disabled={busy}
              value={physical}
              onChange={(e) => setPhysical(e.target.value)}
            />
          </label>
          <label>
            {s.reviewNote}
            <textarea
              required
              maxLength={500}
              disabled={busy}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
          <button className="button" disabled={busy || !selected.can_verify}>
            {s.verifyCount}
          </button>
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => void review(false)}
          >
            {s.rejectCount}
          </button>
        </form>
      )}
      {loaded && (
        <div className="sacco-paging">
          <button
            className="button"
            disabled={busy || offset === 0}
            onClick={() => void load(Math.max(0, offset - 50))}
          >
            {s.previous}
          </button>
          <button
            className="button"
            disabled={busy || rows.length < 50}
            onClick={() => void load(offset + 50)}
          >
            {s.next}
          </button>
        </div>
      )}
    </section>
  );
}
