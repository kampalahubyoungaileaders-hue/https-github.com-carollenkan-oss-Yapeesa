import { test, expect } from '@playwright/test';
test('cashier view preserves assignment dates, exact amounts and transaction pages', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const cashier = '9007199254740993';
  const reads: string[] = [];
  let holdId: string | null = null;
  let failReview = false;
  let savedFigures = false;
  let savedRecount = false;
  let receipt:
    | {
        closed: true;
        id: string;
        day: string;
        currency: string;
        amount: string;
      }
    | undefined;
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (
      path.endsWith(`/tellers/7/cashiers/${cashier}/day-review`) &&
      route.request().method() === 'POST'
    ) {
      const body = route.request().postDataJSON();
      if (body.action === 'start') {
        expect(holdId).toBeNull();
        expect(body.id).toMatch(/^[a-f0-9-]{36}$/);
        holdId = body.id;
        return route.fulfill({ json: { status: 'held', id: holdId } });
      }
      if (body.action === 'close') {
        expect(savedRecount).toBe(true);
        expect(body).toEqual({
          action: 'close',
          id: holdId,
          currency: 'UGX',
          evidence_hash: 'a'.repeat(64),
        });
        receipt = {
          closed: true,
          id: body.id,
          day: '2026-12-06',
          currency: 'UGX',
          amount: '24',
        };
        holdId = null;
        return route.fulfill({ json: receipt });
      }
      expect(body).toEqual({ action: 'release', id: holdId });
      holdId = null;
      return route.fulfill({ json: { status: 'open' } });
    }
    if (path.endsWith(`/tellers/7/cashiers/${cashier}/day-count`)) {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        expect(body.id).toBe(holdId);
        if (body.action === 'save') {
          expect(body.evidence_hash).toBe('a'.repeat(64));
          expect(body.currency).toBe('UGX');
          savedFigures = true;
        } else {
          expect(body).toEqual({ id: holdId, action: 'recount', amount: '24' });
          savedRecount = true;
        }
      }
      expect(savedFigures).toBe(true);
      return route.fulfill({
        json: {
          status: savedRecount ? 'counts_agree' : 'awaiting_recount',
          hold_id: holdId,
          currency: 'UGX',
          digits: 0,
          expires_at: new Date(Date.now() + 600_000).toISOString(),
          can_recount: !savedRecount,
          count_minor: savedRecount ? '24' : null,
          recount_minor: savedRecount ? '24' : null,
          closed: false,
        },
      });
    }
    expect(route.request().method()).toBe('GET');
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture teller',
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
    if (path.endsWith(`/tellers/7/cashiers/${cashier}/day-review`)) {
      expect(url.searchParams.get('currency')).toBe('UGX');
      if (receipt) return route.fulfill({ json: { closed: true, receipt } });
      if (failReview) {
        failReview = false;
        return route.fulfill({
          status: 503,
          json: { error: 'FINERACT_UNAVAILABLE' },
        });
      }
      return route.fulfill({
        json: {
          day: '2026-12-06',
          currency: 'UGX',
          allocated: '60',
          returned: '40',
          received: '7',
          paid: '3',
          confirmed_subtotal: '24',
          ...(holdId && savedRecount ? { close_status: 'complete' } : {}),
          movements: [{ reference: 'savings:7', amount: '7', direction: 'in' }],
          unresolved: savedRecount
            ? []
            : [{ reference: 'loan:80', reason: 'original_drawer' }],
          coverage_complete: false,
          closed: false,
          can_control_hold: true,
          hold: holdId
            ? {
                status: 'held',
                id: holdId,
                expires_at: new Date(Date.now() + 600_000).toISOString(),
              }
            : { status: 'open' },
          held_evidence_hash: holdId ? 'a'.repeat(64) : null,
        },
      });
    }
    if (path.includes('/custody/')) {
      if (path.endsWith('/loan/123'))
        return route.fulfill({
          status: 409,
          json: { error: 'SACCO_CASH_CUSTODY_UNVERIFIED' },
        });
      expect(path).toBe(
        `/api/saccos/${org}/tellers/7/cashiers/${cashier}/custody/savings/9007199254740994`,
      );
      return route.fulfill({
        json: {
          source_contract: 'verified-native-cash-custody-v1',
          belongs_to_drawer: true,
          maker_name: 'Synthetic original maker',
          checker_name: 'Synthetic approving manager',
          amount: '0.25',
          currency: 'UGX',
          day: '2026-12-06',
          evidence_hash: 'a'.repeat(64),
          closed: false,
        },
      });
    }
    if (path.endsWith('/tellers/7/cashiers')) {
      reads.push(url.search);
      const assignment = {
        id: cashier,
        staffName: 'Fixture cashier',
        startDate: ['2026', '12', '6'],
        endDate: ['2026', '12', '6'],
      };
      if (!url.searchParams.has('cashier'))
        return route.fulfill({ json: { cashiers: [assignment] } });
      expect(url.searchParams.get('cashier')).toBe(cashier);
      expect(url.searchParams.get('currency')).toBe('UGX');
      const offset = url.searchParams.get('offset');
      expect(['0', '50']).toContain(offset);
      return route.fulfill({
        json: {
          tellerId: '7',
          cashierId: cashier,
          assignment,
          can_review_cash_day: true,
          sumCashAllocation: '100.25',
          sumInwardCash: '10.00',
          sumOutwardCash: '5.00',
          sumCashSettlement: '100.05',
          netCash: '5.20',
          cashierTransactions: {
            totalFilteredRecords: '51',
            pageItems: Array.from(
              { length: offset === '0' ? 50 : 1 },
              (_, i) => ({
                reference:
                  offset === '0'
                    ? i === 0
                      ? 'savings:9007199254740994'
                      : `cashier:${i + 1}`
                    : 'loan:123',
                txnDate: ['2026', '12', '6'],
                txnType: { value: 'Allocation' },
                txnAmount: offset === '0' ? '0.25' : '5.20',
                txnNote:
                  offset === '0' ? 'First page fixture' : 'Final fixture row',
              }),
            ),
          },
        },
      });
    }
    throw new Error(`Unexpected ${path}`);
  });
  await page.goto('/#live');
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
  const panel = page.locator('section').filter({
    has: page.getByRole('heading', {
      name: 'Cashier assignment and cash totals',
      exact: true,
    }),
  });
  await expect(
    panel.locator('dd').filter({ hasText: /^5\.20$/ }),
  ).toBeVisible();
  await expect(panel.getByText('2026-12-06', { exact: true })).toHaveCount(52);
  const review = panel.getByRole('region', { name: 'Cashier day review' });
  await review.getByRole('button', { name: 'Check cash for this day' }).click();
  await expect(
    review.getByText('Closing is blocked.', { exact: false }),
  ).toBeVisible();
  await expect(review.getByText('24', { exact: true })).toBeVisible();
  await expect(
    review.getByText('loan:80 · Original drawer could not be confirmed'),
  ).toBeVisible();
  await expect(
    review.getByRole('button', { name: 'Start posting hold' }),
  ).toBeDisabled();
  failReview = true;
  await review.getByRole('checkbox').check();
  await review.getByRole('button', { name: 'Start posting hold' }).click();
  await expect(review.getByRole('alert')).toBeVisible();
  await review.getByRole('button', { name: 'Resume postings' }).click();
  await expect(
    review.getByRole('button', { name: 'Start posting hold' }),
  ).toBeDisabled();
  await review
    .getByRole('checkbox', { name: 'Pause new Yapesa postings', exact: false })
    .check();
  await review.getByRole('button', { name: 'Start posting hold' }).click();
  await expect(
    review.getByText('These figures were read during this posting hold.'),
  ).toBeVisible();
  await review
    .getByRole('button', { name: 'Save figures for the cash count' })
    .click();
  await expect(
    review.getByText('Figures saved.', { exact: false }),
  ).toBeVisible();
  const heldCounts = panel.getByRole('region', {
    name: 'Counts for the saved cashier day',
  });
  await heldCounts
    .getByRole('button', { name: 'Check saved figures and counts' })
    .click();
  await expect(heldCounts.getByText('Teller counted')).toHaveCount(0);
  await heldCounts.getByLabel('Physical cash you counted').fill('24');
  await heldCounts
    .getByRole('button', { name: 'Record independent recount' })
    .click();
  await expect(
    heldCounts.getByText('The teller’s count and manager’s recount agree.'),
  ).toBeVisible();
  await expect(heldCounts.getByText('24 UGX', { exact: true })).toHaveCount(2);
  await review.getByRole('button', { name: 'Check cash for this day' }).click();
  const closeDay = review.getByRole('button', {
    name: 'Close cashier day',
    exact: true,
  });
  await expect(closeDay).toBeDisabled();
  await review
    .getByRole('checkbox', {
      name: 'Confirm the closing receipt',
      exact: false,
    })
    .check();
  await closeDay.click();
  const closedDay = review.getByRole('region', { name: 'Cashier day closed' });
  await expect(closedDay.getByText('2026-12-06 · 24 UGX')).toBeVisible();
  await review.getByRole('button', { name: 'Check cash for this day' }).click();
  await expect(
    closedDay.getByText('Closing receipt', { exact: false }),
  ).toBeVisible();
  const count = panel.getByRole('region', {
    name: 'Physical cash-count worksheet',
  });
  await count.getByLabel('Confirmed currency decimal places').selectOption('2');
  await count.getByLabel('Physical cash counted', { exact: true }).fill('5.19');
  await count.getByRole('button', { name: 'Compare cash count' }).click();
  await expect(count.getByText('Shortage', { exact: true })).toBeVisible();
  await expect(count.getByText('-0.01', { exact: true })).toBeVisible();
  const downloadReady = page.waitForEvent('download');
  await count
    .getByRole('button', { name: 'Export cash-count worksheet' })
    .click();
  expect((await downloadReady).suggestedFilename()).toBe(
    'yapesa-cash-count-worksheet.csv',
  );
  await count.getByLabel('Physical cash counted', { exact: true }).fill('5.20');
  await expect(
    count.getByRole('button', { name: 'Export cash-count worksheet' }),
  ).toHaveCount(0);
  await count.getByRole('button', { name: 'Compare cash count' }).click();
  await expect(count.getByText('Balanced', { exact: true })).toBeVisible();
  await panel
    .getByRole('button', { name: 'Review cash custody', exact: true })
    .click();
  const custody = panel.getByRole('region', {
    name: 'Cash movement custody',
    exact: true,
  });
  await expect(
    custody.getByText('Synthetic original maker', { exact: true }),
  ).toBeVisible();
  await expect(
    custody.getByText('Synthetic approving manager', { exact: true }),
  ).toBeVisible();
  await expect(
    custody.getByText(
      'No complete admission-time drawer evidence is available. Do not assume historical custody.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    custody.getByText(
      'This review does not change the book totals, record a physical count or close a day.',
      { exact: true },
    ),
  ).toBeVisible();
  await panel.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(custody).toHaveCount(0);
  await panel
    .getByRole('button', { name: 'Review cash custody', exact: true })
    .click();
  await expect(
    panel.getByText(
      'Cash custody could not be verified. Check the audit, payment method, transaction date and cashier assignment before counting this movement.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    count.getByLabel('Physical cash counted', { exact: true }),
  ).toHaveValue('');
  await expect(
    count.getByRole('button', { name: 'Export cash-count worksheet' }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole('cell', { name: 'Final fixture row' }),
  ).toBeVisible();
  await expect(
    panel.getByRole('button', { name: 'Next page', exact: true }),
  ).toBeDisabled();
  expect(reads).toHaveLength(3);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole('button', { name: 'Close cashier totals' }).click();
  await page
    .getByRole('button', {
      name: 'Cashier assignment and cash totals',
      exact: true,
    })
    .click();
  expect(
    await page.getByLabel('Teller reference', { exact: true }).inputValue(),
  ).toBe('');
});
