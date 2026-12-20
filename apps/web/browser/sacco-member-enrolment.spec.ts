import { expect, test } from '@playwright/test';

test('SACCO staff register and activate a pending member through separate reviews', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  const sacco = `/api/saccos/${org}`;
  const requests: unknown[] = [];
  let registrationApproved = false;
  let activationApproved = false;
  const field = (key: string, label: string, type = 'text') => ({
    key,
    label,
    type,
    required: true,
  });
  await page.route('**/api/**', async (route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    switch (pathname) {
      case '/api/session':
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
      case '/api/groups':
      case '/api/programmes':
      case '/api/lenders':
        return route.fulfill({ json: [] });
      case '/api/saccos':
        return route.fulfill({
          json: [
            { id: org, name: 'Fixture SACCO', currency: 'UGX', can_work: true },
          ],
        });
      case sacco:
        return route.fulfill({ json: { configured: true, linked: true } });
      case `${sacco}/catalog`:
        return route.fulfill({
          json: {
            resources: [
              {
                id: 'members',
                label: 'Members and KYC',
                detail: true,
                page: true,
                template: true,
              },
            ],
            operations: [
              {
                id: 'member.create',
                label: 'Register a member',
                resource: 'members',
                target: false,
                fields: [
                  field('officeId', 'Branch', 'id'),
                  field('firstname', 'First name'),
                  field('lastname', 'Last name'),
                  field('submittedOnDate', 'Application date', 'date'),
                ],
              },
              {
                id: 'member.activate',
                label: 'Activate member',
                resource: 'members',
                target: true,
                fields: [field('activationDate', 'Activation date', 'date')],
              },
            ],
          },
        });
      case `${sacco}/records/members`: {
        if (searchParams.has('template'))
          return route.fulfill({
            json: { officeOptions: [{ id: '1', name: 'Main branch' }] },
          });
        const member = {
          id: '15',
          displayName: 'Sample Member',
          active: activationApproved,
          status: activationApproved
            ? { code: 'clientStatusType.active', value: 'Active' }
            : { code: 'clientStatusType.pending', value: 'Pending' },
        };
        if (searchParams.has('record')) {
          expect(searchParams.get('record')).toBe(member.id);
          expect(registrationApproved).toBe(true);
          return route.fulfill({ json: member });
        }
        return route.fulfill({
          json: {
            pageItems: registrationApproved ? [member] : [],
            totalFilteredRecords: registrationApproved ? '1' : '0',
          },
        });
      }
      case `${sacco}/commands`: {
        const body = route.request().postDataJSON();
        requests.push(body);
        if (body.operation === 'member.create') {
          expect(body.record).toBeUndefined();
          expect(body.values).toEqual({
            officeId: '1',
            firstname: 'Sample',
            lastname: 'Member',
            submittedOnDate: '2026-12-01',
          });
          if (requests.length === 1)
            return route.fulfill({ json: { status: 'uncertain' } });
        } else {
          expect(body.operation).toBe('member.activate');
          expect(body.record).toBe('15');
          expect(body.values).toEqual({ activationDate: '2026-12-02' });
        }
        return route.fulfill({
          json: {
            id: body.request_id,
            status: 'succeeded',
            result: { status: 'awaiting_checker' },
          },
        });
      }
      default:
        throw new Error(`Unexpected request ${pathname}`);
    }
  });
  await page.goto('/#live');
  const action = page.getByLabel('Choose an action');
  const activation = action.getByRole('option', { name: 'Activate member' });
  const submit = page.getByRole('button', { name: 'Submit for processing' });
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  await page.getByRole('button', { name: 'Start member registration' }).click();
  await expect(activation).toHaveAttribute('disabled', '');
  await page.getByRole('combobox', { name: 'Branch' }).selectOption('1');
  await page.getByLabel('First name').fill('Sample');
  await page.getByLabel('Last name').fill('Member');
  await page.getByLabel('Application date').fill('2026-12-01');
  await submit.click();
  await expect(submit).toBeDisabled();
  await page
    .getByRole('button', { name: 'Check or retry this same reference' })
    .click();
  await expect(
    page.getByText('Registration submitted for independent approval.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(submit).toHaveCount(0);
  expect(requests[1]).toEqual(requests[0]);
  await expect(activation).toHaveAttribute('disabled', '');

  registrationApproved = true;
  await refresh.click();
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await action.selectOption('member.activate');
  await expect(page.getByRole('textbox', { name: 'Reference' })).toBeDisabled();
  await page.getByLabel('Activation date').fill('2026-12-02');
  await submit.click();
  await expect(
    page.getByText('Activation submitted for independent approval.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(submit).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Pending' })).toBeVisible();

  activationApproved = true;
  await refresh.click();
  await expect(
    page.getByRole('cell', { name: 'Active', exact: true }),
  ).toBeVisible();
  await expect(activation).toHaveAttribute('disabled', '');
  expect(requests).toHaveLength(3);
});
