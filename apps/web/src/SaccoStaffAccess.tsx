import { useRef, useEffect, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type AdminWorkspace,
  type SaccoList,
  type SaccoStaffJob,
  type SaccoStaffPlan,
  type SaccoStaffRole,
} from '@yapesa/api-client';
import { saccoStaffText as s } from '@yapesa/i18n';
const roles: SaccoStaffRole[] = [
  'manager',
  'accountant',
  'loan_officer',
  'teller',
  'field_officer',
];
function AccessForm({
  people,
  organisations,
}: {
  people: AdminWorkspace['people'];
  organisations: SaccoList;
}) {
  const [jobs, setJobs] = useState<SaccoStaffJob[] | null>(null),
    [org, setOrg] = useState(''),
    [person, setPerson] = useState(''),
    [office, setOffice] = useState(''),
    [staff, setStaff] = useState(''),
    [desired, setDesired] = useState<SaccoStaffRole[]>([]),
    [reason, setReason] = useState(''),
    [pending, setPending] = useState<SaccoStaffPlan | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState('');
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function perform(task: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await task();
    } catch {
      if (active.current) setError(s.error);
    } finally {
      if (active.current) setBusy(false);
    }
  }
  async function save(plan: SaccoStaffPlan) {
    try {
      const result = await api.saccoStaffQueue(org, plan);
      if (!active.current) return;
      setPending(null);
      setSaved(result.id);
      setJobs(await api.saccoStaffJobs());
    } catch (e) {
      if (
        active.current &&
        e instanceof ClientError &&
        e.status >= 400 &&
        e.status < 500
      )
        setPending(null);
      throw e;
    }
  }
  const disabled = busy || !!pending;
  return (
    <>
      <h3>{s.title}</h3>
      <p>{s.help}</p>
      <p>{s.mapping}</p>
      <button
        className="button"
        disabled={busy}
        onClick={() =>
          void perform(async () => {
            const next = await api.saccoStaffJobs();
            if (active.current) setJobs(next);
          })
        }
      >
        {s.load}
      </button>
      {error && <p role="alert">{error}</p>}
      {saved && (
        <p role="status">
          {s.saved}: {saved}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const plan = {
            request_id: newTransactionId(),
            person,
            office,
            staff,
            roles: desired,
            reason,
          };
          setPending(plan);
          void perform(() => save(plan));
        }}
      >
        <label>
          {s.org}
          <select
            aria-label={s.org}
            required
            disabled={disabled}
            value={org}
            onChange={(e) => setOrg(e.target.value)}
          >
            <option value="">Select…</option>
            {organisations.map((o) => (
              <option key={o.id} value={o.id}>
                {o.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {s.person}
          <select
            aria-label={s.person}
            required
            disabled={disabled}
            value={person}
            onChange={(e) => setPerson(e.target.value)}
          >
            <option value="">Select…</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          {s.office}
          <input
            required
            disabled={disabled}
            value={office}
            inputMode="numeric"
            pattern="[1-9][0-9]{0,18}"
            maxLength={19}
            onChange={(e) => setOffice(e.target.value)}
          />
        </label>
        <label>
          {s.staff}
          <input
            required
            disabled={disabled}
            value={staff}
            inputMode="numeric"
            pattern="[1-9][0-9]{0,18}"
            maxLength={19}
            onChange={(e) => setStaff(e.target.value)}
          />
        </label>
        <fieldset disabled={disabled}>
          <legend>{s.roles}</legend>
          {roles.map((role) => (
            <label key={role}>
              <input
                type="checkbox"
                checked={desired.includes(role)}
                onChange={(e) =>
                  setDesired(
                    roles.filter((r) =>
                      r === role ? e.target.checked : desired.includes(r),
                    ),
                  )
                }
              />
              {s.roleLabels[role]}
            </label>
          ))}
        </fieldset>
        <label>
          {s.reason}
          <input
            required
            disabled={disabled}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <button className="button primary" disabled={disabled}>
          {busy ? s.working : s.queue}
        </button>
      </form>
      {pending && (
        <>
          <p>
            {s.reference}: {pending.request_id}
          </p>
          <button
            className="button"
            disabled={busy}
            onClick={() => void perform(() => save(pending))}
          >
            {s.retry}
          </button>
        </>
      )}
      {jobs?.length === 0 && <p>{s.empty}</p>}
      {jobs?.map((job) => (
        <section key={job.id} className="board-source">
          <h4>{people.find((p) => p.id === job.person)?.name ?? job.person}</h4>
          <p>
            {organisations.find((o) => o.id === job.organisation)?.name ??
              job.organisation}
          </p>
          <p>
            {s.reference}: {job.id}
          </p>
          <p>
            {s[job.status]} ·{' '}
            {job.roles.map((r) => s.roleLabels[r]).join(', ') || '—'}
          </p>
          <p>{job.reason}</p>
          {job.status !== 'completed' && (
            <button
              className="button"
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await api.saccoStaffRun(job.id);
                  const next = await api.saccoStaffJobs();
                  if (active.current) setJobs(next);
                })
              }
            >
              {s.run}
            </button>
          )}
        </section>
      ))}
    </>
  );
}
export default function SaccoStaffAccess(props: {
  people: AdminWorkspace['people'];
  organisations: SaccoList;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-label={s.title}>
      <button
        className="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? s.close : s.title}
      </button>
      {open && <AccessForm {...props} />}
    </section>
  );
}
