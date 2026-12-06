import { test } from 'node:test';
import assert from 'node:assert/strict';
import fc from 'fast-check';
import {
  snapshotColumns,
  parseAccountSnapshot as parse,
  reconcileAccountSnapshots as compare,
  formatSnapshotAmount as format,
} from '../src/import-reconciliation.js';

const csv = (...rows: string[]) =>
  snapshotColumns.join(',') + '\r\n' + rows.join('\r\n') + '\r\n';
const savings = (
  ref: string,
  balance = '1.00',
  currency = 'UGX',
  digits = '2',
  status = 'active',
) => `${ref},savings,${currency},${digits},${status},${balance},,,,,`;
const loan = (
  balance = '12.34',
  principal = '10.00',
  interest = '1.00',
  fees = '0.34',
  penalties = '1.00',
  overpayment = '0.00',
) =>
  `L1,loan,UGX,2,active,${balance},${principal},${interest},${fees},${penalties},${overpayment}`;

test('preserves source precision, 64-bit references, negative balances and separate overpayments', () => {
  const a = parse(
    csv(
      savings('9007199254740993', '-12.34'),
      loan('0.00', '0.00', '0.00', '0.00', '0.00', '212331.60'),
    ),
  );
  assert.deepEqual(a.issues, []);
  const result = compare(a, a);
  assert.equal(result.matches, true);
  assert.equal(result.negativeSavings, 1);
  assert.equal(result.controls[0]!.source[0], -1234n);
  assert.equal(result.controls[1]!.source[5], 21233160n);
});

test('does not accept offsetting account errors even with identical aggregate totals', () => {
  const result = compare(
    parse(csv(savings('A', '10.00'), savings('B', '20.00'))),
    parse(csv(savings('A', '11.00'), savings('B', '19.00'))),
  );
  assert.equal(result.matches, false);
  assert.equal(result.differences.length, 2);
  assert.equal(result.controls[0]!.source[0], result.controls[0]!.target[0]);
});

test('compares all components even when outstanding total remains equal', () => {
  const result = compare(
    parse(csv(loan())),
    parse(csv(loan('12.34', '9.00', '2.00'))),
  );
  assert.equal(result.differences[0]!.reason, 'amount_changed');
});

test('blocks ambiguous references, invalid components, precision loss, and unexpected columns', () => {
  for (const input of [
    csv(savings('A'), savings('A')),
    csv(loan('1.00')),
    csv(savings('A', '1.001')),
    csv(savings('A', '1e3')),
    csv(savings('A', '1,000')),
    csv(loan('12.34', '-10.00')),
    csv(savings('=CMD')),
    csv(savings('A').replace(/,$/, ',1')),
  ]) {
    const parsed = parse(input);
    assert.ok(parsed.issues.length);
    assert.throws(() => compare(parsed, parse(csv(savings('B')))), /Resolve/);
  }
  assert.throws(
    () => parse(csv(savings('A')).replace('source_ref', 'customer_name')),
    /columns/,
  );
  assert.throws(() => parse(snapshotColumns.join(',')), /no accounts/);
});

test('reports missing/extra accounts and currency/precision/status differences without combining currencies', () => {
  const result = compare(
    parse(csv(savings('A'), savings('B'), savings('C'), savings('D'))),
    parse(
      csv(
        savings('A', '1.00', 'USD'),
        savings('B', '1', 'UGX', '0'),
        savings('C', '1.00', 'UGX', '2', 'closed'),
        savings('E'),
      ),
    ),
  );
  assert.deepEqual(
    result.differences.map((d) => d.reason),
    [
      'currency_or_precision_changed',
      'currency_or_precision_changed',
      'status_changed',
      'missing_in_rehearsal',
      'extra_in_rehearsal',
    ],
  );
  assert.equal(result.controls.length, 3);
});

test('strict CSV handles BOM, quotes and CRLF but rejects broken or excessive input', () => {
  assert.equal(
    parse('\uFEFF' + csv(savings('A').replace('A,', '"A",'))).accounts.length,
    1,
  );
  for (const row of ['"A"bad,savings', 'A"x,savings', '"unclosed'])
    assert.throws(() => parse(csv(row)), /quot/);
  assert.ok(
    parse(csv(savings('A').replace('active', '"active\nclosed"'))).issues
      .length,
  );
  assert.throws(() => parse(csv(savings('A'.repeat(257)))), /limit/);
  assert.throws(
    () => parse(csv(...Array<string>(20001).fill(savings('A')))),
    /20,000/,
  );
});

test('decimal round trips remain exact across supported scales and large signed balances', () => {
  fc.assert(
    fc.property(
      fc.bigInt({ min: -(10n ** 24n), max: 10n ** 24n }),
      fc.integer({ min: 0, max: 6 }),
      (value, digits) => {
        const a = parse(
          csv(savings('A', format(value, digits), 'UGX', String(digits))),
        );
        assert.deepEqual(a.issues, []);
        assert.equal(a.accounts[0]!.amounts[0], value);
        assert.equal(compare(a, a).matches, true);
      },
    ),
    { numRuns: 300 },
  );
});
