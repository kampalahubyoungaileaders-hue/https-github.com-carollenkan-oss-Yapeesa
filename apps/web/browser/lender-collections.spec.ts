import { test, expect } from '@playwright/test';

test('lender opens the office collections worklist and sees exact components', async ({
  page,
}) => {
  const id = '00000000-0000-4000-8000-000000000021';
  await page.route('**/api/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: id,
            display_name: 'Loan officer',
            mfa_verified: true,
            requires_mfa: true,
            can_administer: false,
            factors: [],
          },
        },
      });
    if (['/api/groups', '/api/programmes', '/api/saccos'].includes(path))
      return route.fulfill({ json: [] });
    if (path === '/api/lenders')
      return route.fulfill({
        json: [{ id, name: 'Fixture lender', currency: 'UGX' }],
      });
    expect(path).toBe(`/api/lenders/${id}/collections`);
    expect(route.request().method()).toBe('GET');
    return route.fulfill({
      json: {
        office: '11',
        currency: 'UGX',
        as_of: '2026-11-03',
        total: '10015.25',
        rows: [
          {
            loan: '1',
            account: 'LN-01',
            member: '9',
            due: '2026-11-02',
            overdue: true,
            principal: '10000',
            interest: '10',
            fees: '5.25',
            penalties: '0',
            total: '10015.25',
          },
        ],
      },
    });
  });
  await page.goto('/#live');
  await expect(
    page.getByRole('heading', { name: 'Lender collections' }),
  ).toBeVisible();
  await expect(page.getByText('UGX 10,015.25', { exact: true })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: 'LN-01' });
  await expect(row.getByText('Overdue')).toBeVisible();
  await expect(row.getByText('5.25', { exact: true })).toBeVisible();
});
