import { test, expect } from '@playwright/test';
test('administrator preserves an interrupted staff plan and reconciles the saved reference', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010',
    person = '00000000-0000-4000-8000-000000000011';
  const refs: string[] = [];
  let job: Record<string, unknown> | null = null,
    interrupted = false,
    runs = 0;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: person,
            display_name: 'Fixture administrator',
            requires_mfa: true,
            mfa_verified: true,
            factors: [],
            can_administer: true,
          },
        },
      });
    if (['/api/groups', '/api/programmes', '/api/saccos'].includes(path))
      return route.fulfill({ json: [] });
    if (path === '/api/admin/workspace')
      return route.fulfill({
        json: {
          groups: [],
          currencies: [],
          people: [{ id: person, name: 'Fixture staff', staff_ready: true }],
          memberships: [],
        },
      });
    if (path === '/api/admin/saccos')
      return route.fulfill({
        json: {
          saccos: [{ id: org, name: 'Fixture SACCO', currency: 'UGX' }],
          instances: [],
          staff: [],
        },
      });
    if (path === '/api/admin/programmes')
      return route.fulfill({ json: { programmes: [], officers: [] } });
    if (path === '/api/admin/staff')
      return route.fulfill({ json: { invitations: [] } });
    if (path === '/api/admin/authenticator-recovery')
      return route.fulfill({ json: { cases: [] } });
    if (path === `/api/admin/saccos/${org}/staff-sync`) {
      const b = route.request().postDataJSON();
      refs.push(b.request_id);
      expect(b.roles).toEqual(['teller']);
      expect(b).not.toHaveProperty('password');
      job = {
        id: b.request_id,
        organisation: org,
        person,
        office: b.office,
        staff: b.staff,
        roles: b.roles,
        reason: b.reason,
        status: 'pending',
        recorded_at: '2026-12-07T08:00:00Z',
        completed_at: null,
      };
      if (!interrupted) {
        interrupted = true;
        return route.abort('failed');
      }
      return route.fulfill({ json: { id: b.request_id, status: 'pending' } });
    }
    if (path === '/api/admin/sacco-staff-sync')
      return route.fulfill({ json: job ? [job] : [] });
    if (job && path === `/api/admin/sacco-staff-sync/${job['id']}/run`) {
      runs++;
      job['status'] = 'completed';
      return route.fulfill({ json: { id: job['id'], status: 'completed' } });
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
    .getByRole('button', { name: 'Administration', exact: true })
    .click();
  await page
    .getByRole('button', {
      name: 'Synchronise accounting staff access',
      exact: true,
    })
    .click();
  const panel = page
    .locator('section')
    .filter({
      has: page.getByRole('heading', {
        name: 'Synchronise accounting staff access',
        exact: true,
      }),
    })
    .last();
  await panel
    .getByLabel('Staff organisation', { exact: true })
    .selectOption(org);
  await panel.getByLabel('Staff person', { exact: true }).selectOption(person);
  await panel
    .getByLabel('Employee branch reference', { exact: true })
    .fill('1');
  await panel.getByLabel('Employee reference', { exact: true }).fill('2');
  await panel.getByLabel('Teller', { exact: true }).check();
  await panel
    .getByLabel('Access change explanation', { exact: true })
    .fill('Approved fixture teller access');
  await panel
    .getByRole('button', { name: 'Save access plan', exact: true })
    .click();
  await expect(
    panel.getByRole('button', { name: 'Retry saved access plan', exact: true }),
  ).toBeVisible();
  await expect(
    panel.getByLabel('Staff person', { exact: true }),
  ).toBeDisabled();
  await panel
    .getByRole('button', { name: 'Retry saved access plan', exact: true })
    .click();
  await expect(
    panel.getByText('Pending reconciliation', { exact: false }),
  ).toBeVisible();
  expect(refs).toHaveLength(2);
  expect(refs[0]).toBe(refs[1]);
  await panel
    .getByRole('button', {
      name: 'Run or reconcile saved staff job',
      exact: true,
    })
    .click();
  await expect(panel.getByText('Completed', { exact: false })).toBeVisible();
  expect(runs).toBe(1);
  await expect(
    panel.getByRole('button', {
      name: 'Run or reconcile saved staff job',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
