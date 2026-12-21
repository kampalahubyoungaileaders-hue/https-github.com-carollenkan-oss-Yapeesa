import { test, expect } from '@playwright/test';

test('lender opens the office collections worklist and sees exact components', async ({
  page,
}) => {
  const id = '00000000-0000-4000-8000-000000000021';
  const enrollment = '00000000-0000-7000-8000-000000000024';
  const activation = '00000000-0000-7000-8000-000000000025';
  let activationStatus: 'pending' | 'approved' | null = null;
  const reviewHash = 'a'.repeat(64);
  let status = 'pending';
  let submitted = false;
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
    if (path === `/api/lenders/${id}/borrowers`) {
      if (route.request().method() === 'POST') {
        const values = route.request().postDataJSON();
        expect(values).toEqual({
          request_id: expect.any(String),
          first_name: 'Jane',
          last_name: 'Borrower',
          mobile_number: '+256700000001',
          enrollment_date: '2026-11-03',
        });
        submitted = true;
        return route.fulfill({
          json: { id: values.request_id, status: 'pending', borrower_id: null },
        });
      }
      return route.fulfill({
        json: {
          can_enroll: true,
          enrollments: [
            {
              id: enrollment,
              status,
              borrower_id: status === 'approved' ? '29' : null,
              activation_of: null,
              activation_status: activationStatus,
              can_activate: status === 'approved' && !activationStatus,
              can_view_profile: activationStatus === 'approved',
              recorded_at: '2026-11-03T08:00:00Z',
              review:
                status === 'pending'
                  ? {
                      first_name: 'Earlier',
                      last_name: 'Applicant',
                      enrollment_date: '2026-11-03',
                      mobile_number: '+256700000002',
                      review_hash: reviewHash,
                    }
                  : null,
            },
            ...(activationStatus
              ? [
                  {
                    id: activation,
                    status: activationStatus,
                    borrower_id: '29',
                    activation_of: enrollment,
                    activation_status: null,
                    can_activate: false,
                    can_view_profile: false,
                    recorded_at: '2026-11-03T09:00:00Z',
                    review:
                      activationStatus === 'pending'
                        ? {
                            activation_date: '2026-11-04',
                            review_hash: reviewHash,
                          }
                        : null,
                  },
                ]
              : []),
          ],
        },
      });
    }
    if (path === `/api/lenders/${id}/borrowers/${enrollment}`) {
      expect(route.request().method()).toBe('GET');
      expect(activationStatus).toBe('approved');
      return route.fulfill({
        json: {
          borrower_id: '29',
          first_name: 'Earlier',
          last_name: 'Applicant',
          mobile_number: '+256700000002',
        },
      });
    }
    if (path === `/api/lenders/${id}/borrowers/${enrollment}/activate`) {
      expect(route.request().postDataJSON()).toEqual({
        request_id: expect.any(String),
        activation_date: '2026-11-04',
      });
      activationStatus = 'pending';
      return route.fulfill({
        json: { id: activation, status: activationStatus, borrower_id: '29' },
      });
    }
    if (path === `/api/lenders/${id}/borrowers/${activation}/review`) {
      expect(route.request().postDataJSON()).toEqual({
        action: 'approve',
        review_hash: reviewHash,
      });
      activationStatus = 'approved';
      return route.fulfill({
        json: { id: activation, status: activationStatus, borrower_id: '29' },
      });
    }
    if (path === `/api/lenders/${id}/borrowers/${enrollment}/review`) {
      expect(route.request().postDataJSON()).toEqual({
        action: 'approve',
        review_hash: reviewHash,
      });
      status = 'approved';
      return route.fulfill({
        json: { id: enrollment, status, borrower_id: '29' },
      });
    }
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
  const lenderNav = page.getByRole('navigation', { name: 'Lender workspace' });
  await expect(
    lenderNav.getByRole('button', { name: 'Collections' }),
  ).toHaveCSS('background-color', 'rgb(237, 237, 237)');
  await expect(page.getByText('UGX 10,015.25', { exact: true })).toBeVisible();
  const ageing = page.getByRole('table', {
    name: 'Collections ageing as of 2026-11-03',
  });
  await expect(
    ageing.getByRole('row', { name: /1–30 days overdue/ }),
  ).toContainText('10,015.25');
  await expect(
    ageing.getByRole('row', { name: /Due today or later/ }),
  ).toContainText('0');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download ageing CSV' }).click();
  expect((await download).suggestedFilename()).toBe(
    'collections-ageing-2026-11-03.csv',
  );
  const row = page.getByRole('row').filter({ hasText: 'LN-01' });
  await expect(row.getByText('Overdue')).toBeVisible();
  await expect(row.getByText('5.25', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Borrowers', exact: true }).click();
  await expect(lenderNav.getByRole('button', { name: 'Borrowers' })).toHaveCSS(
    'background-color',
    'rgb(237, 237, 237)',
  );
  await page.getByLabel('First name').fill('Jane');
  await page.getByLabel('Last name').fill('Borrower');
  await page.getByLabel('Mobile number (optional)').fill('+256700000001');
  await page.getByLabel('Enrollment date', { exact: true }).fill('2026-11-03');
  await page.getByRole('button', { name: 'Submit for review' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Awaiting independent review' }),
  ).toBeVisible();
  expect(submitted).toBe(true);
  await expect(page.getByText('Earlier Applicant · 2026-11-03')).toBeVisible();
  await expect(page.getByText('Mobile number +256700000002')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'View borrower profile' }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Approve enrollment' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: /Pending activation · Borrower 29/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Approve enrollment' }),
  ).toHaveCount(0);
  await page.getByLabel('Activation date', { exact: true }).fill('2026-11-04');
  await page
    .getByRole('button', { name: 'Request activation', exact: true })
    .click();
  await expect(
    page.getByText('Activation date 2026-11-04', { exact: true }),
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Approve activation', exact: true })
    .click();
  await expect(
    page.getByRole('status').filter({ hasText: /Borrower is active/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Approve activation', exact: true }),
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'View borrower profile' }).click();
  await expect(page.getByText('+256700000002', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Close borrower profile' }).click();
  await expect(page.getByText('+256700000002', { exact: true })).toHaveCount(0);
});
