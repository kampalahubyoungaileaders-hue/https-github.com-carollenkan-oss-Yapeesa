import { createReadStream } from 'node:fs';
import {
  access,
  mkdir,
  readFile,
  realpath,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { createGunzip } from 'node:zlib';
import { Transform } from 'node:stream';
import { dirname, join, resolve } from 'node:path';
import { extractLegacyAccounts } from '../apps/api/src/legacy-account-snapshot.js';
async function outsideGit(path: string) {
  let parent = await realpath(path);
  while (true) {
    try {
      await access(join(parent, '.git'));
      throw new Error('Private data must be outside a Git working tree.');
    } catch (e) {
      if (!(e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT'))
        throw e;
    }
    const next = dirname(parent);
    if (next === parent) return;
    parent = next;
  }
}
async function main() {
  const [input, output, keyFile, ...extra] = process.argv.slice(2);
  if (!input || !output || extra.length)
    throw new Error(
      'Use input.sql.gz output-directory [private-reference-key].',
    );
  const source = await realpath(input),
    destination = resolve(output);
  if ((await stat(source)).size > 64 * 1024 * 1024)
    throw new Error('Compressed source limit exceeded.');
  await outsideGit(dirname(source));
  await outsideGit(dirname(destination));
  try {
    await access(destination);
    throw new Error('Output directory must not already exist.');
  } catch (e) {
    if (!(e && typeof e === 'object' && 'code' in e && e.code === 'ENOENT'))
      throw e;
  }
  const key = keyFile ? await readFile(keyFile) : randomBytes(32);
  if (keyFile) {
    await outsideGit(dirname(await realpath(keyFile)));
    if (process.platform !== 'win32' && (await stat(keyFile)).mode & 0o077)
      throw new Error('Reference key must have private file permissions.');
  }
  const hash = createHash('sha256');
  const tee = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  const stream = createReadStream(source).compose(tee).compose(createGunzip());
  async function* text() {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let bytes = 0;
    for await (const chunk of stream) {
      const b = chunk as Buffer;
      bytes += b.byteLength;
      if (bytes > 256 * 1024 * 1024) throw new Error('Source expansion limit.');
      yield decoder.decode(b, { stream: true });
    }
    yield decoder.decode();
  }
  const result = await extractLegacyAccounts(text(), key);
  await mkdir(destination, { mode: 0o700 });
  await writeFile(join(destination, 'reference.key'), key, {
    mode: 0o600,
    flag: 'wx',
  });
  await writeFile(
    join(destination, 'source-account-snapshot.csv'),
    result.csv,
    { mode: 0o600, flag: 'wx' },
  );
  await writeFile(
    join(destination, 'manifest.json'),
    JSON.stringify(
      {
        version: 'legacy-account-snapshot-v1',
        source_sha256: hash.digest('hex'),
        reference_key_fingerprint: createHash('sha256')
          .update(key)
          .digest('hex'),
        accounts: result.accounts,
        controls: result.controls,
        null_derived_as_zero: result.nullDerived,
        exact_amount_format_normalizations: result.formatNormalizations,
        status_mapping:
          'Source numeric statuses preserved with source_ prefix; target mapping requires review.',
        scope:
          'Savings and loan derived balances only. No source SQL executed; no financial records posted.',
      },
      null,
      2,
    ) + '\n',
    { mode: 0o600, flag: 'wx' },
  );
  console.log(
    'Private account snapshot prepared. No SQL executed and no records posted.',
  );
}
try {
  await main();
} catch {
  console.error(
    'Conversion failed; no successful snapshot was produced. Check source format, limits and private output location.',
  );
  process.exitCode = 1;
}
