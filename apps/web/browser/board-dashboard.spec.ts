import { test, expect } from '@playwright/test';

test('board summary keeps exact scoped sources, warns on imbalance and clears stale data', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  let denyIncome = false;
  const runs: { id: string; parameters: Record<string, string> }[] = [];
  const definitions = [
    {
      id: '41',
      name: 'Yapesa Balance Sheet',
      parameters: ['officeId', 'currencyCode', 'asOfDate'],
    },
    {
      id: '42',
      name: 'Yapesa Income Statement',
      parameters: ['officeId', 'currencyCode', 'startDate', 'endDate'],
    },
    {
      id: '43',
      name: 'Yapesa Portfolio At Risk',
      parameters: ['officeId', 'currencyCode'],
    },
  ].map((d) => ({
    ...d,
    description: '',
    parameters: d.parameters.map((key) => ({
      key,
      label: key,
      type: key.includes('Date')
        ? 'date'
        : key === 'currencyCode'
          ? 'currency'
          : 'integer',
    })),
  }));
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture manager',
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
        json: definitions.map((d) => ({
          id: d.id,
          reportName: d.name,
          reportType: 'Table',
        })),
      });
    const definition = definitions.find(
      (d) =>
        path.endsWith(`/reports/${d.id}`) ||
        path.endsWith(`/reports/${d.id}/json`),
    );
    if (definition) {
      if (denyIncome && definition.id === '42')
        return route.fulfill({
          status: 403,
          json: { error: 'SACCO_REPORT_NOT_AVAILABLE' },
        });
      if (!path.endsWith('/json')) return route.fulfill({ json: definition });
      const { parameters } = route.request().postDataJSON();
      expect(parameters.officeId).toBe('-1');
      expect(parameters.currencyCode).toBe('UGX');
      runs.push({ id: definition.id, parameters });
      return route.fulfill({
        json: {
          report: definition,
          parameters,
          generated: '2026-12-06T10:00:00Z',
          columns:
            definition.id === '43'
              ? [
                  'as_of_date',
                  'active_loans',
                  'principal_outstanding',
                  'principal_at_risk_over_1_day',
                  'principal_at_risk_over_30_days',
                  'principal_at_risk_over_90_days',
                ]
              : ['category', 'amount'],
          rows:
            definition.id === '41'
              ? [
                  ['Assets', '9007199254740993.123456'],
                  ['Liabilities', '9007199254740990.123456'],
                  ['Capital and reserves', '1'],
                  ['Unclosed income less expenses', '1'],
                  ['Balance check', '1'],
                ]
              : definition.id === '42'
                ? [
                    ['Income', '3.01'],
                    ['Expenses', '1'],
                    ['Surplus / deficit', '2.01'],
                  ]
                : [['2026-12-06', '1', '3', '3', '1', '0']],
        },
      });
    }
    throw new Error(`Unexpected request ${path}`);
  });
  await page.goto('/#live');
  await page
    .getByRole('button', { name: 'Board dashboard', exact: true })
    .click();
  const panel = page.locator('section.panel').filter({
    has: page.getByRole('heading', { name: 'Board dashboard', exact: true }),
  });
  await panel
    .getByLabel('Income period start', { exact: true })
    .fill('2026-01-01');
  const cutoff = panel.getByLabel('Income period end / balance sheet cutoff', {
    exact: true,
  });
  await cutoff.fill('2026-06-30');
  await panel
    .getByRole('button', { name: 'Load board summary', exact: true })
    .click();
  await expect(
    panel.getByText('9007199254740993.123456', { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText('33.33%', { exact: true })).toBeVisible();
  await expect(panel.getByRole('alert')).toContainText('does not balance');
  await expect(panel.getByText('2026-12-06', { exact: true })).toBeVisible();
  expect(runs).toHaveLength(3);
  expect(runs.find((r) => r.id === '41')!.parameters.asOfDate).toBe(
    '2026-06-30',
  );
  expect(runs.find((r) => r.id === '43')!.parameters).toEqual({
    officeId: '-1',
    currencyCode: 'UGX',
  });
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    panel.getByRole('button', { name: 'Export board summary as CSV' }).click(),
  ]);
  let content = '';
  for await (const chunk of (await csv.createReadStream())!)
    content += chunk.toString();
  expect(content).toContain('9007199254740993.123456');
  expect(content).toContain('2026-12-06T10:00:00Z');
  expect(content).toContain(org);
  expect(content).toContain('asOfDate');
  denyIncome = true;
  await cutoff.fill('2026-07-31');
  await expect(
    panel.getByText('9007199254740993.123456', { exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole('button', { name: 'Export board summary as CSV' }),
  ).toHaveCount(0);
  await panel
    .getByRole('button', { name: 'Load board summary', exact: true })
    .click();
  const income = panel.locator('.board-source').filter({
    has: page.getByRole('heading', { name: 'Income statement', exact: true }),
  });
  await expect(income.getByRole('status')).toContainText('unavailable');
  await expect(income.getByText('2.01', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('33.33%', { exact: true })).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
