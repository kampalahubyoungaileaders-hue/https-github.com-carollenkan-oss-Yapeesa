import { readFile, writeFile } from 'node:fs/promises';
import { planOpeningBalances } from '../apps/api/src/opening-balances.ts';

const [, , inputPath, outputPath, ...extra] = process.argv;
if (!inputPath || !outputPath || extra.length) {
  console.error(
    'Usage: node --import tsx scripts/prepare-opening-balances.mjs input.json plan.json',
  );
  process.exitCode = 1;
} else {
  try {
    const input = JSON.parse(await readFile(inputPath, 'utf8'));
    const plan = planOpeningBalances(input);
    await writeFile(outputPath, JSON.stringify(plan, null, 2) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
    console.log(
      `Opening balances reconciled. Review fingerprint ${plan.fingerprint}`,
    );
  } catch (error) {
    console.error(
      error instanceof SyntaxError
        ? 'Invalid opening-balance JSON'
        : error.code
          ? `Opening-balance preparation failed (${error.code})`
          : error.message,
    );
    process.exitCode = 1;
  }
}
