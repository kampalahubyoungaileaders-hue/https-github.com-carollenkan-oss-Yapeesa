import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { ApiError, object } from './backend.js';
import { kycDate } from './kyc-evidence.js';
import type { MemberSession } from './member-access.js';
export interface KycRetentionActor {
  user: MemberSession;
  nativeUser: string | null;
  evidence: string;
  nativeProfile: Record<string, unknown> | null;
}
interface RetentionDeps {
  authorise: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<MemberSession>;
  rpc: (name: string, args: unknown, user: MemberSession) => Promise<unknown>;
}
const uuid = { type: 'string', format: 'uuid' },
  hash = { type: 'string', pattern: '^[a-f0-9]{64}$' },
  note = { type: 'string', minLength: 1, maxLength: 500 },
  ref = { type: 'string', pattern: '^[1-9][0-9]{0,18}$' };
const obj = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: 'object', properties, required, additionalProperties: false });
const output = { type: 'object', additionalProperties: true },
  errors = Object.fromEntries(
    [400, 401, 403, 409, 410, 422, 429, 502, 503].map((n) => [
      n,
      obj({ error: { type: 'string' } }),
    ]),
  );
export function nativeKycClosure(
  raw: Record<string, unknown> | null,
  required = false,
): string | null {
  const status = raw?.['status'];
  let date: string | null = null;
  if (
    status &&
    typeof status === 'object' &&
    !Array.isArray(status) &&
    object(status)['id'] === '600'
  ) {
    const timeline = raw?.['timeline'];
    const value =
      timeline && typeof timeline === 'object' && !Array.isArray(timeline)
        ? object(timeline)['closedOnDate']
        : null;
    if (
      Array.isArray(value) &&
      value.length === 3 &&
      value.every((v) => typeof v === 'string' && /^\d+$/.test(v))
    ) {
      try {
        date = kycDate(
          `${value[0]}-${String(value[1]).padStart(2, '0')}-${String(value[2]).padStart(2, '0')}`,
        );
      } catch {
        /* Incomplete native closure evidence. */
      }
    }
  }
  if (required && !date) throw new ApiError(409, 'KYC_CLIENT_CLOSURE_REQUIRED');
  return date;
}
export function registerKycRetentionPolicy(
  app: FastifyInstance,
  deps: RetentionDeps,
) {
  const path = '/api/admin/saccos/:id/kyc-retention-policy';
  async function admin(request: FastifyRequest, reply: FastifyReply) {
    const user = await deps.authorise(request, reply);
    if (!user.context.can_administer)
      throw new ApiError(403, 'PERMISSION_DENIED');
    return user;
  }
  app.get<{ Params: { id: string } }>(
    path,
    {
      schema: {
        params: obj({ id: uuid }),
        response: {
          200: { type: ['object', 'null'], additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) =>
      deps.rpc(
        'sacco_kyc_policy',
        { p_org: request.params.id },
        await admin(request, reply),
      ),
  );
  app.post<{
    Params: { id: string };
    Body: {
      request_id: string;
      minimum_days: number;
      policy_reference: string;
      reason: string;
      policy_attested: true;
    };
  }>(
    path,
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          request_id: uuid,
          minimum_days: { type: 'integer', minimum: 0, maximum: 36500 },
          policy_reference: note,
          reason: note,
          policy_attested: { type: 'boolean', const: true },
        }),
        response: { 200: output, ...errors },
      },
    },
    async (request, reply) => {
      const user = await admin(request, reply),
        b = request.body;
      return deps.rpc(
        'sacco_kyc_policy',
        {
          p_org: request.params.id,
          p_id: b.request_id,
          p_days: b.minimum_days,
          p_reference: b.policy_reference,
          p_reason: b.reason,
        },
        user,
      );
    },
  );
}
export type RetentionCommand =
  | { action: 'hold' | 'release_hold'; request_id: string; reason: string }
  | {
      action: 'propose';
      request_id: string;
      reason: string;
      view_hash: string;
      confirmed: true;
    }
  | {
      action: 'decide';
      request_id: string;
      reason: string;
      review_hash: string;
      approved: boolean;
      confirmed?: boolean;
    };
export function registerKycRetentionStaff(
  app: FastifyInstance,
  deps: RetentionDeps & {
    actor: (
      request: FastifyRequest,
      reply: FastifyReply,
      params: { id: string; client: string },
    ) => Promise<KycRetentionActor>;
  },
) {
  const path = '/api/saccos/:id/kyc/:client/retention',
    params = obj({ id: uuid, client: ref });
  async function staff(
    request: FastifyRequest,
    reply: FastifyReply,
    p: { id: string; client: string },
  ) {
    const c = await deps.actor(request, reply, p);
    if (!c.nativeUser) throw new ApiError(403, 'PERMISSION_DENIED');
    const rpc = (args: Record<string, unknown>) =>
      deps.rpc(
        'sacco_kyc_retention',
        {
          p_org: p.id,
          p_client: p.client,
          p_user: c.nativeUser,
          p_evidence: c.evidence,
          ...args,
        },
        c.user,
      );
    return { ...c, rpc };
  }
  app.get<{ Params: { id: string; client: string } }>(
    path,
    { schema: { params, response: { 200: output, ...errors } } },
    async (request, reply) => {
      const c = await staff(request, reply, request.params);
      return c.rpc({
        p_action: 'list',
        p_closed: nativeKycClosure(c.nativeProfile),
      });
    },
  );
  app.get<{ Params: { id: string; client: string; proposal: string } }>(
    path + '/:proposal',
    {
      schema: {
        params: obj({ id: uuid, client: ref, proposal: uuid }),
        response: { 200: output, ...errors },
      },
    },
    async (request, reply) => {
      const c = await staff(request, reply, request.params);
      return c.rpc({
        p_action: 'get',
        p_id: request.params.proposal,
        p_closed: nativeKycClosure(c.nativeProfile),
      });
    },
  );
  app.post<{ Params: { id: string; client: string }; Body: RetentionCommand }>(
    path,
    {
      schema: {
        params,
        body: {
          oneOf: [
            obj({
              action: { type: 'string', enum: ['hold', 'release_hold'] },
              request_id: uuid,
              reason: note,
            }),
            obj({
              action: { type: 'string', const: 'propose' },
              request_id: uuid,
              reason: note,
              view_hash: hash,
              confirmed: { type: 'boolean', const: true },
            }),
            obj(
              {
                action: { type: 'string', const: 'decide' },
                request_id: uuid,
                reason: note,
                review_hash: hash,
                approved: { type: 'boolean' },
                confirmed: { type: 'boolean' },
              },
              ['action', 'request_id', 'reason', 'review_hash', 'approved'],
            ),
          ],
        },
        response: { 200: output, ...errors },
      },
    },
    async (request, reply) => {
      const c = await staff(request, reply, request.params),
        b = request.body;
      let closed: string | null = null;
      if (b.action === 'propose')
        closed = nativeKycClosure(c.nativeProfile, true);
      if (b.action === 'decide' && b.approved) {
        if (b.confirmed !== true)
          throw new ApiError(400, 'KYC_DISPOSAL_CONFIRMATION_REQUIRED');
        const existing = object(
          await c.rpc({ p_action: 'get', p_id: b.request_id }),
        );
        if (existing['decided'] !== true)
          closed = nativeKycClosure(c.nativeProfile, true);
      }
      return c.rpc({
        p_action: b.action,
        p_id: b.request_id,
        p_reason: b.reason,
        p_closed: closed,
        ...(b.action === 'propose' ? { p_hash: b.view_hash } : {}),
        ...(b.action === 'decide'
          ? { p_hash: b.review_hash, p_approved: b.approved }
          : {}),
      });
    },
  );
}
