import { createHash } from 'node:crypto';
import { canonical } from '../apps/api/src/sacco-admission.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { Fineract } from '../apps/api/src/fineract.ts';
import {
  prepareLoanOpening,
  reconcileLoanBook,
} from '../apps/api/src/loan-opening-import.ts';

try {
  const [command, sourceFile, reportFile] = process.argv.slice(2);
  if (!['inspect', 'reconcile'].includes(command) || !sourceFile)
    throw new Error('Use inspect SOURCE or reconcile SOURCE NEW_REPORT');
  const input = JSON.parse(await readFile(sourceFile, 'utf8'));
  const plan = prepareLoanOpening(input.book);
  const reviewFingerprint = createHash('sha256')
    .update(
      canonical({
        book: plan.fingerprint,
        nativeLoanIds: input.nativeLoanIds ?? null,
      }),
    )
    .digest('hex');
  if (command === 'inspect') {
    console.log(
      JSON.stringify(
        {
          tenant: plan.tenant,
          currency: plan.currency,
          cutoff: plan.cutoff,
          expected: plan.rows.length,
          fingerprint: reviewFingerprint,
          reviewedTotalOutstandingMinor: plan.total,
          reviewedPrincipalMinor: plan.rows
            .reduce((sum, row) => sum + BigInt(row.outstanding), 0n)
            .toString(),
          reviewedInterestMinor: plan.interest?.expectedOutstandingMinor ?? '0',
          reviewedFeeMinor: plan.fee?.expectedOutstandingMinor ?? '0',
        },
        null,
        2,
      ),
    );
  } else {
    const {
      LOAN_BOOK_ENDPOINT: url,
      LOAN_BOOK_USERNAME: username,
      LOAN_BOOK_PASSWORD: password,
      LOAN_BOOK_FINGERPRINT: fingerprint,
    } = process.env;
    if (!url || !username || !password || !fingerprint || !reportFile)
      throw new Error(
        'Reconciliation requires a native endpoint, read account, reviewed fingerprint and new report file',
      );
    if (fingerprint !== reviewFingerprint)
      throw new Error('Source or mapping differs from the reviewed input');
    const reader = new Fineract(
      { url, localTest: process.env.LOAN_BOOK_LOCAL_TEST === '1' },
      plan.tenant,
      { username, password },
    );
    const result = await reconcileLoanBook(
      reader,
      input.book,
      plan.fingerprint,
      input.nativeLoanIds,
    );
    await writeFile(
      reportFile,
      JSON.stringify({ ...result, reviewFingerprint }, null, 2) + '\n',
      {
        flag: 'wx',
        mode: 0o600,
      },
    );
    console.log(
      JSON.stringify({
        matched: result.matched,
        expected: result.expected,
        reconciled: result.reconciled,
      }),
    );
    if (!result.reconciled) process.exitCode = 2;
  }
} catch {
  console.error(
    'Loan-book reconciliation stopped. Check the reviewed source, native connection and report destination.',
  );
  process.exitCode = 1;
}
