import { useEffect, useRef, useState } from 'react';
import { api, type SaccoJson } from '@yapesa/api-client';
import { saccoTellerText as s } from '@yapesa/i18n';
export default function CashCustody({
  org,
  teller,
  cashier,
  reference,
}: {
  org: string;
  teller: string;
  cashier: string;
  reference: string;
}) {
  const match = /^(savings|loan):([1-9]\d{0,18})$/.exec(reference);
  const [result, setResult] = useState<Record<string, SaccoJson> | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const serial = useRef(0);
  useEffect(
    () => () => {
      serial.current++;
    },
    [],
  );
  if (!match) return null;
  async function load() {
    if (!match) return;
    const n = ++serial.current;
    setBusy(true);
    setError(false);
    setResult(null);
    try {
      const r = await api.saccoCashCustody(
        org,
        teller,
        cashier,
        match[1] as 'savings' | 'loan',
        match[2]!,
      );
      if (n === serial.current) {
        if (
          !r ||
          typeof r !== 'object' ||
          Array.isArray(r) ||
          r['source_contract'] !== 'verified-native-cash-custody-v1' ||
          typeof r['belongs_to_drawer'] !== 'boolean'
        )
          throw Error('Missing verified evidence');
        setResult(r);
      }
    } catch {
      if (n === serial.current) setError(true);
    } finally {
      if (n === serial.current) setBusy(false);
    }
  }
  return (
    <div>
      <button className="button" disabled={busy} onClick={() => void load()}>
        {busy ? s.working : s.custody}
      </button>
      {error && <p role="alert">{s.custodyError}</p>}
      {result && (
        <section aria-label={s.custodyTitle}>
          <p>
            {result['belongs_to_drawer'] ? s.custodyMatch : s.custodyMismatch}
          </p>
          <p
            role={result['admission_status'] === 'matched' ? 'status' : 'alert'}
          >
            {result['admission_status'] === 'matched'
              ? s.admissionMatched
              : result['admission_status'] === 'other_drawer'
                ? s.admissionOther
                : result['admission_status'] === 'ambiguous' ||
                    result['admission_status'] === 'conflict'
                  ? s.admissionConflict
                  : s.admissionMissing}
          </p>
          <dl>
            {[
              [s.custodyMaker, result['maker_name']],
              [s.custodyChecker, result['checker_name']],
              [s.amount, result['amount']],
              [s.currency, result['currency']],
              [s.date, result['day']],
              [s.custodyReference, result['evidence_hash']],
            ].map(([label, value]) => (
              <div key={String(label)}>
                <dt>{String(label)}</dt>
                <dd>{typeof value === 'string' ? value : ''}</dd>
              </div>
            ))}
          </dl>
          <p>{s.custodyLimit}</p>
        </section>
      )}
    </div>
  );
}
