import { useEffect, useRef, useState } from 'react';
import { api, type KycNativeReceipt, type KycScope } from '@yapesa/api-client';
import { kycText as s } from '@yapesa/i18n';
export default function KycNativeSync({
  scope,
  submission,
}: {
  scope: KycScope;
  submission: string;
}) {
  const [receipt, setReceipt] = useState<KycNativeReceipt | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  async function run(sync: boolean) {
    const n = ++serial.current;
    setBusy(true);
    setError('');
    try {
      const r = sync
        ? await api.kycNativeSync(scope, submission)
        : await api.kycNativeStatus(scope, submission);
      if (n === serial.current) setReceipt(r);
    } catch {
      if (n === serial.current) {
        setReceipt(null);
        setError(s.nativeError);
      }
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  return (
    <section aria-label={s.nativeTitle}>
      <h4>{s.nativeTitle}</h4>
      <p>{s.nativeHelp}</p>
      {error && <p role="alert">{error}</p>}
      <button
        className="button"
        disabled={busy}
        onClick={() => void run(false)}
      >
        {s.nativeRefresh}
      </button>
      {receipt && (
        <>
          <p role="status">{s.nativeStates[receipt.status]}</p>
          {receipt.observed_at && <p>{receipt.observed_at}</p>}
          {receipt.status === 'unconfirmed' || receipt.can_dispatch ? (
            <button
              className="button"
              disabled={busy}
              onClick={() => void run(true)}
            >
              {receipt.status === 'unconfirmed'
                ? s.nativeReconcile
                : s.nativeSend}
            </button>
          ) : receipt.status === 'not_sent' ? (
            <p>{s.nativeReviewer}</p>
          ) : null}
        </>
      )}
    </section>
  );
}
