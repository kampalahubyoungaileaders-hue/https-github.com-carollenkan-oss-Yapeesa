import { test, expect } from '@playwright/test';

test('private account reconciliation flags errors and clears results across organisations', async ({
  page,
}) => {
  const orgs = [
    '00000000-0000-4000-8000-000000000010',
    '00000000-0000-4000-8000-000000000012',
  ];
  const requests: string[] = [];
  page.on('request', (request) => {
    if (!['GET', 'HEAD'].includes(request.method()))
      requests.push(request.url());
  });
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
        json: orgs.map((id, i) => ({
          id,
          name: `Fixture ${i + 1}`,
          currency: 'UGX',
          can_work: true,
        })),
      });
    if (orgs.some((id) => path === `/api/saccos/${id}`))
      return route.fulfill({ json: { configured: false, linked: false } });
    throw new Error(`Unexpected request: ${path}`);
  });
  await page.goto('/#live');
  await page
    .getByRole('button', { name: 'Import reconciliation', exact: true })
    .click();
  const header =
    'source_ref,account_type,currency,currency_digits,status,balance,principal,interest,fees,penalties,overpayment\r\n';
  const source =
    header + '9007199254740993,savings,UGX,2,active,-12.34,,,,,\r\n';
  const upload = (label: string, text: string) =>
    page.getByLabel(label, { exact: true }).setInputFiles({
      name: 'synthetic.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(text),
    });
  await page.getByLabel('Snapshot cutoff date').fill('2026-06-30');
  await upload('Source snapshot CSV', source);
  await upload('Rehearsal snapshot CSV', source.replace('-12.34', '-12.33'));
  await page
    .getByRole('button', { name: 'Compare snapshots', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Account differences found' }),
  ).toBeVisible();
  await expect(
    page.getByText('savings 9007199254740993: amount changed', { exact: true }),
  ).toBeVisible();
  await upload('Rehearsal snapshot CSV', source);
  await expect(
    page.getByRole('heading', { name: 'Account differences found' }),
  ).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Compare snapshots', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Account snapshots match' }),
  ).toBeVisible();
  await expect(
    page.getByText('Source has 1 negative savings balances.', { exact: false }),
  ).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page
      .getByRole('button', { name: 'Download reconciliation report' })
      .click(),
  ]);
  expect(download.suggestedFilename()).toBe('account-reconciliation.json');
  const stream = await download.createReadStream();
  let report = '';
  for await (const chunk of stream!) report += chunk.toString();
  const json = JSON.parse(report);
  expect(json.sourceSha256).toMatch(/^[a-f0-9]{64}$/);
  expect(json.comparison.controls[0].source[0]).toBe('-1234');
  expect(json.cutoffDate).toBe('2026-06-30');
  await upload(
    'Rehearsal snapshot CSV',
    source + source.split('\r\n')[1] + '\r\n',
  );
  await page
    .getByRole('button', { name: 'Compare snapshots', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Snapshot errors must be resolved' }),
  ).toBeVisible();
  await expect(
    page.getByText('Row 3: duplicate reference', { exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole('combobox').selectOption(orgs[1]!);
  await expect(
    page.getByRole('heading', {
      name: 'Import dry run: account reconciliation',
    }),
  ).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Import reconciliation', exact: true })
    .click();
  expect(
    await page.getByLabel('Source snapshot CSV', { exact: true }).inputValue(),
  ).toBe('');
  expect(requests).toEqual([]);
});
