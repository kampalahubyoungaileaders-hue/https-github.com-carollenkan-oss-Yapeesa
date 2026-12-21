import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { v7 } from 'uuid';
import { buildApp } from '../apps/api/src/app.js';
import { Backend } from '../apps/api/src/backend.js';
import { readConfig } from '../apps/api/src/config.js';
import { openTokens } from '../apps/api/src/security.js';
import { sealFineract } from '../apps/api/src/sacco-credentials.js';
import { totp } from '../scripts/totp.js';
const config = readConfig();
assert(config);
for (const url of [config.supabaseUrl, process.env['TEST_DB_URL']!])
  assert(
    ['localhost', '127.0.0.1'].includes(new URL(url).hostname),
    'Disposable SACCO metadata fixtures only',
  );
config.fineractInstances = {
  local_sacco: {
    url: 'https://127.0.0.1:8443/fineract-provider/api/v1/',
    localTest: true,
  },
};
const app = buildApp(config),
  db = new pg.Client({ connectionString: process.env['TEST_DB_URL'] }),
  cookies = new Map<string, string>();
await db.connect();
const admin = 'MEETING_ADMIN',
  teller = 'MEETING_SECRETARY',
  manager = 'MEETING_TREASURER',
  foreign = 'MEETING_CHAIR',
  member = 'MEETING_MEMBER',
  device = v7();
async function call(
  label: string,
  method: 'GET' | 'POST',
  url: string,
  payload?: object,
) {
  const r = await app.inject({
    method,
    url,
    headers: {
      origin: config!.webOrigin,
      ...(cookies.has(label) ? { cookie: cookies.get(label)! } : {}),
    },
    ...(payload ? { payload } : {}),
    remoteAddress: `127.0.1.${[admin, teller, manager, foreign, member, 'NONE', 'AAL1'].indexOf(label) + 150}`,
  });
  for (const c of r.cookies)
    if (c.name === 'yapesa_session') cookies.set(label, `${c.name}=${c.value}`);
  return r;
}
async function ok(label: string, url: string, payload: object) {
  const r = await call(label, 'POST', url, payload);
  assert.equal(r.statusCode, 200, `${url}: ${r.body}`);
  return r.json();
}
async function login(label: string, mfa = true, source = label) {
  await ok(label, '/api/auth/login', {
    phone: process.env[`TEST_${source}_PHONE`],
    pin: process.env['TEST_PIN'],
  });
  if (mfa)
    await ok(label, '/api/auth/mfa/verify', {
      factor_id: process.env[`TEST_${source}_FACTOR`],
      code: totp(process.env[`TEST_${source}_TOTP`]!),
    });
}
function command(extra: object) {
  return {
    request_id: v7(),
    device_id: device,
    reason: 'Disposable SACCO boundary acceptance',
    ...extra,
  };
}
function token(label: string) {
  return openTokens(cookies.get(label)!.split('=')[1]!, config!.cookieKey)
    .access_token;
}
async function rpc(name: string, args: object, label: string, gateway = true) {
  const r = await fetch(`${config!.supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: config!.publishableKey,
      Authorization: `Bearer ${token(label)}`,
      'Content-Type': 'application/json',
      ...(gateway ? { 'x-yapesa-auth': config!.gatewayKey } : {}),
    },
    body: JSON.stringify(args),
  });
  const body: unknown = await r.json();
  return { status: r.status, body };
}
test('SACCO metadata requires verified scoped staff and a server gateway; it never grants Groups money authority', async () => {
  assert.equal((await call('NONE', 'GET', '/api/saccos')).statusCode, 401);
  for (const label of [admin, teller, manager, foreign]) await login(label);
  await login(member, false);
  assert.deepEqual((await call(member, 'GET', '/api/saccos')).json(), []);
  await login('AAL1', false, teller);
  assert.equal((await call('AAL1', 'GET', '/api/saccos')).statusCode, 403);
  assert.equal(
    (
      await call(
        teller,
        'POST',
        '/api/admin/saccos',
        command({
          action: 'create',
          name: 'Forbidden',
          instance: 'local_sacco',
          tenant: 'default',
        }),
      )
    ).statusCode,
    403,
  );
  const create = command({
    action: 'create',
    name: 'Local SACCO acceptance',
    country: 'UG',
    currency: 'UGX',
    zone: 'Africa/Kampala',
    instance: 'local_sacco',
    tenant: 'default',
  });
  const created = await ok(admin, '/api/admin/saccos', create),
    org = created.id;
  assert.deepEqual(await ok(admin, '/api/admin/saccos', create), created);
  assert.equal(
    (
      await call(admin, 'POST', '/api/admin/saccos', {
        ...create,
        name: 'Changed replay',
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (await call(admin, 'GET', `/api/saccos/${org}`)).statusCode,
    403,
    'Platform oversight does not implicitly become engine staff',
  );
  const people = (
    await db.query('select id,phone from public.person where phone=any($1)', [
      [
        process.env[`TEST_${teller}_PHONE`],
        process.env[`TEST_${manager}_PHONE`],
      ],
    ])
  ).rows as { id: string; phone: string }[];
  const tellerPerson = people.find(
      (p) => p.phone === process.env[`TEST_${teller}_PHONE`],
    )!.id,
    managerPerson = people.find(
      (p) => p.phone === process.env[`TEST_${manager}_PHONE`],
    )!.id;
  for (const [person, role] of [
    [tellerPerson, 'teller'],
    [managerPerson, 'manager'],
  ])
    await ok(
      admin,
      '/api/admin/saccos',
      command({ action: 'role', org, person, role, enabled: true }),
    );
  const list = await call(teller, 'GET', '/api/saccos');
  assert.equal(list.statusCode, 200);
  assert.equal(list.headers['cache-control'], 'no-store');
  assert(list.json().some((o: { id: string }) => o.id === org));
  assert(
    !(await call(foreign, 'GET', '/api/saccos'))
      .json()
      .some((o: { id: string }) => o.id === org),
  );
  assert.equal(
    (await call(foreign, 'GET', `/api/saccos/${org}`)).statusCode,
    403,
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).json().linked,
    false,
  );
  assert.equal(
    (await rpc('sacco_context', { p_org: org }, teller, false)).status,
    403,
    'Direct client RPC cannot retrieve credential envelopes',
  );
  const c = await rpc('sacco_context', { p_org: org }, teller);
  assert.equal(c.status, 200);
  const context = c.body as { version: string };
  await ok(admin, `/api/admin/saccos/${org}/identities`, {
    request_id: v7(),
    device_id: device,
    person: tellerPerson,
    user: '90001',
    username: 'local_individual_teller',
    reason: 'Disposable assigned individual identity',
  });
  const duplicate = await call(
    admin,
    'POST',
    `/api/admin/saccos/${org}/identities`,
    {
      request_id: v7(),
      device_id: device,
      person: managerPerson,
      user: '90001',
      username: 'different_person',
      reason: 'Disposable shared-account denial',
    },
  );
  assert.equal(duplicate.statusCode, 409);
  await ok(admin, `/api/admin/saccos/${org}/identities`, {
    request_id: v7(),
    device_id: device,
    person: managerPerson,
    user: '90002',
    username: 'local_individual_manager',
    reason: 'Disposable assigned independent identity',
  });
  const credential = sealFineract(
    {
      username: 'local_individual_teller',
      password: 'fixture-only-not-a-hosted-credential',
    },
    config!.cookieKey,
    tellerPerson,
    org,
    context.version,
    '90001',
  );
  assert.equal(
    (
      await rpc(
        'sacco_link',
        {
          p_org: org,
          p_user: '90001',
          p_username: 'local_individual_teller',
          p_credential: credential,
          p_version: context.version,
          p_device: device,
        },
        teller,
      )
    ).status,
    200,
  );
  const visible = await call(teller, 'GET', `/api/saccos/${org}`);
  assert.equal(visible.statusCode, 200);
  assert.equal(visible.json().linked, true);
  assert(!visible.body.includes(credential));
  assert(!visible.body.includes('fixture-only'));
  const managerContext = (await rpc('sacco_context', { p_org: org }, manager))
    .body as { link: unknown };
  assert.equal(
    managerContext.link,
    null,
    'A manager cannot retrieve another staff member’s credentials',
  );
  const denied = await rpc(
    'sacco_link',
    {
      p_org: org,
      p_user: '90001',
      p_username: 'different_person',
      p_credential: credential,
      p_version: context.version,
      p_device: device,
    },
    manager,
  );
  assert.equal(
    denied.status,
    403,
    'One Fineract app user cannot represent two Yapesa people',
  );
  const request = v7(),
    args = {
      p_org: org,
      p_request: request,
      p_operation: 'savings.deposit',
      p_hash: 'a'.repeat(64),
      p_user: '90001',
    };
  assert.equal(
    (
      (await rpc('sacco_command_status', args, teller)).body as {
        status: string;
      }
    ).status,
    'missing',
  );
  assert.equal(
    (await rpc('sacco_command_status', args, teller, false)).status,
    403,
  );
  assert.equal((await rpc('sacco_command_status', args, foreign)).status, 403);
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.fineract_command where request_id=$1',
        [request],
      )
    ).rows[0].n,
    '0',
    'Read-only command preflight must not reserve a dispatch',
  );
  assert.equal((await rpc('sacco_prepare', args, teller)).status, 200);
  assert.equal(
    (
      (await rpc('sacco_command_status', args, teller)).body as {
        status: string;
      }
    ).status,
    'pending',
  );
  assert.equal(
    (await rpc('sacco_prepare', { ...args, p_hash: 'b'.repeat(64) }, teller))
      .status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_command_status',
        { ...args, p_hash: 'b'.repeat(64) },
        teller,
      )
    ).status,
    409,
  );
  assert.equal((await rpc('sacco_prepare', args, manager)).status, 403);
  const terminal = {
    p_org: org,
    p_request: request,
    p_status: 'succeeded',
    p_result: { resource_id: '42', status: 'recorded' },
  };
  const terminalWrites = await Promise.all([
    rpc('sacco_finish', terminal, teller),
    rpc('sacco_finish', terminal, teller),
  ]);
  assert.deepEqual(
    terminalWrites.map((r) => r.status),
    [200, 200],
  );
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.fineract_command_result where request_id=$1',
        [request],
      )
    ).rows[0].n,
    '1',
    'Identical acknowledgement replay cannot add another result',
  );
  assert.equal(
    (
      await rpc(
        'sacco_finish',
        {
          ...terminal,
          p_status: 'uncertain',
          p_result: { error: 'LATE_FAILURE' },
        },
        teller,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      (await rpc('sacco_command_status', args, teller)).body as {
        status: string;
      }
    ).status,
    'succeeded',
  );
  assert.equal(
    ((await rpc('sacco_prepare', args, teller)).body as { status: string })
      .status,
    'succeeded',
  );
  // Every native write claim is captured, including legacy callers. A replay
  // must not add new evidence or acquire a fresh dispatch while paused.
  const legacyAdmission = (
    await db.query(
      'select a.kind,a.actor_id,a.connection_version,s.evidence from private.sacco_admission a left join private.sacco_admission_scope s using(kind,request_id) where a.request_id=$1',
      [request],
    )
  ).rows[0];
  assert.equal(legacyAdmission.kind, 'command');
  assert.equal(legacyAdmission.actor_id, tellerPerson);
  assert.equal(legacyAdmission.connection_version, context.version);
  assert.equal(legacyAdmission.evidence, null);
  const scoped = {
    ...args,
    p_request: v7(),
    p_scope: {
      office: '1',
      staff: '17',
      record: '42',
      dates: { transactionDate: '2026-12-12' },
      drawer: {
        status: 'observed',
        teller: '5',
        cashier: '6',
        staff: '17',
        office: '1',
        day: '2026-12-12',
        start: '2026-12-12',
        end: '2026-12-12',
      },
    },
  };
  assert.equal(
    (await rpc('sacco_prepare_scoped', scoped, teller, false)).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_prepare_scoped', scoped, foreign)).status,
    403,
  );
  const invalid = {
    ...scoped,
    p_scope: { ...scoped.p_scope, dates: { dateOfBirth: '1990-01-01' } },
  };
  assert.equal(
    (await rpc('sacco_prepare_scoped', invalid, teller)).status,
    400,
  );
  for (const drawer of [
    { ...scoped.p_scope.drawer, staff: '19' },
    { ...scoped.p_scope.drawer, day: '2026-12-13' },
    { status: 'unknown', cashier: '6' },
  ]) {
    assert.equal(
      (
        await rpc(
          'sacco_prepare_scoped',
          { ...scoped, p_scope: { ...scoped.p_scope, drawer } },
          teller,
        )
      ).status,
      400,
    );
  }
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.fineract_command where request_id=$1',
        [scoped.p_request],
      )
    ).rows[0].n,
    '0',
    'Invalid scope must roll the entire claim back',
  );
  const concurrent = new pg.Client({
    connectionString: process.env['TEST_DB_URL'],
  });
  await concurrent.connect();
  await db.query('begin');
  try {
    await db.query('select private.sacco_set_admission_pause($1,true,$2)', [
      org,
      'Disposable pause test',
    ]);
    await concurrent.query('begin');
    await concurrent.query("set local lock_timeout='500ms'");
    await assert.rejects(
      () =>
        concurrent.query(
          'insert into private.fineract_command(request_id,organisation_id,actor_id,fineract_user_id,operation,payload_hash) values($1,$2,$3,$4,$5,$6)',
          [v7(), org, tellerPerson, '90001', 'savings.deposit', 'a'.repeat(64)],
        ),
      (e: unknown) => (e as { code: string }).code === '55P03',
      'A concurrent dispatch must wait for the same institution lock',
    );
    await concurrent.query('rollback');
    await db.query('commit');
  } finally {
    await db.query('rollback');
    await concurrent.end();
  }

  assert.equal((await rpc('sacco_prepare_scoped', scoped, teller)).status, 409);
  assert.equal(
    (await rpc('sacco_prepare', { ...args, p_request: v7() }, teller)).status,
    409,
    'Legacy RPC cannot bypass a pause',
  );
  assert.equal(
    ((await rpc('sacco_prepare', args, teller)).body as { status: string })
      .status,
    'succeeded',
  );
  await db.query('select private.sacco_set_admission_pause($1,false,$2)', [
    org,
    'Disposable resume test',
  ]);
  assert.equal(
    (
      (await rpc('sacco_prepare_scoped', scoped, teller)).body as {
        status: string;
      }
    ).status,
    'new',
  );
  assert.equal(
    (
      (await rpc('sacco_prepare_scoped', scoped, teller)).body as {
        status: string;
      }
    ).status,
    'pending',
  );
  const observed = (
    await db.query(
      "select evidence from private.sacco_admission_scope where kind='command' and request_id=$1",
      [scoped.p_request],
    )
  ).rows[0].evidence;
  assert.deepEqual(observed, scoped.p_scope);
  const admissionInventory = (
    await db.query('select private.sacco_admission_inventory($1) inventory', [
      org,
    ])
  ).rows[0].inventory;
  assert.equal(admissionInventory.claims, '2');
  assert.equal(admissionInventory.in_flight, '1');
  assert.equal(admissionInventory.legacy_unscoped, '1');
  assert.equal(admissionInventory.closed, false);
  assert.equal(admissionInventory.native_coverage_complete, false);
  assert.equal(
    (
      await db.query(
        "select has_function_privilege('authenticated','private.sacco_set_admission_pause(uuid,boolean,text)','EXECUTE') allowed",
      )
    ).rows[0].allowed,
    false,
  );
  await assert.rejects(
    () =>
      db.query(
        'update private.sacco_admission_scope set evidence=evidence where request_id=$1',
        [scoped.p_request],
      ),
    (e: unknown) => (e as { code: string }).code === '55000',
  );
  // Finish remains possible after the freeze; closing orchestration must wait
  // for such in-flight receipts instead of treating the pause as final closure.
  await db.query('select private.sacco_set_admission_pause($1,true,$2)', [
    org,
    'Disposable finish while paused',
  ]);
  assert.equal(
    (
      await rpc(
        'sacco_finish',
        {
          p_org: org,
          p_request: scoped.p_request,
          p_status: 'succeeded',
          p_result: { command_id: '8765', status: 'awaiting_checker' },
        },
        teller,
      )
    ).status,
    200,
  );
  await db.query('select private.sacco_set_admission_pause($1,false,$2)', [
    org,
    'Disposable resume after finish',
  ]);
  const custodyMatchArgs = {
    p_org: org,
    p_user: '90001',
    p_audit: '8765',
    p_maker: '90001',
    p_operation: 'savings.deposit',
    p_account: '42',
    p_day: '2026-12-12',
    p_teller: '5',
    p_cashier: '6',
    p_staff: '17',
  };
  assert.equal(
    (await rpc('sacco_custody_admission', custodyMatchArgs, teller, false))
      .status,
    403,
  );
  assert.equal(
    (await rpc('sacco_custody_admission', custodyMatchArgs, foreign)).status,
    403,
  );
  for (const [patch, expected] of [
    [{}, 'matched'],
    [{ p_cashier: '8' }, 'other_drawer'],
    [{ p_audit: '8766' }, 'unavailable'],
    [{ p_maker: '90002' }, 'conflict'],
    [{ p_account: '43' }, 'conflict'],
    [{ p_day: '2026-12-13' }, 'conflict'],
  ] as const) {
    const result = await rpc(
      'sacco_custody_admission',
      { ...custodyMatchArgs, ...patch },
      teller,
    );
    assert.equal(result.status, 200);
    assert.deepEqual(result.body, { status: expected });
  }
  const duplicateCustody = { ...scoped, p_request: v7() };
  assert.equal(
    (await rpc('sacco_prepare_scoped', duplicateCustody, teller)).status,
    200,
  );
  assert.equal(
    (
      await rpc(
        'sacco_finish',
        {
          p_org: org,
          p_request: duplicateCustody.p_request,
          p_status: 'succeeded',
          p_result: { command_id: '8765', status: 'awaiting_checker' },
        },
        teller,
      )
    ).status,
    200,
  );
  assert.deepEqual(
    (await rpc('sacco_custody_admission', custodyMatchArgs, teller)).body,
    { status: 'ambiguous' },
    'Two original claims for one engine audit reference must never establish custody',
  );
  const permissions = (
    await db.query(
      "select has_table_privilege('authenticated','private.fineract_link','SELECT') client_secret_read,has_table_privilege('yapesa_sacco','public.journal','INSERT') group_journal_write,has_table_privilege('yapesa_sacco','public.journal','SELECT') group_journal_read,has_function_privilege('anon','public.sacco_context(uuid)','EXECUTE') anonymous_context",
    )
  ).rows[0];
  assert.deepEqual(permissions, {
    client_secret_read: false,
    group_journal_write: false,
    group_journal_read: false,
    anonymous_context: false,
  });
  await assert.rejects(
    () =>
      db.query(
        'update private.fineract_command set operation=operation where request_id=$1',
        [request],
      ),
    (error: unknown) => (error as { code: string }).code === '55000',
  );
  // Independent approval metadata runs against real Auth/RLS without engine calls.
  const managerVersion = (await rpc('sacco_context', { p_org: org }, manager))
    .body as { version: string };
  assert.equal(
    (
      await rpc(
        'sacco_link',
        {
          p_org: org,
          p_user: '90002',
          p_username: 'local_individual_manager',
          p_credential: sealFineract(
            { username: 'local_individual_manager', password: 'disposable' },
            config!.cookieKey,
            managerPerson,
            org,
            managerVersion.version,
            '90002',
          ),
          p_version: managerVersion.version,
          p_device: device,
        },
        manager,
      )
    ).status,
    200,
  );
  const dayArgs = {
    p_org: org,
    p_user: '90002',
    p_teller: '5',
    p_cashier: '6',
    p_staff: '17',
    p_day: '2026-12-12',
    p_items: [
      {
        audit: '8765',
        maker: '90001',
        operation: 'savings.deposit',
        account: '42',
      },
      {
        audit: '8766',
        maker: '90001',
        operation: 'savings.deposit',
        account: '42',
      },
    ],
  };
  assert.equal(
    (await rpc('sacco_cashier_day_evidence', dayArgs, manager, false)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_cashier_day_evidence',
        { ...dayArgs, p_user: '90001' },
        teller,
      )
    ).status,
    403,
  );
  const dayReview = await rpc('sacco_cashier_day_evidence', dayArgs, manager);
  assert.equal(dayReview.status, 200);
  assert.deepEqual(dayReview.body, [
    { audit: '8765', status: 'ambiguous' },
    { audit: '8766', status: 'unavailable' },
  ]);
  const [{ today: holdDay }] = (
    await db.query(
      "select to_char(now() at time zone time_zone, 'YYYY-MM-DD') today from public.organisation where id=$1",
      [org],
    )
  ).rows;
  const hold = {
    p_org: org,
    p_user: '90002',
    p_version: managerVersion.version,
    p_teller: '5',
    p_cashier: '6',
    p_day: holdDay,
    p_action: 'start',
    p_id: v7(),
  };
  assert.deepEqual(
    (
      await rpc(
        'sacco_cash_review_control',
        { ...hold, p_day: '2999-01-01' },
        manager,
      )
    ).body,
    { status: 'future_day' },
  );
  assert.equal(
    (await rpc('sacco_cash_review_control', hold, manager, false)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_cash_review_control',
        { ...hold, p_user: '90001' },
        teller,
      )
    ).status,
    403,
  );
  const startedHold = await rpc('sacco_cash_review_control', hold, manager);
  assert.equal(startedHold.status, 200);
  assert.equal((startedHold.body as { status: string }).status, 'held');
  const heldCounts = {
    p_org: org,
    p_user: '90002',
    p_version: managerVersion.version,
    p_teller: '5',
    p_cashier: '6',
    p_day: holdDay,
    p_drawer_staff: '17',
    p_staff: '18',
    p_hold: hold.p_id,
  };
  const savedSnapshot = {
    hash: 'f'.repeat(64),
    currency: 'UGX',
    subtotal: '60',
    unresolved: 1,
  };
  assert.equal(
    (
      await rpc(
        'sacco_held_cash_review',
        { ...heldCounts, p_action: 'save', p_snapshot: savedSnapshot },
        manager,
      )
    ).status,
    200,
  );
  const count = {
    ...heldCounts,
    p_user: '90001',
    p_staff: '17',
    p_action: 'count',
    p_amount: '64',
  };
  assert.equal(
    (
      await rpc(
        'sacco_held_cash_review',
        { ...count, p_amount: '64.1' },
        teller,
      )
    ).status,
    400,
  );
  assert.equal(
    (await rpc('sacco_held_cash_review', count, teller)).status,
    200,
  );
  const blindRead = await rpc(
    'sacco_held_cash_review',
    { ...heldCounts, p_action: 'read' },
    manager,
  );
  assert.equal((blindRead.body as { count_minor: unknown }).count_minor, null);
  const recount = {
    ...heldCounts,
    p_action: 'recount',
    p_amount: '63',
    p_snapshot: savedSnapshot,
  };
  assert.equal(
    (
      await rpc(
        'sacco_held_cash_review',
        { ...recount, p_staff: '17' },
        manager,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_held_cash_review',
        { ...recount, p_snapshot: { ...savedSnapshot, hash: 'e'.repeat(64) } },
        manager,
      )
    ).status,
    409,
  );
  const difference = await rpc('sacco_held_cash_review', recount, manager);
  assert.equal(difference.status, 200);
  assert.equal((difference.body as { status: string }).status, 'counts_differ');
  assert.deepEqual(
    (await rpc('sacco_held_cash_review', recount, manager)).body,
    difference.body,
  );
  assert.equal(
    (
      await rpc(
        'sacco_held_cash_review',
        { ...recount, p_amount: '64' },
        manager,
      )
    ).status,
    409,
  );
  assert.deepEqual(
    (await rpc('sacco_cash_review_control', hold, manager)).body,
    startedHold.body,
  );
  assert.deepEqual(
    (
      await rpc(
        'sacco_cash_review_control',
        { ...hold, p_cashier: '8', p_action: 'status', p_id: null },
        manager,
      )
    ).body,
    { status: 'busy' },
  );
  const heldRequest = { ...scoped, p_request: v7() };
  assert.equal(
    (await rpc('sacco_prepare_scoped', heldRequest, teller)).status,
    423,
  );
  assert.equal((await rpc('sacco_prepare', args, teller)).status, 200);
  assert.equal(
    (
      await db.query(
        'select count(*)::text c from private.fineract_command where request_id=$1',
        [heldRequest.p_request],
      )
    ).rows[0].c,
    '0',
  );
  assert.deepEqual(
    (
      await rpc(
        'sacco_cash_review_control',
        { ...hold, p_action: 'release' },
        manager,
      )
    ).body,
    { status: 'open' },
  );
  assert.deepEqual(
    (await rpc('sacco_cash_review_control', hold, manager)).body,
    { status: 'open' },
  );
  assert.equal(
    (await rpc('sacco_held_cash_review', recount, manager)).status,
    200,
  );
  await db.query(
    "insert into private.sacco_cash_review_hold values($1,$2,$3,$4,'90002','5','6',$5,now()-interval '20 minutes',now()-interval '10 minutes')",
    [v7(), org, managerVersion.version, managerPerson, holdDay],
  );
  assert.deepEqual(
    (
      await rpc(
        'sacco_cash_review_control',
        { ...hold, p_action: 'status', p_id: null },
        manager,
      )
    ).body,
    { status: 'open' },
  );
  // Interrupted dispatch reconciliation is immutable metadata, never a retry.
  const interrupted = v7(),
    reconciliation = v7();
  const interruptedArgs = { ...args, p_request: interrupted };
  assert.equal(
    (
      await rpc(
        'sacco_prepare_scoped',
        { ...scoped, ...interruptedArgs },
        teller,
      )
    ).status,
    200,
  );
  const recoveryArgs = {
    p_org: org,
    p_user: '90002',
    p_version: managerVersion.version,
    p_requests: [interrupted, scoped.p_request, v7()],
  };
  assert.deepEqual(
    (await rpc('sacco_cash_review_control', { ...hold, p_id: v7() }, manager))
      .body,
    { status: 'unsettled' },
    'The hold must wait for a posting claimed before it acquired the lock',
  );
  assert.deepEqual(
    (await rpc('sacco_pending_approval_recovery', recoveryArgs, manager)).body,
    [],
    'A new in-flight claim and an already acknowledged command are excluded',
  );
  assert.equal(
    (
      await rpc(
        'sacco_finish',
        {
          p_org: org,
          p_request: interrupted,
          p_status: 'uncertain',
          p_result: { error: 'SYNTHETIC_LOST_RESPONSE' },
        },
        teller,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await rpc(
        'sacco_finish',
        {
          p_org: org,
          p_request: interrupted,
          p_status: 'succeeded',
          p_result: { resource_id: '42' },
        },
        teller,
      )
    ).status,
    409,
    'Uncertain receipt requires independent reconciliation, not replacement',
  );
  assert.equal(
    (await rpc('sacco_pending_approval_recovery', recoveryArgs, manager, false))
      .status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_pending_approval_recovery',
        { ...recoveryArgs, p_user: '90001' },
        teller,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_pending_approval_recovery',
        { ...recoveryArgs, p_version: v7() },
        manager,
      )
    ).status,
    403,
  );
  const recovery = await rpc(
    'sacco_pending_approval_recovery',
    recoveryArgs,
    manager,
  );
  assert.equal(recovery.status, 200);
  assert.deepEqual(recovery.body, [
    {
      request_id: interrupted,
      actor_id: tellerPerson,
      actor_name: (
        await db.query('select display_name from public.person where id=$1', [
          tellerPerson,
        ])
      ).rows[0].display_name,
      operation: 'savings.deposit',
      maker: '90001',
      request_hash: args.p_hash,
      account: scoped.p_scope.record,
      office: scoped.p_scope.office,
    },
  ]);
  const reconciliationBase = { p_org: org, p_user: '90001', p_action: 'list' };
  assert.equal(
    (await rpc('sacco_reconciliation', reconciliationBase, teller, false))
      .status,
    403,
  );
  assert.equal(
    (await rpc('sacco_reconciliation', reconciliationBase, foreign)).status,
    403,
  );
  const interruptedList = await rpc(
    'sacco_reconciliation',
    { ...reconciliationBase, p_user: '90002' },
    manager,
  );
  assert.equal(interruptedList.status, 200);
  assert(
    (interruptedList.body as { id: string }[]).some(
      (row) => row.id === interrupted,
    ),
  );
  const evidence = {
    audit_id: '9007199254740993',
    action: 'DEPOSIT',
    entity: 'SAVINGSACCOUNT',
    maker: 'local_individual_teller',
    processing_result: 'processed',
    resource_id: '42',
    body_hash: 'c'.repeat(64),
  };
  const preparation = {
    ...reconciliationBase,
    p_action: 'prepare',
    p_kind: 'command',
    p_request: interrupted,
    p_id: reconciliation,
    p_evidence: evidence,
    p_evidence_hash: 'd'.repeat(64),
    p_note: 'Synthetic reconciliation evidence; database boundary test only',
  };
  const preparedReview = await rpc('sacco_reconciliation', preparation, teller);
  assert.equal(preparedReview.status, 200, JSON.stringify(preparedReview.body));
  assert.equal(
    (
      await rpc(
        'sacco_reconciliation',
        { ...preparation, p_note: 'Changed evidence explanation' },
        teller,
      )
    ).status,
    409,
  );
  const reconciliationHash = (preparedReview.body as { review_hash: string })
    .review_hash;
  const reconciliationDecision = {
    p_org: org,
    p_user: '90002',
    p_action: 'decide',
    p_id: reconciliation,
    p_review_hash: reconciliationHash,
    p_evidence_hash: 'd'.repeat(64),
    p_approved: true,
    p_note: 'Independent synthetic audit match accepted',
  };
  assert.equal(
    (
      await rpc(
        'sacco_reconciliation',
        { ...reconciliationDecision, p_user: '90001' },
        teller,
      )
    ).status,
    403,
    'Original maker cannot confirm their own uncertain dispatch',
  );
  assert.equal(
    (
      await rpc(
        'sacco_reconciliation',
        { ...reconciliationDecision, p_review_hash: 'e'.repeat(64) },
        manager,
      )
    ).status,
    409,
  );
  const concurrentDecisions = await Promise.all([
    rpc('sacco_reconciliation', reconciliationDecision, manager),
    rpc('sacco_reconciliation', reconciliationDecision, manager),
  ]);
  assert.deepEqual(
    concurrentDecisions.map((r) => r.status),
    [200, 200],
  );
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.sacco_reconciliation_resolution where request_id=$1',
        [interrupted],
      )
    ).rows[0].n,
    '1',
  );
  assert.equal(
    (
      (await rpc('sacco_prepare', interruptedArgs, teller)).body as {
        status: string;
      }
    ).status,
    'uncertain',
    'Accepted evidence never unlocks permanent dispatch protection',
  );
  const reconciledRows = (
    await rpc(
      'sacco_reconciliation',
      { ...reconciliationBase, p_user: '90002' },
      manager,
    )
  ).body as { id: string; resolved: boolean }[];
  assert.equal(
    reconciledRows.find((row) => row.id === interrupted)?.resolved,
    true,
  );
  assert.deepEqual(
    (await rpc('sacco_pending_approval_recovery', recoveryArgs, manager)).body,
    [],
    'An independently resolved request stays out of pending recovery',
  );
  for (const table of [
    'sacco_reconciliation_proposal',
    'sacco_reconciliation_decision',
    'sacco_reconciliation_resolution',
  ]) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'INSERT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () => db.query(`delete from private.${table}`),
      (e: unknown) => (e as { code: string }).code === '55000',
    );
  }
  const proposal = v7();
  const frozen = {
    operation: 'share.apply',
    values: {
      clientId: '1',
      productId: '2',
      savingsAccountId: '3',
      submittedDate: '2026-11-01',
      applicationDate: '2026-11-01',
      requestedShares: '10',
    },
  };
  const submit = {
    p_org: org,
    p_action: 'submit',
    p_id: proposal,
    p_user: '90001',
    p_payload: frozen,
  };
  assert.equal((await rpc('sacco_review', submit, teller, false)).status, 403);
  assert.equal((await rpc('sacco_review', submit, foreign)).status, 403);
  const proposed = await rpc('sacco_review', submit, teller);
  if (proposed.status !== 200) {
    const metadata = await db.query(
      "select p.proname,r.rolname owner,has_schema_privilege(r.rolname,'auth','USAGE') owner_auth,has_schema_privilege('yapesa_sacco','auth','USAGE') executor_auth from pg_proc p join pg_namespace n on n.oid=p.pronamespace join pg_roles r on r.oid=p.proowner where n.nspname='private' and p.proname in ('sacco_review','sacco_review_actor')",
    );
    console.log('Disposable review function grants', metadata.rows);
    try {
      await db.query('begin');
      const claims = JSON.parse(
        Buffer.from(token(teller).split('.')[1]!, 'base64url').toString('utf8'),
      ) as object;
      await db.query(
        "select set_config('request.jwt.claims',$1,true),set_config('request.headers',$2,true)",
        [
          JSON.stringify(claims),
          JSON.stringify({ 'x-yapesa-auth': config!.gatewayKey }),
        ],
      );
      await db.query('set local role authenticated');
      await db.query(
        "select public.sacco_review($1,'submit',$2,'90001',$3::jsonb)",
        [org, proposal, JSON.stringify(frozen)],
      );
    } catch (error) {
      const e = error as { code?: string; where?: string };
      console.log('Disposable review SQL context', {
        code: e.code,
        where: e.where,
      });
    } finally {
      await db.query('rollback');
    }
  }
  assert.equal(proposed.status, 200, JSON.stringify(proposed.body));
  const hash = (proposed.body as { result: { review_hash: string } }).result
    .review_hash;
  assert.equal(
    (
      await rpc(
        'sacco_review',
        {
          ...submit,
          p_payload: {
            ...frozen,
            values: { ...frozen.values, requestedShares: '11' },
          },
        },
        teller,
      )
    ).status,
    409,
  );
  const claim = {
    p_org: org,
    p_action: 'claim',
    p_id: proposal,
    p_user: '90001',
    p_hash: hash,
  };
  assert.equal((await rpc('sacco_review', claim, teller)).status, 403);
  const decision = {
    p_org: org,
    p_action: 'decide',
    p_id: proposal,
    p_user: '90002',
    p_hash: hash,
    p_approved: true,
  };
  assert.equal(
    (await rpc('sacco_review', { ...decision, p_user: '90001' }, teller))
      .status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_review',
        { ...decision, p_hash: '0'.repeat(64) },
        manager,
      )
    ).status,
    409,
  );
  assert.equal((await rpc('sacco_review', decision, manager)).status, 200);
  assert.equal(
    (await rpc('sacco_review', { ...decision, p_approved: false }, manager))
      .status,
    409,
  );
  await ok(
    admin,
    '/api/admin/saccos',
    command({
      action: 'role',
      org,
      person: managerPerson,
      role: 'manager',
      enabled: false,
    }),
  );
  assert.equal(
    (await rpc('sacco_review', claim, teller)).status,
    403,
    'Revoked approver cannot authorize dispatch',
  );
  await ok(
    admin,
    '/api/admin/saccos',
    command({
      action: 'role',
      org,
      person: managerPerson,
      role: 'manager',
      enabled: true,
    }),
  );
  const scopedClaim = {
    p_org: org,
    p_id: proposal,
    p_user: '90001',
    p_hash: claim.p_hash,
    p_scope: {
      office: '1',
      staff: '17',
      dates: { applicationDate: '2026-11-01' },
    },
  };
  await db.query('select private.sacco_set_admission_pause($1,true,$2)', [
    org,
    'Disposable independent pause',
  ]);
  assert.equal(
    (await rpc('sacco_claim_scoped', scopedClaim, teller)).status,
    409,
  );
  assert.equal((await rpc('sacco_review', claim, teller)).status, 409);
  await db.query('select private.sacco_set_admission_pause($1,false,$2)', [
    org,
    'Disposable independent resume',
  ]);
  const claims = await Promise.all([
    rpc('sacco_claim_scoped', scopedClaim, teller),
    rpc('sacco_claim_scoped', scopedClaim, teller),
  ]);
  assert.deepEqual(claims.map((r) => r.status).sort(), [200, 409]);
  assert.deepEqual(
    (
      await db.query(
        "select evidence from private.sacco_admission_scope where kind='independent' and request_id=$1",
        [proposal],
      )
    ).rows[0].evidence,
    scopedClaim.p_scope,
  );
  assert.deepEqual(
    (claims.find((r) => r.status === 200)!.body as { payload: object }).payload,
    frozen,
  );
  assert.equal(
    (
      await rpc(
        'sacco_review',
        {
          ...claim,
          p_action: 'finish',
          p_status: 'uncertain',
          p_result: { error: 'DISPOSABLE_INTERRUPTION' },
        },
        teller,
      )
    ).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_review', claim, teller)).body &&
      ((await rpc('sacco_review', claim, teller)).body as { status: string })
        .status,
    'uncertain',
  );
  assert.equal(
    ((await rpc('sacco_review', submit, teller)).body as { status: string })
      .status,
    'uncertain',
    'Resubmitting a proposal must preserve its uncertain outcome',
  );
  await assert.rejects(
    () =>
      db.query(
        'update private.sacco_proposal set payload=payload where id=$1',
        [proposal],
      ),
    (e: unknown) => (e as { code: string }).code === '55000',
  );
  await assert.rejects(
    () =>
      db.query('delete from private.sacco_decision where proposal_id=$1', [
        proposal,
      ]),
    (e: unknown) => (e as { code: string }).code === '55000',
  );
  const countConnection = (
    await db.query(
      'select version,endpoint_hash from private.sacco_connection where organisation_id=$1',
      [org],
    )
  ).rows[0];
  const countBook = {
    identity: {
      organisation: org,
      version: countConnection.version,
      endpoint_hash: countConnection.endpoint_hash,
      teller: '7',
      cashier: '8',
      staff: '91',
      currency: 'UGX',
      digits: 0,
      start: '2026-12-06',
      end: '2026-12-06',
    },
    totals: {
      allocated: '100',
      inward: '0',
      outward: '0',
      settled: '0',
      expected: '100',
      transactions: '1',
    },
    source: 'verified-native-cash-report-v1',
  };
  const countArgs = {
    p_org: org,
    p_user: '90001',
    p_action: 'submit',
    p_teller: '7',
    p_cashier: '8',
    p_id: v7(),
    p_book: countBook,
    p_counted: '100',
    p_note: 'Synthetic physical count evidence',
  };
  assert.equal(
    (await rpc('sacco_cash_counts', countArgs, teller, false)).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_cash_counts', countArgs, foreign)).status,
    403,
  );
  const savedCount = await rpc('sacco_cash_counts', countArgs, teller);
  assert.equal(savedCount.status, 200);
  const countHash = (savedCount.body as { review_hash: string }).review_hash;
  assert.deepEqual(
    (
      await rpc(
        'sacco_cash_counts',
        {
          ...countArgs,
          p_book: {
            ...countBook,
            totals: { ...countBook.totals, allocated: '110', expected: '110' },
          },
        },
        teller,
      )
    ).body,
    savedCount.body,
    'A repeated save must preserve the original observed book',
  );
  const countReview = {
    ...countArgs,
    p_action: 'verify',
    p_review_hash: countHash,
    p_note: 'Independent physical recount',
    p_reviewer_staff: '92',
  };
  assert.equal(
    (await rpc('sacco_cash_counts', countReview, teller)).status,
    403,
    'A counter cannot verify their own count',
  );
  assert.equal(
    (
      await rpc(
        'sacco_cash_counts',
        { ...countReview, p_user: '90002', p_reviewer_staff: '91' },
        manager,
      )
    ).status,
    403,
    'Another account using the same employee cannot verify the count',
  );
  assert.equal(
    (
      await rpc(
        'sacco_cash_counts',
        { ...countReview, p_user: '90002', p_counted: '99' },
        manager,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_cash_counts',
        {
          ...countReview,
          p_user: '90002',
          p_book: {
            ...countBook,
            totals: { ...countBook.totals, transactions: '2' },
          },
        },
        manager,
      )
    ).status,
    409,
  );
  const reviews = await Promise.all([
    rpc('sacco_cash_counts', { ...countReview, p_user: '90002' }, manager),
    rpc('sacco_cash_counts', { ...countReview, p_user: '90002' }, manager),
  ]);
  assert(reviews.every((r) => r.status === 200));
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.sacco_cash_count_review where count_id=$1',
        [countArgs.p_id],
      )
    ).rows[0].n,
    '1',
  );
  const varianceArgs = { ...countArgs, p_id: v7(), p_counted: '101' };
  const varianceCount = await rpc('sacco_cash_counts', varianceArgs, teller);
  assert.equal(varianceCount.status, 200);
  const varianceReview = {
    ...countReview,
    p_user: '90002',
    p_id: varianceArgs.p_id,
    p_review_hash: (varianceCount.body as { review_hash: string }).review_hash,
    p_counted: '101',
  };
  assert.equal(
    (await rpc('sacco_cash_counts', varianceReview, manager)).status,
    409,
    'A manager cannot accept a nonzero variance',
  );
  assert.equal(
    (
      await rpc(
        'sacco_cash_counts',
        { ...varianceReview, p_action: 'reject' },
        manager,
      )
    ).status,
    200,
  );
  const countRows = (
    await rpc(
      'sacco_cash_counts',
      {
        p_org: org,
        p_user: '90002',
        p_action: 'list',
        p_teller: '7',
        p_cashier: '8',
        p_reviewer_staff: '92',
      },
      manager,
    )
  ).body as { id: string; status: string; closed: boolean }[];
  assert.equal(
    countRows.find((r) => r.id === countArgs.p_id)?.status,
    'verified',
  );
  assert(countRows.every((r) => r.closed === false));
  for (const table of ['sacco_cash_count', 'sacco_cash_count_review']) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'SELECT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () => db.query(`delete from private.${table}`),
      (e: unknown) => (e as { code: string }).code === '55000',
    );
  }
  await ok(teller, `/api/saccos/${org}/disconnect`, { device_id: device });
  await ok(
    admin,
    '/api/admin/saccos',
    command({
      action: 'role',
      org,
      person: tellerPerson,
      role: 'teller',
      enabled: false,
    }),
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).statusCode,
    403,
  );
  assert.equal(
    (await rpc('sacco_prepare', args, teller)).status,
    403,
    'Revoked access blocks even prior receipts',
  );
  // Managed staff jobs suspend access first and never expose their secret.
  const staffPlan = {
    request_id: v7(),
    person: tellerPerson,
    office: '1',
    staff: '2',
    roles: ['teller', 'manager'],
    reason: 'Synthetic staff lifecycle acceptance',
  };
  const staffPath = `/api/admin/saccos/${org}/staff-sync`;
  assert.equal(
    (await call(teller, 'POST', staffPath, staffPlan)).statusCode,
    403,
  );
  assert.equal(
    (await rpc('sacco_staff_sync', { p_action: 'list' }, admin, false)).status,
    403,
  );
  await ok(admin, staffPath, staffPlan);
  await ok(admin, staffPath, staffPlan);
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).statusCode,
    403,
  );
  assert.equal(
    (await call(admin, 'POST', staffPath, { ...staffPlan, request_id: v7() }))
      .statusCode,
    409,
  );
  assert.equal(
    (
      await call(
        admin,
        'POST',
        '/api/admin/saccos',
        command({
          action: 'role',
          org,
          person: tellerPerson,
          role: 'teller',
          enabled: true,
        }),
      )
    ).statusCode,
    409,
    'Manual membership grants cannot bypass managed synchronisation',
  );
  const listed = (
    await call(admin, 'GET', '/api/admin/sacco-staff-sync')
  ).json();
  const listedJob = listed.find(
    (j: { id: string }) => j.id === staffPlan.request_id,
  );
  assert(listedJob);
  assert(!JSON.stringify(listedJob).includes('credential'));
  const failedRun = await call(
    admin,
    'POST',
    `/api/admin/sacco-staff-sync/${staffPlan.request_id}/run`,
    {},
  );
  assert.equal(failedRun.statusCode, 503);
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).statusCode,
    403,
    'Failed native setup must not restore access',
  );
  const lease = v7();
  const claimed = await rpc(
    'sacco_staff_sync',
    {
      p_action: 'claim',
      p_id: staffPlan.request_id,
      p_lease: lease,
      p_credential: 'X'.repeat(64),
    },
    admin,
  );
  assert.equal(claimed.status, 200);
  assert.equal(
    (
      await rpc(
        'sacco_staff_sync',
        {
          p_action: 'claim',
          p_id: staffPlan.request_id,
          p_lease: v7(),
          p_credential: 'Y'.repeat(64),
        },
        admin,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_staff_sync',
        { p_action: 'finish', p_id: staffPlan.request_id, p_lease: v7() },
        admin,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_staff_sync',
        { p_action: 'release', p_id: staffPlan.request_id, p_lease: lease },
        admin,
      )
    ).status,
    200,
  );
  const releasedFinish = {
    p_action: 'finish',
    p_id: staffPlan.request_id,
    p_lease: lease,
    p_user: '88',
    p_username: `yp_${staffPlan.request_id.replaceAll('-', '')}`,
    p_link: 'X'.repeat(64),
  };
  assert.equal(
    (await rpc('sacco_staff_sync', releasedFinish, admin)).status,
    409,
    'A released lease cannot grant access',
  );
  assert.equal(
    (
      await rpc(
        'sacco_staff_sync',
        { ...releasedFinish, p_action: null },
        admin,
      )
    ).status,
    400,
  );
  const activeStaffLease = v7();
  assert.equal(
    (
      await rpc(
        'sacco_staff_sync',
        {
          p_action: 'claim',
          p_id: staffPlan.request_id,
          p_lease: activeStaffLease,
          p_credential: 'Z'.repeat(64),
        },
        admin,
      )
    ).status,
    200,
  );
  const finish = {
    p_action: 'finish',
    p_id: staffPlan.request_id,
    p_lease: activeStaffLease,
    p_user: '88',
    p_username: `yp_${staffPlan.request_id.replaceAll('-', '')}`,
    p_link: 'X'.repeat(64),
  };
  assert.equal((await rpc('sacco_staff_sync', finish, admin)).status, 200);
  assert.equal((await rpc('sacco_staff_sync', finish, admin)).status, 200);
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).statusCode,
    200,
  );
  const disconnectBody = { device_id: device };
  assert.equal(
    (
      await call(
        teller,
        'POST',
        `/api/saccos/${org}/disconnect`,
        disconnectBody,
      )
    ).statusCode,
    200,
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).json().linked,
    false,
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).json().can_reconnect,
    true,
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}/catalog`)).statusCode,
    403,
  );
  const reconnectArgs = { p_org: org, p_action: 'context' };
  assert.equal(
    (await rpc('sacco_managed_reconnect', reconnectArgs, teller, false)).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_managed_reconnect', reconnectArgs, foreign)).status,
    403,
  );
  const savedManaged = await rpc(
    'sacco_managed_reconnect',
    reconnectArgs,
    teller,
  );
  assert.equal(savedManaged.status, 200);
  const managedSnapshot = savedManaged.body as {
    user_id: string;
    username: string;
    version: string;
  };
  const reconnectFinish = {
    p_org: org,
    p_action: 'finish',
    p_user: managedSnapshot.user_id,
    p_username: managedSnapshot.username,
    p_version: managedSnapshot.version,
    p_device: device,
  };
  assert.equal(
    (
      await rpc(
        'sacco_managed_reconnect',
        { ...reconnectFinish, p_user: '89' },
        teller,
      )
    ).status,
    409,
  );
  assert.equal(
    (await rpc('sacco_managed_reconnect', reconnectFinish, teller)).status,
    200,
  );
  assert.equal(
    (await call(teller, 'GET', `/api/saccos/${org}`)).json().linked,
    true,
  );
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.sacco_managed_disconnected where organisation_id=$1',
        [org],
      )
    ).rows[0].n,
    '0',
  );
  assert.equal(
    (
      await db.query(
        "select has_table_privilege('authenticated','private.sacco_managed_disconnected','SELECT') p",
      )
    ).rows[0].p,
    false,
  );
  const assignedContext = await rpc('sacco_context', { p_org: org }, teller);
  assert.equal(assignedContext.status, 200);
  const liveAssignment = (
    assignedContext.body as {
      managed_assignment: {
        user_id: string;
        office: string;
        staff: string;
        roles: string[];
      };
    }
  ).managed_assignment;
  assert.equal(liveAssignment.user_id, '88');
  assert.equal(liveAssignment.office, staffPlan.office);
  assert.equal(liveAssignment.staff, staffPlan.staff);
  assert.deepEqual(liveAssignment.roles, staffPlan.roles);
  assert(!JSON.stringify(liveAssignment).includes('credential'));
  const stored = await db.query(
    'select completed_at,credential from private.sacco_staff_sync where id=$1',
    [staffPlan.request_id],
  );
  assert(stored.rows[0].completed_at);
  assert.equal(stored.rows[0].credential, null);
  await assert.rejects(
    () =>
      db.query('update private.sacco_staff_sync set reason=$2 where id=$1', [
        staffPlan.request_id,
        'Tamper',
      ]),
    (e) => (e as { code: string }).code === '23505',
  );
  assert.equal(
    (
      await db.query(
        "select has_table_privilege('authenticated','private.sacco_staff_sync','SELECT') p",
      )
    ).rows[0].p,
    false,
  );
  const ownMember = (await call(member, 'GET', '/api/session')).json().user
    .person_id;
  const phoneCandidate = await rpc(
    'sacco_member_candidate',
    {
      p_org: org,
      p_user: '90002',
      p_phone: process.env[`TEST_${member}_PHONE`],
    },
    manager,
  );
  assert.equal(phoneCandidate.status, 200);
  assert.equal((phoneCandidate.body as { id: string }).id, ownMember);
  assert.deepEqual((await rpc('sacco_member_context', {}, member)).body, []);
  const binding = {
    p_org: org,
    p_user: '88',
    p_action: 'propose',
    p_id: v7(),
    p_person: ownMember,
    p_client: '123',
    p_office: '1',
    p_evidence: 'a'.repeat(64),
    p_reason: 'Synthetic identity evidence reference',
  };
  assert.equal((await rpc('sacco_member_access', binding, member)).status, 403);
  assert.equal(
    (await rpc('sacco_member_access', binding, teller, false)).status,
    403,
  );
  const memberProposed = await rpc('sacco_member_access', binding, teller);
  assert.equal(memberProposed.status, 200);
  assert.deepEqual(
    (await rpc('sacco_member_access', binding, teller)).body,
    memberProposed.body,
  );
  assert.equal(
    (await rpc('sacco_member_access', { ...binding, p_id: v7() }, teller))
      .status,
    409,
  );
  const review = {
    p_org: org,
    p_id: binding.p_id,
    p_action: 'decide',
    p_hash: (memberProposed.body as { review_hash: string }).review_hash,
    p_evidence: binding.p_evidence,
    p_approved: true,
    p_reason: 'Independent synthetic member identity review',
  };
  assert.equal(
    (await rpc('sacco_member_access', { ...review, p_user: '88' }, teller))
      .status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_member_access',
        { ...review, p_user: '90002', p_evidence: 'b'.repeat(64) },
        manager,
      )
    ).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_member_access', { ...review, p_user: '90002' }, manager))
      .status,
    200,
  );
  const memberLease = v7(),
    memberClaim = {
      p_org: org,
      p_user: '90002',
      p_id: binding.p_id,
      p_action: 'claim',
      p_credential: 'X'.repeat(64),
      p_lease: memberLease,
    };
  assert.equal(
    (await rpc('sacco_member_access', memberClaim, manager)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_member_context', { p_org: org }, member)).status,
    403,
    'Approval alone cannot disclose native accounts',
  );
  const memberFinish = {
    p_org: org,
    p_user: '90002',
    p_id: binding.p_id,
    p_action: 'finish',
    p_lease: memberLease,
    p_evidence: binding.p_evidence,
    p_native_user: '99001',
    p_username: `ym_${binding.p_id.replaceAll('-', '')}`,
    p_link: 'X'.repeat(64),
  };
  assert.equal(
    (await rpc('sacco_member_access', memberFinish, manager)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_member_access', memberFinish, manager)).status,
    200,
  );
  const own = (await rpc('sacco_member_context', {}, member)).body as {
    id: string;
  }[];
  assert.equal(own.length, 1);
  assert.equal(own[0]!.id, org);
  // KYC payloads remain private; these are synthetic sealed placeholders for
  // database-boundary tests. HTTP/native acceptance separately tests encryption.
  const kycBase = { p_org: org, p_client: '123', p_evidence: 'a'.repeat(64) },
    documentId = v7(),
    submissionId = v7();
  const uploadKyc = {
    ...kycBase,
    p_action: 'upload',
    p_id: documentId,
    p_category: 'identity_front',
    p_mime: 'application/pdf',
    p_size: 64,
    p_file_hash: '1'.repeat(64),
    p_metadata: '2'.repeat(64),
    p_ciphertext: 'X'.repeat(128),
  };
  assert.equal((await rpc('sacco_kyc', uploadKyc, member, false)).status, 403);
  assert.equal((await rpc('sacco_kyc', uploadKyc, foreign)).status, 403);
  assert.equal(
    (await rpc('sacco_kyc', { ...uploadKyc, p_client: '124' }, member)).status,
    403,
  );
  assert.equal((await rpc('sacco_kyc', uploadKyc, member)).status, 200);
  assert.equal((await rpc('sacco_kyc', uploadKyc, member)).status, 200);
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...uploadKyc, p_file_hash: '3'.repeat(64) },
        member,
      )
    ).status,
    409,
  );
  const submitKyc = {
    ...kycBase,
    p_action: 'submit',
    p_id: submissionId,
    p_documents: [documentId],
    p_profile_hash: '4'.repeat(64),
    p_metadata: '5'.repeat(64),
    p_ciphertext: 'Y'.repeat(128),
  };
  const submittedKyc = await rpc('sacco_kyc', submitKyc, member);
  assert.equal(submittedKyc.status, 200);
  assert.deepEqual(
    (await rpc('sacco_kyc', submitKyc, member)).body,
    submittedKyc.body,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...submitKyc, p_profile_hash: '6'.repeat(64) },
        member,
      )
    ).status,
    409,
  );
  const kycRead = await rpc(
    'sacco_kyc',
    { ...kycBase, p_action: 'list' },
    member,
  );
  assert.equal(kycRead.status, 200);
  assert(!JSON.stringify(kycRead.body).includes('ciphertext'));
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...kycBase, p_action: 'profile', p_id: submissionId },
        foreign,
      )
    ).status,
    403,
  );
  const reviewKyc = {
    ...kycBase,
    p_action: 'review',
    p_id: submissionId,
    p_review_hash: (submittedKyc.body as { review_hash: string }).review_hash,
    p_approved: true,
    p_note: 'Synthetic independent document comparison',
  };
  assert.equal((await rpc('sacco_kyc', reviewKyc, member)).status, 403);
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...reviewKyc, p_user: '90002', p_evidence: 'b'.repeat(64) },
        manager,
      )
    ).status,
    409,
  );
  assert.equal(
    (await rpc('sacco_kyc', { ...reviewKyc, p_user: '90002' }, manager)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_kyc', { ...reviewKyc, p_user: '90002' }, manager)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_kyc', { ...reviewKyc, p_user: '88' }, teller)).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...reviewKyc, p_action: null, p_user: '90002' },
        manager,
      )
    ).status,
    400,
  );
  const nativeKycArgs = {
    p_org: org,
    p_client: '123',
    p_id: submissionId,
    p_evidence: 'a'.repeat(64),
    p_user: '90002',
  };
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...nativeKycArgs, p_action: 'claim' },
        member,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...nativeKycArgs, p_action: 'claim', p_user: '88' },
        teller,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...nativeKycArgs, p_action: 'claim' },
        manager,
        false,
      )
    ).status,
    403,
  );
  const nativeKycClaim = await rpc(
    'sacco_kyc_native',
    { ...nativeKycArgs, p_action: 'claim' },
    manager,
  );
  assert.equal(nativeKycClaim.status, 200);
  assert.equal((nativeKycClaim.body as { dispatch: boolean }).dispatch, true);
  assert.equal(
    (nativeKycClaim.body as { row: { reviewer_user: string } }).row
      .reviewer_user,
    '90002',
  );
  const nativeKycReconcile = await rpc(
    'sacco_kyc_native',
    { ...nativeKycArgs, p_action: 'claim', p_user: '88' },
    teller,
  );
  assert.equal(nativeKycReconcile.status, 200);
  assert.equal(
    (nativeKycReconcile.body as { dispatch: boolean }).dispatch,
    false,
    'No new write after a durable attempt',
  );
  assert.equal(
    (nativeKycReconcile.body as { dispatch_id: string }).dispatch_id,
    (nativeKycClaim.body as { dispatch_id: string }).dispatch_id,
  );
  const nativeKycFinish = {
    ...nativeKycArgs,
    p_action: 'finish',
    p_native_id: '999',
  };
  assert.equal(
    (await rpc('sacco_kyc_native', nativeKycFinish, manager)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_kyc_native', nativeKycFinish, manager)).status,
    200,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...nativeKycFinish, p_native_id: '998' },
        manager,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...nativeKycArgs, p_action: 'status' },
        manager,
      )
    ).status,
    200,
  );
  for (const table of [
    'sacco_kyc_native_attempt',
    'sacco_kyc_native_receipt',
  ]) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'SELECT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () => db.query(`update private.${table} set engine_user=engine_user`),
      (e) => (e as { code: string }).code === '55000',
    );
  }
  // A manager cannot review their own capture, including evidence they uploaded
  // when another staff member assembled the submission.
  const staffDocument = v7(),
    staffSubmission = v7();
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...uploadKyc, p_id: staffDocument, p_user: '88' },
        teller,
      )
    ).status,
    200,
  );
  const staffKyc = await rpc(
    'sacco_kyc',
    {
      ...submitKyc,
      p_id: staffSubmission,
      p_documents: [staffDocument],
      p_user: '88',
    },
    teller,
  );
  assert.equal(staffKyc.status, 200);
  const staffKycReview = {
    ...reviewKyc,
    p_id: staffSubmission,
    p_review_hash: (staffKyc.body as { review_hash: string }).review_hash,
  };
  assert.equal(
    (await rpc('sacco_kyc', { ...staffKycReview, p_user: '88' }, teller))
      .status,
    403,
  );
  assert.equal(
    (await rpc('sacco_kyc', { ...staffKycReview, p_user: '90002' }, manager))
      .status,
    200,
  );
  const expiredDocument = v7(),
    expiredSubmission = v7();
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...uploadKyc, p_id: expiredDocument, p_expires: '2000-01-01' },
        member,
      )
    ).status,
    200,
  );
  const expiredKyc = await rpc(
    'sacco_kyc',
    { ...submitKyc, p_id: expiredSubmission, p_documents: [expiredDocument] },
    member,
  );
  assert.equal(expiredKyc.status, 200);
  const expiredReview = {
    ...reviewKyc,
    p_id: expiredSubmission,
    p_review_hash: (expiredKyc.body as { review_hash: string }).review_hash,
    p_user: '90002',
  };
  assert.equal((await rpc('sacco_kyc', expiredReview, manager)).status, 409);
  assert.equal(
    (await rpc('sacco_kyc', { ...expiredReview, p_approved: false }, manager))
      .status,
    200,
  );
  for (const table of [
    'sacco_kyc_document',
    'sacco_kyc_submission',
    'sacco_kyc_review',
    'sacco_kyc_document_content',
    'sacco_kyc_profile_content',
  ]) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'SELECT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () =>
        db.query(
          `update private.${table} set ${table === 'sacco_kyc_review' ? 'note=note' : table.endsWith('_content') ? 'ciphertext=ciphertext' : 'client_id=client_id'}`,
        ),
      (e) => (e as { code: string }).code === '55000',
    );
  }
  // Synthetic policy values exercise the mechanism; they are not legal defaults.
  const retentionDay = new Date().toISOString().slice(0, 10),
    retentionBase = {
      p_org: org,
      p_client: '123',
      p_user: '88',
      p_evidence: 'a'.repeat(64),
      p_closed: retentionDay,
    };
  const policyArgs = {
    p_org: org,
    p_id: v7(),
    p_days: 1,
    p_reference: 'SYNTHETIC retention fixture; not a legal default',
    p_reason: 'Disposable boundary acceptance',
  };
  assert.equal(
    (await rpc('sacco_kyc_policy', policyArgs, manager)).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_kyc_policy', policyArgs, admin, false)).status,
    403,
  );
  const savedPolicy = await rpc('sacco_kyc_policy', policyArgs, admin);
  assert.equal(savedPolicy.status, 200);
  assert.deepEqual(
    (await rpc('sacco_kyc_policy', policyArgs, admin)).body,
    savedPolicy.body,
  );
  const retentionView = async () => {
    const r = await rpc(
      'sacco_kyc_retention',
      { ...retentionBase, p_action: 'list' },
      teller,
    );
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body as {
      view_hash: string;
      can_propose: boolean;
      held: boolean;
      native_pending: boolean;
      bundle: { documents: unknown[]; profiles: unknown[] };
      proposals: { id: string; status: string }[];
    };
  };
  const freshDisposal = async () => {
    const view = await retentionView(),
      args = {
        ...retentionBase,
        p_action: 'propose',
        p_id: v7(),
        p_reason: 'Synthetic closed-client retention basis',
        p_hash: view.view_hash,
      };
    const r = await rpc('sacco_kyc_retention', args, teller);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { args, hash: (r.body as { review_hash: string }).review_hash };
  };
  assert.equal((await retentionView()).can_propose, false);
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        {
          ...retentionBase,
          p_action: 'propose',
          p_id: v7(),
          p_reason: 'Too early',
          p_hash: (await retentionView()).view_hash,
        },
        teller,
      )
    ).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_policy',
        { ...policyArgs, p_id: v7(), p_days: 0 },
        admin,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        { ...retentionBase, p_action: 'list' },
        foreign,
      )
    ).status,
    403,
  );
  let retentionCurrent = await retentionView();
  assert.equal(retentionCurrent.can_propose, true);
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        {
          ...retentionBase,
          p_action: 'propose',
          p_id: v7(),
          p_reason: 'Stale screen',
          p_hash: '0'.repeat(64),
        },
        teller,
      )
    ).status,
    409,
  );
  const holdArgs = {
    ...retentionBase,
    p_action: 'hold',
    p_id: v7(),
    p_reason: 'SYNTHETIC case hold',
  };
  assert.equal(
    (await rpc('sacco_kyc_retention', holdArgs, teller)).status,
    200,
  );
  assert.equal((await retentionView()).held, true);
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        { ...holdArgs, p_action: 'release_hold' },
        teller,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        {
          ...holdArgs,
          p_action: 'release_hold',
          p_user: '90002',
          p_reason: 'Independent synthetic case clearance',
        },
        manager,
      )
    ).status,
    200,
  );
  const awaitingNativeId = v7();
  const extraKyc = await rpc(
    'sacco_kyc',
    {
      ...submitKyc,
      p_id: awaitingNativeId,
      p_documents: [staffDocument],
      p_user: '88',
    },
    teller,
  );
  assert.equal(extraKyc.status, 200);
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        {
          ...reviewKyc,
          p_id: awaitingNativeId,
          p_review_hash: (extraKyc.body as { review_hash: string }).review_hash,
          p_user: '90002',
        },
        manager,
      )
    ).status,
    200,
  );
  const pendingNativeArgs = {
    ...nativeKycArgs,
    p_id: awaitingNativeId,
    p_action: 'claim',
  };
  assert.equal(
    (await rpc('sacco_kyc_native', pendingNativeArgs, manager)).status,
    200,
  );
  retentionCurrent = await retentionView();
  assert.equal(retentionCurrent.native_pending, true);
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        {
          ...retentionBase,
          p_action: 'propose',
          p_id: v7(),
          p_reason: 'Unresolved native attempt',
          p_hash: retentionCurrent.view_hash,
        },
        teller,
      )
    ).status,
    409,
  );
  assert.equal(retentionCurrent.can_propose, false);
  assert.equal(
    (
      await rpc(
        'sacco_kyc_native',
        { ...pendingNativeArgs, p_action: 'finish', p_native_id: '1001' },
        manager,
      )
    ).status,
    200,
  );
  const policyStale = await freshDisposal();
  assert.equal(
    (
      await rpc(
        'sacco_kyc_policy',
        { ...policyArgs, p_id: v7(), p_days: 0 },
        admin,
      )
    ).status,
    200,
  );
  const decide = (
    proposal: { args: { p_id: string }; hash: string },
    approved = true,
  ) => ({
    ...retentionBase,
    p_action: 'decide',
    p_id: proposal.args.p_id,
    p_hash: proposal.hash,
    p_user: '90002',
    p_approved: approved,
    p_reason: 'Independent synthetic retention and backup review',
  });
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(policyStale), manager)).status,
    409,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(policyStale, false), manager))
      .status,
    200,
  );
  const evidenceStale = await freshDisposal();
  assert.equal(
    (await rpc('sacco_kyc', { ...uploadKyc, p_id: v7() }, member)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(evidenceStale), manager)).status,
    409,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(evidenceStale, false), manager))
      .status,
    200,
  );
  const disposal = await freshDisposal();
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        { ...decide(disposal), p_user: '88' },
        teller,
      )
    ).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(disposal), member)).status,
    403,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(disposal), manager, false)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        { ...decide(disposal), p_evidence: 'b'.repeat(64) },
        manager,
      )
    ).status,
    409,
  );
  const afterProposalHold = { ...holdArgs, p_id: v7() };
  assert.equal(
    (await rpc('sacco_kyc_retention', afterProposalHold, teller)).status,
    200,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(disposal), manager)).status,
    409,
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc_retention',
        {
          ...afterProposalHold,
          p_action: 'release_hold',
          p_user: '90002',
          p_reason: 'Independent release',
        },
        manager,
      )
    ).status,
    200,
  );
  const beforeRemoval = await retentionView(),
    financialBefore = (
      await db.query('select count(*)::text n from public.journal')
    ).rows[0].n;
  const removal = await rpc('sacco_kyc_retention', decide(disposal), manager);
  assert.equal(removal.status, 200, JSON.stringify(removal.body));
  assert.equal(
    (removal.body as { documents_removed: number }).documents_removed,
    beforeRemoval.bundle.documents.length,
  );
  assert.equal(
    (removal.body as { profiles_removed: number }).profiles_removed,
    beforeRemoval.bundle.profiles.length,
  );
  assert.deepEqual(
    (await rpc('sacco_kyc_retention', decide(disposal), manager)).body,
    removal.body,
  );
  assert.equal(
    (await rpc('sacco_kyc_retention', decide(disposal, false), manager)).status,
    409,
  );
  const afterRemoval = await retentionView();
  assert.equal(afterRemoval.bundle.documents.length, 0);
  assert.equal(afterRemoval.bundle.profiles.length, 0);
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...kycBase, p_action: 'file', p_id: documentId },
        member,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      (
        await rpc(
          'sacco_kyc',
          { ...kycBase, p_action: 'file', p_id: documentId },
          member,
        )
      ).body as { removed: boolean }
    ).removed,
    true,
  );
  assert.equal(
    (await db.query('select count(*)::text n from public.journal')).rows[0].n,
    financialBefore,
  );
  for (const table of [
    'sacco_kyc_retention_policy',
    'sacco_kyc_hold',
    'sacco_kyc_hold_release',
    'sacco_kyc_disposal',
    'sacco_kyc_disposal_decision',
  ]) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'SELECT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () => db.query(`delete from private.${table}`),
      (e) => (e as { code: string }).code === '55000',
    );
  }
  // An admitted native write waiting on erasure must recheck payloads after
  // taking the common lock, even if its earlier snapshot saw the documents.
  const raceDocument = v7(),
    raceSubmission = v7();
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        { ...uploadKyc, p_id: raceDocument, p_user: '88' },
        teller,
      )
    ).status,
    200,
  );
  const raceKyc = await rpc(
    'sacco_kyc',
    {
      ...submitKyc,
      p_id: raceSubmission,
      p_documents: [raceDocument],
      p_user: '88',
    },
    teller,
  );
  assert.equal(raceKyc.status, 200);
  const recaptured = await retentionView();
  assert.equal(recaptured.bundle.documents.length, 1);
  assert.equal(recaptured.bundle.profiles.length, 1);
  assert.deepEqual(
    (await rpc('sacco_kyc_retention', decide(disposal), manager)).body,
    removal.body,
    'An old approval returns its receipt after a newer capture',
  );
  assert.deepEqual(
    (await retentionView()).bundle,
    recaptured.bundle,
    'Replaying disposal cannot remove the newer payloads',
  );
  assert.equal(
    (
      await rpc(
        'sacco_kyc',
        {
          ...reviewKyc,
          p_id: raceSubmission,
          p_review_hash: (raceKyc.body as { review_hash: string }).review_hash,
          p_user: '90002',
        },
        manager,
      )
    ).status,
    200,
  );
  const waiter = new pg.Client({
    connectionString: process.env['TEST_DB_URL'],
  });
  await waiter.connect();
  try {
    const pid = (await waiter.query('select pg_backend_pid() pid')).rows[0].pid;
    await db.query('begin');
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,115))', [
      org,
    ]);
    let finished = false;
    const admission = waiter
      .query(
        "insert into private.sacco_kyc_native_attempt(submission_id,dispatch_id,actor_id,engine_user,row_data,row_hash) select $1,$2,actor_id,engine_user,'{}'::jsonb,$3 from private.sacco_kyc_review where submission_id=$1",
        [raceSubmission, v7(), 'c'.repeat(64)],
      )
      .then(
        () => {
          finished = true;
          return null;
        },
        (e) => {
          finished = true;
          return e as { code: string };
        },
      );
    let waiting = false;
    for (let i = 0; i < 100; i++) {
      waiting = (
        await db.query(
          'select exists(select 1 from pg_locks where pid=$1 and not granted) waiting',
          [pid],
        )
      ).rows[0].waiting;
      if (waiting || finished) break;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert(waiting, 'Native admission must wait for the erasure lock');
    await db.query(
      'delete from private.sacco_kyc_profile_content where submission_id=$1',
      [raceSubmission],
    );
    await db.query(
      'delete from private.sacco_kyc_document_content where document_id=$1',
      [raceDocument],
    );
    await db.query('commit');
    assert.equal((await admission)?.code, '23505');
    assert.equal(
      (
        await db.query(
          'select count(*)::text n from private.sacco_kyc_native_attempt where submission_id=$1',
          [raceSubmission],
        )
      ).rows[0].n,
      '0',
    );
  } finally {
    await db.query('rollback');
    await waiter.end();
  }
  assert(!JSON.stringify(own).includes('credential'));
  assert.deepEqual((await rpc('sacco_member_context', {}, foreign)).body, []);
  assert.equal(
    (await rpc('sacco_member_context', { p_org: org }, foreign)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_member_access',
        {
          p_org: org,
          p_user: '90002',
          p_id: binding.p_id,
          p_action: 'revoke',
          p_reason: 'Synthetic access revocation',
        },
        manager,
      )
    ).status,
    200,
  );
  assert.deepEqual((await rpc('sacco_member_context', {}, member)).body, []);
  assert.equal(
    (await rpc('sacco_member_context', { p_org: org }, member)).status,
    403,
  );
  assert.equal(
    (
      await rpc(
        'sacco_member_access',
        { ...memberFinish, p_action: 'cleanup_finish', p_native_user: '99002' },
        manager,
      )
    ).status,
    409,
  );
  for (const table of [
    'sacco_member_proposal',
    'sacco_member_decision',
    'sacco_member_grant',
    'sacco_member_revocation',
  ]) {
    assert.equal(
      (
        await db.query('select has_table_privilege($1,$2,$3) p', [
          'authenticated',
          `private.${table}`,
          'SELECT',
        ])
      ).rows[0].p,
      false,
    );
    await assert.rejects(
      () => db.query(`delete from private.${table}`),
      (e) => (e as { code: string }).code === '55000',
    );
  }
  assert.equal(
    (
      await db.query(
        'select count(*)::text count from public.journal where organisation_id=$1',
        [org],
      )
    ).rows[0].count,
    '0',
  );
  // Only the disposable owner may install a cutoff in this fixture. All
  // posting attempts below go through the same RPCs used by the gateway.
  const cutoffArgs = { ...args, p_user: '88' };
  const calendar = (
    await db.query(
      `select to_char((clock_timestamp() at time zone time_zone)::date-1,'YYYY-MM-DD') prior,
              to_char((clock_timestamp() at time zone time_zone)::date,'YYYY-MM-DD') current
       from public.organisation where id=$1`,
      [org],
    )
  ).rows[0] as { prior: string; current: string };
  const pendingMaker = async (day: string, nativeId: string) => {
    const ref = v7();
    const attempt = {
      ...cutoffArgs,
      p_request: ref,
      p_scope: {
        office: '1',
        staff: '17',
        record: '42',
        dates: { transactionDate: day },
      },
    };
    const prepared = await rpc('sacco_prepare_scoped', attempt, teller);
    assert.equal(prepared.status, 200, JSON.stringify(prepared.body));
    const finished = await rpc(
      'sacco_finish',
      {
        p_org: org,
        p_request: ref,
        p_status: 'succeeded',
        p_result: { command_id: nativeId, status: 'awaiting_checker' },
      },
      teller,
    );
    assert.equal(finished.status, 200);
    return attempt;
  };
  const preceding = await pendingMaker(calendar.prior, '998191');
  await pendingMaker(calendar.current, '998192');
  await db.query(
    'insert into private.sacco_posting_cutoff(organisation_id,through_day,evidence_hash) values($1,$2,$3)',
    [org, calendar.prior, 'a'.repeat(64)],
  );
  assert.equal(
    (
      await db.query(
        "select has_table_privilege('authenticated','private.sacco_posting_cutoff','INSERT') insert_allowed",
      )
    ).rows[0].insert_allowed,
    false,
  );
  await assert.rejects(
    db.query(
      'update private.sacco_posting_cutoff set evidence_hash=evidence_hash where organisation_id=$1',
      [org],
    ),
    { code: '55000' },
  );
  const postToClosedDate = { ...preceding, p_request: v7() };
  const blockedBackdate = await rpc(
    'sacco_prepare_scoped',
    postToClosedDate,
    teller,
  );
  assert.equal(blockedBackdate.status, 409);
  assert.equal((blockedBackdate.body as { code: string }).code, 'PT409');
  assert.equal(
    (
      await db.query(
        'select count(*)::text n from private.fineract_command where request_id=$1',
        [postToClosedDate.p_request],
      )
    ).rows[0].n,
    '0',
    'A blocked posting must roll back the command reservation',
  );
  assert.equal(
    (await rpc('sacco_prepare_scoped', preceding, teller)).status,
    200,
    'Replaying an already saved receipt never dispatches again',
  );
  assert.equal(
    (await rpc('sacco_prepare', { ...cutoffArgs, p_request: v7() }, teller))
      .status,
    409,
    'Old unscoped claims must not bypass a cutoff',
  );
  const approval = {
    ...cutoffArgs,
    p_request: v7(),
    p_user: '90002',
    p_operation: 'checker.approve',
    p_scope: { record: '998191', dates: { transactionDate: calendar.current } },
  };
  assert.equal(
    (await rpc('sacco_prepare_scoped', approval, manager)).status,
    409,
    'An approval must use the original maker date even if a later date is supplied',
  );
  assert.equal(
    (
      await rpc(
        'sacco_prepare_scoped',
        {
          ...approval,
          p_request: v7(),
          p_scope: { record: '998192', dates: {} },
        },
        manager,
      )
    ).status,
    200,
    'The posting cutoff must allow a proven later approval',
  );
  for (const [operation, field] of [
    ['member.create', 'submittedOnDate'],
    ['savings.apply', 'submittedOnDate'],
    ['savings.approve', 'approvedOnDate'],
    ['loan.apply', 'submittedOnDate'],
    ['loan.approve', 'approvedOnDate'],
    ['loan.writeoff', 'transactionDate'],
  ]) {
    const dated = {
      ...approval,
      p_operation: operation,
      p_scope: { record: '42', dates: { [field]: calendar.current } },
    };
    assert.equal(
      (
        await rpc(
          'sacco_prepare_scoped',
          { ...dated, p_request: v7() },
          manager,
        )
      ).status,
      200,
      operation,
    );
    assert.equal(
      (
        await rpc(
          'sacco_prepare_scoped',
          {
            ...dated,
            p_request: v7(),
            p_scope: { ...dated.p_scope, dates: {} },
          },
          manager,
        )
      ).status,
      409,
      operation,
    );
  }

  assert.equal(
    (
      await rpc(
        'sacco_prepare_scoped',
        {
          ...approval,
          p_request: v7(),
          p_operation: 'checker.reject',
          p_scope: { record: '998191', dates: {} },
        },
        manager,
      )
    ).status,
    200,
    'Staff can reject a pending command without posting it',
  );
  assert.equal(
    (
      await rpc(
        'sacco_prepare_scoped',
        {
          ...cutoffArgs,
          p_request: v7(),
          p_operation: 'savings.undo',
          p_scope: { record: '42', sub_record: '4', dates: {} },
        },
        teller,
      )
    ).status,
    409,
    'An unverified reversal date must remain blocked',
  );
});
test('lender collections and borrower admission require managed lender membership', async () => {
  if (!cookies.has(admin)) await login(admin);
  if (!cookies.has(manager)) await login(manager);
  if (!cookies.has(foreign)) await login(foreign);
  const body = command({
    action: 'create_lender',
    name: 'Disposable lender collections',
    country: 'UG',
    currency: 'UGX',
    zone: 'Africa/Kampala',
    instance: 'local_sacco',
    tenant: 'collections_lender_probe',
  });
  const { id: org } = await ok(admin, '/api/admin/saccos', body);
  assert.equal((await ok(admin, '/api/admin/saccos', body)).id, org);
  assert.equal(
    (await call(foreign, 'GET', `/api/lenders/${org}/collections`)).statusCode,
    403,
  );
  assert.equal(
    (await call(admin, 'GET', `/api/lenders/${org}/collections`)).statusCode,
    403,
  );

  const person = (await call(manager, 'GET', '/api/session')).json().user
    .person_id;
  const job = {
    request_id: v7(),
    reason: 'Verify lender collections access',
    person,
    office: '11',
    staff: '21',
    roles: ['loan_officer'],
  };
  async function link(assignment: typeof job, nativeUser: string) {
    await ok(admin, `/api/admin/saccos/${org}/staff-sync`, assignment);
    const lease = v7();
    const claim = await rpc(
      'sacco_staff_sync',
      {
        p_action: 'claim',
        p_id: assignment.request_id,
        p_lease: lease,
        p_credential: 'X'.repeat(64),
      },
      admin,
    );
    assert.equal(claim.status, 200);
    const metadata = claim.body as { version: string };
    const credentials = {
      username: `yp_${assignment.request_id.replaceAll('-', '')}`,
      password: 'synthetic-native-lender-only',
    };
    assert.equal(
      (
        await rpc(
          'sacco_staff_sync',
          {
            p_action: 'finish',
            p_id: assignment.request_id,
            p_lease: lease,
            p_user: nativeUser,
            p_username: credentials.username,
            p_link: sealFineract(
              credentials,
              config.cookieKey,
              assignment.person,
              org,
              metadata.version,
              nativeUser,
            ),
          },
          admin,
        )
      ).status,
      200,
    );
  }
  await link(job, '71');
  const lending = await call(manager, 'GET', '/api/lenders');
  assert.deepEqual(lending.json(), [
    { id: org, name: body.name, currency: 'UGX' },
  ]);
  assert.equal(lending.headers['cache-control'], 'no-store');
  assert.deepEqual((await call(foreign, 'GET', '/api/lenders')).json(), []);
  assert.equal(
    (await call(manager, 'GET', `/api/saccos/${org}/catalog`)).statusCode,
    403,
  );
  const context = await rpc('lender_context', { p_org: org }, manager);
  assert.equal(context.status, 200);
  const binding = context.body as {
    tenant_id: string;
    version: string;
    fineract_user_id: string;
    auth_subject: string;
    auth_session: string;
    assignment: { person_id: string };
  };
  assert.equal(binding.tenant_id, body.tenant);
  assert.equal(Object.hasOwn(binding, 'credential'), false);
  const credentialRequest = {
    p_org: org,
    p_person: binding.assignment.person_id,
    p_subject: binding.auth_subject,
    p_session: binding.auth_session,
    p_version: binding.version,
    p_user: binding.fineract_user_id,
  };
  assert.ok(
    [401, 403, 404].includes(
      (await rpc('lender_staff_credential', credentialRequest, manager)).status,
    ),
    'An authenticated lender session cannot retrieve a credential, even with the gateway header',
  );
  const backend = new Backend(config);
  assert.equal(
    typeof (await backend.lenderStaffCredential(credentialRequest)),
    'string',
  );
  await assert.rejects(
    backend.lenderStaffCredential({ ...credentialRequest, p_version: v7() }),
    { status: 403 },
  );
  assert.equal(
    (await rpc('lender_context', { p_org: org }, manager, false)).status,
    403,
  );
  assert.equal(
    (await rpc('lender_context', { p_org: org }, foreign)).status,
    403,
  );
  const enrollment = v7();
  const hash = 'a'.repeat(64);
  const workflow = (
    action: string,
    native: string | null = null,
    bodyHash = hash,
    actor = manager,
    gateway = true,
  ) =>
    rpc(
      'lender_borrower_workflow',
      {
        p_org: org,
        p_action: action,
        p_request: enrollment,
        p_hash: bodyHash,
        p_native: native,
      },
      actor,
      gateway,
    );
  assert.equal(
    (await workflow('submit', null, hash, manager, false)).status,
    403,
  );
  assert.equal((await workflow('submit', null, hash, foreign)).status, 403);
  const parallel = await Promise.all([workflow('submit'), workflow('submit')]);
  assert.deepEqual(
    parallel.map((x) => (x.body as { status: string }).status).sort(),
    ['claimed', 'submitting'],
  );
  assert.equal((await workflow('submit', null, 'b'.repeat(64))).status, 409);
  const pendingBorrower = await workflow('submitted', '417');
  assert.equal(pendingBorrower.status, 200);
  assert.deepEqual(pendingBorrower.body, {
    id: enrollment,
    status: 'pending',
    borrower_id: null,
  });
  assert.deepEqual((await workflow('submit')).body, pendingBorrower.body);
  const visible = await workflow('list');
  assert.equal(visible.status, 200);
  assert.equal(
    (visible.body as { request_id: string; can_review: boolean }[])[0]
      ?.request_id,
    enrollment,
  );
  assert.equal(
    (visible.body as { can_review: boolean }[])[0]?.can_review,
    false,
  );
  assert.equal((await workflow('approve')).status, 403);
  assert.equal(
    (await call(foreign, 'GET', `/api/lenders/${org}/borrowers`)).statusCode,
    403,
  );
  const reviewer = (await call(teller, 'GET', '/api/session')).json().user
    .person_id;
  await link(
    {
      ...job,
      request_id: v7(),
      person: reviewer,
      staff: '22',
      roles: ['manager'],
    },
    '72',
  );
  const reviewItems = await workflow('list', null, hash, teller);
  assert.equal(reviewItems.status, 200);
  assert.equal(
    (reviewItems.body as { can_review: boolean }[])[0]?.can_review,
    true,
  );
  assert.equal(
    (await workflow('approve', null, 'b'.repeat(64), teller)).status,
    409,
  );
  assert.deepEqual((await workflow('approve', null, hash, teller)).body, {
    status: 'claimed',
  });
  assert.deepEqual((await workflow('reject', null, hash, teller)).body, {
    id: enrollment,
    status: 'reviewing',
    borrower_id: null,
  });
  assert.deepEqual((await workflow('approved', '418', hash, teller)).body, {
    id: enrollment,
    status: 'approved',
    borrower_id: '418',
  });
  const profileReference = (actor: string, id = enrollment, gateway = true) =>
    rpc(
      'lender_borrower_profile_reference',
      { p_org: org, p_enrollment: id },
      actor,
      gateway,
    );
  assert.equal((await profileReference(manager)).status, 403);
  const activation = v7();
  const activate = (
    action: string,
    actor: string,
    id = activation,
    native: string | null = null,
  ) =>
    rpc(
      'lender_borrower_workflow',
      {
        p_org: org,
        p_action: action,
        p_request: id,
        p_hash: hash,
        p_native: native,
      },
      actor,
    );
  assert.equal(
    (await activate('activation_target', manager, enrollment)).status,
    403,
  );
  assert.deepEqual(
    (await activate('activation_target', teller, enrollment)).body,
    { borrower_id: '418' },
  );
  assert.deepEqual(
    (await activate('submit_activation', teller, activation, enrollment)).body,
    { status: 'claimed' },
  );
  assert.equal(
    (await activate('submit_activation', teller, v7(), enrollment)).status,
    409,
  );
  const observed = await activate('submitted', teller, activation, '419');
  assert.deepEqual(observed.body, {
    id: activation,
    status: 'pending',
    borrower_id: '418',
  });
  assert.deepEqual(
    (await activate('activation_existing', teller, activation, enrollment))
      .body,
    observed.body,
  );
  assert.equal((await activate('approve', teller)).status, 403);
  assert.equal((await activate('approve', foreign)).status, 403);
  const otherReviewer = (await call(foreign, 'GET', '/api/session')).json().user
    .person_id;
  await link(
    {
      ...job,
      request_id: v7(),
      person: otherReviewer,
      staff: '23',
      roles: ['manager'],
    },
    '73',
  );
  assert.deepEqual((await activate('approve', foreign)).body, {
    status: 'claimed',
  });
  assert.equal(
    (await activate('approved', foreign, activation, '999')).status,
    403,
  );
  const activated = await activate('approved', foreign, activation, '418');
  assert.deepEqual(activated.body, {
    id: activation,
    status: 'approved',
    borrower_id: '418',
  });
  assert.deepEqual(
    (await activate('activation_existing', teller, activation, enrollment))
      .body,
    activated.body,
  );
  assert.equal(
    (await activate('submit_activation', teller, v7(), enrollment)).status,
    409,
  );
  const borrowerProfile = await profileReference(manager);
  assert.equal(borrowerProfile.status, 200);
  assert.equal(borrowerProfile.body, '418');
  assert.equal((await profileReference(teller)).body, '418');
  assert.equal((await profileReference(manager, activation)).status, 403);
  assert.equal(
    (await profileReference(manager, enrollment, false)).status,
    403,
  );
  const application = v7();
  const loanHash = 'c'.repeat(64);
  const intent = 'd'.repeat(64);
  const loanCommand = (
    action: string,
    actor: string,
    id = application,
    linkId = activation,
    kind = 'apply',
    native: string | null = null,
    fingerprint = loanHash,
    gateway = true,
  ) =>
    rpc(
      'lender_loan_workflow',
      {
        p_org: org,
        p_action: action,
        p_id: id,
        p_link: linkId,
        p_kind: kind,
        p_hash: fingerprint,
        p_native: native,
      },
      actor,
      gateway,
    );
  assert.equal(
    (
      await loanCommand(
        'claim',
        manager,
        application,
        activation,
        'apply',
        intent,
        loanHash,
        false,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await loanCommand(
        'claim',
        manager,
        application,
        enrollment,
        'apply',
        intent,
      )
    ).status,
    403,
  );
  const attempts = await Promise.all([
    loanCommand('claim', manager, application, activation, 'apply', intent),
    loanCommand('claim', manager, application, activation, 'apply', intent),
  ]);
  assert.deepEqual(
    attempts.map((x) => (x.body as { status: string }).status).sort(),
    ['claimed', 'sending'],
  );
  assert.equal(
    (
      await loanCommand(
        'submitted',
        manager,
        application,
        activation,
        'apply',
        '451',
      )
    ).status,
    200,
  );
  assert.equal((await loanCommand('approve', manager)).status, 403);
  assert.deepEqual((await loanCommand('approve', teller)).body, {
    status: 'claimed',
  });
  assert.equal(
    (
      await loanCommand(
        'posted',
        teller,
        application,
        activation,
        'apply',
        '452',
      )
    ).status,
    200,
  );
  assert.equal(
    (await loanCommand('claim', teller, v7(), application, 'repay', intent))
      .status,
    409,
  );
  const approval = v7();
  assert.deepEqual(
    (
      await loanCommand(
        'claim',
        teller,
        approval,
        application,
        'approve',
        intent,
      )
    ).body,
    { status: 'claimed' },
  );
  assert.equal(
    (await loanCommand('claim', foreign, v7(), application, 'approve', intent))
      .status,
    409,
  );
  assert.equal(
    (await loanCommand('uncertain', teller, approval, application, 'approve'))
      .status,
    200,
  );
  assert.equal(
    (await loanCommand('claim', foreign, v7(), application, 'approve', intent))
      .status,
    409,
  );
  await ok(admin, `/api/admin/saccos/${org}/staff-sync`, {
    ...job,
    request_id: v7(),
    reason: 'Revoke lender collections access',
    roles: [],
  });
  assert.deepEqual((await call(manager, 'GET', '/api/lenders')).json(), []);
  assert.equal(
    (await call(manager, 'GET', `/api/lenders/${org}/collections`)).statusCode,
    403,
  );
});

test.after(async () => {
  await app.close();
  await db.end();
});
