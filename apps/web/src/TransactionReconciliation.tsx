import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type SaccoAuditEvidence,
  type SaccoReconciliationAttempt,
} from '@yapesa/api-client';
import { saccoReconciliationText as s } from '@yapesa/i18n';

function Desk({ org }: { org: string }) {
  const [attempts, setAttempts] = useState<SaccoReconciliationAttempt[]>([]);
  const [selected, setSelected] = useState<SaccoReconciliationAttempt | null>(
    null,
  );
  const [evidence, setEvidence] = useState<SaccoAuditEvidence | null>(null);
  const [audit, setAudit] = useState('');
  const [note, setNote] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [offset, setOffset] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const serial = useRef(0);
  const submission = useRef(newTransactionId());
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function perform(job: () => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await job();
    } catch (e) {
      if (serial.current === n)
        setError(
          e instanceof ClientError && e.code === 'SACCO_REVIEW_CHANGED'
            ? s.changed
            : s.error,
        );
    } finally {
      if (serial.current === n) setBusy(false);
    }
  }
  async function refresh(next = offset) {
    const scope = serial.current;
    const data = await api.saccoReconciliation(org, next);
    if (serial.current !== scope) return;
    setAttempts(data);
    setOffset(next);
    setSelected(null);
    setEvidence(null);
    setConfirmed(false);
    setNote('');
  }
  function choose(item: SaccoReconciliationAttempt) {
    serial.current++;
    setSelected(item);
    setEvidence(null);
    setConfirmed(false);
    setNote('');
    setError('');
    setMessage('');
    setAudit(item.review?.evidence['audit_id'] ?? '');
    submission.current = newTransactionId();
  }
  async function load(event: FormEvent) {
    event.preventDefault();
    setEvidence(null);
    setConfirmed(false);
    await perform(async () => {
      const scope = serial.current;
      const result = await api.saccoAuditEvidence(org, audit);
      if (scope === serial.current) {
        setEvidence(result);
        setConfirmed(false);
      }
    });
  }
  async function submit(approved?: boolean) {
    if (!selected || !note.trim()) return;
    const review = selected.review;
    const checking = approved !== undefined;
    if (!checking && (!evidence || !confirmed)) return;
    if (
      checking &&
      (!review?.can_check ||
        (approved &&
          (!confirmed ||
            !evidence ||
            evidence.evidenceHash !== review.evidence_hash)))
    )
      return;
    await perform(async () => {
      const scope = serial.current;
      await api.saccoReconcile(
        org,
        checking
          ? {
              id: review!.id,
              action: 'decide',
              audit: review!.evidence['audit_id']!,
              evidence_hash: review!.evidence_hash,
              review_hash: review!.review_hash,
              approved,
              note,
            }
          : {
              id: submission.current,
              action: 'prepare',
              kind: selected.kind,
              request: selected.id,
              audit: evidence!.proof['audit_id']!,
              evidence_hash: evidence!.evidenceHash,
              note,
            },
      );
      if (scope !== serial.current) return;
      await refresh();
      if (scope === serial.current) setMessage(checking ? s.saved : s.prepared);
    });
  }
  const review = selected?.review;
  const canPrepare =
    selected &&
    !selected.resolved &&
    (!review || review.decision?.approved === false);
  const label = (key: string) => s[key as keyof typeof s] ?? key;
  return (
    <>
      <h2>{s.title}</h2>
      <p>{s.help}</p>
      <p className="hint">{s.scope}</p>
      <button
        className="button"
        disabled={busy}
        onClick={() => void perform(() => refresh())}
      >
        {busy ? s.working : s.refresh}
      </button>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {!selected ? (
        <>
          {!attempts.length && <p>{s.empty}</p>}
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{s.request}</th>
                  <th>{s.operation}</th>
                  <th>{s.status}</th>
                  <th>{s.action}</th>
                </tr>
              </thead>
              <tbody>
                {attempts.map((item) => (
                  <tr key={`${item.kind}/${item.id}`}>
                    <td>{item.id}</td>
                    <td>{item.operation}</td>
                    <td>{item.resolved ? s.resolved : item.status}</td>
                    <td>
                      <button
                        className="button"
                        disabled={busy}
                        onClick={() => choose(item)}
                      >
                        {s.inspect}
                      </button>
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
              onClick={() =>
                void perform(() => refresh(Math.max(0, offset - 50)))
              }
            >
              {s.previous}
            </button>
            <button
              className="button"
              disabled={busy || attempts.length < 50}
              onClick={() => void perform(() => refresh(offset + 50))}
            >
              {s.next}
            </button>
          </div>
        </>
      ) : (
        <>
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              setSelected(null);
              setEvidence(null);
              setConfirmed(false);
            }}
          >
            {s.back}
          </button>
          <dl className="sacco-facts">
            {[
              [s.request, selected.id],
              [s.operation, selected.operation],
              [s.status, selected.status],
              [s.actor, selected.actor],
              [s.engineUser, selected.engine_user],
              [s.date, selected.date],
            ].map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          {selected.resolved && <p>{s.resolved}</p>}
          {review && (
            <>
              <h3>
                {review.decision
                  ? review.decision.approved
                    ? s.resolved
                    : s.rejected
                  : s.pending}
              </h3>
              <p>{review.note}</p>
              <dl className="sacco-facts">
                {Object.entries(review.evidence).map(([key, value]) => (
                  <div key={key}>
                    <dt>{label(key)}</dt>
                    <dd>
                      {key === 'processing_result' && value === 'not_reported'
                        ? s.notReported
                        : value}
                    </dd>
                  </div>
                ))}
              </dl>
              {review.decision && <p>{review.decision.note}</p>}
            </>
          )}
          {!selected.resolved && (
            <>
              <form onSubmit={(e) => void load(e)}>
                <label>
                  {s.audit}
                  <input
                    required
                    pattern="[1-9][0-9]{0,18}"
                    value={audit}
                    disabled={busy || !!review?.can_check}
                    onChange={(e) => {
                      setAudit(e.target.value);
                      setEvidence(null);
                      setConfirmed(false);
                    }}
                  />
                </label>
                <button className="button" disabled={busy}>
                  {s.load}
                </button>
              </form>
              {evidence && (
                <>
                  <h3>{s.evidence}</h3>
                  <dl className="sacco-facts">
                    {Object.entries(evidence.proof).map(([key, value]) => (
                      <div key={key}>
                        <dt>{label(key)}</dt>
                        <dd>
                          {key === 'processing_result' &&
                          value === 'not_reported'
                            ? s.notReported
                            : value}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <pre className="sacco-evidence">
                    {JSON.stringify(evidence.command, null, 2)}
                  </pre>
                </>
              )}
              {(canPrepare || review?.can_check) && (
                <>
                  <label>
                    {s.note}
                    <textarea
                      maxLength={500}
                      required
                      value={note}
                      disabled={busy}
                      onChange={(e) => setNote(e.target.value)}
                    />
                  </label>
                  <label className="sacco-attestation">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      disabled={busy || !evidence}
                      onChange={(e) => setConfirmed(e.target.checked)}
                    />
                    {s.confirm}
                  </label>
                  {canPrepare && (
                    <button
                      className="button primary"
                      disabled={busy || !evidence || !confirmed || !note.trim()}
                      onClick={() => void submit()}
                    >
                      {s.submit}
                    </button>
                  )}
                  {review?.can_check && (
                    <>
                      <button
                        className="button primary"
                        disabled={
                          busy ||
                          !evidence ||
                          !confirmed ||
                          !note.trim() ||
                          evidence.evidenceHash !== review.evidence_hash
                        }
                        onClick={() => void submit(true)}
                      >
                        {s.approve}
                      </button>{' '}
                      <button
                        className="button"
                        disabled={busy || !note.trim()}
                        onClick={() => void submit(false)}
                      >
                        {s.reject}
                      </button>
                    </>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
export default function TransactionReconciliation({ org }: { org: string }) {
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
      {open && <Desk org={org} />}
    </section>
  );
}
