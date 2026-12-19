import { useEffect, useState } from 'react';
import {
  api,
  ClientError,
  type LenderCollections,
  type LenderList,
} from '@yapesa/api-client';
import LenderBorrowers from './LenderBorrowers';
import LenderLoans from './LenderLoans';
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
        if (live) setData(result);
      })
      .catch((cause: unknown) => {
        if (!live) return;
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

  return (
    <main className="sacco-workspace">
      <header className="sacco-header">
        <button type="button" className="button secondary" onClick={onBack}>
          Workspaces
        </button>
        <button type="button" className="button secondary" onClick={onSignOut}>
          Sign out
        </button>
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
      <nav aria-label="Lender workspace">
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
