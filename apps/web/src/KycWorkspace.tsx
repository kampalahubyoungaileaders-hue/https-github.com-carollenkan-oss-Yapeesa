import KycRetention from './KycRetention';
import KycNativeSync from './KycNativeSync';
import { useEffect, useRef, useState } from 'react';
import {
  api,
  ClientError,
  newTransactionId,
  type KycCategory,
  type KycDetail,
  type KycList,
  type KycProfile,
  type KycScope,
  type KycSubmit,
  type KycUpload,
} from '@yapesa/api-client';
import { kycText as s } from '@yapesa/i18n';

type Pending =
  { kind: 'upload'; body: KycUpload } | { kind: 'submit'; body: KycSubmit };
const initial = {
  identity_type: 'national_id',
  identity_number: '',
  address: '',
  town: '',
  country: 'UG',
  name: '',
  phone: '',
  relationship: '',
};
function KycForm({ scope }: { scope: KycScope }) {
  const [rows, setRows] = useState<KycList | null>(null),
    [fields, setFields] = useState(initial),
    [file, setFile] = useState<File | null>(null),
    [category, setCategory] = useState<KycCategory>('identity_front'),
    [expires, setExpires] = useState(''),
    [selected, setSelected] = useState<string[]>([]),
    [consent, setConsent] = useState(false),
    [kinConsent, setKinConsent] = useState(false),
    [pending, setPending] = useState<Pending | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [message, setMessage] = useState(''),
    [detail, setDetail] = useState<KycDetail | null>(null),
    [confirmed, setConfirmed] = useState(false),
    [note, setNote] = useState('');
  const serial = useRef(0),
    fileInput = useRef<HTMLInputElement>(null);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function load(n: number) {
    setDetail(null);
    setConfirmed(false);
    setNote('');
    const data = await api.kycList(scope);
    if (n === serial.current) {
      setRows(data);
      setSelected([]);
    }
  }
  async function act(task: (n: number) => Promise<void>) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await task(n);
    } catch {
      if (n === serial.current) setError(s.error);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  async function send(p: Pending, n: number) {
    try {
      if (p.kind === 'upload') await api.kycUpload(scope, p.body);
      else await api.kycSubmit(scope, p.body);
      if (n !== serial.current) return;
      setPending(null);
      setFile(null);
      if (fileInput.current) fileInput.current.value = '';
      if (p.kind === 'submit') {
        setFields(initial);
        setConsent(false);
        setKinConsent(false);
      }
      setMessage(s.saved);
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
  async function upload(n: number) {
    if (
      !file ||
      file.size < 1 ||
      file.size > 524288 ||
      !['application/pdf', 'image/png', 'image/jpeg'].includes(file.type)
    ) {
      setError(s.fileError);
      return;
    }
    const content = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(Error('Unable to read file'));
      reader.onload = () => {
        const result = reader.result;
        if (typeof result !== 'string') reject(Error('Invalid file'));
        else resolve(result.slice(result.indexOf(',') + 1));
      };
      reader.readAsDataURL(file);
    });
    if (n !== serial.current) return;
    const p: Pending = {
      kind: 'upload',
      body: {
        request_id: newTransactionId(),
        category,
        mime: file.type,
        content,
        expires: expires || null,
      },
    };
    setPending(p);
    await send(p, n);
  }
  async function download(id: string) {
    await act(async (n) => {
      const doc = await api.kycDocument(scope, id);
      if (n !== serial.current) return;
      const bytes = Uint8Array.from(atob(doc.content), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: doc.mime })),
        a = document.createElement('a');
      a.href = url;
      a.download = doc.filename;
      a.click();
      URL.revokeObjectURL(url);
    });
  }
  const disabled = busy || !!pending;
  return (
    <section className="panel kyc-workspace">
      {scope.client && <KycRetention scope={scope} />}
      <p>{scope.client ? s.staffHelp : s.help}</p>
      <p>{s.privateHelp}</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      <button
        className="button"
        disabled={disabled}
        onClick={() => void act(load)}
      >
        {busy ? s.working : s.refresh}
      </button>
      {pending && (
        <div role="status">
          <p>{s.pending}</p>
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
              setRows(null);
              setDetail(null);
            }}
          >
            {s.abandon}
          </button>
        </div>
      )}
      {rows && (
        <>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void act(upload);
            }}
          >
            <fieldset disabled={disabled}>
              <legend>{s.document}</legend>
              <label>
                {s.category}
                <select
                  aria-label={s.category}
                  value={category}
                  onChange={(e) => setCategory(e.target.value as KycCategory)}
                >
                  {Object.entries(s.categories).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {s.document}
                <input
                  ref={fileInput}
                  aria-label={s.document}
                  type="file"
                  accept="application/pdf,image/png,image/jpeg"
                  required
                  onChange={(e) => setFile(e.target.files?.[0] ?? null)}
                />
              </label>
              <label>
                {s.expires}
                <input
                  aria-label={s.expires}
                  type="date"
                  value={expires}
                  onChange={(e) => setExpires(e.target.value)}
                />
              </label>
              <button className="button" type="submit" disabled={!file}>
                {s.upload}
              </button>
            </fieldset>
          </form>
          <h3>{s.documents}</h3>
          <p>{s.chooseDocuments}</p>
          {!rows.documents.length && <p>{s.noDocuments}</p>}
          {rows.documents.map((d) => (
            <div key={d.id} className="kyc-evidence">
              <label>
                <input
                  type="checkbox"
                  disabled={disabled || d.removed}
                  checked={selected.includes(d.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...selected, d.id]
                        : selected.filter((id) => id !== d.id),
                    )
                  }
                />
                {s.categories[d.category]} · {d.recorded_at}
                {d.expires ? ` · ${d.expires}` : ''}
              </label>
              <code>{d.hash}</code>
              {d.removed ? (
                <p>{s.removed}</p>
              ) : (
                <button
                  className="button"
                  disabled={busy}
                  onClick={() => void download(d.id)}
                >
                  {s.download}
                </button>
              )}
            </div>
          ))}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (
                !consent ||
                !kinConsent ||
                selected.length < 1 ||
                selected.length > 5
              )
                return;
              const profile: KycProfile = {
                identity_type:
                  fields.identity_type as KycProfile['identity_type'],
                identity_number: fields.identity_number,
                address: fields.address,
                town: fields.town,
                country: fields.country,
                next_of_kin: {
                  name: fields.name,
                  phone: fields.phone,
                  relationship: fields.relationship,
                  consent: true,
                },
                consent: true,
              };
              const p: Pending = {
                kind: 'submit',
                body: {
                  request_id: newTransactionId(),
                  documents: [...selected].sort(),
                  profile,
                },
              };
              setPending(p);
              void act((n) => send(p, n));
            }}
          >
            <fieldset disabled={disabled}>
              <legend>{s.profile}</legend>
              <label>
                {s.identity_type}
                <select
                  aria-label={s.identity_type}
                  value={fields.identity_type}
                  onChange={(e) =>
                    setFields({ ...fields, identity_type: e.target.value })
                  }
                >
                  {Object.entries(s.types).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {(
                [
                  'identity_number',
                  'address',
                  'town',
                  'country',
                  'name',
                  'phone',
                  'relationship',
                ] as const
              ).map((k) => (
                <label key={k}>
                  {s[k]}
                  <input
                    aria-label={s[k]}
                    type={k === 'phone' ? 'tel' : 'text'}
                    required
                    autoComplete="off"
                    maxLength={
                      k === 'address'
                        ? 500
                        : k === 'country'
                          ? 2
                          : k === 'name'
                            ? 150
                            : k === 'phone'
                              ? 16
                              : k === 'town'
                                ? 100
                                : 80
                    }
                    pattern={
                      k === 'country'
                        ? '[A-Z]{2}'
                        : k === 'phone'
                          ? '[+][1-9][0-9]{6,14}'
                          : undefined
                    }
                    value={fields[k]}
                    onChange={(e) =>
                      setFields({
                        ...fields,
                        [k]:
                          k === 'country'
                            ? e.target.value.toUpperCase()
                            : e.target.value,
                      })
                    }
                  />
                </label>
              ))}
              <label>
                <input
                  type="checkbox"
                  required
                  checked={consent}
                  onChange={(e) => setConsent(e.target.checked)}
                />
                {scope.client ? s.staffConsent : s.consent}
              </label>
              <label>
                <input
                  type="checkbox"
                  required
                  checked={kinConsent}
                  onChange={(e) => setKinConsent(e.target.checked)}
                />
                {s.kinConsent}
              </label>
              <button
                className="button"
                type="submit"
                disabled={
                  !consent ||
                  !kinConsent ||
                  selected.length < 1 ||
                  selected.length > 5 ||
                  !rows.documents.some(
                    (d) =>
                      selected.includes(d.id) &&
                      d.category === 'identity_front' &&
                      !d.removed,
                  )
                }
              >
                {s.submit}
              </button>
            </fieldset>
          </form>
          <h3>{s.submissions}</h3>
          {rows.submissions.map((row) => (
            <article className="kyc-evidence" key={row.id}>
              <p>
                {row.recorded_at} · {s.statuses[row.status]}
              </p>
              {row.note && <p>{row.note}</p>}
              <button
                className="button"
                disabled={disabled || row.status === 'evidence_removed'}
                onClick={() => {
                  setDetail(null);
                  setConfirmed(false);
                  setNote('');
                  void act(async (n) => {
                    const d = await api.kycDetail(scope, row.id);
                    if (n === serial.current) setDetail(d);
                  });
                }}
              >
                {s.view}
              </button>
            </article>
          ))}
        </>
      )}
      {detail && (
        <section aria-label={s.view}>
          <h3>{s.profile}</h3>
          <dl className="sacco-facts">
            {(
              [
                'identity_type',
                'identity_number',
                'address',
                'town',
                'country',
              ] as const
            ).map((k) => (
              <div key={k}>
                <dt>{s[k]}</dt>
                <dd>{detail.profile[k]}</dd>
              </div>
            ))}
            {(['name', 'phone', 'relationship'] as const).map((k) => (
              <div key={k}>
                <dt>{s[k]}</dt>
                <dd>{detail.profile.next_of_kin[k]}</dd>
              </div>
            ))}
          </dl>
          {detail.documents.map((id) => (
            <button
              className="button"
              key={id}
              disabled={busy}
              onClick={() => void download(id)}
            >
              {s.download} ·{' '}
              {rows?.documents.find((d) => d.id === id)
                ? s.categories[
                    rows.documents.find((d) => d.id === id)!.category
                  ]
                : id}
            </button>
          ))}
          {scope.client &&
            rows?.submissions.find((r) => r.id === detail.id)?.status ===
              'reviewed' && (
              <KycNativeSync
                key={detail.id}
                scope={scope}
                submission={detail.id}
              />
            )}
          {scope.client &&
            rows?.submissions.find((r) => r.id === detail.id)?.status ===
              'awaiting_review' && (
              <>
                {detail.current_evidence !== detail.evidence_hash && (
                  <p role="alert">{s.changed}</p>
                )}
                <label>
                  {s.note}
                  <textarea
                    aria-label={s.note}
                    disabled={busy}
                    maxLength={500}
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirmed}
                    onChange={(e) => setConfirmed(e.target.checked)}
                  />
                  {s.confirm}
                </label>
                {[true, false].map((approved) => (
                  <button
                    className="button"
                    key={String(approved)}
                    disabled={
                      busy ||
                      !note.trim() ||
                      (approved &&
                        (!confirmed ||
                          detail.current_evidence !== detail.evidence_hash))
                    }
                    onClick={() => {
                      const d = detail,
                        identity_confirmed = confirmed,
                        reviewNote = note;
                      setDetail(null);
                      setConfirmed(false);
                      setNote('');
                      void act(async (n) => {
                        await api.kycReview(scope, d.id, {
                          review_hash: d.review_hash,
                          approved,
                          note: reviewNote,
                          identity_confirmed,
                        });
                        if (n === serial.current) {
                          setMessage(s.saved);
                          await load(n);
                        }
                      });
                    }}
                  >
                    {approved ? s.approve : s.reject}
                  </button>
                ))}
              </>
            )}
        </section>
      )}
    </section>
  );
}
export default function KycWorkspace({
  org,
  staff = false,
}: {
  org: string;
  staff?: boolean;
}) {
  const [open, setOpen] = useState(false),
    [client, setClient] = useState(''),
    [active, setActive] = useState('');
  return (
    <section>
      <button
        className="button"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setActive('');
        }}
      >
        {open ? s.close : staff ? s.staffTitle : s.open}
      </button>
      {open && (
        <>
          {staff && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setActive(client);
              }}
            >
              <label>
                {s.client}
                <input
                  aria-label={s.client}
                  required
                  inputMode="numeric"
                  pattern="[1-9][0-9]{0,18}"
                  maxLength={19}
                  value={client}
                  onChange={(e) => {
                    setClient(e.target.value);
                    setActive('');
                  }}
                />
              </label>
              <button className="button" type="submit">
                {s.load}
              </button>
            </form>
          )}
          {(!staff || active) && (
            <KycForm
              key={`${org}/${active}`}
              scope={{ org, ...(staff ? { client: active } : {}) }}
            />
          )}
        </>
      )}
    </section>
  );
}
