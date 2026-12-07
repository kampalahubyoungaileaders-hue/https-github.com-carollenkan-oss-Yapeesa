import { test, expect } from '@playwright/test';
import { Buffer } from 'node:buffer';
import { kycText as s } from '@yapesa/i18n';
test('private identity capture retries the same upload, preserves ID text and clears on scope change', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010',
    other = '00000000-0000-4000-8000-000000000020',
    document = '00000000-0000-4000-8000-000000000030',
    submission = '00000000-0000-4000-8000-000000000040',
    base = `/api/member/institutions/${org}/kyc`;
  const refs: string[] = [],
    profiles: Record<string, unknown>[] = [];
  let uploaded = false,
    submitted = false;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Synthetic member',
            requires_mfa: false,
            mfa_verified: false,
            factors: [],
            can_administer: false,
          },
        },
      });
    if (['/api/groups', '/api/programmes', '/api/saccos'].includes(path))
      return route.fulfill({ json: [] });
    if (path === '/api/member/institutions')
      return route.fulfill({
        json: [
          { id: org, name: 'Synthetic SACCO', currency: 'UGX', kind: 'sacco' },
          {
            id: other,
            name: 'Other institution',
            currency: 'UGX',
            kind: 'sacco',
          },
        ],
      });
    if (path.endsWith('/records/accounts'))
      return route.fulfill({
        json: { generated: '2026-12-07T09:00:00Z', kind: 'accounts', data: {} },
      });
    if (path === base)
      return route.fulfill({
        json: {
          documents: uploaded
            ? [
                {
                  id: document,
                  category: 'identity_front',
                  mime: 'application/pdf',
                  size: 32,
                  hash: 'a'.repeat(64),
                  expires: null,
                  recorded_at: '2026-12-07T09:00:00Z',
                  removed: false,
                },
              ]
            : [],
          submissions: submitted
            ? [
                {
                  id: submission,
                  submitted_by: 'member',
                  review_hash: 'b'.repeat(64),
                  evidence_hash: 'c'.repeat(64),
                  document_ids: [document],
                  recorded_at: '2026-12-07T09:01:00Z',
                  status: 'awaiting_review',
                  reviewer: null,
                  note: null,
                  reviewed_at: null,
                },
              ]
            : [],
        },
      });
    if (path === base + '/documents') {
      const body = route.request().postDataJSON();
      refs.push(body.request_id);
      expect(body.content).toBe(
        Buffer.from('%PDF-1.7\nSynthetic identity').toString('base64'),
      );
      uploaded = true;
      if (refs.length === 1) return route.abort('failed');
      return route.fulfill({ json: { id: document, hash: 'a'.repeat(64) } });
    }
    if (path === base + '/submissions') {
      const body = route.request().postDataJSON();
      profiles.push(body.profile);
      expect(body.documents).toEqual([document]);
      expect(body.profile.identity_number).toBe('000123456789');
      expect(body.profile.next_of_kin.consent).toBe(true);
      submitted = true;
      return route.fulfill({
        json: { id: submission, review_hash: 'b'.repeat(64) },
      });
    }
    if (path === base + '/documents/' + document)
      return route.fulfill({
        json: {
          content: Buffer.from('%PDF-1.7\nSynthetic identity').toString(
            'base64',
          ),
          mime: 'application/pdf',
          size: 26,
          filename: 'identity-synthetic.pdf',
        },
      });
    throw Error(`Unexpected ${path}`);
  });
  await page.goto('/#live');
  if ((page.viewportSize()?.width ?? 1440) < 760)
    await page
      .getByRole('button', { name: 'Open navigation', exact: true })
      .click();
  await page
    .getByRole('navigation', { name: 'Your workspace', exact: true })
    .getByRole('button', { name: 'My SACCO and lender accounts', exact: true })
    .click();
  await page.getByLabel('My institution', { exact: true }).selectOption(org);
  await page.getByRole('button', { name: s.open, exact: true }).click();
  await page.getByRole('button', { name: s.refresh, exact: true }).click();
  await page.getByLabel(s.document, { exact: true }).setInputFiles({
    name: 'synthetic.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7\nSynthetic identity'),
  });
  await page.getByRole('button', { name: s.upload, exact: true }).click();
  await expect(
    page.getByRole('button', { name: s.retry, exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: s.retry, exact: true }).click();
  await expect(
    page.getByRole('button', { name: s.retry, exact: true }),
  ).toHaveCount(0);
  expect(refs).toHaveLength(2);
  expect(refs[0]).toBe(refs[1]);
  await page.getByRole('checkbox', { name: /Identity document front/ }).check();
  for (const [label, value] of [
    [s.identity_number, '000123456789'],
    [s.address, 'Synthetic village'],
    [s.town, 'Synthetic town'],
    [s.name, 'Synthetic kin'],
    [s.phone, '+256700123456'],
    [s.relationship, 'Sibling'],
  ])
    await page.getByLabel(label!, { exact: true }).fill(value!);
  await expect(
    page.getByRole('button', { name: s.submit, exact: true }),
  ).toBeDisabled();
  await page.getByRole('checkbox', { name: s.consent, exact: true }).check();
  await page.getByRole('checkbox', { name: s.kinConsent, exact: true }).check();
  await page.getByRole('button', { name: s.submit, exact: true }).click();
  await expect(
    page.getByText(s.statuses.awaiting_review, { exact: false }),
  ).toBeVisible();
  expect(profiles).toHaveLength(1);
  await expect(page.getByLabel(s.identity_number, { exact: true })).toHaveValue(
    '',
  );
  const [copy] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: s.download, exact: true }).click(),
  ]);
  expect(copy.suggestedFilename()).toBe('identity-synthetic.pdf');
  expect(
    await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    ),
  ).not.toContain('000123456789');
  await page.getByLabel('My institution', { exact: true }).selectOption(other);
  await expect(
    page.getByRole('heading', { name: s.profile, exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: s.refresh, exact: true }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
