import { expect, test } from '@playwright/test';

for (const action of ['repay', 'writeoff', 'correct', 'reschedule'] as const) {
  test(`lender records independently reviewed ${action}`, async ({ page }) => {
    const rescheduling = action === 'reschedule';
    const correcting = action === 'correct';
    const writingOff = action === 'writeoff';
    const org = '00000000-0000-4000-8000-000000000071';
    const borrower = '00000000-0000-4000-8000-000000000072';
    const loan = '00000000-0000-4000-8000-000000000073';
    const payment = '00000000-0000-4000-8000-000000000074';
    const path = `/api/lenders/${org}`;
    const hash = 'a'.repeat(64);
    let pending = false;
    let paid = false;
    let applied = false;
    await page.route('**/api/**', (route) => {
      const request = route.request();
      const url = new URL(request.url()).pathname;
      if (url === '/api/session')
        return route.fulfill({
          json: {
            configured: true,
            user: {
              person_id: org,
              display_name: 'Lender staff',
              mfa_verified: true,
              requires_mfa: true,
              can_administer: false,
              factors: [],
            },
          },
        });
      if (['/api/groups', '/api/programmes', '/api/saccos'].includes(url))
        return route.fulfill({ json: [] });
      if (url === '/api/lenders')
        return route.fulfill({
          json: [{ id: org, name: 'Lender branch', currency: 'UGX' }],
        });
      if (url === `${path}/collections`)
        return route.fulfill({
          json: {
            office: '1',
            currency: 'UGX',
            as_of: null,
            total: '0',
            rows: [],
          },
        });
      if (url === `${path}/loans/${loan}`)
        return route.fulfill({
          json: {
            loan: '84',
            currency: 'UGX',
            active: rescheduling || !paid,
            outstanding: paid && !rescheduling ? '0' : '101000',
            schedule: [
              {
                installment: '1',
                due_on: paid && rescheduling ? '2027-01-15' : '2026-12-28',
                outstanding: paid && !rescheduling ? '0' : '101000',
              },
            ],
            repaid: paid && action === 'repay' ? '101000' : '0',
          },
        });
      if (url === `${path}/loans/${payment}/review`) {
        expect(request.postDataJSON()).toEqual({ decision: 'approve', hash });
        paid = true;
        return route.fulfill({
          json: { id: payment, status: 'posted', resource_id: '90' },
        });
      }
      expect(url).toBe(`${path}/loans`);
      if (request.method() === 'POST') {
        const input = request.postDataJSON();
        if (input.operation === 'apply') {
          expect(input).toEqual({
            request_id: expect.any(String),
            operation: 'apply',
            link: borrower,
            date: '2026-12-10',
            amount: '100000',
            product: '5',
            disbursement_date: '2026-12-10',
          });
          applied = true;
          return route.fulfill({
            json: {
              id: input.request_id,
              status: 'pending',
              resource_id: null,
            },
          });
        }
        expect(input).toEqual({
          request_id: expect.any(String),
          operation: action,
          link: loan,
          date: '2026-12-19',
          ...(!rescheduling ? { amount: correcting ? '20000' : '101000' } : {}),
          ...(rescheduling
            ? {
                installment_date: '2026-12-28',
                new_due_date: '2027-01-15',
                reason_code: '6',
                reason: 'Verified delayed income',
              }
            : correcting
              ? {
                  payment: '4',
                  transaction: '91',
                  reason: 'Correct transfer amount',
                }
              : writingOff
                ? { reason: 'Approved loss assessment' }
                : { payment: '3' }),
        });
        pending = true;
        return route.fulfill({
          json: { id: payment, status: 'pending', resource_id: null },
        });
      }
      return route.fulfill({
        json: {
          currency: 'UGX',
          borrowers: [{ id: borrower, borrower_id: '71' }],
          products: [{ id: '5', name: 'Working capital' }],
          payments: [
            { id: '3', name: 'Cash', cash: true },
            { id: '4', name: 'Transfer', cash: false },
          ],
          can_apply: true,
          can_approve: true,
          can_disburse: true,
          can_disburse_cash: true,
          can_repay: true,
          can_writeoff: writingOff,
          can_correct: correcting,
          reschedule_reasons: rescheduling
            ? [{ id: '6', name: 'Delayed income' }]
            : [],
          commands: [
            {
              id: loan,
              operation: 'apply',
              application: null,
              activation: borrower,
              status: 'posted',
              resource_id: '84',
              last_stage: 'disburse',
              blocked: pending && !paid,
              review: null,
            },
            ...(pending
              ? [
                  {
                    id: payment,
                    operation: action,
                    application: loan,
                    activation: borrower,
                    status: paid ? 'posted' : 'pending',
                    resource_id: paid ? '90' : null,
                    last_stage: null,
                    blocked: false,
                    cashier: action === 'repay' ? '12' : null,
                    cash_transaction: paid && action === 'repay' ? '90' : null,
                    review: paid
                      ? null
                      : {
                          hash,
                          date: '2026-12-19',
                          amount: rescheduling
                            ? null
                            : correcting
                              ? '20000'
                              : '101000',
                          previous_due: rescheduling ? '2026-12-28' : null,
                          new_due: rescheduling ? '2027-01-15' : null,
                          reason_code: rescheduling ? '6' : null,
                          product: null,
                          payment: correcting ? '4' : writingOff ? null : '3',
                          transaction: correcting ? '91' : null,
                          reason: rescheduling
                            ? 'Verified delayed income'
                            : correcting
                              ? 'Correct transfer amount'
                              : writingOff
                                ? 'Approved loss assessment'
                                : null,
                          borrower: null,
                          expected_disbursement: null,
                          interest_rate: null,
                          interest_type: null,
                          repayments: null,
                          repayment_every: null,
                          repayment_period: null,
                        },
                  },
                ]
              : []),
          ],
        },
      });
    });
    await page.goto('/#live');
    await page.getByRole('button', { name: 'Loans', exact: true }).click();
    await page.getByLabel('Active borrower').selectOption(borrower);
    await page.getByLabel('Loan product').selectOption('5');
    await page.getByLabel('Principal (UGX)').fill('100000');
    await page.getByLabel('Application date').fill('2026-12-10');
    await page.getByLabel('Expected disbursement date').fill('2026-12-10');
    await page.getByRole('button', { name: 'Submit loan application' }).click();
    await expect(
      page.getByRole('status').filter({ hasText: 'Loan application' }),
    ).toBeVisible();
    expect(applied).toBe(true);
    await page.getByLabel('Loan account', { exact: true }).selectOption(loan);
    await expect(
      page.getByText('Outstanding UGX 101000 · Repaid UGX 0'),
    ).toBeVisible();
    await page.getByText('Repayment schedule', { exact: true }).click();
    await expect(
      page.getByRole('row', { name: '1 2026-12-28 101000' }),
    ).toBeVisible();
    if (rescheduling) {
      await page.getByLabel('Current due date').selectOption('2026-12-28');
      await page.getByLabel('New due date').fill('2027-01-15');
      await page.getByLabel('Request date').fill('2026-12-19');
      await page.getByLabel('Rescheduling reason').selectOption('6');
      await page.getByLabel('Reason details').fill('Verified delayed income');
      await page
        .getByRole('button', { name: 'Request loan reschedule' })
        .click();
      await expect(
        page.getByText('Move instalment from 2026-12-28 to 2027-01-15'),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Approve loan reschedule request' })
        .click();
      await expect(page.getByText('Approved reschedule 90')).toBeVisible();
      return;
    }
    if (correcting) {
      await page.getByLabel('Original repayment receipt').fill('91');
      await page.getByLabel('Original repayment date').fill('2026-12-19');
      await page.getByLabel('Original payment method').selectOption('4');
      await page.getByLabel('Corrected amount (UGX)').fill('20000');
      await page
        .getByLabel('Reason for correction')
        .fill('Correct transfer amount');
      await page
        .getByRole('button', { name: 'Request repayment correction' })
        .click();
      await expect(
        page.getByText('Original repayment receipt 91'),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Approve repayment correction request' })
        .click();
      await expect(
        page.getByText('Corrected repayment receipt 90'),
      ).toBeVisible();
      return;
    }
    if (writingOff) {
      await page.getByLabel('Write-off date').fill('2026-12-19');
      await page
        .getByLabel('Reason for write-off')
        .fill('Approved loss assessment');
      await page.getByRole('button', { name: 'Request write-off' }).click();
      await expect(
        page.getByText('Reason Approved loss assessment'),
      ).toBeVisible();
      await page
        .getByRole('button', { name: 'Approve write-off request' })
        .click();
      await expect(page.getByText('Write-off receipt 90')).toBeVisible();
      await expect(
        page.getByText('Outstanding UGX 0 · Repaid UGX 0'),
      ).toBeVisible();
      return;
    }
    await page.getByLabel('Repayment date').fill('2026-12-19');
    await page.getByLabel('Payment amount (UGX)').fill('101000');
    await page.getByLabel('Payment method').selectOption('3');
    await page.getByRole('button', { name: 'Request repayment' }).click();
    await page
      .getByRole('button', { name: 'Approve repayment request' })
      .click();
    await expect(page.getByText('Repayment receipt 90')).toBeVisible();
    await expect(page.getByText('Original cash drawer 12')).toBeVisible();
    await expect(page.getByText('Verified cash transaction 90')).toBeVisible();
    await expect(
      page.getByText('Outstanding UGX 0 · Repaid UGX 101000'),
    ).toBeVisible();
  });
}
