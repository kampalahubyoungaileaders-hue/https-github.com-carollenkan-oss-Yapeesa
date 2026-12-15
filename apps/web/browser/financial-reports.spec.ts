import { test, expect } from '@playwright/test';

test('accounting reports keep exact output, paginate, export safely and clear stale selections', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const calls: string[] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture accountant',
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
            { id: 'reports', label: 'Reports', detail: false, page: false },
          ],
          operations: [],
        },
      });
    if (path.endsWith('/records/reports'))
      return route.fulfill({
        json: [
          {
            id: '42',
            reportName: 'Fixture Trial Balance',
            reportType: 'Table',
          },
          { id: '43', reportName: 'Restricted report', reportType: 'Table' },
        ],
      });
    const report = {
      id: '42',
      name: 'Fixture Trial Balance',
      description: '',
      parameters: [{ key: 'endDate', label: 'End date', type: 'date' }],
    };
    if (path.endsWith('/reports/42')) return route.fulfill({ json: report });
    if (path.endsWith('/reports/43'))
      return route.fulfill({
        status: 403,
        json: { error: 'SACCO_REPORT_NOT_AVAILABLE' },
      });
    if (path.endsWith('/reports/42/json') || path.endsWith('/reports/42/pdf')) {
      calls.push(path);
      expect(route.request().postDataJSON()).toEqual({
        parameters: { endDate: '2026-06-30' },
      });
      if (path.endsWith('/pdf'))
        return route.fulfill({
          contentType: 'application/pdf',
          body: Buffer.from('%PDF-1.7\nsynthetic browser download fixture'),
        });
      return route.fulfill({
        json: {
          report,
          parameters: { endDate: '2026-06-30' },
          generated: '2026-12-06T10:00:00Z',
          columns: ['Account', 'Amount'],
          rows: Array.from({ length: 51 }, (_, i) => [
            i === 0
              ? '=unsafe spreadsheet formula'
              : String(9007199254740993n + BigInt(i)),
            i === 0 ? '109876543.21' : '0.00',
          ]),
        },
      });
    }
    throw new Error(`Unexpected request ${path}`);
  });
  await page.goto('/#live');
  await page
    .getByRole('button', { name: 'Run accounting reports', exact: true })
    .click();
  await page.getByRole('button', { name: 'Load available reports' }).click();
  await page.getByLabel('Choose a report', { exact: true }).selectOption('42');
  await page.getByLabel('End date', { exact: true }).fill('2026-06-30');
  await page.getByRole('button', { name: 'Run report', exact: true }).click();
  await expect(
    page.getByRole('cell', { name: '109876543.21', exact: true }),
  ).toBeVisible();
  const panel = page.locator('section').filter({
    has: page.getByRole('heading', {
      name: 'Run accounting reports',
      exact: true,
    }),
  });
  await panel.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(
    panel.getByRole('cell', { name: '9007199254741043', exact: true }),
  ).toBeVisible();
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('button', { name: 'Export displayed results as CSV' })
      .click(),
  ]);
  let csvText = '';
  for await (const chunk of (await csv.createReadStream())!)
    csvText += chunk.toString();
  expect(csvText).toContain("'=unsafe spreadsheet formula");
  expect(csvText).toContain('109876543.21');
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Generate current PDF' }).click(),
  ]);
  expect(pdf.suggestedFilename()).toBe('yapesa-accounting-report.pdf');
  await page.getByLabel('Choose a report', { exact: true }).selectOption('43');
  await expect(page.getByRole('alert')).toContainText('unavailable');
  await expect(
    page.getByRole('button', { name: 'Generate current PDF' }),
  ).toHaveCount(0);
  expect(calls.every((path) => path.includes('/reports/'))).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
