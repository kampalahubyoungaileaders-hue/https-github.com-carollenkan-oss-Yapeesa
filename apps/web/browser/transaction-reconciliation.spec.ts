import { test, expect } from '@playwright/test';

test('interrupted request desk requires evidence and independent review without resending cash', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const attemptId = '00000000-0000-4000-8000-000000000012';
  const hash = 'a'.repeat(64),
    reviewHash = 'b'.repeat(64);
  const audit = '9007199254740993';
  const proof = {
    audit_id: audit,
    action: 'DEPOSIT',
    entity: 'SAVINGSACCOUNT',
    maker: 'fixture_maker',
    processing_result: 'processed',
    resource_id: '9007199254740994',
    body_hash: 'c'.repeat(64),
  };
  let review: null | Record<string, unknown> = null;
  let resolved = false,
    reviewer = false,
    stale = false;
  const writes: string[] = [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture staff',
            requires_mfa: true,
            mfa_verified: true,
            factors: [],
            can_administer: false,
          },
        },
      });
    if (['/api/groups', '/api/programmes', '/api/lenders'].includes(path))
      return route.fulfill({ json: [] });
    if (path === '/api/saccos')
      return route.fulfill({
        json: [
          { id: org, name: 'Fixture SACCO', currency: 'UGX', can_work: true },
        ],
      });
    if (path === `/api/saccos/${org}`)
      return route.fulfill({ json: { configured: true, linked: true } });
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: {
          resources: [
            {
              id: 'dividends',
              label: 'Dividend postings',
              detail: true,
              page: true,
            },
          ],
          operations: [],
        },
      });
    if (path.endsWith(`/reconciliation/audits/${audit}`))
      return route.fulfill({
        json: {
          proof,
          evidenceHash: stale ? 'd'.repeat(64) : hash,
          command: { transactionAmount: '12.34' },
        },
      });
    if (path.endsWith('/reconciliation')) {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: [
            {
              kind: 'command',
              id: attemptId,
              actor: 'fixture-maker-person',
              engine_user: '9007199254740995',
              operation: 'savings.deposit',
              request_hash: 'e'.repeat(64),
              date: '2026-12-06T09:00:00Z',
              status: 'uncertain',
              resolved,
              review: review
                ? { ...review, can_check: reviewer && !resolved }
                : null,
            },
          ],
        });
      const b = route.request().postDataJSON();
      writes.push(path);
      expect(b.evidence_hash).toBe(hash);
      if (b.action === 'prepare') {
        expect(b.request).toBe(attemptId);
        expect(b.kind).toBe('command');
        expect(b.audit).toBe(audit);
        review = {
          id: b.id,
          evidence: proof,
          evidence_hash: hash,
          note: b.note,
          review_hash: reviewHash,
          actor: 'fixture-preparer',
          decision: null,
        };
      } else {
        expect(b.action).toBe('decide');
        expect(b.approved).toBe(true);
        expect(b.review_hash).toBe(reviewHash);
        expect(b.id).toBe(review!['id']);
        resolved = true;
        review!['decision'] = {
          approved: true,
          actor: 'fixture-manager',
          note: b.note,
        };
      }
      return route.fulfill({ json: { id: b.id } });
    }
    throw new Error(`Unexpected request: ${path}`);
  });
  await page.goto('/#live');
  await page
    .getByRole('button', { name: 'Transaction reconciliation', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Refresh interrupted requests' })
    .click();
  await page.getByRole('button', { name: 'Inspect request' }).click();
  const prepare = page.getByRole('button', {
    name: 'Submit audit match for independent review',
  });
  await expect(prepare).toBeDisabled();
  await page
    .getByLabel('Accounting audit reference', { exact: true })
    .fill(audit);
  await page.getByRole('button', { name: 'Load audit evidence' }).click();
  await expect(page.locator('.sacco-evidence')).toContainText('12.34');
  await page
    .getByLabel('Reconciliation explanation', { exact: true })
    .fill('Synthetic maker, amount and account checked');
  await page.getByRole('checkbox').check();
  await prepare.click();
  await expect(page.getByRole('status')).toContainText('Audit match submitted');
  await page.getByRole('button', { name: 'Inspect request' }).click();
  await expect(
    page.getByRole('button', { name: 'Approve audit match' }),
  ).toHaveCount(0);
  reviewer = true;
  await page
    .getByRole('button', { name: 'Refresh interrupted requests' })
    .click();
  await page.getByRole('button', { name: 'Inspect request' }).click();
  const approve = page.getByRole('button', { name: 'Approve audit match' });
  await expect(approve).toBeDisabled();
  stale = true;
  await page.getByRole('button', { name: 'Load audit evidence' }).click();
  await page
    .getByLabel('Reconciliation explanation', { exact: true })
    .fill('Synthetic independent verification');
  await page.getByRole('checkbox').check();
  await expect(approve).toBeDisabled();
  stale = false;
  await page.getByRole('button', { name: 'Load audit evidence' }).click();
  await expect(page.getByRole('checkbox')).toBeEnabled();
  await page.getByRole('checkbox').check();
  await approve.click();
  await expect(
    page.getByRole('cell', {
      name: 'Independently reconciled; original request stays blocked',
      exact: true,
    }),
  ).toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes.every((path) => path.endsWith('/reconciliation'))).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
