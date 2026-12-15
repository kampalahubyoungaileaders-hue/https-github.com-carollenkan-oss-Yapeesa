import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyManagedReconnect } from './sacco-managed-reconnect.js';
const saved = {
    user_id: '17',
    username: 'yp_individual',
    staff: '8',
    office: '1',
    roles: ['teller'],
  },
  auth = {
    authenticated: true,
    userId: '17',
    username: 'yp_individual',
    staffId: '8',
    officeId: '1',
    permissions: [
      'READ_CLIENT',
      'READ_OFFICE',
      'READ_STAFF',
      'READ_PERMISSION',
      'READ_CONFIGURATION',
      'READ_AUDIT',
    ],
  };
test('managed reconnect verifies the same individual, employee, branch and exact role permission bounds', () => {
  assert.deepEqual(verifyManagedReconnect(auth, saved), {
    user: '17',
    username: 'yp_individual',
  });
  for (const patch of [
    { authenticated: false },
    { userId: '18' },
    { username: 'shared' },
    { staffId: '9' },
    { officeId: '2' },
    { staffId: null },
    { permissions: [...auth.permissions, 'ALL_FUNCTIONS'] },
    { permissions: [...auth.permissions, 'CREATE_USER'] },
    { permissions: [...auth.permissions, 'DISBURSE_LOAN_CHECKER'] },
    { permissions: auth.permissions.slice(1) },
    { permissions: [...auth.permissions, auth.permissions[0]] },
  ])
    assert.throws(() => verifyManagedReconnect({ ...auth, ...patch }, saved));
  assert.throws(() => verifyManagedReconnect(auth, { ...saved, roles: [] }));
  assert.throws(() =>
    verifyManagedReconnect(auth, { ...saved, roles: ['admin'] }),
  );
});
