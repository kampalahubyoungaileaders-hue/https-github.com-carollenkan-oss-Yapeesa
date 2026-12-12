import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  type SaccoJson,
  type SaccoReportDefinition,
  type SaccoReportResult,
} from '@yapesa/api-client';
import { saccoReportText as s } from '@yapesa/i18n';
import { exportRows } from './workspace';

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob),
    link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
function ReportForm({ org }: { org: string }) {
  const [reports, setReports] = useState<{ id: string; name: string }[]>([]);
  const [report, setReport] = useState('');
  const [definition, setDefinition] = useState<SaccoReportDefinition | null>(
    null,
  );
  const [parameters, setParameters] = useState<Record<string, string>>({});
  const [result, setResult] = useState<SaccoReportResult | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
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
    } catch (e) {
      if (n === serial.current)
        setError(
          e instanceof ClientError
            ? e.code.includes('LIMIT')
              ? s.limit
              : e.code === 'SACCO_REPORT_NOT_AVAILABLE'
                ? s.unavailable
                : s.error
            : s.error,
        );
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function loadReports() {
    setDefinition(null);
    setResult(null);
    setReport('');
    await perform(async (n) => {
      const rows = await api.saccoRecords(org, 'reports');
      if (n !== serial.current) return;
      setReports(
        (Array.isArray(rows) ? rows : []).flatMap((value: SaccoJson) => {
          if (!value || Array.isArray(value) || typeof value !== 'object')
            return [];
          return value['reportType'] === 'Table' &&
            typeof value['id'] === 'string' &&
            typeof value['reportName'] === 'string'
            ? [{ id: value['id'], name: value['reportName'] }]
            : [];
        }),
      );
    });
  }
  async function choose(id: string) {
    setReport(id);
    setDefinition(null);
    setResult(null);
    setParameters({});
    setPage(0);
    if (!id) return;
    await perform(async (n) => {
      const d = await api.saccoReportDefinition(org, id);
      if (n === serial.current) setDefinition(d);
    });
  }
  return (
    <>
      <h2>{s.title}</h2>
      <p>{s.help}</p>
      <button
        className="button"
        disabled={busy}
        onClick={() => void loadReports()}
      >
        {busy ? s.working : s.refresh}
      </button>
      {error && <p role="alert">{error}</p>}
      <label>
        {s.choose}
        <select
          aria-label={s.choose}
          value={report}
          disabled={busy}
          onChange={(e) => void choose(e.target.value)}
        >
          <option value="">{s.select}</option>
          {reports.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      </label>
      {definition && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setResult(null);
            void perform(async (n) => {
              const data = await api.saccoRunReport(org, report, parameters);
              if (n === serial.current) {
                setResult(data);
                setPage(0);
              }
            });
          }}
        >
          {definition.parameters.map((p) => (
            <label key={p.key}>
              {p.label}
              <input
                required
                type={p.type === 'date' ? 'date' : 'text'}
                inputMode={p.type === 'integer' ? 'numeric' : undefined}
                pattern={
                  p.type === 'integer'
                    ? '-1|0|[1-9][0-9]{0,18}'
                    : p.type === 'currency'
                      ? '[A-Z]{3}'
                      : undefined
                }
                maxLength={64}
                value={parameters[p.key] ?? ''}
                disabled={busy}
                onChange={(e) => {
                  setParameters({ ...parameters, [p.key]: e.target.value });
                  setResult(null);
                }}
              />
            </label>
          ))}
          <p className="hint">{s.allCode}</p>
          <button className="button primary" disabled={busy}>
            {busy ? s.working : s.run}
          </button>
        </form>
      )}
      {result && (
        <>
          <h3>{result.report.name}</h3>
          <p>
            {s.generated}: {result.generated} · {s.rows}: {result.rows.length}
          </p>
          {result.rows.length === 0 && <p>{s.empty}</p>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {result.columns.map((name, i) => (
                    <th key={i}>{name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.slice(page * 50, page * 50 + 50).map((row, i) => (
                  <tr key={i}>
                    {row.map((value, j) => (
                      <td key={j}>{value ?? ''}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="sacco-paging">
            <button
              className="button"
              disabled={busy || page === 0}
              onClick={() => setPage(page - 1)}
            >
              {s.previous}
            </button>
            <button
              className="button"
              disabled={busy || (page + 1) * 50 >= result.rows.length}
              onClick={() => setPage(page + 1)}
            >
              {s.next}
            </button>
          </div>
          <button
            className="button"
            onClick={() =>
              download(
                'yapesa-accounting-report.csv',
                new Blob(
                  [
                    exportRows([
                      result.columns,
                      ...result.rows.map((row) => row.map((v) => v ?? '')),
                    ]),
                  ],
                  { type: 'text/csv;charset=utf-8' },
                ),
              )
            }
          >
            {s.csv}
          </button>{' '}
          <button
            className="button"
            disabled={busy}
            onClick={() =>
              void perform(async (n) => {
                const pdf = await api.saccoReportPdf(
                  org,
                  result.report.id,
                  result.parameters,
                );
                if (n === serial.current)
                  download('yapesa-accounting-report.pdf', pdf);
              })
            }
          >
            {s.pdf}
          </button>
          <p className="hint">{s.pdfHelp}</p>
        </>
      )}
    </>
  );
}
export default function FinancialReports({ org }: { org: string }) {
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
      {open && <ReportForm org={org} />}
    </section>
  );
}
