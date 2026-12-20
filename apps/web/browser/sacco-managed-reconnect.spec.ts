import { test, expect } from '@playwright/test';
import { saccoText as s } from '@yapesa/i18n';
test('managed staff reconnect without a native password and safely retry an interrupted acknowledgement', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010';
  let linked = false,
    connects = 0;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: '00000000-0000-4000-8000-000000000011',
            display_name: 'Synthetic teller',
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
          { id: org, name: 'Synthetic SACCO', currency: 'UGX', can_work: true },
        ],
      });
    if (path === `/api/saccos/${org}`)
      return route.fulfill({
        json: {
          configured: true,
          linked,
          can_reconnect: !linked,
          roles: ['teller'],
          username: linked ? 'yp_generated' : null,
          expected_username: 'yp_generated',
        },
      });
    if (path.endsWith('/reconnect')) {
      const body = route.request().postDataJSON();
      expect(Object.keys(body)).toEqual(['device_id']);
      expect(body.device_id).toMatch(/^[a-f0-9-]{36}$/);
      connects++;
      linked = true;
      if (connects === 1) return route.abort('failed');
      return route.fulfill({
        json: { id: '00000000-0000-4000-8000-000000000011' },
      });
    }
    if (path.endsWith('/catalog'))
      return route.fulfill({
        json: {
          resources: [
            {
              id: 'members',
              label: 'Members',
              detail: false,
              template: false,
              page: false,
            },
          ],
          operations: [],
        },
      });
    if (path.endsWith('/records/members'))
      return route.fulfill({
        json: { pageItems: [], totalFilteredRecords: '0' },
      });
    if (path.endsWith('/disconnect')) {
      linked = false;
      return route.fulfill({
        json: { id: '00000000-0000-4000-8000-000000000011' },
      });
    }
    throw Error(`Unexpected ${path}`);
  });
  await page.goto('/#live');
  await expect(
    page.getByRole('button', { name: s.reconnect, exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel(s.password, { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: s.reconnect, exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByRole('button', { name: s.reconnect, exact: true }).click();
  await expect(
    page.getByRole('button', { name: s.disconnect, exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: s.reconnect, exact: true }),
  ).toHaveCount(0);
  expect(connects).toBe(2);
  await page.getByRole('button', { name: s.disconnect, exact: true }).click();
  await expect(
    page.getByRole('button', { name: s.reconnect, exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel(s.password, { exact: true })).toHaveCount(0);
});
