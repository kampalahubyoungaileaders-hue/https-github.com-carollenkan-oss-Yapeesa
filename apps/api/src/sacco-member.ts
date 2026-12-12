import { createHash } from 'node:crypto';
import { ApiError, object } from './backend.js';
import type {
  Fineract,
  FineractCredentials,
  FineractValue,
} from './fineract.js';
import { staffStepKey } from './sacco-staff-sync.js';
export const memberPermissions = [
  'READ_CLIENT',
  'READ_LOAN',
  'READ_SAVINGSACCOUNT',
] as const;
export interface MemberPlan {
  id: string;
  person: string;
  organisation: string;
  version: string;
  client: string;
  office: string;
  evidence: string;
}
const reference = (v: unknown) => {
  if (typeof v !== 'string' || !/^[1-9]\d{0,18}$/.test(v))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return v;
};
const records = (v: unknown) => {
  if (!Array.isArray(v)) throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return v.map(object);
};
export function memberFingerprint(raw: unknown) {
  const data = object(raw);
  const keys = [
    'id',
    'officeId',
    'displayName',
    'externalId',
    'dateOfBirth',
    'mobileNo',
    'status',
  ];
  const canonical = (value: unknown): string =>
    JSON.stringify(value, (_k, v: unknown) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
          )
        : v,
    );
  return createHash('sha256')
    .update(
      canonical(Object.fromEntries(keys.map((k) => [k, data[k] ?? null]))),
    )
    .digest('hex');
}
export function memberAuthentication(
  raw: unknown,
  credentials: FineractCredentials,
  client: string,
  user?: string,
) {
  const auth = object(raw);
  if (
    auth['authenticated'] !== true ||
    auth['username'] !== credentials.username ||
    (user && auth['userId'] !== user) ||
    !Array.isArray(auth['clients']) ||
    auth['clients'].length !== 1 ||
    auth['clients'][0] !== client ||
    !Array.isArray(auth['permissions']) ||
    JSON.stringify([...auth['permissions']].sort()) !==
      JSON.stringify([...memberPermissions].sort())
  )
    throw new ApiError(403, 'SACCO_MEMBER_IDENTITY_CHANGED');
  return reference(auth['userId']);
}
export async function provisionMember(
  operator: Pick<Fineract, 'request'>,
  plan: MemberPlan,
  credentials: FineractCredentials,
  authenticate: (credentials: FineractCredentials) => Promise<unknown>,
) {
  if (credentials.username !== `ym_${plan.id.replaceAll('-', '')}`)
    throw new ApiError(409, 'SACCO_MEMBER_IDENTITY_CHANGED');
  const client = object(
    await operator.request('GET', `clients/${reference(plan.client)}`),
  );
  if (
    client['id'] !== plan.client ||
    client['officeId'] !== plan.office ||
    memberFingerprint(client) !== plan.evidence
  )
    throw new ApiError(409, 'SACCO_MEMBER_IDENTITY_CHANGED');
  const name = 'Yapesa member read v1',
    description = 'Yapesa bound self-service reads v1';
  const all = records(await operator.request('GET', 'roles')),
    found = all.filter((r) => r['name'] === name);
  if (found.length > 1) throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
  const role = found.length
    ? reference(found[0]!['id'])
    : reference(
        object(
          await operator.request(
            'POST',
            'roles',
            { name, description },
            staffStepKey(plan.id, 'member-role'),
          ),
        )['resourceId'],
      );
  const permissions = object(
    await operator.request('GET', `roles/${role}/permissions`),
  );
  const usage = records(permissions['permissionUsageData']),
    selected = usage
      .filter((p) => p['selected'] === true)
      .map((p) => String(p['code']))
      .sort();
  if (memberPermissions.some((code) => !usage.some((p) => p['code'] === code)))
    throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
  const users = records(await operator.request('GET', 'users'));
  if (!selected.length) {
    if (found.length) {
      const details = object(await operator.request('GET', `roles/${role}`));
      if (
        details['description'] !== description ||
        details['disabled'] === true
      )
        throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
      for (const u of users) {
        const d = object(
          await operator.request('GET', `users/${reference(u['id'])}`),
        );
        if (records(d['selectedRoles']).some((r) => r['id'] === role))
          throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
      }
    }
    await operator.request(
      'PUT',
      `roles/${role}/permissions`,
      {
        permissions: Object.fromEntries(
          memberPermissions.map((p) => [p, true]),
        ),
      },
      staffStepKey(plan.id, 'member-role-permissions'),
    );
  } else if (
    JSON.stringify(selected) !== JSON.stringify([...memberPermissions].sort())
  )
    throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
  const after = object(
    await operator.request('GET', `roles/${role}/permissions`),
  );
  if (
    JSON.stringify(
      records(after['permissionUsageData'])
        .filter((p) => p['selected'] === true)
        .map((p) => p['code'])
        .sort(),
    ) !== JSON.stringify([...memberPermissions].sort())
  )
    throw new ApiError(409, 'SACCO_MEMBER_ROLE_CONFLICT');
  const matches = users.filter((u) => u['username'] === credentials.username);
  if (matches.length > 1)
    throw new ApiError(409, 'SACCO_MEMBER_IDENTITY_CHANGED');
  const user = matches.length
    ? reference(matches[0]!['id'])
    : reference(
        object(
          await operator.request(
            'POST',
            'users',
            {
              username: credentials.username,
              firstname: 'Member',
              lastname: plan.person,
              email: `${credentials.username}@example.invalid`,
              officeId: plan.office,
              roles: [role],
              clients: [plan.client],
              password: credentials.password,
              repeatPassword: credentials.password,
              sendPasswordToEmail: false,
              isSelfServiceUser: true,
              passwordNeverExpires: true,
            },
            staffStepKey(plan.id, 'member-user'),
          ),
        )['resourceId'],
      );
  memberAuthentication(
    await authenticate(credentials),
    credentials,
    plan.client,
    user,
  );
  if (
    memberFingerprint(
      await operator.request('GET', `clients/${plan.client}`),
    ) !== plan.evidence
  )
    throw new ApiError(409, 'SACCO_MEMBER_IDENTITY_CHANGED');
  return { user, username: credentials.username };
}
export function memberAccount(
  kind: 'savings' | 'loans' | 'shares',
  data: unknown,
  client: string,
): FineractValue {
  const value = object(data);
  if (value['clientId'] !== client)
    throw new ApiError(403, 'SACCO_MEMBER_ACCOUNT_NOT_OWNED');
  const allowed = [
    'id',
    'accountNo',
    'clientId',
    'currency',
    'status',
    'summary',
    'productName',
    'savingsProductName',
    'loanProductName',
    'principal',
    'annualInterestRate',
    'numberOfRepayments',
    'interestRatePerPeriod',
    'repaymentSchedule',
  ];
  const output = Object.fromEntries(
    allowed.filter((k) => value[k] !== undefined).map((k) => [k, value[k]]),
  ) as Record<string, FineractValue>;
  const transactions =
    kind === 'shares' ? value['purchasedShares'] : value['transactions'];
  if (Array.isArray(transactions)) {
    if (transactions.length > 5000)
      throw new ApiError(422, 'SACCO_MEMBER_STATEMENT_LIMIT');
    output['transactions'] = transactions.map((raw) => {
      const row = object(raw);
      return Object.fromEntries(
        [
          'id',
          'date',
          'transactionDate',
          'transactionType',
          'type',
          'amount',
          'runningBalance',
          'reversed',
          'principalPortion',
          'interestPortion',
          'feeChargesPortion',
          'penaltyChargesPortion',
          'numberOfShares',
          'unitPrice',
          'totalCost',
          'status',
        ]
          .filter((k) => row[k] !== undefined)
          .map((k) => [k, row[k]]),
      ) as Record<string, FineractValue>;
    });
  }
  if (kind === 'loans' && output['repaymentSchedule']) {
    const schedule = object(output['repaymentSchedule']);
    if (
      !Array.isArray(schedule['periods']) ||
      schedule['periods'].length > 5000
    )
      throw new ApiError(422, 'SACCO_MEMBER_STATEMENT_LIMIT');
  }
  return output;
}
