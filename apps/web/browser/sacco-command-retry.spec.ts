import { test, expect } from '@playwright/test';

test('uncertain cash requests keep the same reference and queued receipts show pending approval', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const sacco = `/api/saccos/${org}`;
  const submissions: { request_id: string }[] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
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
    if (path === '/api/groups' || path === '/api/programmes')
      return route.fulfill({ json: [] });
    if (path === '/api/saccos')
      return route.fulfill({
        json: [
          { id: org, name: 'Fixture SACCO', currency: 'UGX', can_work: true },
        ],
      });
    if (path === sacco)
      return route.fulfill({ json: { configured: true, linked: true } });
    if (path === `${sacco}/catalog`)
      return route.fulfill({
        json: {
          resources: [
            { id: 'savings', label: 'Savings', detail: true, page: false },
          ],
          operations: [
            {
              id: 'savings.deposit',
              label: 'Record deposit',
              resource: 'savings',
              target: true,
              fields: [
                {
                  key: 'transactionAmount',
                  label: 'Amount',
                  type: 'decimal',
                  required: true,
                },
              ],
            },
          ],
        },
      });
    if (path === `${sacco}/records/savings`)
      return route.fulfill({ json: [{ id: '5', accountNo: 'SV-0005' }] });
    if (path === `${sacco}/commands`) {
      expect(route.request().method()).toBe('POST');
      const request = route.request().postDataJSON();
      submissions.push(request);
      if (submissions.length < 3)
        return route.fulfill({
          status: submissions.length === 1 ? 503 : 409,
          json: { error: 'FINERACT_OUTCOME_UNCERTAIN' },
        });
      return route.fulfill({
        json: {
          id: request.request_id,
          status: 'succeeded',
          result: { command_id: '42', status: 'awaiting_checker' },
        },
      });
    }
    throw new Error(`Unexpected API request: ${path}`);
  });
  await page.goto('/#live');
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await page.getByLabel('Choose an action').selectOption('savings.deposit');
  await page.getByLabel('Amount', { exact: true }).fill('42');
  const submit = page.getByRole('button', { name: 'Submit for processing' });
  const retry = page.getByRole('button', {
    name: 'Check or retry this same reference',
  });
  await submit.click();
  await expect(retry).toBeEnabled();
  await expect(submit).toBeDisabled();
  await expect(page.locator('code')).toHaveText(submissions[0]!.request_id);
  await retry.click();
  await expect(page.getByRole('alert')).toContainText(
    'The outcome is not yet confirmed',
  );
  await expect(retry).toBeEnabled();
  await expect(submit).toBeDisabled();
  await expect(page.locator('code')).toHaveText(submissions[0]!.request_id);
  await retry.click();
  await expect(
    page.getByText(
      'Submitted for independent approval. No financial entry has been posted.',
    ),
  ).toBeVisible();
  await expect(retry).toHaveCount(0);
  expect(submissions).toEqual(Array(3).fill(submissions[0]));
});
