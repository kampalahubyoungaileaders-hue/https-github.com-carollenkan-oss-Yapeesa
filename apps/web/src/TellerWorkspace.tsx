import SavedCashCounts from './SavedCashCounts';
import CashierDayReview from './CashierDayReview';
import HeldCashCounts from './HeldCashCounts';
import CashCustody from './CashCustody';
import { useEffect, useRef, useState } from 'react';
import CashCountWorksheet from './CashCountWorksheet';
import { api, type SaccoJson } from '@yapesa/api-client';
import { saccoTellerText as s } from '@yapesa/i18n';
function record(v: SaccoJson | undefined): Record<string, SaccoJson> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}
function text(v: SaccoJson | undefined): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  if (
    Array.isArray(v) &&
    v.length === 3 &&
    v.every((n) => typeof n === 'string' && /^\d+$/.test(n))
  )
    return `${v[0]}-${String(v[1]).padStart(2, '0')}-${String(v[2]).padStart(2, '0')}`;
  const r = record(v);
  return typeof r['value'] === 'string' ? r['value'] : '';
}
function Drawer({ org, currency }: { org: string; currency: string }) {
  const [teller, setTeller] = useState(''),
    [cashier, setCashier] = useState('');
  const [cashiers, setCashiers] = useState<Record<string, SaccoJson>[]>([]);
  const [summary, setSummary] = useState<Record<string, SaccoJson> | null>(
    null,
  );
  const [offset, setOffset] = useState(0),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function perform(job: (n: number) => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    try {
      await job(n);
    } catch {
      if (n === serial.current) setError(s.error);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  function invalidate() {
    serial.current++;
    setSummary(null);
    setOffset(0);
    setError('');
  }
  async function loadCashiers() {
    setCashiers([]);
    setCashier('');
    setSummary(null);
    await perform(async (n) => {
      const result = record(await api.saccoCashiers(org, teller));
      if (n === serial.current)
        setCashiers(
          Array.isArray(result['cashiers'])
            ? result['cashiers'].map(record)
            : [],
        );
    });
  }
  async function loadSummary(next = 0) {
    setSummary(null);
    await perform(async (n) => {
      const result = record(
        await api.saccoCashiers(org, teller, {
          cashier,
          currency,
          offset: String(next),
        }),
      );
      if (n === serial.current) {
        setSummary(result);
        setOffset(next);
      }
    });
  }
  const page = record(summary?.['cashierTransactions']);
  const rows = Array.isArray(page['pageItems'])
    ? page['pageItems'].map(record)
    : [];
  const assignment = record(summary?.['assignment']);
  return (
    <>
      <h2>{s.title}</h2>
      <p>{s.help}</p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void loadCashiers();
        }}
      >
        <label>
          {s.teller}
          <input
            required
            pattern="[1-9][0-9]{0,18}"
            value={teller}
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setTeller(e.target.value);
              setCashiers([]);
              setCashier('');
            }}
          />
        </label>
        <button className="button" disabled={busy}>
          {busy ? s.working : s.load}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {cashiers.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void loadSummary();
          }}
        >
          <label>
            {s.cashier}
            <select
              aria-label={s.cashier}
              required
              value={cashier}
              disabled={busy}
              onChange={(e) => {
                invalidate();
                setCashier(e.target.value);
              }}
            >
              <option value="">{s.select}</option>
              {cashiers.map((c) => (
                <option key={text(c['id'])} value={text(c['id'])}>
                  {text(c['staffName']) || text(c['id'])} ·{' '}
                  {text(c['startDate'])} / {text(c['endDate'])}
                </option>
              ))}
            </select>
          </label>
          <button className="button" disabled={busy || !cashier}>
            {busy ? s.working : s.view}
          </button>
        </form>
      )}
      {summary && (
        <>
          {summary['can_review_cash_day'] === true && (
            <CashierDayReview
              key={`${org}/${teller}/${cashier}/${currency}`}
              org={org}
              teller={teller}
              cashier={cashier}
              currency={currency}
            />
          )}
          {(summary['can_review_cash_day'] === true ||
            summary['can_record_count'] === true) && (
            <HeldCashCounts
              key={`${org}/${teller}/${cashier}`}
              org={org}
              teller={teller}
              cashier={cashier}
            />
          )}
          <dl className="sacco-facts">
            {[
              [s.currency, currency],
              [s.start, text(assignment['startDate'])],
              [s.end, text(assignment['endDate'])],
              [s.allocation, text(summary['sumCashAllocation'])],
              [s.inward, text(summary['sumInwardCash'])],
              [s.outward, text(summary['sumOutwardCash'])],
              [s.settlement, text(summary['sumCashSettlement'])],
              [s.remaining, text(summary['netCash'])],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <CashCountWorksheet
            org={org}
            teller={teller}
            cashier={cashier}
            currency={currency}
            expected={text(summary['netCash'])}
            canSave={summary['can_record_count'] === true}
            start={text(assignment['startDate'])}
            end={text(assignment['endDate'])}
          />
          <SavedCashCounts org={org} teller={teller} cashier={cashier} />
          <p>{s.custodyHelp}</p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{s.date}</th>
                  <th>{s.type}</th>
                  <th>{s.amount}</th>
                  <th>{s.note}</th>
                  <th>{s.custodyTitle}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>{text(r['txnDate'])}</td>
                    <td>{text(r['txnType'])}</td>
                    <td>{text(r['txnAmount'])}</td>
                    <td>{text(r['txnNote'])}</td>
                    <td>
                      <CashCustody
                        key={`${org}:${teller}:${cashier}:${text(r['reference'])}`}
                        org={org}
                        teller={teller}
                        cashier={cashier}
                        reference={text(r['reference'])}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sacco-paging">
            <button
              className="button"
              disabled={busy || offset === 0}
              onClick={() => void loadSummary(Math.max(0, offset - 50))}
            >
              {s.previous}
            </button>
            <button
              className="button"
              disabled={busy || rows.length < 50}
              onClick={() => void loadSummary(offset + 50)}
            >
              {s.next}
            </button>
          </div>
        </>
      )}
    </>
  );
}
export default function TellerWorkspace({
  org,
  currency,
}: {
  org: string;
  currency: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel">
      <button
        className="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? s.close : s.title}
      </button>
      {open && <Drawer org={org} currency={currency} />}
    </section>
  );
}
