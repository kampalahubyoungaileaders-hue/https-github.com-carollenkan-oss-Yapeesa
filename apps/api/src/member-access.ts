import { registerKyc } from './kyc.js';
import { memberStatement } from './member-statement.js';
import { renderNativeReport } from './sacco-reports.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { createHash } from 'node:crypto';
import { ApiError, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import { Fineract } from './fineract.js';
import { openFineract } from './sacco-credentials.js';
import {
  memberAccount,
  memberAuthentication,
  memberFingerprint,
} from './sacco-member.js';
import { runMemberJob, revokeMemberNative } from './sacco-member-job.js';
import { Backend } from './backend.js';
import { tellerOfficeScope } from './sacco-teller.js';
export interface MemberSession {
  tokens: { access_token: string };
  context: { person_id: string; can_administer: boolean };
}
type Authorise = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<MemberSession>;
interface NativeStaff {
  permissions: string[];
  version: string;
  roles: string[];
  userId: string;
  officeId: unknown;
  client: Fineract;
}
interface Dependencies {
  staff: (user: MemberSession, org: string) => Promise<NativeStaff>;
  rpc: (name: string, args: unknown, user: MemberSession) => Promise<unknown>;
}
const uuid = { type: 'string', format: 'uuid' },
  reference = { type: 'string', pattern: '^[1-9][0-9]{0,18}$' };
const obj = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: 'object', additionalProperties: false, properties, required });
const result = {
  type: ['object', 'array', 'null'],
  additionalProperties: true,
};
const errors = Object.fromEntries(
  [400, 401, 403, 409, 422, 429, 502, 503].map((status) => [
    status,
    obj(
      {
        error: { type: 'string' },
        fields: { type: 'array', items: { type: 'string' } },
      },
      ['error'],
    ),
  ]),
);
export function registerMemberAccess(
  app: FastifyInstance,
  config: ApiConfig | undefined,
  authorise: Authorise,
  deps: Dependencies,
) {
  async function manager(
    request: FastifyRequest,
    reply: FastifyReply,
    org: string,
  ) {
    const user = await authorise(request, reply),
      c = await deps.staff(user, org);
    if (!c.roles.includes('manager'))
      throw new ApiError(403, 'PERMISSION_DENIED');
    return { user, c };
  }
  async function profile(c: NativeStaff, client: string) {
    const data = object(await c.client.request('GET', `clients/${client}`));
    await tellerOfficeScope(
      (path) => c.client.request('GET', path),
      c.officeId,
      data['officeId'],
    );
    return data;
  }
  app.get<{ Params: { id: string } }>(
    '/api/saccos/:id/member-access',
    {
      schema: {
        params: obj({ id: uuid }),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const { user, c } = await manager(request, reply, request.params.id);
      return deps.rpc(
        'sacco_member_access',
        { p_org: request.params.id, p_user: c.userId, p_action: 'list' },
        user,
      );
    },
  );
  app.get<{ Params: { id: string; client: string } }>(
    '/api/saccos/:id/member-client/:client',
    {
      schema: {
        params: obj({ id: uuid, client: reference }),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const { c } = await manager(request, reply, request.params.id);
      const data = await profile(c, request.params.client);
      return {
        profile: Object.fromEntries(
          [
            'id',
            'officeId',
            'displayName',
            'externalId',
            'mobileNo',
            'dateOfBirth',
            'status',
          ].map((k) => [k, data[k] ?? null]),
        ),
        evidence: memberFingerprint(data),
      };
    },
  );
  app.post<{ Params: { id: string }; Body: { phone: string } }>(
    '/api/saccos/:id/member-candidate',
    {
      config: { rateLimit: { max: 20, timeWindow: '1 minute' } },
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          phone: { type: 'string', pattern: '^\\+[1-9][0-9]{6,14}$' },
        }),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const { user, c } = await manager(request, reply, request.params.id);
      return deps.rpc(
        'sacco_member_candidate',
        {
          p_org: request.params.id,
          p_user: c.userId,
          p_phone: request.body.phone,
        },
        user,
      );
    },
  );
  app.get<{ Params: { id: string; proposal: string } }>(
    '/api/saccos/:id/member-access/:proposal',
    {
      schema: {
        params: obj({ id: uuid, proposal: uuid }),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const { user, c } = await manager(request, reply, request.params.id),
        row = object(
          await deps.rpc(
            'sacco_member_access',
            {
              p_org: request.params.id,
              p_user: c.userId,
              p_action: 'get',
              p_id: request.params.proposal,
            },
            user,
          ),
        );
      const client = await profile(c, textField(row, 'client'));
      return {
        ...row,
        profile: Object.fromEntries(
          [
            'id',
            'officeId',
            'displayName',
            'externalId',
            'mobileNo',
            'dateOfBirth',
            'status',
          ].map((k) => [k, client[k] ?? null]),
        ),
        current_evidence: memberFingerprint(client),
      };
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      request_id: string;
      person: string;
      client: string;
      reason: string;
      identity_confirmed: boolean;
      evidence_hash: string;
    };
  }>(
    '/api/saccos/:id/member-access',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          request_id: uuid,
          person: uuid,
          client: reference,
          reason: { type: 'string', minLength: 1, maxLength: 500 },
          identity_confirmed: { type: 'boolean', const: true },
          evidence_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
        }),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const { user, c } = await manager(request, reply, request.params.id),
        b = request.body,
        data = await profile(c, b.client);
      if (memberFingerprint(data) !== b.evidence_hash)
        throw new ApiError(409, 'SACCO_MEMBER_REVIEW_CHANGED');
      return deps.rpc(
        'sacco_member_access',
        {
          p_org: request.params.id,
          p_user: c.userId,
          p_action: 'propose',
          p_id: b.request_id,
          p_person: b.person,
          p_client: b.client,
          p_office: data['officeId'],
          p_evidence: memberFingerprint(data),
          p_reason: b.reason,
        },
        user,
      );
    },
  );
  app.post<{
    Params: { id: string; proposal: string };
    Body: {
      action: 'approve' | 'reject' | 'activate' | 'revoke';
      review_hash?: string;
      reason?: string;
      identity_confirmed?: boolean;
    };
  }>(
    '/api/saccos/:id/member-access/:proposal',
    {
      schema: {
        params: obj({ id: uuid, proposal: uuid }),
        body: obj(
          {
            action: {
              type: 'string',
              enum: ['approve', 'reject', 'activate', 'revoke'],
            },
            review_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            reason: { type: 'string', minLength: 1, maxLength: 500 },
            identity_confirmed: { type: 'boolean' },
          },
          ['action'],
        ),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const org = request.params.id,
        { user, c } = await manager(request, reply, org),
        b = request.body,
        id = request.params.proposal;
      const args = { p_org: org, p_user: c.userId, p_id: id };
      if (b.action === 'revoke') {
        await deps.rpc(
          'sacco_member_access',
          { ...args, p_action: 'revoke', p_reason: b.reason },
          user,
        );
        if (config)
          try {
            return await revokeMemberNative(
              new Backend(config),
              user.tokens.access_token,
              org,
              c.userId,
              id,
              config,
            );
          } catch {
            /* Online access is already revoked; keep native cleanup explicit. */
          }
        return { id, status: 'revoked', native_cleanup: false };
      }
      if (b.action === 'activate') {
        if (!config) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
        return runMemberJob(
          new Backend(config),
          user.tokens.access_token,
          org,
          c.userId,
          id,
          config,
        );
      }
      const row = object(
        await deps.rpc(
          'sacco_member_access',
          { ...args, p_action: 'get' },
          user,
        ),
      );
      if (b.action === 'approve' && b.identity_confirmed !== true)
        throw new ApiError(400, 'MEMBER_IDENTITY_CONFIRMATION_REQUIRED');
      const evidence =
        b.action === 'approve'
          ? memberFingerprint(await profile(c, textField(row, 'client')))
          : null;
      return deps.rpc(
        'sacco_member_access',
        {
          ...args,
          p_action: 'decide',
          p_approved: b.action === 'approve',
          p_hash: b.review_hash,
          p_evidence: evidence,
          p_reason: b.reason,
        },
        user,
      );
    },
  );
  async function member(user: MemberSession, org: string) {
    const c = object(
      await deps.rpc('sacco_member_context', { p_org: org }, user),
    );
    const endpoint = config?.fineractInstances?.[textField(c, 'instance')];
    if (!config || !endpoint)
      throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
    if (
      createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
      c['endpoint_hash']
    )
      throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
    if (c['person'] !== user.context.person_id)
      throw new ApiError(403, 'PERMISSION_DENIED');
    const credentials = openFineract(
      textField(c, 'credential'),
      config.cookieKey,
      user.context.person_id,
      org,
      textField(c, 'version'),
      textField(c, 'user'),
    );
    const client = new Fineract(endpoint, textField(c, 'tenant'), credentials),
      bound = textField(c, 'client');
    memberAuthentication(
      await client.request('POST', 'self/authentication', credentials),
      credentials,
      bound,
      textField(c, 'user'),
    );
    return {
      client,
      bound,
      organisationName: textField(c, 'organisation_name'),
      version: textField(c, 'version'),
    };
  }
  app.get<{
    Params: {
      id: string;
      kind: 'savings' | 'loans' | 'shares';
      record: string;
    };
    Querystring: { from?: string; to?: string };
  }>(
    '/api/member/institutions/:id/statements/:kind/:record.pdf',
    {
      schema: {
        params: obj({
          id: uuid,
          kind: { type: 'string', enum: ['savings', 'loans', 'shares'] },
          record: reference,
        }),
        querystring: obj(
          {
            from: { type: 'string', format: 'date' },
            to: { type: 'string', format: 'date' },
          },
          [],
        ),
        response: { ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        { client, bound, organisationName } = await member(
          user,
          request.params.id,
        ),
        { kind, record } = request.params;
      const path =
        kind === 'savings'
          ? `self/savingsaccounts/${record}?associations=transactions`
          : kind === 'loans'
            ? `self/loans/${record}`
            : `self/shareaccounts/${record}`;
      const view = memberAccount(
          kind,
          await client.request('GET', path),
          bound,
        ),
        data = memberStatement(
          kind,
          view,
          request.query.from,
          request.query.to,
        );
      const pdf = await renderNativeReport(
        data,
        `${organisationName} (${request.params.id})`,
      );
      return reply
        .type('application/pdf')
        .header(
          'Content-Disposition',
          'attachment; filename="yapesa-my-account.pdf"',
        )
        .send(pdf);
    },
  );
  registerKyc(app, config, {
    authorise,
    manager,
    member,
    profile,
    rpc: deps.rpc,
  });
  app.get(
    '/api/member/institutions',
    { schema: { response: { 200: result, ...errors } } },
    async (request, reply) =>
      deps.rpc('sacco_member_context', {}, await authorise(request, reply)),
  );
  app.get<{
    Params: {
      id: string;
      kind: 'profile' | 'accounts' | 'savings' | 'loans' | 'shares';
    };
    Querystring: { record?: string };
  }>(
    '/api/member/institutions/:id/records/:kind',
    {
      schema: {
        params: obj({
          id: uuid,
          kind: {
            type: 'string',
            enum: ['profile', 'accounts', 'savings', 'loans', 'shares'],
          },
        }),
        querystring: obj({ record: reference }, []),
        response: { 200: result, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        { client, bound } = await member(user, request.params.id),
        kind = request.params.kind,
        record = request.query.record;
      if (kind === 'profile' || kind === 'accounts') {
        if (record) throw new ApiError(400, 'INVALID_MEMBER_RECORD_SCOPE');
        const data = await client.request(
          'GET',
          `self/clients/${bound}${kind === 'accounts' ? '/accounts' : ''}`,
        );
        return { generated: new Date().toISOString(), kind, data };
      }
      if (!record) throw new ApiError(400, 'MEMBER_ACCOUNT_REFERENCE_REQUIRED');
      const path =
        kind === 'savings'
          ? `self/savingsaccounts/${record}?associations=transactions`
          : kind === 'loans'
            ? `self/loans/${record}`
            : `self/shareaccounts/${record}`;
      const data = memberAccount(
        kind,
        await client.request('GET', path),
        bound,
      );
      return { generated: new Date().toISOString(), kind, data };
    },
  );
}
