import { test, expect } from '@playwright/test';

test('uncertain cash requests keep the same reference and checker decisions clear the queue item', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const sacco = `/api/saccos/${org}`;
  const submissions: { request_id: string }[] = [];
  const original = '00000000-0000-4000-8000-000000000012';
  let rejected = false;
  const recovered = {
    id: '41',
    name: 'Original teller',
    operation: 'savings.deposit',
    recovered: true,
    original_request: original,
    review_hash: 'a'.repeat(64),
    can_check: true,
    values: { transactionAmount: '19' },
  };
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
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
    if (
      path === '/api/groups' ||
      path === '/api/programmes' ||
      path === '/api/lenders'
    )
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
            { id: 'approvals', label: 'Approvals', detail: true, page: false },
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
            {
              id: 'checker.reject',
              label: 'Reject pending command',
              resource: 'approvals',
              target: true,
              fields: [],
            },
          ],
        },
      });
    if (path === `${sacco}/records/savings`)
      return route.fulfill({ json: [{ id: '5', accountNo: 'SV-0005' }] });
    if (path === `${sacco}/records/approvals`) {
      if (url.searchParams.has('record')) {
        expect(rejected).toBe(false);
        return route.fulfill({ json: recovered });
      }
      return route.fulfill({ json: rejected ? [] : [recovered] });
    }
    if (path === `${sacco}/commands`) {
      expect(route.request().method()).toBe('POST');
      const request = route.request().postDataJSON();
      if (request.operation === 'checker.reject') {
        expect(request.record).toBe(recovered.id);
        expect(request.review_hash).toBe(recovered.review_hash);
        rejected = true;
        return route.fulfill({
          json: {
            id: request.request_id,
            status: 'succeeded',
            result: { command_id: recovered.id, status: 'awaiting_checker' },
          },
        });
      }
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

  await page.getByRole('button', { name: 'Approvals', exact: true }).click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await expect(
    page.getByText('Recovered after an interrupted submission.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.locator('code')).toHaveText(original);
  await page.getByLabel('Choose an action').selectOption('checker.reject');
  await submit.click();
  await expect(
    page.getByText('Request rejected. No financial entry was posted.'),
  ).toBeVisible();
  await expect(page.getByText('No records in this view.')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
