import { test, expect } from '@playwright/test';
import { kycRetentionText as s, kycText as k } from '@yapesa/i18n';
const org = '00000000-0000-4000-8000-000000000010',
  request = '00000000-0000-4000-8000-000000000020',
  doc = '00000000-0000-4000-8000-000000000030',
  profile = '00000000-0000-4000-8000-000000000040',
  hold = '00000000-0000-4000-8000-000000000050';
const policy = {
  id: request,
  minimum_days: 0,
  policy_reference: 'SYNTHETIC fixture policy, not a legal default',
  reason: 'Test policy only',
  country_code: 'UG',
  recorded_at: '2026-12-07T08:00:00Z',
};
test('administrator explicitly configures a policy and retries its immutable reference after a lost response', async ({
  page,
}) => {
  let saved = false;
  const refs: string[] = [];
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: doc,
            display_name: 'Synthetic admin',
            requires_mfa: true,
            mfa_verified: true,
            factors: [],
            can_administer: true,
          },
        },
      });
    if (
      [
        '/api/groups',
        '/api/programmes',
        '/api/lenders',
        '/api/saccos',
      ].includes(path)
    )
      return route.fulfill({ json: [] });
    if (path === '/api/admin/workspace')
      return route.fulfill({
        json: { groups: [], currencies: [], people: [], memberships: [] },
      });
    if (path === '/api/admin/saccos')
      return route.fulfill({
        json: {
          saccos: [{ id: org, name: 'Synthetic SACCO', currency: 'UGX' }],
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
    if (path === `/api/admin/saccos/${org}/kyc-retention-policy`) {
      if (route.request().method() === 'GET')
        return route.fulfill({
          json: saved ? { ...policy, minimum_days: 10 } : null,
        });
      const body = route.request().postDataJSON();
      expect(body.policy_attested).toBe(true);
      expect(body.minimum_days).toBe(10);
      refs.push(body.request_id);
      saved = true;
      if (refs.length === 1) return route.abort('failed');
      return route.fulfill({ json: { ...policy, minimum_days: 10 } });
    }
    throw Error(`Unexpected ${path}`);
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
  await page.getByRole('button', { name: s.policyOpen, exact: true }).click();
  await page.getByLabel(s.org, { exact: true }).selectOption(org);
  const panel = page.getByRole('region', { name: s.policyTitle, exact: true });
  await panel.getByRole('button', { name: s.load, exact: true }).click();
  await expect(panel.getByLabel(s.days, { exact: true })).toHaveValue('');
  await panel
    .getByLabel(s.reference, { exact: true })
    .fill(policy.policy_reference);
  await panel.getByLabel(s.days, { exact: true }).fill('10');
  await panel
    .getByLabel(s.reason, { exact: true })
    .fill('Synthetic approved policy');
  await expect(
    panel.getByRole('button', { name: s.savePolicy, exact: true }),
  ).toBeDisabled();
  await panel.getByRole('checkbox', { name: s.attest, exact: true }).check();
  await panel.getByRole('button', { name: s.savePolicy, exact: true }).click();
  await expect(
    panel.getByRole('button', { name: s.retry, exact: true }),
  ).toBeVisible();
  await panel.getByRole('button', { name: s.retry, exact: true }).click();
  await expect(
    panel.getByRole('button', { name: s.retry, exact: true }),
  ).toHaveCount(0);
  expect(refs).toHaveLength(2);
  expect(refs[0]).toBe(refs[1]);
});

test('holds, a different reviewer and fresh confirmation protect stored identity removal; lost acknowledgements reuse the request', async ({
  page,
}) => {
  let reviewer = false,
    held = true,
    proposed = false,
    erased = false;
  const decisions: Record<string, unknown>[] = [];
  const bundle = {
      documents: [
        {
          id: doc,
          hash: 'a'.repeat(64),
          metadata: 'b'.repeat(64),
          recorded_at: '2026-12-07T08:00:00Z',
        },
      ],
      profiles: [
        {
          id: profile,
          hash: 'c'.repeat(64),
          metadata: 'd'.repeat(64),
          recorded_at: '2026-12-07T08:00:00Z',
        },
      ],
      last_activity: '2026-12-07T08:00:00Z',
    },
    base = `/api/saccos/${org}/kyc/123/retention`;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/session')
      return route.fulfill({
        json: {
          configured: true,
          user: {
            person_id: reviewer ? doc : profile,
            display_name: 'Synthetic manager',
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
    if (path === `/api/saccos/${org}/kyc/123`)
      return route.fulfill({ json: { documents: [], submissions: [] } });
    if (path === base) {
      if (route.request().method() === 'POST') {
        const body = route.request().postDataJSON();
        if (body.action === 'release_hold') {
          expect(body.request_id).toBe(hold);
          held = false;
          return route.fulfill({ json: { id: hold, status: 'released' } });
        }
        if (body.action === 'propose') {
          expect(body.view_hash).toBe('e'.repeat(64));
          expect(body.confirmed).toBe(true);
          expect(held).toBe(false);
          proposed = true;
          return route.fulfill({
            json: { id: request, review_hash: 'f'.repeat(64) },
          });
        }
        expect(body.action).toBe('decide');
        expect(reviewer).toBe(true);
        expect(body.request_id).toBe(request);
        expect(body.review_hash).toBe('f'.repeat(64));
        expect(body.confirmed).toBe(true);
        decisions.push(body);
        erased = true;
        if (decisions.length === 1) return route.abort('failed');
        return route.fulfill({
          json: {
            proposal_id: request,
            approved: true,
            documents_removed: 1,
            profiles_removed: 1,
          },
        });
      }
      return route.fulfill({
        json: {
          policy,
          closed_on: '2026-12-07',
          eligible_on: '2026-12-07',
          today: '2026-12-08',
          held,
          native_pending: false,
          view_hash: 'e'.repeat(64),
          can_propose: !held && !erased,
          bundle: erased ? { ...bundle, documents: [], profiles: [] } : bundle,
          holds: [
            {
              id: hold,
              actor: 'other-manager',
              reason: 'Synthetic case hold',
              recorded_at: '2026-12-07',
              released: !held,
              release_reason: held ? null : 'Independent release',
              can_release: held,
            },
          ],
          proposals: proposed
            ? [
                {
                  id: request,
                  actor: 'original-maker',
                  reason: 'Synthetic removal basis',
                  closed_on: '2026-12-07',
                  eligible_on: '2026-12-07',
                  recorded_at: '2026-12-08',
                  review_hash: 'f'.repeat(64),
                  policy_id: policy.id,
                  bundle,
                  status: erased ? 'approved' : 'awaiting_review',
                  note: null,
                  documents_removed: erased ? 1 : null,
                  profiles_removed: erased ? 1 : null,
                  can_review: reviewer && !erased,
                },
              ]
            : [],
        },
      });
    }
    if (path === base + '/' + request)
      return route.fulfill({
        json: {
          id: request,
          actor_id: 'original-maker',
          reason: 'Synthetic removal basis',
          closed_on: '2026-12-07',
          eligible_on: '2026-12-07',
          review_hash: 'f'.repeat(64),
          policy,
          bundle,
          decided: false,
          can_approve: true,
        },
      });
    throw Error(`Unexpected ${path}`);
  });
  async function open() {
    await page.goto('/#live');
    await page.getByRole('button', { name: k.staffTitle, exact: true }).click();
    await page.getByLabel(k.client, { exact: true }).fill('123');
    await page.getByRole('button', { name: k.load, exact: true }).click();
    await page.getByRole('button', { name: s.open, exact: true }).click();
    await page.getByRole('button', { name: s.refresh, exact: true }).click();
  }
  await open();
  let panel = page.getByRole('region', { name: s.title, exact: true });
  await expect(
    panel.getByRole('button', { name: s.propose, exact: true }),
  ).toBeDisabled();
  await panel
    .getByLabel(s.reason, { exact: true })
    .fill('Independent case clearance');
  await panel.getByRole('button', { name: s.release, exact: true }).click();
  await panel
    .getByLabel(s.reason, { exact: true })
    .fill('Synthetic removal basis');
  await panel
    .getByRole('checkbox', { name: s.proposalConfirm, exact: true })
    .check();
  await panel.getByRole('button', { name: s.propose, exact: true }).click();
  await expect(
    panel.getByRole('button', { name: s.review, exact: true }),
  ).toHaveCount(0);
  reviewer = true;
  // Load a new authenticated workspace for the independently signed-in reviewer.
  await page.reload();
  await open();
  panel = page.getByRole('region', { name: s.title, exact: true });
  await panel.getByRole('button', { name: s.review, exact: true }).click();
  await panel
    .getByLabel(s.reviewNote, { exact: true })
    .fill('Independent policy, closure, hold and backup review');
  await expect(
    panel.getByRole('button', { name: s.approve, exact: true }),
  ).toBeDisabled();
  await panel
    .getByRole('checkbox', { name: s.reviewConfirm, exact: true })
    .check();
  await panel.getByRole('button', { name: s.refresh, exact: true }).click();
  await panel.getByRole('button', { name: s.review, exact: true }).click();
  await expect(
    panel.getByRole('checkbox', { name: s.reviewConfirm, exact: true }),
  ).not.toBeChecked();
  await panel
    .getByLabel(s.reviewNote, { exact: true })
    .fill('Independent policy, closure, hold and backup review');
  await panel
    .getByRole('checkbox', { name: s.reviewConfirm, exact: true })
    .check();
  await panel.getByRole('button', { name: s.approve, exact: true }).click();
  await panel.getByRole('button', { name: s.retry, exact: true }).click();
  await expect(
    panel.getByText(s.statuses.approved, { exact: false }),
  ).toBeVisible();
  expect(decisions).toHaveLength(2);
  expect(decisions[0]).toEqual(decisions[1]);
});
