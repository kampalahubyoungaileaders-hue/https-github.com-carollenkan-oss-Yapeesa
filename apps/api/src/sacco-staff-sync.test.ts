import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import {
  synchroniseNativeStaff,
  staffPermissions,
  staffStepKey,
  type StaffSyncPlan,
} from './sacco-staff-sync.js';
import {
  openStaffSecret,
  sealStaffSecret,
  generatedNativePassword,
} from './sacco-staff-job.js';
import type { FineractValue } from './fineract.js';
const plan: StaffSyncPlan = {
  id: '00000000-0000-4000-8000-000000000001',
  person: '00000000-0000-4000-8000-000000000002',
  organisation: '00000000-0000-4000-8000-000000000003',
  version: '00000000-0000-4000-8000-000000000004',
  office: '1',
  staff: '2',
  roles: ['teller'],
  old_user: '3',
};
const credentials = {
  username: `yp_${plan.id.replaceAll('-', '')}`,
  password: 'Generated private synthetic secret',
};
const codes = new Set([
  'READ_CLIENT',
  'READ_OFFICE',
  'READ_STAFF',
  'READ_PERMISSION',
  'READ_CONFIGURATION',
  'READ_AUDIT',
  'READ_LOAN',
  'READ_REPORT',
  'DEPOSIT_SAVINGSACCOUNT',
  'WITHDRAWAL_SAVINGSACCOUNT',
  'CREATE_USER',
  'ALL_FUNCTIONS',
]);
function fixture() {
  const users = new Map<string, Record<string, FineractValue>>([
      ['3', { id: '3', username: 'old-user', selectedRoles: [] }],
    ]),
    roles = new Map<
      string,
      { id: string; name: string; description: string; permissions: string[] }
    >([
      [
        '1',
        {
          id: '1',
          name: 'Operator',
          description: 'Operator',
          permissions: [...codes],
        },
      ],
    ]);
  const writes: { path: string; key: string | undefined }[] = [];
  let loseUser = false,
    loseRole = false,
    loseDelete = false;
  const request = async (
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    key?: string,
  ): Promise<FineractValue> => {
    if (method !== 'GET') writes.push({ path, key });
    const b = body as Record<string, FineractValue> | undefined;
    if (path === 'users' && method === 'GET') return [...users.values()];
    if (path === 'users' && method === 'POST') {
      users.set('4', {
        id: '4',
        ...b!,
        staff: { id: b!['staffId']! },
        selectedRoles: (b!['roles'] as string[]).map((id) => ({ id })),
      });
      if (loseUser) {
        loseUser = false;
        throw Error('Lost create response');
      }
      return { resourceId: '4' };
    }
    if (path === 'users/3' && method === 'DELETE') {
      users.delete('3');
      if (loseDelete) {
        loseDelete = false;
        throw Error('Lost delete response');
      }
      return { resourceId: '3' };
    }
    if (path.startsWith('users/') && method === 'GET')
      return users.get(path.split('/')[1]!)!;
    if (path === 'staff/2') return { id: '2', officeId: '1', isActive: true };
    if (path === 'roles' && method === 'GET')
      return [...roles.values()].map((r) => ({
        id: r.id,
        name: r.name,
        description: r.description,
      }));
    if (path === 'roles' && method === 'POST') {
      roles.set('2', {
        id: '2',
        name: b!['name'] as string,
        description: b!['description'] as string,
        permissions: [],
      });
      if (loseRole) {
        loseRole = false;
        throw Error('Lost role response');
      }
      return { resourceId: '2' };
    }
    const match = /^roles\/(\d+)(\/permissions)?$/.exec(path);
    if (match) {
      const r = roles.get(match[1]!)!;
      if (!match[2])
        return { id: r.id, name: r.name, description: r.description };
      if (method === 'PUT') {
        r.permissions = Object.keys(b!['permissions'] as object);
        return { resourceId: r.id };
      }
      return {
        permissionUsageData: [...codes].map((code) => ({
          code,
          selected: r.permissions.includes(code),
        })),
      };
    }
    throw Error(`Unexpected ${method} ${path}`);
  };
  const authenticate = async () => ({
    authenticated: true,
    userId: '4',
    username: credentials.username,
    permissions: staffPermissions('teller', codes),
  });
  return {
    request,
    authenticate,
    writes,
    users,
    roles,
    lose: (kind: 'user' | 'role' | 'delete') => {
      if (kind === 'user') loseUser = true;
      else if (kind === 'role') loseRole = true;
      else loseDelete = true;
    },
  };
}
test('native staff synchronisation recovers lost user/role/revocation acknowledgements without duplicate identities', async () => {
  for (const kind of ['user', 'role', 'delete'] as const) {
    const f = fixture();
    f.lose(kind);
    await assert.rejects(() =>
      synchroniseNativeStaff(f, plan, credentials, f.authenticate),
    );
    assert.deepEqual(
      await synchroniseNativeStaff(f, plan, credentials, f.authenticate),
      { user: '4', username: credentials.username },
    );
    assert.equal(f.users.has('3'), false);
    assert.equal(f.users.size, 1);
    const count = f.writes.filter((w) => w.path === 'users').length;
    await synchroniseNativeStaff(f, plan, credentials, f.authenticate);
    assert.equal(f.writes.filter((w) => w.path === 'users').length, count);
    assert.equal(
      new Set(f.writes.map((w) => w.key)).size,
      f.writes.length,
      'Each native mutation has its own permanent step key',
    );
  }
});
test('managed roles never grant operator powers and conflicting definitions or identities stay quarantined', async () => {
  assert(
    !staffPermissions('teller', codes).some((c) =>
      ['CREATE_USER', 'ALL_FUNCTIONS'].includes(c),
    ),
  );
  const f = fixture();
  await synchroniseNativeStaff(f, plan, credentials, f.authenticate);
  f.roles.get('2')!.permissions.push('CREATE_USER');
  await assert.rejects(() =>
    synchroniseNativeStaff(f, plan, credentials, f.authenticate),
  );
  const other = fixture();
  other.users.set('4', {
    id: '4',
    username: credentials.username,
    officeId: '9',
    staff: { id: '2' },
    selectedRoles: [{ id: '2' }],
  });
  await assert.rejects(() =>
    synchroniseNativeStaff(other, plan, credentials, other.authenticate),
  );
});
test('full revocation creates no new role or native user', async () => {
  const f = fixture();
  assert.deepEqual(
    await synchroniseNativeStaff(
      f,
      { ...plan, roles: [] },
      credentials,
      f.authenticate,
    ),
    { user: null, username: null },
  );
  assert.equal(f.users.size, 0);
  assert.equal(f.writes.length, 1);
});
test('job secret encryption and step keys bind the exact job and operation', () => {
  const key = randomBytes(32),
    sealed = sealStaffSecret(credentials, key, plan.id);
  assert.deepEqual(openStaffSecret(sealed, key, plan.id), credentials);
  assert.throws(() => openStaffSecret(sealed, key, plan.person));
  assert.throws(() => openStaffSecret(sealed, randomBytes(32), plan.id));
  assert.equal(
    staffStepKey(plan.id, 'create-user'),
    staffStepKey(plan.id, 'create-user'),
  );
  assert.notEqual(
    staffStepKey(plan.id, 'create-user'),
    staffStepKey(plan.id, 'revoke/3'),
  );
});

test('generated native credentials satisfy the pinned strong policy without relaxing it', () => {
  const policy =
    /^(?!.*(.)\1)(?!.*\s)(?=.*\d)(?=.*[a-z])(?=.*[A-Z])(?=.*[^\w\s]).{12,50}$/;
  for (let i = 0; i < 128; i++) assert.match(generatedNativePassword(), policy);
});
