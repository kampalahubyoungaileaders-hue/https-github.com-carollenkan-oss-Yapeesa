import {
  registerKycRetentionPolicy,
  registerKycRetentionStaff,
} from './kyc-retention.js';
import {
  inspectKycTable,
  kycNativePermissions,
  reconcileNativeKyc,
  type KycNativeClaim,
} from './kyc-native.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { ApiConfig } from './config.js';
import { ApiError, object, textField } from './backend.js';
import type { Fineract } from './fineract.js';
import type { MemberSession } from './member-access.js';
import { memberFingerprint } from './sacco-member.js';
import {
  kycDate,
  kycHash,
  normalizeKycProfile,
  openKyc,
  sealKyc,
  validateKycDocument,
  type KycProfile,
  type KycScope,
} from './kyc-evidence.js';
interface NativeStaff {
  permissions: string[];
  roles: string[];
  officeId: unknown;
  userId: string;
  version: string;
  client: Fineract;
}
interface Dependencies {
  authorise: (
    request: FastifyRequest,
    reply: FastifyReply,
  ) => Promise<MemberSession>;
  manager: (
    request: FastifyRequest,
    reply: FastifyReply,
    org: string,
  ) => Promise<{ user: MemberSession; c: NativeStaff }>;
  member: (
    user: MemberSession,
    org: string,
  ) => Promise<{ client: Fineract; bound: string; version: string }>;
  profile: (c: NativeStaff, client: string) => Promise<Record<string, unknown>>;
  rpc: (name: string, args: unknown, user: MemberSession) => Promise<unknown>;
}
const uuid = { type: 'string', format: 'uuid' },
  ref = { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
  hash = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const obj = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: 'object', additionalProperties: false, properties, required });
const result = { type: 'object', additionalProperties: true },
  errors = Object.fromEntries(
    [400, 401, 403, 409, 410, 413, 422, 502, 503].map((n) => [
      n,
      obj(
        {
          error: { type: 'string' },
          fields: { type: 'array', items: { type: 'string' } },
        },
        ['error'],
      ),
    ]),
  );
const profileSchema = obj({
  identity_type: {
    type: 'string',
    enum: ['national_id', 'passport', 'refugee_id', 'other'],
  },
  identity_number: { type: 'string', minLength: 1, maxLength: 80 },
  address: { type: 'string', minLength: 1, maxLength: 500 },
  town: { type: 'string', minLength: 1, maxLength: 100 },
  country: { type: 'string', pattern: '^[A-Z]{2}$' },
  next_of_kin: obj({
    name: { type: 'string', minLength: 1, maxLength: 150 },
    phone: { type: 'string', pattern: '^[+][1-9][0-9]{6,14}$' },
    relationship: { type: 'string', minLength: 1, maxLength: 80 },
    consent: { type: 'boolean', const: true },
  }),
  consent: { type: 'boolean', const: true },
});
function documentMetadata(row: {
  category: string;
  mime: string;
  size: number;
  hash: string;
  expires: string | null;
  evidence: string;
}) {
  return kycHash(JSON.stringify(row));
}
function profileMetadata(hash: string, documents: string[], evidence: string) {
  return kycHash(
    JSON.stringify({ hash, documents: [...documents].sort(), evidence }),
  );
}
export function registerKyc(
  app: FastifyInstance,
  config: ApiConfig | undefined,
  deps: Dependencies,
) {
  registerKycRetentionPolicy(app, deps);
  for (const staff of [false, true]) {
    const base = staff
      ? '/api/saccos/:id/kyc/:client'
      : '/api/member/institutions/:id/kyc';
    const params = staff ? obj({ id: uuid, client: ref }) : obj({ id: uuid });
    type Params = { id: string; client?: string };
    async function actor(
      request: FastifyRequest,
      reply: FastifyReply,
      p: Params,
    ) {
      if (!config?.kycKey)
        throw new ApiError(503, 'KYC_STORAGE_NOT_CONFIGURED');
      let user: MemberSession,
        client: string,
        version: string,
        evidence: string,
        nativeUser: string | null = null,
        nativeClient: Fineract | null = null,
        permissions: string[] = [],
        nativeProfile: Record<string, unknown> | null = null;
      if (staff) {
        if (!p.client) throw new ApiError(400, 'CLIENT_REFERENCE_REQUIRED');
        const a = await deps.manager(request, reply, p.id);
        user = a.user;
        client = p.client;
        version = a.c.version;
        nativeUser = a.c.userId;
        nativeClient = a.c.client;
        permissions = a.c.permissions;
        nativeProfile = await deps.profile(a.c, client);
        evidence = memberFingerprint(nativeProfile);
      } else {
        user = await deps.authorise(request, reply);
        const c = await deps.member(user, p.id);
        client = c.bound;
        version = c.version;
        evidence = memberFingerprint(
          await c.client.request('GET', `self/clients/${client}`),
        );
      }
      const rpc = (args: Record<string, unknown>) =>
        deps.rpc(
          'sacco_kyc',
          {
            p_org: p.id,
            p_client: client,
            p_user: nativeUser,
            p_evidence: evidence,
            ...args,
          },
          user,
        );
      const scope = (
        id: string,
        kind: KycScope['kind'],
        metadata: string,
        owner = user.context.person_id,
      ): KycScope => ({
        organisation: p.id,
        version,
        client,
        owner,
        reference: id,
        kind,
        metadata,
      });
      return {
        user,
        client,
        version,
        evidence,
        rpc,
        scope,
        nativeClient,
        nativeUser,
        nativeProfile,
        permissions,
        key: config.kycKey,
      };
    }
    if (staff) registerKycRetentionStaff(app, { ...deps, actor });
    app.get<{ Params: Params }>(
      base,
      { schema: { params, response: { 200: result, ...errors } } },
      async (request, reply) => {
        const c = await actor(request, reply, request.params);
        return c.rpc({ p_action: 'list' });
      },
    );
    app.post<{
      Params: Params;
      Body: {
        request_id: string;
        category: string;
        mime: string;
        content: string;
        expires: string | null;
      };
    }>(
      base + '/documents',
      {
        bodyLimit: 800000,
        schema: {
          params,
          body: obj(
            {
              request_id: uuid,
              category: {
                type: 'string',
                enum: [
                  'identity_front',
                  'identity_back',
                  'address',
                  'supporting',
                ],
              },
              mime: {
                type: 'string',
                enum: ['application/pdf', 'image/png', 'image/jpeg'],
              },
              content: { type: 'string', minLength: 4, maxLength: 699100 },
              expires: { type: ['string', 'null'], format: 'date' },
            },
            ['request_id', 'category', 'mime', 'content'],
          ),
          response: { 200: result, ...errors },
        },
      },
      async (request, reply) => {
        const c = await actor(request, reply, request.params),
          b = request.body,
          file = validateKycDocument(b.content, b.mime),
          expires = kycDate(b.expires),
          metadata = documentMetadata({
            category: b.category,
            mime: b.mime,
            size: file.size,
            hash: file.hash,
            expires,
            evidence: c.evidence,
          });
        const saved = object(
          await c.rpc({
            p_action: 'upload',
            p_id: b.request_id,
            p_category: b.category,
            p_mime: b.mime,
            p_size: file.size,
            p_file_hash: file.hash,
            p_expires: expires,
            p_metadata: metadata,
            p_ciphertext: sealKyc(
              file.bytes,
              c.key,
              c.scope(b.request_id, 'document', metadata),
            ),
          }),
        );
        return {
          id: textField(saved, 'id'),
          hash: textField(saved, 'hash'),
          removed: saved['removed'] === true,
        };
      },
    );
    app.get<{ Params: Params & { document: string } }>(
      base + '/documents/:document',
      {
        schema: {
          params: staff
            ? obj({ id: uuid, client: ref, document: uuid })
            : obj({ id: uuid, document: uuid }),
          response: { 200: result, ...errors },
        },
      },
      async (request, reply) => {
        const c = await actor(request, reply, request.params),
          row = object(
            await c.rpc({ p_action: 'file', p_id: request.params.document }),
          );
        if (row['removed'] === true)
          throw new ApiError(410, 'KYC_EVIDENCE_REMOVED');
        const metadata = documentMetadata({
          category: textField(row, 'category'),
          mime: textField(row, 'mime'),
          size: row['size'] as number,
          hash: textField(row, 'hash'),
          expires: typeof row['expires'] === 'string' ? row['expires'] : null,
          evidence: textField(row, 'evidence_hash'),
        });
        if (metadata !== row['metadata'])
          throw new ApiError(409, 'KYC_EVIDENCE_UNAVAILABLE');
        const bytes = openKyc(
          textField(row, 'ciphertext'),
          c.key,
          c.scope(
            request.params.document,
            'document',
            metadata,
            textField(row, 'owner'),
          ),
          textField(row, 'hash'),
        );
        const checked = validateKycDocument(
          bytes.toString('base64'),
          textField(row, 'mime'),
        );
        if (checked.size !== row['size'])
          throw new ApiError(409, 'KYC_EVIDENCE_UNAVAILABLE');
        return {
          content: bytes.toString('base64'),
          mime: row['mime'],
          size: bytes.length,
          filename: `identity-${request.params.document}.${row['mime'] === 'application/pdf' ? 'pdf' : row['mime'] === 'image/png' ? 'png' : 'jpg'}`,
        };
      },
    );
    app.post<{
      Params: Params;
      Body: { request_id: string; documents: string[]; profile: KycProfile };
    }>(
      base + '/submissions',
      {
        schema: {
          params,
          body: obj({
            request_id: uuid,
            documents: {
              type: 'array',
              minItems: 1,
              maxItems: 5,
              uniqueItems: true,
              items: uuid,
            },
            profile: profileSchema,
          }),
          response: { 200: result, ...errors },
        },
      },
      async (request, reply) => {
        const c = await actor(request, reply, request.params),
          b = request.body,
          profile = normalizeKycProfile(b.profile),
          bytes = Buffer.from(JSON.stringify(profile)),
          hash = kycHash(bytes),
          documents = [...b.documents].sort(),
          metadata = profileMetadata(hash, documents, c.evidence);
        return c.rpc({
          p_action: 'submit',
          p_id: b.request_id,
          p_documents: documents,
          p_profile_hash: hash,
          p_metadata: metadata,
          p_ciphertext: sealKyc(
            bytes,
            c.key,
            c.scope(b.request_id, 'profile', metadata),
          ),
        });
      },
    );
    app.get<{ Params: Params & { submission: string } }>(
      base + '/submissions/:submission',
      {
        schema: {
          params: staff
            ? obj({ id: uuid, client: ref, submission: uuid })
            : obj({ id: uuid, submission: uuid }),
          response: { 200: result, ...errors },
        },
      },
      async (request, reply) => {
        const c = await actor(request, reply, request.params),
          row = object(
            await c.rpc({
              p_action: 'profile',
              p_id: request.params.submission,
            }),
          );
        if (row['removed'] === true)
          throw new ApiError(410, 'KYC_EVIDENCE_REMOVED');
        if (
          !Array.isArray(row['document_ids']) ||
          !row['document_ids'].every((v) => typeof v === 'string')
        )
          throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
        const metadata = profileMetadata(
          textField(row, 'hash'),
          row['document_ids'],
          textField(row, 'evidence_hash'),
        );
        if (metadata !== row['metadata'])
          throw new ApiError(409, 'KYC_EVIDENCE_UNAVAILABLE');
        const bytes = openKyc(
          textField(row, 'ciphertext'),
          c.key,
          c.scope(
            request.params.submission,
            'profile',
            metadata,
            textField(row, 'owner'),
          ),
          textField(row, 'hash'),
        );
        return {
          id: row['id'],
          profile: normalizeKycProfile(
            JSON.parse(bytes.toString('utf8')) as KycProfile,
          ),
          review_hash: row['review_hash'],
          evidence_hash: row['evidence_hash'],
          current_evidence: c.evidence,
          documents: row['document_ids'],
        };
      },
    );
    if (staff) {
      const nativeParams = obj({ id: uuid, client: ref, submission: uuid });
      const nativeScope = async (
        request: FastifyRequest,
        reply: FastifyReply,
        p: Params & { submission: string },
      ) => {
        const c = await actor(request, reply, p);
        if (!c.nativeClient || !c.nativeUser)
          throw new ApiError(403, 'PERMISSION_DENIED');
        return {
          ...c,
          native: c.nativeClient,
          rpcNative: (action: string, nativeId?: string) =>
            deps.rpc(
              'sacco_kyc_native',
              {
                p_org: p.id,
                p_client: c.client,
                p_user: c.nativeUser,
                p_id: p.submission,
                p_action: action,
                p_evidence: c.evidence,
                ...(nativeId ? { p_native_id: nativeId } : {}),
              },
              c.user,
            ),
        };
      };
      app.get<{ Params: Params & { submission: string } }>(
        base + '/submissions/:submission/native',
        {
          schema: {
            params: nativeParams,
            response: { 200: result, ...errors },
          },
        },
        async (request, reply) => {
          const c = await nativeScope(request, reply, request.params);
          return c.rpcNative('status');
        },
      );
      app.post<{ Params: Params & { submission: string } }>(
        base + '/submissions/:submission/native',
        {
          schema: {
            params: nativeParams,
            body: obj({}),
            response: { 200: result, ...errors },
          },
        },
        async (request, reply) => {
          const c = await nativeScope(request, reply, request.params);
          if (!kycNativePermissions.every((p) => c.permissions.includes(p)))
            throw new ApiError(403, 'KYC_NATIVE_PERMISSIONS_REQUIRED');
          const native = c.native.request.bind(c.native);
          const setup = await inspectKycTable(native);
          if (setup.status !== 'current' || !setup.approval_ready)
            throw new ApiError(503, 'KYC_NATIVE_SETUP_REQUIRED');
          const raw = object(await c.rpcNative('claim'));
          if (
            raw['client'] !== c.client ||
            typeof raw['dispatch'] !== 'boolean'
          )
            throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
          const claim: KycNativeClaim = {
            client: c.client,
            row: object(raw['row']) as Record<string, string>,
            dispatch_id: textField(raw, 'dispatch_id'),
            dispatch: raw['dispatch'],
          };
          const observed = await reconcileNativeKyc(native, claim);
          return observed.status === 'confirmed'
            ? c.rpcNative('finish', observed.native_id)
            : observed;
        },
      );
    }
    if (staff)
      app.post<{
        Params: Params & { submission: string };
        Body: {
          review_hash: string;
          approved: boolean;
          note: string;
          identity_confirmed?: boolean;
        };
      }>(
        base + '/submissions/:submission/review',
        {
          schema: {
            params: obj({ id: uuid, client: ref, submission: uuid }),
            body: obj(
              {
                review_hash: hash,
                approved: { type: 'boolean' },
                note: { type: 'string', minLength: 1, maxLength: 500 },
                identity_confirmed: { type: 'boolean' },
              },
              ['review_hash', 'approved', 'note'],
            ),
            response: { 200: result, ...errors },
          },
        },
        async (request, reply) => {
          const c = await actor(request, reply, request.params),
            b = request.body;
          if (b.approved && b.identity_confirmed !== true)
            throw new ApiError(400, 'IDENTITY_REVIEW_CONFIRMATION_REQUIRED');
          return c.rpc({
            p_action: 'review',
            p_id: request.params.submission,
            p_review_hash: b.review_hash,
            p_approved: b.approved,
            p_note: b.note,
          });
        },
      );
  }
}
