import test from 'node:test';
import assert from 'node:assert/strict';
import {
  inspectKycTable,
  installKycTable,
  reconcileNativeKyc,
  kycNativeColumns,
  kycNativePermissions,
  kycTableName,
  type KycNativeRequest,
  type KycNativeClaim,
} from './kyc-native.js';
const claim: KycNativeClaim = {
  client: '17',
  dispatch_id: '00000000-0000-4000-8000-000000000001',
  dispatch: true,
  row: {
    submission_ref: '00000000-0000-4000-8000-000000000002',
    review_hash: 'a'.repeat(64),
    evidence_hash: 'b'.repeat(64),
    profile_hash: 'c'.repeat(64),
    reviewer_user: '8',
    reviewed_at: '2026-12-07T10:00:00.000000Z',
    outcome: 'reviewed',
  },
};
function fixture() {
  let installed = false,
    approval = true,
    lose = false,
    queued = false;
  const writes: {
      method: string;
      path: string;
      body: unknown;
      key: string | undefined;
    }[] = [],
    rows: Record<string, unknown>[] = [];
  const headers: Record<string, unknown>[] = [
    { columnName: 'id', isColumnPrimaryKey: true },
    { columnName: 'client_id', isColumnPrimaryKey: false },
    { columnName: 'created_at' },
    { columnName: 'updated_at' },
    ...kycNativeColumns.map((c) => ({
      columnName: c.name,
      columnLength: String(c.length),
      columnDisplayType: 'STRING',
      isColumnNullable: false,
      isColumnUnique: 'unique' in c,
    })),
  ];
  const request: KycNativeRequest = async (method, path, body, key) => {
    if (method !== 'GET') writes.push({ method, path, body, key });
    if (path === 'datatables?apptable=m_client')
      return installed ? [{ registeredTableName: kycTableName }] : [];
    if (path === 'datatables' && method === 'POST') {
      assert.equal(
        (body as Record<string, unknown>)['entitySubType'],
        'PERSON',
      );
      installed = true;
      return { resourceId: '1' };
    }
    if (path === `datatables/${kycTableName}`)
      return {
        applicationTableName: 'm_client',
        entitySubType: 'PERSON',
        registeredTableName: kycTableName,
        columnHeaderData: headers,
      };
    if (path === 'permissions?makerCheckerable=true')
      return [{ code: kycNativePermissions[1], selected: approval }];
    if (path === 'permissions' && method === 'PUT') {
      assert.deepEqual(body, {
        permissions: { [kycNativePermissions[1]]: false },
      });
      approval = false;
      return {};
    }
    if (path === `datatables/${kycTableName}/17` && method === 'GET')
      return rows;
    if (path === `datatables/${kycTableName}/17` && method === 'POST') {
      if (!queued)
        rows.push({ id: '91', client_id: '17', ...(body as object) });
      if (lose) {
        lose = false;
        throw Error('Lost native response');
      }
      return queued ? { commandId: '92' } : { resourceId: '91' };
    }
    throw Error(`Unexpected ${method} ${path}`);
  };
  return {
    request,
    writes,
    rows,
    headers,
    lose: () => {
      lose = true;
    },
    queue: () => {
      queued = true;
    },
  };
}
test('native KYC setup verifies a fixed client schema and configures only its dedicated metadata approval rule', async () => {
  const f = fixture();
  assert.equal(kycTableName, kycTableName.toLowerCase());
  assert.equal((await inspectKycTable(f.request)).status, 'missing');
  assert.equal((await installKycTable(f.request)).created, true);
  assert.equal((await installKycTable(f.request)).created, false);
  assert.equal(f.writes.length, 2);
  assert(f.writes.every((w) => w.key));
  f.headers.find((h) => h.columnName === 'submission_ref')!.isColumnUnique =
    false;
  await assert.rejects(() => installKycTable(f.request));
  assert.equal(f.writes.length, 2, 'Never overwrite a conflicting schema');
});
test('lost native KYC responses reconcile the exact row without a second POST', async () => {
  const f = fixture();
  f.lose();
  await assert.rejects(() => reconcileNativeKyc(f.request, claim));
  assert.equal(f.rows.length, 1);
  assert.deepEqual(
    await reconcileNativeKyc(f.request, { ...claim, dispatch: false }),
    { status: 'confirmed', native_id: '91' },
  );
  assert.equal(f.writes.length, 1);
  assert.equal(f.writes[0]!.key, claim.dispatch_id);
  f.rows[0]!['review_hash'] = 'd'.repeat(64);
  await assert.rejects(() =>
    reconcileNativeKyc(f.request, { ...claim, dispatch: false }),
  );
  assert.equal(f.writes.length, 1);
});
test('absent or native-queued KYC writes remain unconfirmed and cannot be redispatched', async () => {
  const f = fixture();
  assert.deepEqual(
    await reconcileNativeKyc(f.request, { ...claim, dispatch: false }),
    { status: 'unconfirmed' },
  );
  assert.equal(f.writes.length, 0);
  f.queue();
  assert.deepEqual(await reconcileNativeKyc(f.request, claim), {
    status: 'unconfirmed',
  });
  assert.deepEqual(
    await reconcileNativeKyc(f.request, { ...claim, dispatch: false }),
    { status: 'unconfirmed' },
  );
  assert.equal(f.writes.length, 1);
  await assert.rejects(() =>
    reconcileNativeKyc(f.request, { ...claim, client: '../18' }),
  );
});
