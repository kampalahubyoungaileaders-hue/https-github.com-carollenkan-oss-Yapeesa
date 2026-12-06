import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  snapshotColumns,
  snapshotMaxBytes,
  parseAccountSnapshot,
  reconcileAccountSnapshots,
  formatSnapshotAmount,
} from './import-reconciliation';

function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}
async function readSnapshot(file: File) {
  if (file.size > snapshotMaxBytes)
    throw new Error('Each file must be 5 MiB or smaller.');
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const sha256 = [...new Uint8Array(hash)]
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Use UTF-8 CSV files.');
  }
  return { sha256, snapshot: parseAccountSnapshot(text) };
}
type Result = {
  source: Awaited<ReturnType<typeof readSnapshot>>;
  target: Awaited<ReturnType<typeof readSnapshot>>;
  comparison: ReturnType<typeof reconcileAccountSnapshots> | null;
  asOf: string;
};
function ComparisonForm({ organisationId }: { organisationId: string }) {
  const [source, setSource] = useState<File | null>(null);
  const [target, setTarget] = useState<File | null>(null);
  const [asOf, setAsOf] = useState('');
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const serial = useRef(0);
  const form = useRef<HTMLFormElement>(null);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  function invalidate() {
    serial.current++;
    setResult(null);
    setError('');
    setBusy(false);
  }
  async function compare(event: FormEvent) {
    event.preventDefault();
    if (!source || !target || !asOf) return;
    const request = ++serial.current;
    setResult(null);
    setError('');
    setBusy(true);
    try {
      const [a, b] = await Promise.all([
        readSnapshot(source),
        readSnapshot(target),
      ]);
      if (request !== serial.current) return;
      setResult({
        source: a,
        target: b,
        asOf,
        comparison:
          a.snapshot.issues.length || b.snapshot.issues.length
            ? null
            : reconcileAccountSnapshots(a.snapshot, b.snapshot),
      });
    } catch (e) {
      if (request === serial.current)
        setError(e instanceof Error ? e.message : 'Unable to compare files.');
    } finally {
      if (request === serial.current) setBusy(false);
    }
  }
  const comparison = result?.comparison;
  return (
    <>
      <p>
        Compare savings balances and loan outstanding components before
        accepting a migration. Prepare both exports with the same cutoff, stable
        source references and approved status mapping.
      </p>
      <p className="hint">
        Files stay in this browser tab’s memory and are cleared when you close
        this tool, change organisation or sign out. No records are posted. This
        comparison does not verify transactions, schedules, journals, share
        holdings, overdraft policy or export authenticity.
      </p>
      <button
        className="button"
        onClick={() =>
          download(
            'account-snapshot-template.csv',
            snapshotColumns.join(',') + '\r\n',
            'text/csv',
          )
        }
      >
        Download CSV template
      </button>
      <p className="hint">
        One row per savings or loan account. Use account_type savings or loan,
        three-letter currency, currency_digits 0–6, and decimal amounts without
        separators. Loans require balance, principal, interest, fees, penalties
        and overpayment. Balance equals principal + interest + fees + penalties;
        overpayment stays separate. Leave loan component fields empty for
        savings. Use pseudonymous source_ref values and mapped status codes.
        Extra columns are rejected.
      </p>
      <form ref={form} onSubmit={(event) => void compare(event)}>
        <label>
          Snapshot cutoff date
          <input
            type="date"
            required
            value={asOf}
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setAsOf(e.target.value);
            }}
          />
        </label>
        <label>
          Source snapshot CSV
          <input
            type="file"
            required
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setSource(e.target.files?.[0] ?? null);
            }}
          />
        </label>
        <label>
          Rehearsal snapshot CSV
          <input
            type="file"
            required
            accept=".csv,text/csv"
            disabled={busy}
            onChange={(e) => {
              invalidate();
              setTarget(e.target.files?.[0] ?? null);
            }}
          />
        </label>
        <button
          className="button primary"
          disabled={busy || !source || !target}
        >
          {busy ? 'Comparing…' : 'Compare snapshots'}
        </button>{' '}
        <button
          className="button"
          type="button"
          onClick={() => {
            invalidate();
            setSource(null);
            setTarget(null);
            setAsOf('');
            form.current?.reset();
          }}
        >
          Clear files and results
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div aria-live="polite">
          <h3>
            {comparison
              ? comparison.matches
                ? 'Account snapshots match'
                : 'Account differences found'
              : 'Snapshot errors must be resolved'}
          </h3>
          <p>
            Cutoff: {result.asOf} (operator supplied). A match applies only to
            these files and fields; it does not authorise an import.
          </p>
          <dl className="sacco-facts">
            <div>
              <dt>Source SHA-256</dt>
              <dd className="snapshot-hash">{result.source.sha256}</dd>
            </div>
            <div>
              <dt>Rehearsal SHA-256</dt>
              <dd className="snapshot-hash">{result.target.sha256}</dd>
            </div>
          </dl>
          {(['source', 'target'] as const).map(
            (side) =>
              result[side].snapshot.issues.length > 0 && (
                <div key={side}>
                  <h4>
                    {side === 'source' ? 'Source' : 'Rehearsal'} errors:{' '}
                    {result[side].snapshot.issues.length}
                  </h4>
                  <ul>
                    {result[side].snapshot.issues
                      .slice(0, 100)
                      .map((issue, i) => (
                        <li key={i}>
                          Row {issue.row}: {issue.code.replaceAll('_', ' ')}
                        </li>
                      ))}
                  </ul>
                </div>
              ),
          )}
          {comparison && (
            <>
              {comparison.negativeSavings > 0 && (
                <p>
                  Source has {comparison.negativeSavings} negative savings
                  balances. Review authorised overdrafts and exceptions
                  separately; matching does not resolve them.
                </p>
              )}
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Type / currency / digits</th>
                      <th>Source accounts</th>
                      <th>Rehearsal accounts</th>
                      <th>Component</th>
                      <th>Source</th>
                      <th>Rehearsal</th>
                      <th>Difference</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparison.controls.flatMap((group, gi) =>
                      (group.type === 'savings'
                        ? ['Balance']
                        : [
                            'Balance',
                            'Principal',
                            'Interest',
                            'Fees',
                            'Penalties',
                            'Overpayment',
                          ]
                      ).map((label, i) => (
                        <tr key={`${gi}/${i}`}>
                          <td>
                            {group.type} / {group.currency} / {group.digits}
                          </td>
                          <td>{group.sourceCount}</td>
                          <td>{group.targetCount}</td>
                          <td>{label}</td>
                          <td>
                            {formatSnapshotAmount(
                              group.source[i]!,
                              group.digits,
                            )}
                          </td>
                          <td>
                            {formatSnapshotAmount(
                              group.target[i]!,
                              group.digits,
                            )}
                          </td>
                          <td>
                            {formatSnapshotAmount(
                              group.target[i]! - group.source[i]!,
                              group.digits,
                            )}
                          </td>
                        </tr>
                      )),
                    )}
                  </tbody>
                </table>
              </div>
              <p>
                Account differences: {comparison.differences.length}. Showing up
                to 100; the report contains all results.
              </p>
              <ul>
                {comparison.differences.slice(0, 100).map((item, i) => (
                  <li key={i}>
                    {item.type} {item.reference}:{' '}
                    {item.reason.replaceAll('_', ' ')}
                  </li>
                ))}
              </ul>
            </>
          )}
          <button
            className="button"
            onClick={() =>
              download(
                'account-reconciliation.json',
                JSON.stringify(
                  {
                    version: 'account-snapshot-comparison-v1',
                    organisationId,
                    cutoffDate: result.asOf,
                    sourceSha256: result.source.sha256,
                    rehearsalSha256: result.target.sha256,
                    sourceErrors: result.source.snapshot.issues,
                    rehearsalErrors: result.target.snapshot.issues,
                    comparison: result.comparison,
                    scope:
                      'Operator-prepared account snapshots only; no import authorised or performed.',
                  },
                  (_, v: unknown) => (typeof v === 'bigint' ? v.toString() : v),
                  2,
                ),
                'application/json',
              )
            }
          >
            Download reconciliation report
          </button>
        </div>
      )}
    </>
  );
}
export default function ImportReconciliation({
  organisationId,
}: {
  organisationId: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section className="panel">
      <button
        className="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? 'Close import reconciliation' : 'Import reconciliation'}
      </button>
      {open && (
        <>
          <h2>Import dry run: account reconciliation</h2>
          <ComparisonForm organisationId={organisationId} />
        </>
      )}
    </section>
  );
}
