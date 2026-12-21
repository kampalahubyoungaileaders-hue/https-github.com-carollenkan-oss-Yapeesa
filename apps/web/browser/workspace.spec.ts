import { test, expect, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';

async function navigate(page: Page, name: string) {
  if ((page.viewportSize()?.width ?? 1440) < 760)
    await page
      .getByRole('button', { name: 'Open navigation', exact: true })
      .click();
  await page.getByRole('link', { name, exact: true }).click();
}
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
}
async function purchase(
  page: Page,
  count: string,
  note: string,
  date = '2026-11-03',
) {
  await page
    .getByRole('button', { name: 'Record shares', exact: true })
    .click();
  const dialog = page.getByRole('dialog', {
    name: 'Record a share purchase',
    exact: true,
  });
  await dialog.getByLabel('Member', { exact: true }).selectOption('amina');
  await dialog.getByLabel('Meeting date', { exact: true }).fill(date);
  await dialog.getByLabel('Number of shares', { exact: true }).fill(count);
  await dialog.getByLabel('Note (optional)', { exact: true }).fill(note);
  await dialog
    .getByRole('button', { name: 'Save sample record', exact: true })
    .click();
}

test('sign-in presents the account and demo paths clearly', async ({
  page,
}, info) => {
  await page.route('**/api/session', (route) =>
    route.fulfill({ json: { configured: true, user: null } }),
  );
  await page.route('**/api/auth/recovery/cancel', (route) =>
    route.fulfill({ json: { ok: true } }),
  );
  await page.goto('/#live');
  await expect(
    page.getByRole('heading', { name: 'Sign in to Yapesa' }),
  ).toBeVisible();
  await expect(page.getByLabel('Phone number')).toBeVisible();
  await expect(page.getByLabel('6-digit PIN')).toHaveAttribute(
    'type',
    'password',
  );
  await expect(
    page.getByRole('button', { name: 'Sign in', exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole('button', { name: 'First-time account setup' }),
  ).toBeVisible();
  await noOverflow(page);
  await page.screenshot({
    path: info.outputPath('sign-in.png'),
    fullPage: true,
  });
  await page.getByRole('button', { name: 'Forgot your PIN?' }).click();
  await expect(
    page.getByRole('heading', { name: 'Recover your PIN' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Back to sign in' }).click();
  await page.getByRole('link', { name: 'Open demo' }).click();
  await expect(
    page.getByRole('heading', { name: 'Your workspace' }),
  ).toBeVisible();
});

test('group workspace, share recording, persistence, reversal, limits and export', async ({
  page,
}, info) => {
  if (info.project.name === 'desktop') {
    await page.setViewportSize({ width: 1143, height: 1376 });
  }
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('/');
  await expect(page.locator('img.brand-logo')).toHaveJSProperty(
    'naturalWidth',
    920,
  );
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
    'href',
    '/favicon.png',
  );
  await expect(page.locator('nav a[aria-current="page"]')).toHaveText(
    'Overview',
  );
  await expect(page.locator('nav a[aria-current="page"]')).toHaveCSS(
    'box-shadow',
    'none',
  );
  await expect(page.locator('nav a[aria-current="page"]')).toHaveCSS(
    'background-color',
    'rgb(0, 127, 56)',
  );
  await expect(page.locator('nav a[aria-current="page"]')).toHaveCSS(
    'color',
    'rgb(255, 255, 255)',
  );
  await expect(page.locator('html')).toHaveCSS(
    'background-color',
    'rgb(239, 247, 250)',
  );
  const credits = page.locator('.workspace-footer');
  await expect(
    credits.getByRole('link', { name: 'Solid Elf' }),
  ).toHaveAttribute('href', 'https://www.solidelf.org');
  await expect(credits).toContainText(
    'A product of Solid Elf. Managed and maintained by Fencher Technologies.',
  );
  await expect(page.getByRole('link', { name: 'Solid Elf' })).toHaveCount(1);
  await expect(page.locator('.sidebar')).toHaveCSS(
    'background-color',
    'rgb(8, 62, 77)',
  );
  await expect(
    page.getByRole('heading', { name: 'Your workspace', exact: true }),
  ).toBeVisible();
  const sampleDetails = page.locator('.demo-notice');
  const aboutSampleData = sampleDetails.getByText('About the sample data');
  await expect(aboutSampleData).toBeVisible();
  await expect(sampleDetails.locator('p').first()).toBeHidden();
  await aboutSampleData.click();
  await expect(
    sampleDetails.getByText(
      'Sample records only. Changes stay in this browser and are not live financial records.',
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    sampleDetails.getByText(/Fixed sample snapshot: 15 August/),
  ).toBeVisible();
  await aboutSampleData.click();
  await expect(sampleDetails.locator('p').first()).toBeHidden();
  await expect(page.getByText('Demo workspace', { exact: true })).toHaveCount(
    1,
  );
  await expect(page.locator('.topbar .avatar')).toHaveCount(0);
  const storage = page.locator('.persistence');
  await expect(storage).toHaveText('Saved in this browser');
  await expect(storage.locator('span')).toHaveCount(0);
  await expect(storage).toHaveCSS('color', 'rgb(89, 89, 89)');
  await expect(page.locator('.demo-notice')).toHaveCSS(
    'background-color',
    'rgba(0, 0, 0, 0)',
  );
  await expect(page.locator('.cycle-status > span')).toHaveCount(0);
  const chart = page.getByRole('list', {
    name: 'Share purchases over time (UGX)',
  });
  await expect(chart.getByRole('listitem')).toHaveCount(6);
  await expect(page.locator('.chart-panel > .panel-heading')).toHaveCSS(
    'background-color',
    'rgb(11, 83, 96)',
  );
  await expect(chart.locator('.bar').first()).toHaveCSS(
    'background-color',
    'rgb(57, 126, 136)',
  );
  await expect(chart.locator('.bar').last()).toHaveCSS(
    'background-color',
    'rgb(0, 111, 51)',
  );
  const metricTops = await page
    .locator('.stats-grid .stat-card')
    .evaluateAll((metrics) =>
      metrics.map((metric) => metric.getBoundingClientRect().top),
    );
  expect(new Set(metricTops).size).toBe(
    info.project.name === 'desktop' ? 1 : 2,
  );
  if (info.project.name === 'desktop') {
    const headingHeights = await page
      .locator('.stats-grid .stat-top')
      .evaluateAll((headings) =>
        headings.map((heading) => heading.getBoundingClientRect().height),
      );
    expect(new Set(headingHeights).size).toBe(1);
  }
  await noOverflow(page);
  await expect(
    page.getByText('Choose one of the 3 sample groups to see its records.'),
  ).toBeVisible();
  await expect(
    page.locator('.group-card.selected .group-card-meta'),
  ).toContainText('25 members');
  await page.screenshot({
    path: info.outputPath('dashboard.png'),
    fullPage: true,
  });
  const baseline = await page
    .locator('.stat-card.accent .stat-value')
    .innerText();
  await purchase(page, '3', 'Browser check');
  await expect(page.getByRole('status')).toContainText(
    'Sample share purchase recorded.',
  );
  await navigate(page, 'Ledger');
  await page.getByRole('searchbox').fill('Browser check');
  await expect(page.locator('.record-row')).toHaveCount(1);
  await expect(page.locator('.record-row')).toContainText('UGX 15,000');
  await expect(page.locator('.record-row svg')).toHaveCount(1);
  await expect(page.locator('.record-row svg')).toBeVisible();
  if (info.project.name === 'desktop') {
    await page.locator('.record-row').hover();
    await expect(page.locator('.record-row')).toHaveCSS(
      'background-color',
      'rgb(245, 245, 245)',
    );
  }
  await page.reload();
  await page.getByRole('searchbox').fill('Browser check');
  await expect(page.locator('.record-row')).toHaveCount(1);
  await page.locator('.record-row').click();
  const journal = page.getByRole('dialog', { name: 'Journal detail' });
  await expect(journal.locator('.journal-meta dt').first()).toHaveCSS(
    'color',
    'rgb(89, 89, 89)',
  );
  await expect(
    journal.getByRole('columnheader', { name: 'Account' }),
  ).toHaveCSS('background-color', 'rgb(245, 245, 245)');
  await expect(journal.getByText('Balanced', { exact: true })).toBeVisible();
  await noOverflow(page);
  await page
    .getByRole('button', { name: 'Reverse entry', exact: true })
    .click();
  await page
    .getByLabel('Reason', { exact: true })
    .fill('Browser check correction');
  await page.getByRole('button', { name: 'Add reversal', exact: true }).click();
  await expect(page.getByRole('status')).toContainText(
    'Reversing entry added.',
  );
  await expect(page.locator('.record-row')).toHaveCount(2);
  await navigate(page, 'Overview');
  await expect(page.locator('.stat-card.accent .stat-value')).toHaveText(
    baseline,
  );
  await page.getByLabel('Choose a savings group').selectOption('nakawa');
  await expect(page.locator('.group-card.selected')).toContainText(
    'Nakawa Community Savers',
  );
  await expect(page.locator('.group-card[aria-pressed="true"]')).toHaveCSS(
    'background-color',
    'rgb(0, 127, 56)',
  );
  await navigate(page, 'Members');
  await expect(page.locator('.member-row')).toHaveCount(18);
  await page.getByRole('searchbox').fill('Amina');
  await expect(page.locator('.member-row')).toHaveCount(1);
  await page.locator('.member-row').click();
  await expect(
    page.getByRole('heading', { name: 'Member passbook', exact: true }),
  ).toBeVisible();
  await noOverflow(page);
  await navigate(page, 'Meetings');
  const meetingRow = page.locator('.meeting-row').first();
  await expect(meetingRow.locator('svg')).toHaveCount(1);
  await expect(meetingRow.locator('svg')).toBeVisible();
  await meetingRow.click();
  await expect(
    page.getByRole('heading', { name: 'Meeting records', exact: true }),
  ).toBeVisible();
  await noOverflow(page);
  await page.getByLabel('Choose a savings group').selectOption('umoja');
  await purchase(page, '5', 'Limit check', '2026-11-04');
  await expect(page.getByRole('status')).toContainText(
    'Sample share purchase recorded.',
  );
  await purchase(page, '1', 'Too many shares', '2026-11-04');
  await expect(page.getByRole('alert')).toContainText(
    'The total must stay within this group’s meeting limit.',
  );
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await navigate(page, 'Ledger');
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe('yapesa-demo-umoja-ledger.csv');
  const path = await download.path();
  expect(path).not.toBeNull();
  const csv = await readFile(path!, 'utf8');
  expect(csv).toContain('Browser check correction');
  expect(csv).toContain('Limit check');
  expect(csv).not.toContain('Too many shares');
  await noOverflow(page);
  expect(errors).toEqual([]);
});
