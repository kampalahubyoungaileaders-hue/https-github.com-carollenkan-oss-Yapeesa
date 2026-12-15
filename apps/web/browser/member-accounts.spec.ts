import { test, expect } from '@playwright/test';
test('a phone/PIN member reads exact own records and clears them when another scope fails', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010',
    other = '00000000-0000-4000-8000-000000000020';
  const reads: string[] = [];
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url()),
      path = url.pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture member',
            requires_mfa: false,
            mfa_verified: false,
            factors: [],
            can_administer: false,
          },
        },
      });
    if (
      [
        '/api/groups',
        '/api/programmes',
        '/api/lenders',
        '/api/saccos',
      ].includes(path)
    )
      return route.fulfill({ json: [] });
    if (path === '/api/member/institutions')
      return route.fulfill({
        json: [
          { id: org, name: 'Fixture SACCO', currency: 'UGX', kind: 'sacco' },
          {
            id: other,
            name: 'Other membership',
            currency: 'UGX',
            kind: 'sacco',
          },
        ],
      });
    if (path.startsWith(`/api/member/institutions/${other}/`))
      return route.fulfill({
        status: 403,
        json: { error: 'PERMISSION_DENIED' },
      });
    if (
      path ===
      `/api/member/institutions/${org}/statements/savings/9007199254740993.pdf`
    ) {
      reads.push(path);
      expect(url.searchParams.get('from')).toBe('2026-12-01');
      expect(url.searchParams.get('to')).toBe('2026-12-07');
      return route.fulfill({
        contentType: 'application/pdf',
        body: Buffer.from('%PDF-1.7\nSynthetic member statement download'),
      });
    }
    if (path === `/api/member/institutions/${org}/records/accounts`) {
      reads.push(path);
      return route.fulfill({
        json: {
          generated: '2026-12-07T08:00:00Z',
          kind: 'accounts',
          data: {
            savingsAccounts: [
              {
                id: '9007199254740993',
                accountNo: '=spreadsheet',
                productName: 'Fixture savings',
                status: { value: 'Active' },
              },
            ],
          },
        },
      });
    }
    if (path === `/api/member/institutions/${org}/records/savings`) {
      reads.push(path);
      expect(url.searchParams.get('record')).toBe('9007199254740993');
      return route.fulfill({
        json: {
          generated: '2026-12-07T08:01:00Z',
          kind: 'savings',
          data: {
            id: '9007199254740993',
            accountNo: '=spreadsheet',
            currency: { code: 'UGX' },
            summary: { accountBalance: '9007199254740993.123456' },
            transactions: Array.from({ length: 51 }, (_, i) => ({
              id: String(9007199254740993n + BigInt(i)),
              date: ['2026', '12', '7'],
              amount: i === 0 ? '0.000001' : '1',
              runningBalance: i === 0 ? '9007199254740993.123456' : '0',
              type: { value: 'Deposit' },
            })),
          },
        },
      });
    }
    throw Error(`Unexpected request ${path}`);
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
  await page
    .getByRole('combobox', { name: 'My institution', exact: true })
    .selectOption(org);
  await page
    .getByRole('button', {
      name: 'View my account · =spreadsheet',
      exact: true,
    })
    .click();
  await expect(page.getByText('0.000001', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(
    page.getByRole('cell', { name: '9007199254741043', exact: true }),
  ).toBeVisible();
  const [csv] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('button', {
        name: 'Export displayed account as CSV',
        exact: true,
      })
      .click(),
  ]);
  let content = '';
  for await (const c of (await csv.createReadStream())!)
    content += c.toString();
  expect(content).toContain('9007199254740993.123456');
  expect(content).toContain("'=spreadsheet");
  expect(content).toContain('2026-12-07T08:01:00Z');
  await page
    .getByLabel('Statement transaction dates from', { exact: true })
    .fill('2026-12-01');
  await page
    .getByLabel('Statement transaction dates to', { exact: true })
    .fill('2026-12-07');
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('button', {
        name: 'Generate current account PDF',
        exact: true,
      })
      .click(),
  ]);
  expect(pdf.suggestedFilename()).toBe('yapesa-my-account.pdf');
  await page
    .getByRole('combobox', { name: 'My institution', exact: true })
    .selectOption(other);
  await expect(page.getByRole('alert')).toContainText('Unable to load');
  await expect(
    page.getByRole('button', {
      name: 'Export displayed account as CSV',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(reads).toHaveLength(3);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
