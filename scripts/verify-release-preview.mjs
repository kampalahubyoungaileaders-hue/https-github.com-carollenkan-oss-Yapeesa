import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium, expect } from '@playwright/test';

const outputFile = process.argv[2];
if (!outputFile) throw new Error('Pass the preview HTML filename');
const url = pathToFileURL(resolve(outputFile));
const browser = await chromium.launch();
try {
  for (const viewport of [
    { width: 1440, height: 960 },
    { width: 360, height: 780 },
  ]) {
    const page = await browser.newPage({ viewport, offline: true });
    const errors = [];
    const network = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('request', (request) => {
      if (/^https?:/.test(request.url())) network.push(request.url());
    });
    await page.goto(url.href + '#live');
    await expect(
      page.getByRole('heading', { name: 'Your workspace' }),
    ).toBeVisible();
    await expect(page.locator('a[href="#live"]')).toHaveCount(0);
    await page
      .getByRole('button', { name: 'Record shares', exact: true })
      .click();
    const dialog = page.getByRole('dialog', {
      name: 'Record a share purchase',
    });
    await dialog.getByLabel('Member', { exact: true }).selectOption('amina');
    await dialog.getByLabel('Number of shares', { exact: true }).fill('3');
    await dialog
      .getByLabel('Note (optional)', { exact: true })
      .fill('Offline release check');
    await dialog.getByRole('button', { name: 'Save sample record' }).click();
    await expect(page.getByRole('status')).toContainText(
      'Sample share purchase recorded',
    );
    if (viewport.width < 760)
      await page
        .getByRole('button', { name: 'Open navigation', exact: true })
        .click();
    await page.getByRole('link', { name: 'Ledger', exact: true }).click();
    await page.reload();
    await page.getByRole('searchbox').fill('Offline release check');
    await expect(page.locator('.record-row')).toHaveCount(1);
    await expect(page.locator('.record-row')).toContainText('UGX 15,000');
    assert.deepEqual(errors, []);
    assert.deepEqual(network, []);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(
  'The standalone Groups preview passed desktop and phone checks offline.',
);
