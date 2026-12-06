import { useEffect, useRef, useState } from 'react';
import { api, type SaccoCashCount } from '@yapesa/api-client';
import { countAmount, downloadSavedCount } from './SavedCashCounts';
import { saccoTellerText as s } from '@yapesa/i18n';
import { cashCount } from './cash-count';
import { exportRows } from './workspace';
export default function CashCountWorksheet({
  org,
  teller,
  cashier,
  currency,
  expected,
  start,
  end,
  canSave,
}: {
  org: string;
  teller: string;
  cashier: string;
  currency: string;
  expected: string;
  start: string;
  end: string;
  canSave: boolean;
}) {
  const [loadedAt] = useState(() => new Date().toISOString());
  const [digits, setDigits] = useState(''),
    [counted, setCounted] = useState(''),
    [note, setNote] = useState('');
  const [result, setResult] = useState<
    (ReturnType<typeof cashCount> & { at: string }) | null
  >(null);
  const [error, setError] = useState(false);
  const [saved, setSaved] = useState<SaccoCashCount | null>(null),
    [saving, setSaving] = useState(false),
    [saveError, setSaveError] = useState('');
  const requestId = useRef(''),
    active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function save() {
    if (!result || !note.trim() || start !== end || !canSave) return;
    requestId.current ||= crypto.randomUUID();
    setSaving(true);
    setSaveError('');
    try {
      const record = await api.saccoCashCount(org, teller, cashier, {
        action: 'submit',
        id: requestId.current,
        currency,
        digits: Number(digits),
        physical: counted,
        note: note.trim(),
      });
      if (active.current) setSaved(record);
    } catch {
      if (active.current) setSaveError(s.savedCountError);
    } finally {
      if (active.current) setSaving(false);
    }
  }

  const invalidate = () => {
    setResult(null);
    setError(false);
    setSaved(null);
    setSaveError('');
    requestId.current = '';
  };
  function download() {
    if (!result) return;
    const rows = [
      ['field', 'value'],
      ['status', 'Unapproved cash-count worksheet'],
      ['organisation', org],
      ['teller', teller],
      ['cashier', cashier],
      ['currency', currency],
      ['currency_digits_confirmed_by_counter', digits],
      ['assignment_start', start],
      ['assignment_end', end],
      ['totals_loaded_at_utc', loadedAt],
      ['count_calculated_at_utc', result.at],
      ['book_cash', result.expected],
      ['physical_cash', result.counted],
      ['physical_minus_book', result.variance],
      ['result', result.outcome],
      ['counter_note', note],
      [
        'acceptance',
        'Not a saved count, independent verification, settlement, lock or approved day close.',
      ],
    ];
    const url = URL.createObjectURL(
      new Blob([exportRows(rows)], { type: 'text/csv;charset=utf-8' }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = 'yapesa-cash-count-worksheet.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section aria-label={s.countTitle}>
      <h3>{s.countTitle}</h3>
      <p>{s.countHelp}</p>
      <p>
        {s.snapshotAt}: <time dateTime={loadedAt}>{loadedAt}</time>
      </p>
      {start !== end && <p role="note">{s.multiDay}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          try {
            if (digits === '') throw new Error('precision');
            setResult({
              ...cashCount(expected, counted, Number(digits)),
              at: new Date().toISOString(),
            });
            setError(false);
          } catch {
            setResult(null);
            setError(true);
          }
        }}
      >
        <label>
          {s.precision}
          <select
            required
            disabled={saving}
            aria-label={s.precision}
            value={digits}
            onChange={(e) => {
              invalidate();
              setDigits(e.target.value);
            }}
          >
            <option value="">{s.select}</option>
            {[0, 1, 2, 3, 4, 5, 6].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <label>
          {s.physical}
          <input
            required
            disabled={saving}
            inputMode="decimal"
            maxLength={45}
            value={counted}
            onChange={(e) => {
              invalidate();
              setCounted(e.target.value);
            }}
          />
        </label>
        <label>
          {s.countNote}
          <input
            disabled={saving}
            maxLength={500}
            value={note}
            onChange={(e) => {
              invalidate();
              setNote(e.target.value);
            }}
          />
        </label>
        <button className="button" disabled={saving}>
          {s.compareCount}
        </button>
      </form>
      {error && <p role="alert">{s.countError}</p>}
      {saveError && <p role="alert">{saveError}</p>}
      {result && !saved && (
        <div role="status">
          <dl className="sacco-facts">
            {[
              [s.remaining, result.expected],
              [s.physical, result.counted],
              [s.variance, result.variance],
              [s.countResult, s[result.outcome]],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p>{s.countLimit}</p>
          <p>{s.saveCountHelp}</p>
          {!canSave && <p>{s.ownCountOnly}</p>}
          <button
            className="button"
            disabled={saving || !note.trim() || start !== end || !canSave}
            onClick={() => void save()}
          >
            {saving ? s.working : s.saveCount}
          </button>
          <button className="button" onClick={download}>
            {s.countCsv}
          </button>
        </div>
      )}
      {saved && (
        <div role="status">
          <h4>{s.savedRecord}</h4>
          <p>
            {saved.recorded_at} · <span>{s[saved.status]}</span>
          </p>
          <dl className="sacco-facts">
            {[
              [s.remaining, countAmount(saved.expected_minor, saved.digits)],
              [s.physical, countAmount(saved.counted_minor, saved.digits)],
              [s.variance, countAmount(saved.variance_minor, saved.digits)],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <p>{s.savedAtRead}</p>
          <p>{s.notClosed}</p>
          <button
            className="button"
            onClick={() => downloadSavedCount(saved, org, teller, cashier)}
          >
            {s.savedCsv}
          </button>
        </div>
      )}
    </section>
  );
}
