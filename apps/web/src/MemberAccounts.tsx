import KycWorkspace from './KycWorkspace';
import { useEffect, useRef, useState } from 'react';
import {
  api,
  type MemberInstitution,
  type MemberRecord,
  type MemberRecordKind,
  type SaccoJson,
} from '@yapesa/api-client';
import { memberText as s } from '@yapesa/i18n';
import { exportRows } from './workspace';
import './sacco.css';
export function memberObject(
  v: SaccoJson | undefined,
): Record<string, SaccoJson> {
  return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
}
export function memberText(v: SaccoJson | undefined): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'boolean') return v ? '✓' : '—';
  if (Array.isArray(v)) {
    if (
      v.length === 3 &&
      v.every((n) => typeof n === 'string' && /^\d+$/.test(n))
    )
      return `${v[0]}-${String(v[1]).padStart(2, '0')}-${String(v[2]).padStart(2, '0')}`;
    return '';
  }
  return memberText(v['value'] ?? v['name'] ?? v['code'] ?? v['id']);
}
const columns = [
  'id',
  'date',
  'transactionDate',
  'transactionType',
  'type',
  'status',
  'amount',
  'runningBalance',
  'principalPortion',
  'interestPortion',
  'feeChargesPortion',
  'penaltyChargesPortion',
  'numberOfShares',
  'unitPrice',
  'totalCost',
  'reversed',
  'dueDate',
  'principalDue',
  'interestDue',
  'totalDueForPeriod',
  'totalPaidForPeriod',
  'totalOutstandingForPeriod',
];
function Rows({ data, title }: { data: SaccoJson[]; title: string }) {
  const [page, setPage] = useState(0),
    rows = data.map(memberObject),
    visible = columns.filter((k) => rows.some((r) => memberText(r[k]) !== ''));
  return (
    <section>
      <h3>{title}</h3>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {visible.map((k) => (
                <th key={k}>{s.labels[k]}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(page * 50, page * 50 + 50).map((row, i) => (
              <tr key={i}>
                {visible.map((k) => (
                  <td key={k}>{memberText(row[k])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sacco-paging">
        <button
          className="button"
          disabled={!page}
          onClick={() => setPage(page - 1)}
        >
          {s.previous}
        </button>
        <button
          className="button"
          disabled={(page + 1) * 50 >= rows.length}
          onClick={() => setPage(page + 1)}
        >
          {s.next}
        </button>
      </div>
    </section>
  );
}
export function MemberRecordView({
  record,
  org,
}: {
  record: MemberRecord;
  org: string;
}) {
  const [from, setFrom] = useState(''),
    [to, setTo] = useState(''),
    [pdfBusy, setPdfBusy] = useState(false),
    [pdfError, setPdfError] = useState('');
  const pdfSerial = useRef(0);
  useEffect(
    () => () => {
      pdfSerial.current++;
    },
    [],
  );
  async function pdf() {
    if (
      record.kind !== 'savings' &&
      record.kind !== 'loans' &&
      record.kind !== 'shares'
    )
      return;
    const id = memberText(memberObject(record.data)['id']);
    if (!id) return;
    if (!from !== !to) {
      setPdfError(s.error);
      return;
    }
    const n = ++pdfSerial.current;
    setPdfBusy(true);
    setPdfError('');
    try {
      const blob = await api.memberStatementPdf(
        org,
        record.kind,
        id,
        from && to ? { from, to } : undefined,
      );
      if (n !== pdfSerial.current) return;
      const url = URL.createObjectURL(blob),
        a = document.createElement('a');
      a.href = url;
      a.download = 'yapesa-my-account.pdf';
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      if (n === pdfSerial.current) setPdfError(s.pdfError);
    } finally {
      if (n === pdfSerial.current) setPdfBusy(false);
    }
  }
  const r = memberObject(record.data),
    summary = memberObject(r['summary']),
    schedule = memberObject(r['repaymentSchedule'])['periods'];
  const facts = Object.entries({ ...r, ...summary }).filter(
    ([k, v]) => s.labels[k] && memberText(v) !== '',
  );
  const transactions = Array.isArray(r['transactions'])
    ? r['transactions']
    : [];
  function download() {
    const rows = [
      ['retrieved_at', record.generated],
      ['record_type', record.kind],
      ...facts.map(([k, v]) => [s.labels[k]!, memberText(v)]),
      [s.transactions],
      columns.map((k) => s.labels[k]!),
      ...transactions.map((v) =>
        columns.map((k) => memberText(memberObject(v)[k])),
      ),
      [s.schedule],
      columns.map((k) => s.labels[k]!),
      ...(Array.isArray(schedule) ? schedule : []).map((v) =>
        columns.map((k) => memberText(memberObject(v)[k])),
      ),
    ];
    const url = URL.createObjectURL(
        new Blob([exportRows(rows)], { type: 'text/csv;charset=utf-8' }),
      ),
      a = document.createElement('a');
    a.href = url;
    a.download = 'yapesa-my-account.csv';
    a.click();
    URL.revokeObjectURL(url);
  }
  return (
    <section className="panel">
      <h2>{s.summary}</h2>
      <p>
        {s.retrieved}: {record.generated}
      </p>
      <p className="hint">{s.balanceHelp}</p>
      <dl className="sacco-facts board-metrics">
        {facts.map(([k, v]) => (
          <div key={k}>
            <dt>{s.labels[k]}</dt>
            <dd>{memberText(v)}</dd>
          </div>
        ))}
      </dl>
      {transactions.length > 0 && (
        <Rows
          key={`${record.generated}/transactions`}
          title={s.transactions}
          data={transactions}
        />
      )}{' '}
      {Array.isArray(schedule) && schedule.length > 0 && (
        <Rows
          key={`${record.generated}/schedule`}
          title={s.schedule}
          data={schedule}
        />
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void pdf();
        }}
      >
        <p className="hint">{s.pdfHelp}</p>
        <label>
          {s.from}
          <input
            aria-label={s.from}
            type="date"
            value={from}
            disabled={pdfBusy}
            onChange={(e) => setFrom(e.target.value)}
          />
        </label>
        <label>
          {s.to}
          <input
            aria-label={s.to}
            type="date"
            value={to}
            disabled={pdfBusy}
            onChange={(e) => setTo(e.target.value)}
          />
        </label>
        <button className="button" disabled={pdfBusy}>
          {pdfBusy ? s.working : s.pdf}
        </button>
      </form>
      {pdfError && <p role="alert">{pdfError}</p>}
      <button className="button" onClick={download}>
        {s.csv}
      </button>
    </section>
  );
}
export default function MemberAccounts({
  onBack,
  onSignOut,
}: {
  onBack: () => void;
  onSignOut: () => void;
}) {
  const [institutions, setInstitutions] = useState<MemberInstitution[] | null>(
      null,
    ),
    [org, setOrg] = useState(''),
    [accounts, setAccounts] = useState<MemberRecord | null>(null),
    [detail, setDetail] = useState<MemberRecord | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(() => {
    const n = ++serial.current;
    void api
      .memberInstitutions()
      .then((rows) => {
        if (n === serial.current) setInstitutions(rows);
      })
      .catch(() => {
        if (n === serial.current) setError(s.error);
      });
    return () => {
      serial.current++;
    };
  }, []);
  async function load(
    id: string,
    kind: MemberRecordKind = 'accounts',
    record?: string,
  ) {
    const n = ++serial.current;
    setError('');
    setBusy(true);
    setDetail(null);
    if (kind === 'accounts') setAccounts(null);
    try {
      const data = await api.memberRecord(id, kind, record);
      if (n === serial.current) {
        if (kind === 'accounts') setAccounts(data);
        else setDetail(data);
      }
    } catch {
      if (n === serial.current) setError(s.error);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  const groups = memberObject(accounts?.data);
  return (
    <div className="sacco-workspace">
      <header className="sacco-header">
        <h1>{s.title}</h1>
        <div className="sacco-header-actions">
          <button className="button" onClick={onBack}>
            {s.back}
          </button>
          <button className="button" onClick={onSignOut}>
            {s.signout}
          </button>
        </div>
      </header>
      <p>{s.readOnly}</p>
      {error && <p role="alert">{error}</p>}
      {institutions?.length === 0 && <p>{s.empty}</p>}
      {institutions && institutions.length > 0 && (
        <section className="panel">
          <label>
            {s.choose}
            <select
              aria-label={s.choose}
              value={org}
              onChange={(e) => {
                setOrg(e.target.value);
                setBusy(false);
                setError('');
                setAccounts(null);
                setDetail(null);
                serial.current++;
                if (e.target.value) void load(e.target.value);
              }}
            >
              <option value="">{s.select}</option>
              {institutions.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name} · {i.currency}
                </option>
              ))}
            </select>
          </label>
          <button
            className="button"
            disabled={!org || busy}
            onClick={() => void load(org)}
          >
            {busy ? s.working : s.load}
          </button>
          {accounts && (
            <p>
              {s.retrieved}: {accounts.generated}
            </p>
          )}
          {accounts &&
            (['savings', 'loans', 'shares'] as const).map((kind) => {
              const key =
                  kind === 'loans'
                    ? 'loanAccounts'
                    : kind === 'shares'
                      ? 'shareAccounts'
                      : 'savingsAccounts',
                rows = groups[key];
              return Array.isArray(rows) && rows.length > 0 ? (
                <section key={kind}>
                  <h2>{s.kind[kind]}</h2>
                  {rows.map((raw) => {
                    const row = memberObject(raw),
                      id = memberText(row['id']);
                    return (
                      <div
                        className="sacco-section-head member-account-row"
                        key={id}
                      >
                        <p>
                          {memberText(row['accountNo'])} ·{' '}
                          {memberText(row['productName'])} ·{' '}
                          {memberText(row['status'])}
                        </p>
                        <button
                          className="button"
                          disabled={busy}
                          onClick={() => void load(org, kind, id)}
                        >
                          {s.open} · {memberText(row['accountNo']) || id}
                        </button>
                      </div>
                    );
                  })}
                </section>
              ) : null;
            })}
        </section>
      )}
      {org && <KycWorkspace key={`kyc/${org}`} org={org} />}
      {detail && (
        <MemberRecordView
          key={`${org}/${detail.generated}`}
          record={detail}
          org={org}
        />
      )}
    </div>
  );
}
