import test from 'node:test';
import assert from 'node:assert/strict';
import {
  memberAccount,
  memberAuthentication,
  memberFingerprint,
  memberPermissions,
  provisionMember,
  type MemberPlan,
} from './sacco-member.js';
import type { FineractValue } from './fineract.js';
const nativeClient = {
  id: '90',
  officeId: '1',
  displayName: 'Synthetic member',
  mobileNo: '+256700123456',
  status: { id: '300', value: 'Active' },
};
const plan: MemberPlan = {
  id: '00000000-0000-4000-8000-000000000001',
  person: '00000000-0000-4000-8000-000000000002',
  organisation: '00000000-0000-4000-8000-000000000003',
  version: '00000000-0000-4000-8000-000000000004',
  client: '90',
  office: '1',
  evidence: memberFingerprint(nativeClient),
};
const credentials = {
  username: `ym_${plan.id.replaceAll('-', '')}`,
  password: 'Synthetic server-only password',
};
const authentication = () => ({
  authenticated: true,
  userId: '8',
  username: credentials.username,
  clients: ['90'],
  permissions: [...memberPermissions],
});
function fixture() {
  let role = false,
    permissions: string[] = [],
    user = false;
  let loss: 'role' | 'user' | null = null;
  const mutations: { path: string; body: unknown; key: string | undefined }[] =
    [];
  const profile = { ...nativeClient };
  const request = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<FineractValue> => {
    const b = body as Record<string, FineractValue>;
    if (method !== 'GET') mutations.push({ path, body, key });
    if (path === 'clients/90') return profile;
    if (path === 'roles' && method === 'GET')
      return role ? [{ id: '4', name: 'Yapesa member read v1' }] : [];
    if (path === 'roles' && method === 'POST') {
      role = true;
      if (loss === 'role') {
        loss = null;
        throw Error('Lost role response');
      }
      return { resourceId: '4' };
    }
    if (path === 'roles/4')
      return {
        id: '4',
        name: 'Yapesa member read v1',
        description: 'Yapesa bound self-service reads v1',
        disabled: false,
      };
    if (path === 'roles/4/permissions') {
      if (method === 'PUT') {
        permissions = Object.keys(b['permissions'] as object);
        return { resourceId: '4' };
      }
      return {
        permissionUsageData: [...memberPermissions].map((code) => ({
          code,
          selected: permissions.includes(code),
        })),
      };
    }
    if (path === 'users' && method === 'GET')
      return user ? [{ id: '8', username: credentials.username }] : [];
    if (path === 'users' && method === 'POST') {
      assert.deepEqual(b['clients'], ['90']);
      assert.equal(b['isSelfServiceUser'], true);
      assert.deepEqual(b['roles'], ['4']);
      user = true;
      if (loss === 'user') {
        loss = null;
        throw Error('Lost user response');
      }
      return { resourceId: '8' };
    }
    if (path === 'users/8') return { id: '8', selectedRoles: [{ id: '4' }] };
    throw Error(`Unexpected ${method} ${path}`);
  };
  return {
    request,
    mutations,
    profile,
    lose: (phase: 'role' | 'user') => {
      loss = phase;
    },
  };
}
test('individual self-service provisioning recovers lost acknowledgements and never grants staff write permissions', async () => {
  for (const phase of ['role', 'user'] as const) {
    const f = fixture();
    f.lose(phase);
    await assert.rejects(() =>
      provisionMember(f, plan, credentials, async () => authentication()),
    );
    assert.deepEqual(
      await provisionMember(f, plan, credentials, async () => authentication()),
      { user: '8', username: credentials.username },
    );
    await provisionMember(f, plan, credentials, async () => authentication());
    assert.equal(f.mutations.filter((m) => m.path === 'users').length, 1);
    assert.equal(
      new Set(f.mutations.map((m) => m.key)).size,
      f.mutations.length,
    );
  }
});
test('member authentication requires exactly one mapped client and the exact read-only permission set', () => {
  assert.equal(
    memberAuthentication(authentication(), credentials, '90', '8'),
    '8',
  );
  for (const patch of [
    { clients: [] },
    { clients: ['90', '91'] },
    { clients: ['91'] },
    { permissions: [...memberPermissions, 'DEPOSIT_SAVINGSACCOUNT'] },
    { userId: '9' },
    { username: 'another' },
    { authenticated: false },
  ])
    assert.throws(() =>
      memberAuthentication(
        { ...authentication(), ...patch },
        credentials,
        '90',
        '8',
      ),
    );
});
test('changed native identity evidence blocks provisioning before creating a native user', async () => {
  const f = fixture();
  f.profile.mobileNo = '+256700999999';
  await assert.rejects(() =>
    provisionMember(f, plan, credentials, async () => authentication()),
  );
  assert.equal(f.mutations.length, 0);
  assert.equal(
    memberFingerprint({
      ...nativeClient,
      status: { value: 'Active', id: '300' },
    }),
    plan.evidence,
  );
});
test('own-account views preserve exact monetary tokens and discard staff-only information', () => {
  const data = {
    id: '9007199254740993',
    clientId: '90',
    accountNo: '=spreadsheet',
    currency: { code: 'UGX' },
    summary: { accountBalance: '9007199254740993.123456' },
    staffNotes: 'Private reviewer notes',
    guarantors: [{ governmentId: 'Hidden' }],
    transactions: [
      {
        id: '1',
        date: ['2026', '12', '7'],
        amount: '0.000001',
        runningBalance: '9007199254740993.123456',
        reversed: false,
        submittedByUsername: 'Hidden',
        paymentDetailData: { accountNumber: 'Hidden' },
      },
    ],
  };
  const view = memberAccount('savings', data, '90') as Record<
    string,
    FineractValue
  >;
  assert.equal(
    (view['summary'] as Record<string, string>)['accountBalance'],
    '9007199254740993.123456',
  );
  assert(!JSON.stringify(view).includes('Hidden'));
  assert(!JSON.stringify(view).includes('Private reviewer'));
  assert.throws(() => memberAccount('savings', data, '91'));
  assert.throws(() =>
    memberAccount(
      'loans',
      { ...data, repaymentSchedule: { periods: Array(5001).fill({}) } },
      '90',
    ),
  );
  const shares = memberAccount(
    'shares',
    {
      ...data,
      purchasedShares: [
        { id: '2', numberOfShares: '9007199254740993', totalCost: '1.000001' },
      ],
    },
    '90',
  ) as Record<string, FineractValue>;
  assert.equal(
    (shares['transactions'] as Record<string, string>[])[0]!['numberOfShares'],
    '9007199254740993',
  );
});
