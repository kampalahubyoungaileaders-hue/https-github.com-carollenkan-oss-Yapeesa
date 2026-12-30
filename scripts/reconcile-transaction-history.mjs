import { createHash } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const reference = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const minorUnits = /^(?:0|-?[1-9][0-9]{0,29})$/;
const maxFile = 20 * 1024 * 1024;

function exactFields(value, names) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((name) => Object.hasOwn(value, name))
  );
}

function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return false;
  const day = new Date(value + 'T00:00:00Z');
  return (
    Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value
  );
}

function matches(value, pattern) {
  return typeof value === 'string' && pattern.test(value);
}

function readHistory(history, label) {
  if (
    !exactFields(history, [
      'currency',
      'digits',
      'from',
      'through',
      'accounts',
    ]) ||
    !matches(history.currency, /^[A-Z]{3}$/) ||
    !Number.isInteger(history.digits) ||
    history.digits < 0 ||
    history.digits > 6 ||
    !validDate(history.from) ||
    !validDate(history.through) ||
    history.from > history.through ||
    !Array.isArray(history.accounts) ||
    history.accounts.length < 1 ||
    history.accounts.length > 20_000
  )
    throw new Error(`Invalid ${label} history envelope`);

  const accounts = new Map();
  let rows = 0;
  for (const [index, account] of history.accounts.entries()) {
    if (
      !exactFields(account, [
        'ref',
        'openingMinor',
        'closingMinor',
        'events',
      ]) ||
      !matches(account.ref, reference) ||
      accounts.has(account.ref) ||
      !matches(account.openingMinor, minorUnits) ||
      !matches(account.closingMinor, minorUnits) ||
      !Array.isArray(account.events)
    )
      throw new Error(
        `Invalid or duplicate ${label} account at row ${index + 1}`,
      );
    const seen = new Set();
    let previous = history.from;
    let balance = BigInt(account.openingMinor);
    for (const [eventIndex, event] of account.events.entries()) {
      if (
        ++rows > 200_000 ||
        !exactFields(event, [
          'ref',
          'date',
          'type',
          'deltaMinor',
          'corrects',
        ]) ||
        !matches(event.ref, reference) ||
        seen.has(event.ref) ||
        !validDate(event.date) ||
        event.date < previous ||
        event.date > history.through ||
        !matches(event.type, reference) ||
        !matches(event.deltaMinor, minorUnits) ||
        (event.corrects !== null && !seen.has(event.corrects))
      )
        throw new Error(
          `Invalid or out-of-order ${label} event at account row ${index + 1}, event ${eventIndex + 1}`,
        );
      previous = event.date;
      seen.add(event.ref);
      balance += BigInt(event.deltaMinor);
    }
    if (balance !== BigInt(account.closingMinor))
      throw new Error(
        `${label} history does not reconcile to closing balance at account row ${index + 1}`,
      );
    accounts.set(account.ref, account);
  }
  if (rows === 0) throw new Error(`${label} history has no events`);
  return { accounts, rows };
}

export function reconcileTransactionHistory(source, destination) {
  const expected = readHistory(source, 'source');
  const actual = readHistory(destination, 'destination');
  for (const name of ['currency', 'digits', 'from', 'through'])
    if (source[name] !== destination[name])
      throw new Error(`History envelopes differ on ${name}`);
  const differences = [];
  for (const [ref, account] of expected.accounts) {
    const other = actual.accounts.get(ref);
    if (!other) {
      differences.push({ account: ref, reason: 'missing_account' });
      continue;
    }
    for (const field of ['openingMinor', 'closingMinor'])
      if (account[field] !== other[field])
        differences.push({ account: ref, field, reason: 'balance_changed' });
    const length = Math.max(account.events.length, other.events.length);
    for (let index = 0; index < length; index++) {
      const from = account.events[index];
      const to = other.events[index];
      if (
        !from ||
        !to ||
        Object.keys(from).some((field) => from[field] !== to[field])
      )
        differences.push({
          account: ref,
          position: index + 1,
          sourceRef: from?.ref ?? null,
          destinationRef: to?.ref ?? null,
          reason: !from
            ? 'extra_event'
            : !to
              ? 'missing_event'
              : 'event_changed',
        });
    }
  }
  for (const ref of actual.accounts.keys())
    if (!expected.accounts.has(ref))
      differences.push({ account: ref, reason: 'extra_account' });
  return {
    matched: differences.length === 0,
    currency: source.currency,
    digits: source.digits,
    from: source.from,
    through: source.through,
    sourceAccounts: expected.accounts.size,
    destinationAccounts: actual.accounts.size,
    sourceEvents: expected.rows,
    destinationEvents: actual.rows,
    differences,
  };
}

async function input(path) {
  const info = await stat(path);
  if (!info.isFile() || info.size > maxFile)
    throw new Error('Use a regular JSON file no larger than 20 MiB');
  const raw = await readFile(path);
  if (raw.length > maxFile) throw new Error('History file exceeds 20 MiB');
  let parsed;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('History file is not valid JSON');
  }
  return { parsed, hash: createHash('sha256').update(raw).digest('hex') };
}

async function main() {
  const [sourceFile, destinationFile, output] = process.argv.slice(2);
  if (!sourceFile || !destinationFile || !output)
    throw new Error('Use SOURCE.json DESTINATION.json NEW_REPORT.json');
  const source = await input(sourceFile);
  const destination = await input(destinationFile);
  const result = reconcileTransactionHistory(source.parsed, destination.parsed);
  await writeFile(
    output,
    JSON.stringify(
      {
        ...result,
        sourceSha256: source.hash,
        destinationSha256: destination.hash,
      },
      null,
      2,
    ) + '\n',
    { flag: 'wx', mode: 0o600 },
  );
  console.log(
    result.matched
      ? 'Histories match'
      : `Histories differ at ${result.differences.length} positions or balances`,
  );
  if (!result.matched) process.exitCode = 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((error) => {
    console.error(
      error.code
        ? `History reconciliation failed (${error.code})`
        : error.message,
    );
    process.exitCode = 1;
  });
