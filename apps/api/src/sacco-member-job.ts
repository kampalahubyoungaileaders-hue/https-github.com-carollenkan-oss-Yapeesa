import { staffStepKey } from './sacco-staff-sync.js';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { ApiError, Backend, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import { Fineract } from './fineract.js';
import {
  generatedNativePassword,
  sealStaffSecret,
  openStaffSecret,
} from './sacco-staff-job.js';
import { sealFineract } from './sacco-credentials.js';
import {
  provisionMember,
  memberAuthentication,
  type MemberPlan,
} from './sacco-member.js';
export async function runMemberJob(
  backend: Backend,
  token: string,
  org: string,
  managerUser: string,
  id: string,
  config: ApiConfig,
) {
  const lease = randomUUID(),
    key = createHmac('sha256', config.cookieKey)
      .update('yapesa-member-job-v1')
      .digest();
  const rpc = (args: Record<string, unknown>) =>
    backend.rpc(
      'sacco_member_access',
      { p_org: org, p_user: managerUser, p_id: id, ...args },
      token,
      true,
    );
  const row = object(
    await rpc({
      p_action: 'claim',
      p_lease: lease,
      p_credential: sealStaffSecret(
        {
          username: `ym_${id.replaceAll('-', '')}`,
          password: generatedNativePassword(),
        },
        key,
        id,
      ),
    }),
  );
  if (row['status'] === 'active') return { id, status: 'active' };
  try {
    const instance = textField(row, 'instance'),
      tenant = textField(row, 'tenant'),
      endpoint = config.fineractInstances?.[instance],
      operator = config.fineractProvisioners?.[instance]?.[tenant];
    if (
      !endpoint ||
      !operator ||
      (!endpoint.localTest && !config.fineractGatewayOnly)
    )
      throw new ApiError(503, 'SACCO_MEMBER_OPERATOR_NOT_CONFIGURED');
    if (
      createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
      row['endpoint_hash']
    )
      throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
    const plan: MemberPlan = {
      id,
      person: textField(row, 'person'),
      organisation: org,
      version: textField(row, 'version'),
      client: textField(row, 'client'),
      office: textField(row, 'office'),
      evidence: textField(row, 'evidence_hash'),
    };
    const credentials = openStaffSecret(textField(row, 'credential'), key, id);
    const result = await provisionMember(
      new Fineract(endpoint, tenant, operator),
      plan,
      credentials,
      (actor) =>
        new Fineract(endpoint, tenant, actor).request(
          'POST',
          'self/authentication',
          actor,
        ),
    );
    await rpc({
      p_action: 'finish',
      p_lease: lease,
      p_evidence: plan.evidence,
      p_native_user: result.user,
      p_username: result.username,
      p_link: sealFineract(
        credentials,
        config.cookieKey,
        plan.person,
        org,
        plan.version,
        result.user,
      ),
    });
    return { id, status: 'active' };
  } catch (error) {
    try {
      await rpc({ p_action: 'release', p_lease: lease });
    } catch {
      /* Preserve lease on persistence failure. */
    }
    throw error;
  }
}
export async function revokeMemberNative(
  backend: Backend,
  token: string,
  org: string,
  managerUser: string,
  id: string,
  config: ApiConfig,
) {
  const rpc = (args: Record<string, unknown>) =>
    backend.rpc(
      'sacco_member_access',
      { p_org: org, p_user: managerUser, p_id: id, ...args },
      token,
      true,
    );
  const row = object(await rpc({ p_action: 'cleanup_context' })),
    instance = textField(row, 'instance'),
    tenant = textField(row, 'tenant'),
    endpoint = config.fineractInstances?.[instance],
    operator = config.fineractProvisioners?.[instance]?.[tenant];
  if (
    !endpoint ||
    !operator ||
    (!endpoint.localTest && !config.fineractGatewayOnly) ||
    createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
      row['endpoint_hash']
  )
    throw new ApiError(503, 'SACCO_MEMBER_OPERATOR_NOT_CONFIGURED');
  const native = new Fineract(endpoint, tenant, operator),
    username = `ym_${id.replaceAll('-', '')}`;
  const listed = await native.request('GET', 'users');
  if (!Array.isArray(listed))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const existing = listed
    .map(object)
    .filter((u) =>
      typeof row['native_user'] === 'string'
        ? u['id'] === row['native_user']
        : u['username'] === username,
    );
  if (existing.length > 1)
    throw new ApiError(409, 'SACCO_MEMBER_IDENTITY_CHANGED');
  let user = typeof row['native_user'] === 'string' ? row['native_user'] : null;
  if (existing.length) {
    user = textField(existing[0]!, 'id');
    if (!/^[1-9]\d{0,18}$/.test(user))
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    if (!row['native_user']) {
      const key = createHmac('sha256', config.cookieKey)
          .update('yapesa-member-job-v1')
          .digest(),
        credentials = openStaffSecret(textField(row, 'job_secret'), key, id);
      memberAuthentication(
        await new Fineract(endpoint, tenant, credentials).request(
          'POST',
          'self/authentication',
          credentials,
        ),
        credentials,
        textField(row, 'client'),
        user,
      );
    }
    await native.request(
      'DELETE',
      `users/${user}`,
      undefined,
      staffStepKey(id, 'member-revoke'),
    );
    const after = await native.request('GET', 'users');
    if (!Array.isArray(after) || after.some((u) => object(u)['id'] === user))
      throw new ApiError(409, 'SACCO_MEMBER_REVOCATION_UNCONFIRMED');
  }
  if (!existing.length && !row['native_user'] && row['job_secret'])
    throw new ApiError(409, 'SACCO_MEMBER_PROVISIONING_UNRESOLVED');
  await rpc({
    p_action: 'cleanup_finish',
    p_username: username,
    p_native_user: user,
  });
  return { id, status: 'revoked', native_cleanup: true };
}
