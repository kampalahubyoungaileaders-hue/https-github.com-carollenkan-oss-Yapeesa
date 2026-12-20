import { createHmac } from 'node:crypto';
export const legacySnapshotHeader =
  'source_ref,account_type,currency,currency_digits,status,balance,principal,interest,fees,penalties,overpayment';
const tables = new Map([
  ['m_savings_account', 'savings'],
  ['m_loan', 'loan'],
] as const);
type Kind = 'savings' | 'loan';
function fail(): never {
  throw new Error(
    'Unsupported or inconsistent legacy account data; no snapshot accepted.',
  );
}

/** Statement boundaries only: never execute SQL or evaluate an expression. */
export async function* legacyStatements(chunks: AsyncIterable<string>) {
  let statement = '',
    quote = '',
    escaped = false,
    line = false,
    block = false,
    previous = '';
  let lineIgnored = false;
  let delimiter = ';',
    lineText = '',
    directive = false;
  let total = 0;
  for await (const chunk of chunks) {
    total += chunk.length;
    if (total > 256 * 1024 * 1024) fail();
    for (const c of chunk) {
      if (!directive && (quote || line || block)) lineIgnored = true;
      if (!lineIgnored) {
        lineText += c;
        if (lineText.length > 80) {
          if (directive) fail();
          lineIgnored = true;
          lineText = '';
        }
        const candidate = lineText.trimStart().toUpperCase();
        if (
          !directive &&
          candidate &&
          !('DELIMITER'.startsWith(candidate) || /^DELIMITER\s/.test(candidate))
        ) {
          lineIgnored = true;
          lineText = '';
        }
      }
      if (
        !lineIgnored &&
        !quote &&
        !line &&
        !block &&
        /^\s*DELIMITER\s/i.test(lineText)
      )
        directive = true;
      if (directive) {
        if (c === '\n') {
          const match = /^\s*DELIMITER\s+([;$/]{1,8})\s*$/i.exec(lineText);
          if (!match || !/^DELIMITER\s*$/i.test(stripLeading(statement).trim()))
            fail();
          delimiter = match[1]!;
          statement = '';
          lineText = '';
          previous = '';
          directive = false;
          lineIgnored = false;
        }
        continue;
      }
      if (c === '\n') {
        lineText = '';
        lineIgnored = false;
      }
      statement += c;
      if (statement.length > 8 * 1024 * 1024) fail();
      if (line) {
        if (c === '\n') line = false;
        previous = c;
        continue;
      }
      if (block) {
        if (previous === '*' && c === '/') block = false;
        previous = c;
        continue;
      }
      if (quote) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === quote) quote = '';
      } else if (c === "'" || c === '"' || c === '`') quote = c;
      else if ((previous === '-' && c === '-') || c === '#') line = true;
      else if (previous === '/' && c === '*') block = true;
      else if (c === delimiter.at(-1) && statement.endsWith(delimiter)) {
        yield statement;
        statement = '';
        previous = '';
        continue;
      }
      previous = c;
    }
  }
  if (quote || block || directive || delimiter !== ';') fail();
  if (stripLeading(statement).trim()) fail();
}
function stripLeading(input: string): string {
  let s = input;
  while (true) {
    s = s.trimStart();
    if (s.startsWith('--') || s.startsWith('#')) {
      const n = s.indexOf('\n');
      if (n < 0) return '';
      s = s.slice(n + 1);
    } else if (s.startsWith('/*')) {
      if (
        /^\/\*!\d*\s*(?:INSERT|UPDATE|DELETE|REPLACE|TRUNCATE|LOAD|CALL|DO|PREPARE|EXECUTE)\b/i.test(
          s,
        )
      )
        fail();
      const n = s.indexOf('*/');
      if (n < 0) fail();
      s = s.slice(n + 2);
    } else return s;
  }
}
function columns(statement: string, start: number): string[] {
  const pieces: string[] = [];
  let part = '',
    depth = 0,
    quote = '',
    escaped = false;
  for (let i = start; i < statement.length; i++) {
    const c = statement[i]!;
    if (quote) {
      part += c;
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === quote) quote = '';
      continue;
    }
    if (c === "'" || c === '"' || c === '`') {
      quote = c;
      part += c;
    } else if (c === '(') {
      depth++;
      part += c;
    } else if (c === ')') {
      if (depth === 0) {
        pieces.push(part);
        break;
      }
      depth--;
      part += c;
    } else if (c === ',' && depth === 0) {
      pieces.push(part);
      part = '';
    } else part += c;
  }
  const result = pieces.flatMap((p) => {
    const m = /^\s*`([A-Za-z0-9_]+)`\s/.exec(p);
    return m ? [m[1]!] : [];
  });
  if (!result.length || new Set(result).size !== result.length) fail();
  return result;
}
export function* legacyInsertRows(
  s: string,
  start: number,
): Generator<(string | null)[]> {
  let p = start;
  const space = () => {
    while (/\s/.test(s[p] ?? '!')) p++;
  };
  const string = () => {
    let value = '';
    p++;
    while (p < s.length) {
      const c = s[p++]!;
      if (c === "'") {
        if (s[p] === "'") {
          p++;
          value += "'";
        } else return value;
      } else if (c === '\\') {
        const e = s[p++];
        if (e === undefined) fail();
        value +=
          (
            {
              '0': '\0',
              b: '\b',
              n: '\n',
              r: '\r',
              t: '\t',
              Z: '\x1a',
            } as Record<string, string>
          )[e] ?? e;
      } else value += c;
    }
    return fail();
  };
  const prefix = /(?:_binary|_utf8mb4|b)'/iy;
  while (true) {
    space();
    if (s[p++] !== '(') fail();
    const row: (string | null)[] = [];
    while (true) {
      space();
      let value: string | null;
      prefix.lastIndex = p;
      const m = prefix.exec(s);
      if (m) {
        p += m[0].length - 1;
        value = string();
      } else if (s[p] === "'") value = string();
      else {
        const begin = p;
        while (p < s.length && !/[\s,)]/.test(s[p]!)) p++;
        const token = s.slice(begin, p);
        if (token === 'NULL') value = null;
        else if (/^-?\d+(?:\.\d+)?$|^0x[0-9a-f]+$/i.test(token)) value = token;
        else fail();
      }
      row.push(value!);
      if (row.length > 500) fail();
      space();
      const delimiter = s[p++];
      if (delimiter === ')') break;
      if (delimiter !== ',') fail();
    }
    yield row;
    space();
    const delimiter = s[p++];
    if (delimiter === ';') {
      if (s.slice(p).trim()) fail();
      return;
    }
    if (delimiter !== ',') fail();
  }
}
function minor(value: string, digits: number): bigint {
  if (!/^-?(?:0|[1-9]\d{0,29})(?:\.\d+)?$/.test(value)) fail();
  const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
  if (fraction.length > digits && !/^0*$/.test(fraction.slice(digits))) fail();
  return (
    BigInt(whole + fraction.slice(0, digits).padEnd(digits, '0')) *
    (value.startsWith('-') ? -1n : 1n)
  );
}
export async function extractLegacyAccounts(
  chunks: AsyncIterable<string>,
  key: Uint8Array,
) {
  if (key.byteLength !== 32)
    throw new Error('A private 32-byte reference key is required.');
  const schemas = new Map<string, string[]>(),
    seen = new Set<string>(),
    rows: string[] = [];
  const nullDerived: Record<string, number> = {};
  let formatNormalizations = 0;
  const controls = new Map<
    string,
    {
      account_type: Kind;
      currency: string;
      digits: number;
      accounts: number;
      minor: bigint[];
    }
  >();
  for await (const raw of legacyStatements(chunks)) {
    // A snapshot dump must not silently omit incremental or unsupported DML.
    const s = stripLeading(raw);
    if (
      /^(?:UPDATE|DELETE|REPLACE|TRUNCATE|LOAD|CALL|DO|PREPARE|EXECUTE)\b/i.test(
        s,
      )
    )
      fail();
    if (/^DELIMITER\b/i.test(s)) fail();
    const create =
      /^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?`([A-Za-z0-9_]+)`\s*\(/i.exec(s);
    const createdTable = create?.[1]?.toLowerCase();
    if (create && createdTable && tables.has(createdTable as 'm_loan')) {
      if (schemas.has(createdTable)) fail();
      schemas.set(createdTable, columns(s, create[0].length));
      continue;
    }
    const insert = /^INSERT INTO\s+`([A-Za-z0-9_]+)`\s+VALUES\s*/i.exec(s);
    if (!insert) {
      if (/^INSERT\b/i.test(s)) fail();
      continue;
    }
    const insertedTable = insert[1]!.toLowerCase();
    const kind = tables.get(insertedTable as 'm_loan');
    if (!kind) continue;
    const names = schemas.get(insertedTable);
    if (!names) fail();
    const lookup = new Map(names.map((name, i) => [name, i]));
    for (const row of legacyInsertRows(s, insert[0].length)) {
      if (row.length !== names.length) fail();
      const field = (name: string) => {
        const i = lookup.get(name);
        if (i === undefined) fail();
        return row[i]!;
      };
      const derived = (name: string) => {
        const v = field(name);
        if (v === null) {
          const k = `${kind}.${name}`;
          nullDerived[k] = (nullDerived[k] ?? 0) + 1;
          return '0';
        }
        return v;
      };
      const source = field('id'),
        currency = field('currency_code'),
        precision = field('currency_digits'),
        status = field(kind === 'loan' ? 'loan_status_id' : 'status_enum');
      if (
        source === null ||
        !/^[1-9]\d{0,31}$/.test(source) ||
        currency === null ||
        !/^[A-Z]{3}$/.test(currency) ||
        precision === null ||
        !/^[0-6]$/.test(precision) ||
        status === null ||
        !/^\d{1,8}$/.test(status)
      )
        fail();
      const digits = Number(precision),
        reference = `${kind === 'loan' ? 'LN' : 'SA'}_${createHmac('sha256', key).update(`${kind}/${source}`).digest('hex')}`;
      if (seen.has(reference) || seen.size >= 20000) fail();
      seen.add(reference);
      const amounts =
        kind === 'savings'
          ? [derived('account_balance_derived')]
          : [
              'total_outstanding_derived',
              'principal_outstanding_derived',
              'interest_outstanding_derived',
              'fee_charges_outstanding_derived',
              'penalty_charges_outstanding_derived',
              'total_overpaid_derived',
            ].map(derived);
      const values = amounts.map((v) => minor(v, digits));
      const canonical = values.map((value) => {
        const raw = (value < 0n ? -value : value)
          .toString()
          .padStart(digits + 1, '0');
        return (
          (value < 0n ? '-' : '') +
          (digits ? `${raw.slice(0, -digits)}.${raw.slice(-digits)}` : raw)
        );
      });
      formatNormalizations += canonical.filter(
        (v, i) => v !== amounts[i],
      ).length;
      if (
        kind === 'loan' &&
        (values.some((v) => v < 0n) ||
          values[0] !== values.slice(1, 5).reduce((a, b) => a + b, 0n))
      )
        fail();
      rows.push(
        [
          reference,
          kind,
          currency,
          precision,
          `source_${status}`,
          ...(kind === 'savings'
            ? [canonical[0]!, ...Array<string>(5).fill('')]
            : canonical),
        ].join(','),
      );
      const groupKey = `${kind}/${currency}/${precision}`;
      let group = controls.get(groupKey);
      if (!group) {
        group = {
          account_type: kind,
          currency,
          digits,
          accounts: 0,
          minor: Array<bigint>(6).fill(0n),
        };
        controls.set(groupKey, group);
      }
      group.accounts++;
      values.forEach((v, i) => {
        group.minor[i] = group.minor[i]! + v;
      });
    }
  }
  if (schemas.size !== 2 || !rows.length) fail();
  return {
    csv: [legacySnapshotHeader, ...rows].join('\r\n') + '\r\n',
    accounts: rows.length,
    controls: [...controls.values()].map((g) => ({
      ...g,
      minor: g.minor.map(String),
    })),
    nullDerived,
    formatNormalizations,
  };
}
