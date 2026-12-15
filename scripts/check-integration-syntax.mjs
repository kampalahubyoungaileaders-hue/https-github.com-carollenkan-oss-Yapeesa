import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { spawnSync } from 'node:child_process';
const directory = new URL('../integration/', import.meta.url);
const files = readdirSync(directory).filter((name) =>
  name.endsWith('.test.ts'),
);
for (const file of files) {
  // Parse without executing Auth/database fixtures. Checking the emitted module
  // catches duplicate lexical bindings that TS stripping alone permits.
  const source = stripTypeScriptTypes(
    readFileSync(new URL(file, directory), 'utf8'),
  );
  const result = spawnSync(
    process.execPath,
    ['--input-type=module', '--check'],
    {
      input: source,
      encoding: 'utf8',
    },
  );
  if (result.status !== 0) {
    process.stderr.write(`${file}: ${result.stderr}`);
    process.exit(1);
  }
}
console.log(
  `Checked ${files.length} integration modules without executing fixtures.`,
);
