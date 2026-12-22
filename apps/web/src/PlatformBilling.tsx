import { useRef, useState, type FormEvent } from 'react';
import { api, newTransactionId } from '@yapesa/api-client';
import { formatSnapshotAmount } from './import-reconciliation';

export default function PlatformBilling() {
  const [data, setData] = useState<Awaited<ReturnType<typeof api.billing>>>();
  const [organisation, setOrganisation] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ key: string; id: string }>(undefined);
  const customer = data?.organisations.find(({ id }) => id === organisation);

  async function update(action?: () => Promise<void>) {
    setError('');
    setBusy(true);
    try {
      await action?.();
      setData(await api.billing());
    } catch {
      setError(
        'Billing could not be updated. Reload to check the current records before issuing another invoice.',
      );
    } finally {
      setBusy(false);
    }
  }

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!customer) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const value = String(fields.get('amount')).trim();
    const [whole = '', fraction = ''] = value.split('.');
    if (
      !/^(0|[1-9]\d{0,18})(\.\d{1,4})?$/.test(value) ||
      fraction.length > customer.minor_digits
    ) {
      setError('Enter an amount using the currency’s allowed decimal places.');
      return;
    }
    const amount = BigInt(whole + fraction.padEnd(customer.minor_digits, '0'));
    if (amount < 1n || amount > 9223372036854775807n) {
      setError('Enter a positive amount within the supported range.');
      return;
    }
    const invoice = {
      organisation: customer.id,
      amount_minor: amount.toString(),
      description: String(fields.get('description')).trim(),
      due_on: String(fields.get('due')),
    };
    const key = JSON.stringify(invoice);
    if (pending.current?.key !== key)
      pending.current = { key, id: newTransactionId() };
    const id = pending.current.id;
    void update(async () => {
      await api.issueInvoice({ ...invoice, id });
      pending.current = undefined;
      form.reset();
      setOrganisation('');
    });
  }

  return (
    <details>
      <summary>Billing</summary>
      <p>
        Issue organisation invoices and record full payments received outside
        Yapesa.
      </p>
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() => void update()}
      >
        {data ? 'Reload billing' : 'Load billing'}
      </button>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <form onSubmit={issue}>
            <fieldset disabled={busy}>
              <legend>Issue invoice</legend>
              <label>
                Organisation
                <select
                  value={organisation}
                  onChange={(event) => setOrganisation(event.target.value)}
                  required
                >
                  <option value="">Select an organisation</option>
                  {data.organisations.map((org) => (
                    <option key={org.id} value={org.id}>
                      {org.name} ({org.currency})
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Amount {customer?.currency}
                <input
                  name="amount"
                  inputMode="decimal"
                  maxLength={24}
                  required
                />
              </label>
              <label>
                Description
                <input name="description" maxLength={400} required />
              </label>
              <label>
                Due date
                <input name="due" type="date" required />
              </label>
              <button className="button primary" disabled={!customer}>
                Issue invoice
              </button>
            </fieldset>
          </form>
          <h3>Invoices</h3>
          {data.invoices.length === 0 && <p>No invoices issued.</p>}
          <ul>
            {data.invoices.map((invoice) => (
              <li key={invoice.id}>
                <p>
                  {invoice.organisation} · {invoice.currency}{' '}
                  {formatSnapshotAmount(
                    BigInt(invoice.amount_minor),
                    invoice.minor_digits,
                  )}{' '}
                  · Due {invoice.due_on}
                </p>
                <p>{invoice.description}</p>
                <p>Invoice {invoice.id}</p>
                {invoice.payment_reference ? (
                  <p>Paid · {invoice.payment_reference}</p>
                ) : (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      const reference = String(
                        new FormData(event.currentTarget).get('reference'),
                      ).trim();
                      if (!reference) return;
                      void update(async () => {
                        await api.settleInvoice(invoice.id, reference);
                      });
                    }}
                  >
                    <label>
                      Payment reference
                      <input
                        name="reference"
                        maxLength={150}
                        required
                        disabled={busy}
                      />
                    </label>
                    <button className="button" disabled={busy}>
                      Record full payment
                    </button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </details>
  );
}
