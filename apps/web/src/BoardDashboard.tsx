import { useEffect, useRef, useState } from 'react';
import { api, type SaccoReportResult } from '@yapesa/api-client';
import { saccoBoardText as s } from '@yapesa/i18n';
import {
  boardBalanced,
  boardMetrics,
  boardPeriod,
  boardReportId,
  boardReports,
  type BoardKind,
  type BoardMetric,
} from './board-dashboard';
import { exportRows } from './workspace';

type Summary = {
  kind: BoardKind;
  result?: SaccoReportResult;
  metrics?: BoardMetric[];
};
function BoardForm({ org, currency }: { org: string; currency: string }) {
  const [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [office, setOffice] = useState('-1');
  const [summaries, setSummaries] = useState<Summary[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  function change(update: () => void) {
    serial.current++;
    setSummaries([]);
    setError('');
    setBusy(false);
    update();
  }
  async function load() {
    const n = ++serial.current;
    setSummaries([]);
    setError('');
    try {
      boardPeriod(from, to, office, currency);
    } catch {
      setError(s.invalid);
      return;
    }
    setBusy(true);
    try {
      const catalog = await api.saccoRecords(org, 'reports');
      if (n !== serial.current) return;
      const results = await Promise.all(
        boardReports.map(async (report) => {
          try {
            const id = boardReportId(catalog, report.name);
            const definition = await api.saccoReportDefinition(org, id);
            if (n !== serial.current) return { kind: report.key };
            if (
              definition.name !== report.name ||
              definition.parameters.length !== report.parameters.length ||
              definition.parameters.some(
                (p) =>
                  !(report.parameters as readonly string[]).includes(p.key),
              )
            )
              throw new Error('Changed report parameters');
            const values: Record<string, string> = {
              officeId: office,
              currencyCode: currency,
              asOfDate: to,
              startDate: from,
              endDate: to,
            };
            const parameters = Object.fromEntries(
              report.parameters.map((key) => [key, values[key]!]),
            );
            const result = await api.saccoRunReport(org, id, parameters);
            if (
              result.report.id !== id ||
              result.report.name !== report.name ||
              Object.keys(result.parameters).length !==
                report.parameters.length ||
              report.parameters.some(
                (key) => result.parameters[key] !== parameters[key],
              )
            )
              throw new Error('Changed report scope');
            return {
              kind: report.key,
              result,
              metrics: boardMetrics(report.key, result),
            };
          } catch {
            return { kind: report.key };
          }
        }),
      );
      if (n === serial.current) setSummaries(results);
    } catch {
      if (n === serial.current) setError(s.unavailable);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  function download() {
    const rows = [
      [
        'organisation',
        'branch',
        'currency',
        'report_reference',
        'source_report',
        'parameters',
        'generated_at',
        'metric',
        'value',
      ],
      ...summaries.flatMap((summary) =>
        summary.result && summary.metrics
          ? summary.metrics.map((m) => [
              org,
              office,
              currency,
              summary.result!.report.id,
              summary.result!.report.name,
              JSON.stringify(summary.result!.parameters),
              summary.result!.generated,
              s.labels[m.key] ?? m.key,
              m.value,
            ])
          : [
              [
                org,
                office,
                currency,
                '',
                s[summary.kind],
                '',
                '',
                'status',
                s.unavailable,
              ],
            ],
      ),
    ];
    const url = URL.createObjectURL(
        new Blob([exportRows(rows)], { type: 'text/csv;charset=utf-8' }),
      ),
      link = document.createElement('a');
    link.href = url;
    link.download = 'yapesa-board-summary.csv';
    link.click();
    URL.revokeObjectURL(url);
  }
  return (
    <>
      <h2>{s.title}</h2>
      <p>{s.help}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <div className="sacco-field-grid">
          <label>
            {s.from}
            <input
              type="date"
              required
              value={from}
              onChange={(e) => change(() => setFrom(e.target.value))}
            />
          </label>
          <label>
            {s.to}
            <input
              type="date"
              required
              value={to}
              onChange={(e) => change(() => setTo(e.target.value))}
            />
          </label>
          <label>
            {s.office}
            <input
              required
              inputMode="numeric"
              pattern="-1|[1-9][0-9]{0,18}"
              maxLength={19}
              value={office}
              onChange={(e) => change(() => setOffice(e.target.value))}
            />
          </label>
        </div>
        <p>
          {s.currency}: {currency}
        </p>
        <p className="hint">{s.officeHelp}</p>
        <button className="button primary" disabled={busy}>
          {busy ? s.working : s.load}
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {summaries.map((summary) => (
        <section className="board-source" key={summary.kind}>
          <h3>{s[summary.kind]}</h3>
          {summary.kind === 'risk' && <p className="hint">{s.riskHelp}</p>}
          {!summary.result || !summary.metrics ? (
            <p role="status">{s.unavailable}</p>
          ) : (
            <>
              <p>
                {s.source}: {summary.result.report.name} ·{' '}
                {summary.result.report.id}
              </p>
              <p>
                {s.generated}: <time>{summary.result.generated}</time>
              </p>
              {summary.kind === 'balance' && !boardBalanced(summary.result) && (
                <p role="alert">{s.imbalance}</p>
              )}
              <dl className="sacco-facts board-metrics">
                {summary.metrics.map((metric) => (
                  <div key={metric.key}>
                    <dt>{s.labels[metric.key]}</dt>
                    <dd>{metric.value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
        </section>
      ))}
      {summaries.some((summary) => summary.result) && (
        <button className="button" onClick={download}>
          {s.export}
        </button>
      )}
    </>
  );
}
export default function BoardDashboard({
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
      {open && (
        <BoardForm key={`${org}/${currency}`} org={org} currency={currency} />
      )}
    </section>
  );
}
