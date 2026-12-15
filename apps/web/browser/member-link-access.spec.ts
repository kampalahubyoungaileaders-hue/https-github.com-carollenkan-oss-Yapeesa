import { test, expect } from '@playwright/test';
import type { MemberBinding } from '@yapesa/api-client';
test('member links retain interrupted proposals and require a fresh independent identity review', async ({
  page,
}) => {
  const org = '00000000-0000-4000-8000-000000000010',
    person = '00000000-0000-4000-8000-000000000012';
  let reviewer = false,
    interrupted = false,
    row: MemberBinding | null = null;
  const refs: string[] = [];
  const profile = {
    id: '10',
    officeId: '1',
    displayName: 'Fixture client',
    mobileNo: '+256700123456',
  };
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: reviewer
              ? '00000000-0000-4000-8000-000000000014'
              : '00000000-0000-4000-8000-000000000011',
            display_name: 'Fixture manager',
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
          { id: org, name: 'Fixture SACCO', currency: 'UGX', can_work: true },
        ],
      });
    if (path === `/api/saccos/${org}`)
      return route.fulfill({ json: { configured: true, linked: true } });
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
          operations: [
            {
              id: 'checker.approve',
              label: 'Approve',
              resource: 'approvals',
              fields: [],
              target: true,
              sub_target: false,
              quote: false,
            },
          ],
        },
      });
    if (path.endsWith('/records/members'))
      return route.fulfill({
        json: { pageItems: [], totalFilteredRecords: '0' },
      });
    if (path.endsWith('/member-candidate'))
      return route.fulfill({
        json: {
          id: person,
          name: 'Fixture phone owner',
          phone: '+256700123456',
        },
      });
    if (path.endsWith('/member-client/10'))
      return route.fulfill({ json: { profile, evidence: 'a'.repeat(64) } });
    if (path === `/api/saccos/${org}/member-access`) {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: row
            ? [
                {
                  ...row,
                  can_review: reviewer && row.status === 'awaiting_review',
                },
              ]
            : [],
        });
      const b = route.request().postDataJSON();
      refs.push(b.request_id);
      expect(b.evidence_hash).toBe('a'.repeat(64));
      expect(b.identity_confirmed).toBe(true);
      row = {
        id: b.request_id,
        person,
        name: 'Fixture phone owner',
        client: '10',
        office: '1',
        evidence_hash: 'a'.repeat(64),
        reason: b.reason,
        review_hash: 'b'.repeat(64),
        actor: '00000000-0000-4000-8000-000000000011',
        created: '2026-12-07T08:00:00Z',
        status: 'awaiting_review',
        can_review: false,
        native_cleanup: false,
        decision_note: null,
        reviewer: null,
      };
      if (!interrupted) {
        interrupted = true;
        return route.abort('failed');
      }
      return route.fulfill({ json: { id: row.id, status: row.status } });
    }
    if (row && path === `/api/saccos/${org}/member-access/${row.id}`) {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: {
            ...row,
            person_name: 'Fixture phone owner',
            person_phone: '+256700123456',
            profile,
            current_evidence: 'a'.repeat(64),
          },
        });
      const b = route.request().postDataJSON();
      expect(b.action).toBe('approve');
      expect(b.review_hash).toBe(row.review_hash);
      expect(b.identity_confirmed).toBe(true);
      row.status = 'approved';
      return route.fulfill({ json: { id: row.id, status: 'approved' } });
    }
    throw Error(`Unexpected ${path}`);
  });
  async function open() {
    await page.goto('/#live');
    await page
      .getByRole('button', { name: 'Member online access', exact: true })
      .click();
  }
  await open();
  let panel = page.getByRole('region', {
    name: 'Member online access',
    exact: true,
  });
  await panel
    .getByRole('textbox', { name: 'Member registered phone', exact: true })
    .fill('+256700123456');
  await panel
    .getByRole('button', { name: 'Find verified phone account', exact: true })
    .click();
  await panel
    .getByRole('textbox', { name: 'Institution client reference', exact: true })
    .fill('10');
  await panel
    .getByRole('button', { name: 'Review institution client', exact: true })
    .click();
  await expect(
    panel.getByText('Fixture client', { exact: true }),
  ).toBeVisible();
  await panel
    .getByRole('textbox', { name: 'Identity review explanation', exact: true })
    .fill('Matched synthetic identity evidence');
  await expect(
    panel.getByRole('button', { name: 'Propose member link', exact: true }),
  ).toBeDisabled();
  await panel
    .getByRole('checkbox', {
      name: 'I verified that these records belong to the same person',
      exact: true,
    })
    .check();
  await panel
    .getByRole('button', { name: 'Propose member link', exact: true })
    .click();
  await expect(
    panel.getByRole('button', { name: 'Retry saved member link', exact: true }),
  ).toBeVisible();
  await panel
    .getByRole('button', { name: 'Retry saved member link', exact: true })
    .click();
  expect(refs).toHaveLength(2);
  expect(refs[0]).toBe(refs[1]);
  reviewer = true;
  await page.reload();
  await page
    .getByRole('button', { name: 'Member online access', exact: true })
    .click();
  panel = page.getByRole('region', {
    name: 'Member online access',
    exact: true,
  });
  await panel
    .getByRole('button', { name: 'Load member access reviews', exact: true })
    .click();
  await panel
    .getByRole('button', { name: 'Review proposed member link', exact: true })
    .click();
  await panel
    .getByRole('textbox', {
      name: 'Review or revocation explanation',
      exact: true,
    })
    .fill('Independent identity evidence review');
  await expect(
    panel.getByRole('button', {
      name: 'Approve member identity link',
      exact: true,
    }),
  ).toBeDisabled();
  const checks = panel.getByRole('checkbox', {
    name: 'I verified that these records belong to the same person',
    exact: true,
  });
  await checks.last().check();
  await panel
    .getByRole('button', { name: 'Approve member identity link', exact: true })
    .click();
  await expect(
    panel.getByText('Fixture phone owner · Approved, activation required', {
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    panel.getByRole('button', {
      name: 'Approve member identity link',
      exact: true,
    }),
  ).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});
