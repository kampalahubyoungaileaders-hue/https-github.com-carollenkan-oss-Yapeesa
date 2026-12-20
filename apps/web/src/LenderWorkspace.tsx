import { useEffect, useState } from 'react';
import {
  api,
  ClientError,
  type LenderCollections,
  type LenderList,
} from '@yapesa/api-client';
import LenderBorrowers from './LenderBorrowers';
import LenderLoans from './LenderLoans';
import YapesaLogo from './YapesaLogo';
import { lenderAgeing } from './lender-ageing';
import { exportRows } from './workspace';
import './sacco.css';

function money(value: string) {
  const [whole, fraction = ''] = value.split('.');
  return `${new Intl.NumberFormat('en-UG').format(BigInt(whole ?? '0'))}${fraction ? `.${fraction}` : ''}`;
}

export default function LenderWorkspace({
  choices,
  onBack,
  onSignOut,
}: {
  choices: LenderList;
  onBack: () => void;
  onSignOut: () => void;
}) {
  const [selected, select] = useState(choices[0]?.id ?? '');
  const [data, setData] = useState<LenderCollections | null>(null);
  const [ageing, setAgeing] = useState<ReturnType<typeof lenderAgeing>>([]);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const [tab, setTab] = useState<'collections' | 'borrowers' | 'loans'>(
    'collections',
  );
  const institution = choices.find((choice) => choice.id === selected);
  useEffect(() => {
    if (!selected || tab !== 'collections') return;
    let live = true;
    void api
      .lenderCollections(selected)
      .then((result) => {
        if (!live) return;
        try {
          setAgeing(lenderAgeing(result));
          setData(result);
          setError('');
        } catch {
          setData(null);
          setAgeing([]);
          setError(
            'The collections report could not be reconciled. Refresh or ask the institution administrator to review the source.',
          );
        }
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setData(null);
        setAgeing([]);
        setError(
          cause instanceof ClientError &&
            cause.code === 'LENDER_COLLECTIONS_REPORT_REQUIRED'
            ? 'The verified collections report needs to be configured for this institution.'
            : 'Collections are unavailable. Check your access or try again.',
        );
      });
    return () => {
      live = false;
    };
  }, [selected, revision, tab]);

  function downloadAgeing() {
    if (!data?.as_of) return;
    const asOf = data.as_of;
    const rows = ageing.map((period) => [
      asOf,
      data.office,
      data.currency,
      period.label,
      String(period.instalments),
      period.principal,
      period.interest,
      period.fees,
      period.penalties,
      period.total,
    ]);
    const blob = new Blob(
      [
        exportRows([
          [
            'As of',
            'Office',
            'Currency',
            'Due period',
            'Instalments',
            'Principal',
            'Interest',
            'Fees',
            'Penalties',
            'Total due',
          ],
          ...rows,
        ]),
      ],
      { type: 'text/csv;charset=utf-8' },
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `collections-ageing-${asOf}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="sacco-workspace">
      <header className="sacco-header">
        <YapesaLogo />
        <div className="lender-header-actions">
          <button type="button" className="button secondary" onClick={onBack}>
            Workspaces
          </button>
          <button
            type="button"
            className="button secondary"
            onClick={onSignOut}
          >
            Sign out
          </button>
        </div>
      </header>
      <h1>Lender collections</h1>
      <label>
        Institution
        <select
          value={selected}
          onChange={(event) => {
            setData(null);
            setError('');
            select(event.target.value);
          }}
        >
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      </label>
      <nav aria-label="Lender workspace" className="lender-nav">
        <button
          type="button"
          className="button secondary"
          aria-pressed={tab === 'collections'}
          onClick={() => setTab('collections')}
        >
          Collections
        </button>
        <button
          type="button"
          className="button secondary"
          aria-pressed={tab === 'borrowers'}
          onClick={() => setTab('borrowers')}
        >
          Borrowers
        </button>
        <button
          type="button"
          className="button secondary"
          aria-pressed={tab === 'loans'}
          onClick={() => setTab('loans')}
        >
          Loans
        </button>
      </nav>
      {tab === 'borrowers' && <LenderBorrowers key={selected} org={selected} />}
      {tab === 'loans' && <LenderLoans key={selected} org={selected} />}
      {tab === 'collections' && (
        <>
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              setData(null);
              setError('');
              refresh((value) => value + 1);
            }}
          >
            Refresh collections
          </button>
          {error && <p role="alert">{error}</p>}
          {!error && !data && <p role="status">Loading collections…</p>}
          {data && (
            <section aria-label="Unpaid instalments">
              <h2>Unpaid instalments</h2>
              <p>
                {institution?.name} · Office {data.office}
                {data.as_of ? ` · ${data.as_of}` : ''}
              </p>
              <p>
                <strong>
                  {data.currency} {money(data.total)}
                </strong>{' '}
                due across {data.rows.length} instalments
              </p>
              {data.as_of && (
                <button
                  type="button"
                  className="button secondary"
                  onClick={downloadAgeing}
                >
                  Download ageing CSV
                </button>
              )}
              {data.as_of && (
                <div className="table-wrap">
                  <table>
                    <caption>Collections ageing as of {data.as_of}</caption>
                    <thead>
                      <tr>
                        <th scope="col">Due period</th>
                        <th scope="col">Instalments</th>
                        <th scope="col">Principal</th>
                        <th scope="col">Interest</th>
                        <th scope="col">Fees</th>
                        <th scope="col">Penalties</th>
                        <th scope="col">Total due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ageing.map((period) => (
                        <tr key={period.label}>
                          <th scope="row">{period.label}</th>
                          <td>{period.instalments}</td>
                          <td>{money(period.principal)}</td>
                          <td>{money(period.interest)}</td>
                          <td>{money(period.fees)}</td>
                          <td>{money(period.penalties)}</td>
                          <td>{money(period.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {data.rows.length > 0 && (
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Loan account</th>
                        <th scope="col">Member ref.</th>
                        <th scope="col">Due date</th>
                        <th scope="col">Principal</th>
                        <th scope="col">Interest</th>
                        <th scope="col">Fees</th>
                        <th scope="col">Penalties</th>
                        <th scope="col">Total due</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.rows.map((row, index) => (
                        <tr key={`${row.loan}/${row.due}/${index}`}>
                          <th scope="row">{row.account}</th>
                          <td>{row.member}</td>
                          <td>
                            {row.due} {row.overdue && <small>Overdue</small>}
                          </td>
                          <td>{money(row.principal)}</td>
                          <td>{money(row.interest)}</td>
                          <td>{money(row.fees)}</td>
                          <td>{money(row.penalties)}</td>
                          <td>{money(row.total)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}
        </>
      )}
    </main>
  );
}
