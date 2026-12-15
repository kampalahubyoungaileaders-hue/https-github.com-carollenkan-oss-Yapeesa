import type { SaccoCashCount } from '@yapesa/api-client';
import { test, expect, type Page } from '@playwright/test';
const org = '00000000-0000-4000-8000-000000000010',
  cashier = '8';
const original: SaccoCashCount = {
  id: '00000000-0000-4000-8000-000000000020',
  actor: '00000000-0000-4000-8000-000000000011',
  engine_user: '91',
  day: '2026-12-06',
  currency: 'UGX',
  digits: 2,
  expected_minor: '520',
  counted_minor: '520',
  variance_minor: '0',
  note: 'Original fixture count',
  review_hash: 'a'.repeat(64),
  recorded_at: '2026-12-06T12:00:00Z',
  status: 'awaiting_verification',
  can_review: true,
  can_verify: true,
  review_actor: null,
  review_note: null,
  recounted_minor: null,
  reviewed_at: null,
  closed: false,
};
async function fixture(page: Page, manager = false) {
  let rows = manager ? [{ ...original }] : [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path.endsWith('/cashiers/8/counts')) {
      if (route.request().method() === 'GET')
        return route.fulfill({ json: rows });
      const b = route.request().postDataJSON() as Record<string, unknown>;
      if (b['action'] === 'submit') {
        expect(manager).toBe(false);
        expect(b['physical']).toBe('5.20');
        expect(b['digits']).toBe(2);
        expect(b['currency']).toBe('UGX');
        rows = [
          {
            ...original,
            id: b['id'] as string,
            note: b['note'] as string,
            expected_minor: '530',
            variance_minor: '-10',
            status: 'variance_unresolved',
            can_review: false,
            can_verify: false,
          },
        ];
        return route.fulfill({ json: rows[0] });
      }
      expect(manager).toBe(true);
      expect(b['action']).toBe('verify');
      expect(b['review_hash']).toBe(original.review_hash);
      if (b['physical'] !== '5.20')
        return route.fulfill({
          status: 409,
          json: { error: 'SACCO_CASH_COUNT_VARIANCE' },
        });
      rows = [
        {
          ...original,
          status: 'verified',
          can_review: false,
          can_verify: false,
          review_actor: '00000000-0000-4000-8000-000000000012',
          review_note: b['note'] as string,
          recounted_minor: '520',
          reviewed_at: '2026-12-06T12:10:00Z',
        },
      ];
      return route.fulfill({ json: rows[0] });
    }
    expect(route.request().method()).toBe('GET');
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: manager
              ? '00000000-0000-4000-8000-000000000012'
              : original.actor,
            display_name: manager ? 'Fixture manager' : 'Fixture counter',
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
              id: 'tellers',
              label: 'Teller operations',
              detail: true,
              page: false,
            },
          ],
          operations: [],
        },
      });
    if (path.endsWith('/records/tellers'))
      return route.fulfill({ json: [{ id: '7', name: 'Fixture teller' }] });
    if (path.endsWith('/tellers/7/cashiers')) {
      const assignment = {
        id: cashier,
        tellerId: '7',
        staffId: '91',
        staffName: 'Fixture counter',
        startDate: ['2026', '12', '6'],
        endDate: ['2026', '12', '6'],
      };
      return route.fulfill({
        json: url.searchParams.has('cashier')
          ? {
              tellerId: '7',
              cashierId: cashier,
              assignment,
              sumCashAllocation: '100.25',
              sumInwardCash: '10.00',
              sumOutwardCash: '5.00',
              sumCashSettlement: '100.05',
              netCash: '5.20',
              can_record_count: !manager,
              cashierTransactions: { pageItems: [], totalFilteredRecords: '0' },
            }
          : { cashiers: [assignment] },
      });
    }
    throw new Error(`Unexpected ${path}`);
  });
}
async function open(page: Page) {
  if (page.url().endsWith('/#live')) await page.reload();
  else await page.goto('/#live');
  await page
    .getByRole('button', {
      name: 'Cashier assignment and cash totals',
      exact: true,
    })
    .click();
  await page.getByLabel('Teller reference', { exact: true }).fill('7');
  await page.getByRole('button', { name: 'Load assigned cashiers' }).click();
  await page
    .getByLabel('Cashier reference', { exact: true })
    .selectOption(cashier);
  await page.getByRole('button', { name: 'View assignment totals' }).click();
}
test('saved counts show server-calculated evidence after a changed book and reload from the API', async ({
  page,
}) => {
  await fixture(page);
  await open(page);
  const count = page.getByRole('region', {
    name: 'Physical cash-count worksheet',
  });
  await count.getByLabel('Confirmed currency decimal places').selectOption('2');
  await count.getByLabel('Physical cash counted', { exact: true }).fill('5.20');
  await count.getByLabel('Count explanation').fill('Fixture count observation');
  await count.getByRole('button', { name: 'Compare cash count' }).click();
  await expect(count.getByText('Balanced', { exact: true })).toBeVisible();
  await count
    .getByRole('button', { name: 'Save count for independent review' })
    .click();
  await expect(
    count.getByText('Unresolved cash variance', { exact: true }),
  ).toBeVisible();
  await expect(count.getByText('-0.10', { exact: true })).toBeVisible();
  await expect(count.getByText('Balanced', { exact: true })).toHaveCount(0);
  await open(page);
  await page.getByRole('button', { name: 'Load saved counts' }).click();
  const saved = page.getByRole('region', { name: 'Saved cash counts' });
  await expect(saved.getByText('Fixture count observation')).toBeVisible();
  await expect(saved.getByText('-0.10', { exact: true })).toBeVisible();
  await expect(
    saved.getByRole('button', { name: 'Review saved count' }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
test('a manager enters an independent recount and cannot verify a mismatch', async ({
  page,
}) => {
  await fixture(page, true);
  await open(page);
  await page.getByRole('button', { name: 'Load saved counts' }).click();
  const saved = page.getByRole('region', { name: 'Saved cash counts' });
  await saved.getByRole('button', { name: 'Review saved count' }).click();
  const form = saved.getByRole('form', { name: 'Review saved count' });
  await form.getByLabel('Independent physical count').fill('5.19');
  await form
    .getByLabel('Review explanation')
    .fill('Independent fixture recount');
  await form.getByRole('button', { name: 'Verify matching count' }).click();
  await expect(saved.getByRole('alert')).toContainText(
    'must exactly match book cash',
  );
  await form.getByLabel('Independent physical count').fill('5.20');
  await form.getByRole('button', { name: 'Verify matching count' }).click();
  await expect(
    saved.getByText('Count independently verified', { exact: true }),
  ).toBeVisible();
  await expect(
    saved.getByText('Count verification does not lock or close a day.', {
      exact: true,
    }),
  ).toBeVisible();
  await open(page);
  await page.getByRole('button', { name: 'Load saved counts' }).click();
  await expect(
    saved.getByText('Count independently verified', { exact: true }),
  ).toBeVisible();
  const ready = page.waitForEvent('download');
  await saved.getByRole('button', { name: 'Export saved count' }).click();
  expect((await ready).suggestedFilename()).toBe('yapesa-saved-cash-count.csv');
});
