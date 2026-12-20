import { cashJournalReport } from './sacco-cash-journal.js';
import { kycNativePermissions } from './kyc-native.js';
import {
  cashCustodyReport,
  allowedCashCloseReport,
  allowedCashierDayReport,
  cashPostingQueueReport,
} from './sacco-cash-custody.js';
import { pendingApprovalPermission } from './sacco-pending-recovery.js';
import { createHash } from 'node:crypto';
import { ApiError, object } from './backend.js';
import { saccoOperations } from './sacco-catalog.js';
import { independentOperations } from './sacco-approval.js';
import { accountingReportTemplates } from './sacco-report-templates.js';
import { cashierCashReport } from './sacco-cash-report.js';
import type { Fineract, FineractCredentials } from './fineract.js';
export const staffRoles = [
  'manager',
  'accountant',
  'loan_officer',
  'teller',
  'field_officer',
] as const;
export type StaffRole = (typeof staffRoles)[number];
export interface StaffSyncPlan {
  id: string;
  person: string;
  organisation: string;
  version: string;
  office: string;
  staff: string;
  roles: StaffRole[];
  old_user: string | null;
}
const reference = (value: unknown) => {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
};
function records(value: unknown) {
  if (!Array.isArray(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value.map(object);
}
export function staffPermissions(role: StaffRole, available: Set<string>) {
  if (!staffRoles.includes(role))
    throw new ApiError(400, 'INVALID_SACCO_STAFF_ROLE');
  const codes = new Set([
    'READ_CLIENT',
    'READ_OFFICE',
    'READ_STAFF',
    'READ_PERMISSION',
    'READ_CONFIGURATION',
    'READ_AUDIT',
  ]);
  for (const code of [
    'READ_LOAN',
    'READ_LOANPRODUCT',
    'READ_RESCHEDULELOAN',
    'READ_PAYMENTTYPE',
    'READ_SAVINGSACCOUNT',
    'READ_SAVINGSPRODUCT',
    'READ_DIVIDEND_SHAREPRODUCT',
    'READ_REPORT',
  ])
    if (available.has(code)) codes.add(code);
  for (const code of ['READ_SHAREACCOUNT', 'READ_SHAREPRODUCT', 'READ_TELLER'])
    if (available.has(code)) codes.add(code);
  if (['manager', 'accountant'].includes(role))
    for (const code of [
      'READ_GLACCOUNT',
      'READ_JOURNALENTRY',
      'READ_GLCLOSURE',
    ])
      if (available.has(code)) codes.add(code);
  for (const report of accountingReportTemplates)
    if (
      ['manager', 'accountant'].includes(role) ||
      ('category' in report &&
        report.category === 'Loans' &&
        role === 'loan_officer')
    )
      if (available.has(`READ_${report.name}`))
        codes.add(`READ_${report.name}`);
  if (
    ['manager', 'teller'].includes(role) &&
    available.has(`READ_${cashierCashReport.name}`)
  )
    codes.add(`READ_${cashierCashReport.name}`);
  if (
    ['manager', 'teller'].includes(role) &&
    available.has(`READ_${cashCustodyReport.name}`)
  )
    codes.add(`READ_${cashCustodyReport.name}`);
  if (role === 'manager' && available.has(pendingApprovalPermission))
    codes.add(pendingApprovalPermission);
  const dayReport = allowedCashierDayReport([...available]);
  if (role === 'manager' && dayReport) codes.add(`READ_${dayReport.name}`);
  if (
    role === 'manager' &&
    available.has(`READ_${cashPostingQueueReport.name}`)
  )
    codes.add(`READ_${cashPostingQueueReport.name}`);
  if (role === 'manager' && available.has(`READ_${cashJournalReport.name}`))
    codes.add(`READ_${cashJournalReport.name}`);
  const closeReport = allowedCashCloseReport([...available]);
  if (role === 'manager' && closeReport) codes.add(`READ_${closeReport.name}`);
  for (const op of saccoOperations.filter(
    (o) => o.roles.includes(role) && !o.checker && !o.quote,
  )) {
    // A supported native catalogue remains the upper bound; unavailable actions
    // stay absent from the staff UI. No wildcard or operational scheduler grants.
    if (available.has(op.permission)) codes.add(op.permission);
  }
  if (role === 'manager')
    for (const code of kycNativePermissions)
      if (available.has(code)) codes.add(code);
  if (role === 'manager')
    for (const op of saccoOperations.filter(
      (o) =>
        !o.checker &&
        !o.quote &&
        o.id !== 'loan.reschedule.request' &&
        !independentOperations.has(o.id),
    ))
      if (available.has(`${op.permission}_CHECKER`))
        codes.add(`${op.permission}_CHECKER`);
  if (
    [...codes].some(
      (c) =>
        !available.has(c) ||
        c.startsWith('ALL_') ||
        /SCHEDULER|ROLE|USER/.test(c),
    )
  )
    throw new ApiError(409, 'SACCO_STAFF_PERMISSION_CONFIGURATION');
  return [...codes].sort();
}
export function staffStepKey(job: string, step: string) {
  const h = createHash('sha256')
    .update(JSON.stringify(['yapesa-staff-sync-v1', job, step]))
    .digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export async function synchroniseNativeStaff(
  operator: Pick<Fineract, 'request'>,
  plan: StaffSyncPlan,
  credentials: FineractCredentials,
  authenticate: (credentials: FineractCredentials) => Promise<unknown>,
) {
  if (
    !plan.roles.every((r) => staffRoles.includes(r)) ||
    new Set(plan.roles).size !== plan.roles.length ||
    credentials.username !== `yp_${plan.id.replaceAll('-', '')}`
  )
    throw new ApiError(400, 'INVALID_SACCO_STAFF_PLAN');
  const users = records(await operator.request('GET', 'users'));
  if (plan.old_user) {
    const old = users.find((u) => u['id'] === plan.old_user);
    if (old) {
      // Quarantine in Yapesa is committed before this worker is called. Native
      // deletion is a soft deletion and preserves the original accounting audit.
      await operator.request(
        'DELETE',
        `users/${reference(plan.old_user)}`,
        undefined,
        staffStepKey(plan.id, `revoke/${plan.old_user}`),
      );
      if (
        records(await operator.request('GET', 'users')).some(
          (u) => u['id'] === plan.old_user,
        )
      )
        throw new ApiError(409, 'SACCO_STAFF_REVOCATION_UNCONFIRMED');
    }
  }
  if (!plan.roles.length) return { user: null, username: null };
  const staff = object(
    await operator.request('GET', `staff/${reference(plan.staff)}`),
  );
  if (staff['officeId'] !== plan.office || staff['isActive'] === false)
    throw new ApiError(409, 'SACCO_STAFF_OFFICE_CHANGED');
  const existingRoles = records(await operator.request('GET', 'roles'));
  if (!existingRoles.length)
    throw new ApiError(409, 'SACCO_STAFF_PERMISSION_CONFIGURATION');
  const template = object(
    await operator.request(
      'GET',
      `roles/${reference(existingRoles[0]!['id'])}/permissions`,
    ),
  );
  const available = new Set(
    records(template['permissionUsageData']).map((p) => String(p['code'])),
  );
  const roles: string[] = [];
  for (const role of plan.roles) {
    const expected = staffPermissions(role, available),
      fingerprint = createHash('sha256')
        .update(JSON.stringify(expected))
        .digest('hex')
        .slice(0, 12),
      name = `Yapesa managed ${role} v2 ${fingerprint}`;
    const found = records(await operator.request('GET', 'roles')).filter(
      (r) => r['name'] === name,
    );
    if (found.length > 1) throw new ApiError(409, 'SACCO_STAFF_ROLE_CONFLICT');
    let id: string;
    if (!found.length) {
      const made = object(
        await operator.request(
          'POST',
          'roles',
          { name, description: 'Yapesa managed staff access v2' },
          staffStepKey(plan.id, `role/${role}`),
        ),
      );
      id = reference(made['resourceId']);
    } else id = reference(found[0]!['id']);
    const current = object(
      await operator.request('GET', `roles/${id}/permissions`),
    );
    const selected = records(current['permissionUsageData'])
      .filter((p) => p['selected'] === true)
      .map((p) => String(p['code']))
      .sort();
    if (!found.length || !selected.length) {
      if (found.length) {
        const details = object(await operator.request('GET', `roles/${id}`));
        if (
          details['description'] !== 'Yapesa managed staff access v2' ||
          details['disabled'] === true
        )
          throw new ApiError(409, 'SACCO_STAFF_ROLE_CONFLICT');
        for (const candidate of users) {
          const data = object(
            await operator.request(
              'GET',
              `users/${reference(candidate['id'])}`,
            ),
          );
          if (records(data['selectedRoles']).some((r) => r['id'] === id))
            throw new ApiError(409, 'SACCO_STAFF_ROLE_CONFLICT');
        }
      }
      await operator.request(
        'PUT',
        `roles/${id}/permissions`,
        { permissions: Object.fromEntries(expected.map((c) => [c, true])) },
        staffStepKey(plan.id, `role-permissions/${id}`),
      );
    } else if (JSON.stringify(selected) !== JSON.stringify(expected))
      throw new ApiError(409, 'SACCO_STAFF_ROLE_CONFLICT');
    const saved = object(
      await operator.request('GET', `roles/${id}/permissions`),
    );
    if (
      JSON.stringify(
        records(saved['permissionUsageData'])
          .filter((p) => p['selected'] === true)
          .map((p) => String(p['code']))
          .sort(),
      ) !== JSON.stringify(expected)
    )
      throw new ApiError(409, 'SACCO_STAFF_ROLE_CONFLICT');
    roles.push(id);
  }
  const matches = users.filter((u) => u['username'] === credentials.username);
  if (matches.length > 1)
    throw new ApiError(409, 'SACCO_STAFF_IDENTITY_CONFLICT');
  let user: string;
  if (!matches.length) {
    user = reference(
      object(
        await operator.request(
          'POST',
          'users',
          {
            username: credentials.username,
            firstname: 'Yapesa',
            lastname: plan.person,
            email: `${credentials.username}@example.invalid`,
            officeId: plan.office,
            staffId: plan.staff,
            roles,
            password: credentials.password,
            repeatPassword: credentials.password,
            sendPasswordToEmail: false,
            isSelfServiceUser: false,
            passwordNeverExpires: true,
          },
          staffStepKey(plan.id, 'create-user'),
        ),
      )['resourceId'],
    );
  } else user = reference(matches[0]!['id']);
  const saved = object(await operator.request('GET', `users/${user}`));
  const assigned = records(saved['selectedRoles'])
    .map((r) => reference(r['id']))
    .sort();
  if (
    saved['username'] !== credentials.username ||
    saved['officeId'] !== plan.office ||
    object(saved['staff'])['id'] !== plan.staff ||
    JSON.stringify(assigned) !== JSON.stringify([...roles].sort())
  )
    throw new ApiError(409, 'SACCO_STAFF_IDENTITY_CONFLICT');
  const auth = object(await authenticate(credentials));
  const expected = [
    ...new Set(plan.roles.flatMap((r) => staffPermissions(r, available))),
  ].sort();
  if (
    auth['authenticated'] !== true ||
    auth['userId'] !== user ||
    auth['username'] !== credentials.username ||
    !Array.isArray(auth['permissions']) ||
    JSON.stringify([...auth['permissions']].sort()) !== JSON.stringify(expected)
  )
    throw new ApiError(409, 'SACCO_STAFF_IDENTITY_CONFLICT');
  return { user, username: credentials.username };
}
