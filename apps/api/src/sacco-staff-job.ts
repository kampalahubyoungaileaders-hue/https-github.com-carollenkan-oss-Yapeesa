import { installKycTable } from './kyc-native.js';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { ApiError, Backend, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import { Fineract, type FineractCredentials } from './fineract.js';
import { sealFineract } from './sacco-credentials.js';
import {
  staffRoles,
  synchroniseNativeStaff,
  type StaffSyncPlan,
} from './sacco-staff-sync.js';
const key = (master: Buffer) =>
  createHmac('sha256', master).update('yapesa-staff-job-secret-v1').digest();
export function sealStaffSecret(
  value: FineractCredentials,
  master: Buffer,
  job: string,
) {
  const iv = randomBytes(12),
    c = createCipheriv('aes-256-gcm', key(master), iv);
  c.setAAD(Buffer.from(job));
  const body = Buffer.concat([
    c.update(JSON.stringify(value), 'utf8'),
    c.final(),
  ]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
}
export function openStaffSecret(
  value: string,
  master: Buffer,
  job: string,
): FineractCredentials {
  try {
    if (!/^[A-Za-z0-9_-]{40,4000}$/.test(value)) throw Error();
    const raw = Buffer.from(value, 'base64url'),
      c = createDecipheriv('aes-256-gcm', key(master), raw.subarray(0, 12));
    c.setAAD(Buffer.from(job));
    c.setAuthTag(raw.subarray(12, 28));
    const result = object(
      JSON.parse(
        Buffer.concat([c.update(raw.subarray(28)), c.final()]).toString('utf8'),
      ),
    );
    return {
      username: textField(result, 'username'),
      password: textField(result, 'password'),
    };
  } catch {
    throw new ApiError(409, 'SACCO_STAFF_SECRET_UNAVAILABLE');
  }
}
export function generatedNativePassword() {
  let value: string;
  do {
    value = `Q7!${randomBytes(18).toString('base64url')}a`;
  } while (/(.)\1|\s/.test(value));
  return value;
}
export async function runSaccoStaffJob(
  backend: Backend,
  token: string,
  id: string,
  config: ApiConfig,
) {
  const lease = randomUUID();
  const rpc = (args: unknown) =>
    backend.rpc('sacco_staff_sync', args, token, true);
  const claimed = object(
    await rpc({
      p_action: 'claim',
      p_id: id,
      p_lease: lease,
      p_credential: sealStaffSecret(
        {
          username: `yp_${id.replaceAll('-', '')}`,
          password: generatedNativePassword(),
        },
        config.cookieKey,
        id,
      ),
    }),
  );
  if (claimed['status'] === 'completed') return { id, status: 'completed' };
  try {
    const instance = textField(claimed, 'instance'),
      tenant = textField(claimed, 'tenant'),
      endpoint = config.fineractInstances?.[instance],
      operatorCredentials = config.fineractProvisioners?.[instance]?.[tenant];
    if (
      !endpoint ||
      !operatorCredentials ||
      (!endpoint.localTest && !config.fineractGatewayOnly)
    )
      throw new ApiError(503, 'SACCO_STAFF_OPERATOR_NOT_CONFIGURED');
    if (
      createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
      claimed['endpoint_hash']
    )
      throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
    if (
      !Array.isArray(claimed['roles']) ||
      !claimed['roles'].every((r) => staffRoles.includes(r))
    )
      throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
    const plan: StaffSyncPlan = {
      id,
      person: textField(claimed, 'person'),
      organisation: textField(claimed, 'organisation'),
      version: textField(claimed, 'version'),
      office: textField(claimed, 'office'),
      staff: textField(claimed, 'staff'),
      roles: claimed['roles'],
      old_user:
        typeof claimed['old_user'] === 'string' ? claimed['old_user'] : null,
    };
    const credentials = openStaffSecret(
        textField(claimed, 'credential'),
        config.cookieKey,
        id,
      ),
      operator = new Fineract(endpoint, tenant, operatorCredentials);
    if (plan.roles.length)
      await installKycTable(operator.request.bind(operator));
    const result = await synchroniseNativeStaff(
      operator,
      plan,
      credentials,
      (actor) =>
        new Fineract(endpoint, tenant, actor).request(
          'POST',
          'authentication',
          actor,
        ),
    );
    await rpc({
      p_action: 'finish',
      p_id: id,
      p_lease: lease,
      p_user: result.user,
      p_username: result.username,
      p_link: result.user
        ? sealFineract(
            credentials,
            config.cookieKey,
            plan.person,
            plan.organisation,
            plan.version,
            result.user,
          )
        : null,
    });
    return { id, status: 'completed' };
  } catch (error) {
    // Future attempts re-read native configuration and authenticate the generated
    // identity. No network write is automatically retried by this invocation.
    try {
      await rpc({ p_action: 'release', p_id: id, p_lease: lease });
    } catch {
      /* Keep the lease until expiry if persistence is unavailable. */
    }
    throw error;
  }
}
