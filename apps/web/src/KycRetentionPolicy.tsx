import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type KycPolicyCommand,
  type KycRetentionPolicy as Policy,
} from '@yapesa/api-client';
import { kycRetentionText as s } from '@yapesa/i18n';
function PolicyForm({ org }: { org: string }) {
  const [current, setCurrent] = useState<Policy | null | undefined>(),
    [days, setDays] = useState(''),
    [reference, setReference] = useState(''),
    [reason, setReason] = useState(''),
    [attested, setAttested] = useState(false),
    [pending, setPending] = useState<KycPolicyCommand | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function act(task: (n: number) => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    try {
      await task(n);
    } catch {
      if (n === serial.current) setError(s.error);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function load(n: number) {
    const p = await api.kycRetentionPolicy(org);
    if (n === serial.current) {
      setCurrent(p);
      setAttested(false);
    }
  }
  async function send(body: KycPolicyCommand, n: number) {
    try {
      await api.kycSetRetentionPolicy(org, body);
      if (n !== serial.current) return;
      setPending(null);
      setDays('');
      setReference('');
      setReason('');
      setAttested(false);
      await load(n);
    } catch (e) {
      if (
        n === serial.current &&
        e instanceof ClientError &&
        e.status >= 400 &&
        e.status < 500 &&
        e.status !== 429
      )
        setPending(null);
      throw e;
    }
  }
  return (
    <section className="panel" aria-label={s.policyTitle}>
      <p>{s.policyHelp}</p>
      {error && <p role="alert">{error}</p>}
      <button
        className="button"
        disabled={busy || !!pending}
        onClick={() => void act(load)}
      >
        {s.load}
      </button>
      {current === null && <p>{s.noPolicy}</p>}
      {current && (
        <div>
          <h4>{s.currentPolicy}</h4>
          <p>
            {current.policy_reference} · {current.minimum_days} ·{' '}
            {current.recorded_at}
          </p>
        </div>
      )}
      {pending && (
        <p role="status">
          {s.pending}
          <button
            className="button"
            disabled={busy}
            onClick={() => void act((n) => send(pending, n))}
          >
            {s.retry}
          </button>
          <button
            className="button"
            disabled={busy}
            onClick={() => {
              setPending(null);
              setCurrent(undefined);
              setAttested(false);
            }}
          >
            {s.clear}
          </button>
        </p>
      )}
      {current !== undefined && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!attested || !/^\d{1,5}$/.test(days)) return;
            const body: KycPolicyCommand = {
              request_id: newTransactionId(),
              minimum_days: Number(days),
              policy_reference: reference,
              reason,
              policy_attested: true,
            };
            setPending(body);
            void act((n) => send(body, n));
          }}
        >
          <fieldset disabled={busy || !!pending}>
            <legend>{s.policyTitle}</legend>
            <label>
              {s.reference}
              <input
                aria-label={s.reference}
                required
                maxLength={500}
                value={reference}
                onChange={(e) => {
                  setReference(e.target.value);
                  setAttested(false);
                }}
              />
            </label>
            <label>
              {s.days}
              <input
                aria-label={s.days}
                type="number"
                min={0}
                max={36500}
                step={1}
                required
                value={days}
                onChange={(e) => {
                  setDays(e.target.value);
                  setAttested(false);
                }}
              />
            </label>
            <label>
              {s.reason}
              <textarea
                aria-label={s.reason}
                required
                maxLength={500}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <p>{s.reasonHelp}</p>
            <label>
              <input
                type="checkbox"
                required
                checked={attested}
                onChange={(e) => setAttested(e.target.checked)}
              />
              {s.attest}
            </label>
            <button className="button" disabled={!attested} type="submit">
              {s.savePolicy}
            </button>
          </fieldset>
        </form>
      )}
    </section>
  );
}
export default function KycRetentionPolicy({
  organisations,
}: {
  organisations: { id: string; name: string }[];
}) {
  const [open, setOpen] = useState(false),
    [org, setOrg] = useState('');
  return (
    <section>
      <button
        className="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setOrg('');
        }}
      >
        {open ? s.policyClose : s.policyOpen}
      </button>
      {open && (
        <>
          <label>
            {s.org}
            <select
              aria-label={s.org}
              value={org}
              onChange={(e) => setOrg(e.target.value)}
            >
              <option value="">—</option>
              {organisations.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.name}
                </option>
              ))}
            </select>
          </label>
          {org && <PolicyForm key={org} org={org} />}
        </>
      )}
    </section>
  );
}
