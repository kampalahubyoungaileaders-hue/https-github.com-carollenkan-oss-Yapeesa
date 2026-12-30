import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { totp } from './totp.ts';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const requestId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const existingPilot =
  'ya-2f2084f3b4bc40d292295540b27c1086.ecs.eu-central-1.on.aws';

async function run() {
  if (process.env.YAPESA_SYNTHETIC_REHEARSAL !== '1')
    throw new Error('Explicit synthetic rehearsal confirmation required');
  const origin = new URL(process.env.YAPESA_REHEARSAL_ORIGIN ?? '');
  if (
    origin.protocol !== 'https:' ||
    origin.href !== origin.origin + '/' ||
    origin.hostname === existingPilot
  )
    throw new Error('Use a dedicated HTTPS rehearsal origin');
  const config = JSON.parse(await readFile(process.argv[2], 'utf8'));
  if (
    config.origin !== origin.origin ||
    !uuid.test(config.groupId) ||
    !uuid.test(config.otherGroupId) ||
    config.groupId === config.otherGroupId ||
    !uuid.test(config.memberId) ||
    !uuid.test(config.deviceId) ||
    !requestId.test(config.requestId) ||
    typeof config.date !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(config.date) ||
    ![config.recorder, config.reviewer, config.outsider].every(
      (actor) =>
        actor &&
        /^\+[1-9][0-9]{7,14}$/.test(actor.phone) &&
        typeof actor.pin === 'string' &&
        uuid.test(actor.factorId) &&
        typeof actor.totpSecret === 'string',
    ) ||
    new Set([
      config.recorder.phone,
      config.reviewer.phone,
      config.outsider.phone,
    ]).size !== 3
  )
    throw new Error('Invalid rehearsal fixtures');

  function session() {
    let cookie;
    return async (path, expected, payload) => {
      const response = await fetch(new URL(path, origin), {
        method: payload ? 'POST' : 'GET',
        redirect: 'error',
        headers: {
          Origin: origin.origin,
          ...(cookie ? { Cookie: cookie } : {}),
          ...(payload ? { 'Content-Type': 'application/json' } : {}),
        },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      assert(
        expected.includes(response.status),
        `Unexpected status ${response.status} for ${path}`,
      );
      for (const header of response.headers.getSetCookie()) {
        const value = header.split(';', 1)[0];
        if (value.startsWith('yapesa_session=')) cookie = value;
      }
      return response.json();
    };
  }
  async function signIn(actor) {
    const call = session();
    await call('/api/auth/login', [200], {
      phone: actor.phone,
      pin: actor.pin,
    });
    await call('/api/auth/mfa/verify', [200], {
      factor_id: actor.factorId,
      code: totp(actor.totpSecret),
    });
    const { user } = await call('/api/session', [200]);
    assert(
      user?.mfa_verified === true && user.can_administer === false,
      'Expected a verified fixture staff role',
    );
    return call;
  }
  const group = `/api/groups/${config.groupId}`;
  const otherGroup = `/api/groups/${config.otherGroupId}`;
  await session()(group, [401]);
  const recorder = await signIn(config.recorder);
  const reviewer = await signIn(config.reviewer);
  const outsider = await signIn(config.outsider);

  const work = await recorder(group, [200]);
  const review = await reviewer(group, [200]);
  const foreign = await outsider(otherGroup, [200]);
  assert(
    work.group?.id === config.groupId &&
      review.group?.id === config.groupId &&
      foreign.group?.id === config.otherGroupId &&
      typeof work.group.name === 'string' &&
      work.group.name.startsWith('Rehearsal ') &&
      typeof foreign.group.name === 'string' &&
      foreign.group.name.startsWith('Rehearsal ') &&
      work.group.can_record === true &&
      review.group.can_record === false &&
      work.members.some((row) => row.id === config.memberId && row.active) &&
      typeof work.cycle?.share_price === 'string' &&
      /^[1-9][0-9]{0,18}$/.test(work.cycle.share_price),
    'Hosted fixture names, roles, or cycle did not match',
  );
  await outsider(group, [403, 404]);
  await recorder(otherGroup, [403, 404]);

  const purchase = {
    client_id: config.requestId,
    device_id: config.deviceId,
    member_id: config.memberId,
    meeting_date: config.date,
    shares: '1',
    client_amount: work.cycle.share_price,
    client_calc_version: 'groups-shares-v1',
    note: 'Fictional hosted rehearsal',
  };
  await reviewer(`${group}/shares`, [403, 404], purchase);
  const first = await recorder(`${group}/shares`, [200], purchase);
  const retry = await recorder(`${group}/shares`, [200], purchase);
  assert(
    uuid.test(first.transaction_id) &&
      uuid.test(first.journal_id) &&
      first.amount === purchase.client_amount &&
      first.calculation_mismatch === false,
    'Unexpected hosted receipt',
  );
  assert.deepEqual(retry, first, 'The hosted retry changed the receipt');
  const after = await reviewer(group, [200]);
  const entries = after.transactions.filter(
    (item) => item.id === first.transaction_id,
  );
  assert(
    entries.length === 1 &&
      entries[0].amount === first.amount &&
      entries[0].journal_id === first.journal_id,
    'Expected one posted journal in signed-in readback',
  );
  console.log(
    JSON.stringify({
      signedOutDenied: true,
      signedInCrossGroupDenied: true,
      nonRecordingRoleDenied: true,
      transaction: first.transaction_id,
      journal: first.journal_id,
      exactRetry: true,
    }),
  );
}

run().catch((error) => {
  // Never print API response bodies, cookies, credentials, or request payloads.
  console.error(
    error instanceof assert.AssertionError
      ? error.message
      : 'Hosted rehearsal failed before completion',
  );
  process.exitCode = 1;
});
