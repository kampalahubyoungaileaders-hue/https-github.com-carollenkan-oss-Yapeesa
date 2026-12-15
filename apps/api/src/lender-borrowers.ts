import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { ApiError, Backend, object } from './backend.js';
import type { ApiConfig } from './config.js';
import { fineractJson, type Fineract } from './fineract.js';
import { lenderStaff, type Authorise } from './lender-collections.js';
import { canonical } from './sacco-admission.js';
import {
  captureDispatch,
  persistDispatch,
  requirePrivateGateway,
} from './sacco-dispatch.js';
import { errorSchema } from './schema.js';

const string = { type: 'string' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;
const nullable = { type: ['string', 'null'] } as const;
const identifier = /^[1-9]\d{0,18}$/;
const errors = Object.fromEntries(
  [400, 401, 403, 409, 422, 429, 502, 503].map((status) => [
    status,
    errorSchema,
  ]),
);
const shape = (properties: Record<string, unknown>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
function records(value: unknown) {
  if (!Array.isArray(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value.map(object);
}
function reference(value: unknown): string {
  if (typeof value !== 'string' || !identifier.test(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
}
function name(value: string) {
  const trimmed = value.trim().normalize('NFC');
  if (!trimmed || trimmed.length > 50 || /[\p{Cc}\p{Cf}]/u.test(trimmed))
    throw new ApiError(400, 'INVALID_BORROWER_NAME');
  return trimmed;
}
type Enrollment = {
  request_id: string;
  first_name: string;
  last_name: string;
  enrollment_date: string;
};
function borrowerReference(id: string) {
  return `YPB-${id.toLowerCase()}`;
}
export function borrowerCommand(input: Enrollment, office: string) {
  const date = input.enrollment_date;
  if (
    !/^20\d{2}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new ApiError(400, 'INVALID_BORROWER_DATE');
  return {
    officeId: reference(office),
    firstname: name(input.first_name),
    lastname: name(input.last_name),
    externalId: borrowerReference(input.request_id),
    active: true,
    legalFormId: '1',
    submittedOnDate: date,
    activationDate: date,
    dateFormat: 'yyyy-MM-dd',
    locale: 'en',
  };
}
const fingerprint = (body: unknown) =>
  createHash('sha256').update(canonical(body)).digest('hex');
type Request = Fineract['request'];
export async function requireBorrowerChecker(request: Request) {
  const configuration = object(await request('GET', 'configurations'));
  if (
    !records(configuration['globalConfiguration']).some(
      (row) => row['name'] === 'maker-checker' && row['enabled'] === true,
    ) ||
    !records(await request('GET', 'permissions?makerCheckerable=true')).some(
      (row) => row['code'] === 'CREATE_CLIENT' && row['selected'] === true,
    )
  )
    throw new ApiError(409, 'FINERACT_APPROVAL_CONTROLS_REQUIRED');
}

export function borrowerReview(
  entry: Record<string, unknown>,
  item: Record<string, unknown> | undefined,
  office: string,
) {
  if (
    !item ||
    typeof item['commandAsJson'] !== 'string' ||
    item['entityName'] !== 'CLIENT' ||
    item['actionName'] !== 'CREATE'
  )
    return null;
  const body = object(fineractJson(item['commandAsJson']));
  if (
    body['officeId'] !== office ||
    body['externalId'] !== borrowerReference(String(entry['request_id'])) ||
    fingerprint(body) !== entry['body_hash'] ||
    typeof body['firstname'] !== 'string' ||
    typeof body['lastname'] !== 'string' ||
    typeof body['activationDate'] !== 'string'
  )
    return null;
  return {
    first_name: body['firstname'],
    last_name: body['lastname'],
    enrollment_date: body['activationDate'],
    review_hash: String(entry['body_hash']),
  };
}

export function registerLenderBorrowers(
  app: FastifyInstance,
  config: ApiConfig | undefined,
  authorise: Authorise,
) {
  const backend = config ? new Backend(config) : undefined;
  async function scope(
    request: Parameters<Authorise>[0],
    reply: Parameters<Authorise>[1],
    org: string,
  ) {
    const user = await authorise(request, reply);
    if (!backend || !config) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
    const staff = await lenderStaff(backend, config, user, org);
    reply.header('Cache-Control', 'no-store');
    const workflow = (
      action: string,
      id: string | null = null,
      hash: string | null = null,
      native: string | null = null,
    ) =>
      backend.rpc(
        'lender_borrower_workflow',
        {
          p_org: org,
          p_action: action,
          p_request: id,
          p_hash: hash,
          p_native: native,
        },
        user.tokens.access_token,
        true,
      );
    return { staff, workflow, gatewayOnly: config.fineractGatewayOnly };
  }
  const params = shape({ id: uuid });
  const receipt = shape({ id: uuid, status: string, borrower_id: nullable });
  const review = shape({
    first_name: string,
    last_name: string,
    enrollment_date: string,
    review_hash: string,
  });

  app.get<{ Params: { id: string } }>(
    '/api/lenders/:id/borrowers',
    {
      schema: {
        params,
        response: {
          200: shape({
            can_enroll: { type: 'boolean' },
            enrollments: {
              type: 'array',
              items: shape({
                id: uuid,
                status: string,
                borrower_id: nullable,
                recorded_at: string,
                review: { anyOf: [review, { type: 'null' }] },
              }),
            },
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const { staff, workflow } = await scope(
        request,
        reply,
        request.params.id,
      );
      const rows = records(await workflow('list'));
      const queue =
        staff.permissions.includes('CREATE_CLIENT_CHECKER') &&
        rows.some((row) => row['can_review'] === true)
          ? records(
              await staff.client.request(
                'GET',
                'makercheckers?includeJson=true',
              ),
            )
          : [];
      return {
        can_enroll:
          staff.permissions.includes('CREATE_CLIENT') &&
          staff.roles.some(
            (role) => role === 'manager' || role === 'loan_officer',
          ),
        enrollments: rows.map((row) => ({
          id: row['request_id'],
          status: row['status'],
          borrower_id: row['borrower_id'],
          recorded_at: row['recorded_at'],
          review:
            row['can_review'] === true
              ? borrowerReview(
                  row,
                  queue.find((item) => item['id'] === row['command_id']),
                  staff.office,
                )
              : null,
        })),
      };
    },
  );

  app.post<{ Params: { id: string }; Body: Enrollment }>(
    '/api/lenders/:id/borrowers',
    {
      schema: {
        params,
        body: shape({
          request_id: uuid,
          first_name: { ...string, minLength: 1, maxLength: 50 },
          last_name: { ...string, minLength: 1, maxLength: 50 },
          enrollment_date: { ...string, format: 'date' },
        }),
        response: { 200: receipt, ...errors },
      },
    },
    async (request, reply) => {
      const { staff, workflow, gatewayOnly } = await scope(
        request,
        reply,
        request.params.id,
      );
      if (
        !staff.permissions.includes('CREATE_CLIENT') ||
        !staff.roles.some(
          (role) => role === 'manager' || role === 'loan_officer',
        )
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const command = borrowerCommand(request.body, staff.office);
      const bodyHash = fingerprint(command);
      const id = request.body.request_id;
      const read = staff.client.request.bind(staff.client);
      await requireBorrowerChecker(read);
      const claim = object(await workflow('submit', id, bodyHash));
      if (claim['status'] !== 'claimed') return claim;
      const outcome = await captureDispatch(
        () => read('POST', 'clients', command, id),
        (raw) => {
          const result = object(raw);
          if (result['resourceId'] != null)
            throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
          return { command_id: reference(result['commandId']) };
        },
      );
      return persistDispatch(outcome, (status, result) =>
        workflow(
          status === 'succeeded'
            ? 'submitted'
            : status === 'rejected'
              ? 'submit_failed'
              : 'submit_uncertain',
          id,
          bodyHash,
          result['command_id'] ?? null,
        ),
      );
    },
  );

  app.post<{
    Params: { id: string; enrollment: string };
    Body: { action: 'approve' | 'reject'; review_hash: string };
  }>(
    '/api/lenders/:id/borrowers/:enrollment/review',
    {
      schema: {
        params: shape({ id: uuid, enrollment: uuid }),
        body: shape({
          action: { ...string, enum: ['approve', 'reject'] },
          review_hash: { ...string, pattern: '^[0-9a-f]{64}$' },
        }),
        response: { 200: receipt, ...errors },
      },
    },
    async (request, reply) => {
      const { staff, workflow, gatewayOnly } = await scope(
        request,
        reply,
        request.params.id,
      );
      if (
        !staff.roles.includes('manager') ||
        !staff.permissions.includes('CREATE_CLIENT_CHECKER')
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const id = request.params.enrollment;
      const { action, review_hash: hash } = request.body;
      const entry = records(await workflow('list')).find(
        (row) => row['request_id'] === id,
      );
      if (!entry || entry['can_review'] !== true)
        throw new ApiError(403, 'PERMISSION_DENIED');
      const commandId = reference(entry['command_id']);
      const read = staff.client.request.bind(staff.client);
      const queue = records(
        await read('GET', 'makercheckers?includeJson=true'),
      );
      const details = borrowerReview(
        entry,
        queue.find((item) => item['id'] === commandId),
        staff.office,
      );
      if (!details || details.review_hash !== hash)
        throw new ApiError(409, 'LENDER_BORROWER_REVIEW_CHANGED');
      await requireBorrowerChecker(read);
      const claim = object(await workflow(action, id, hash));
      if (claim['status'] !== 'claimed') return claim;
      const key = createHash('sha256')
        .update(`lender-borrower-review/${id}/${action}`)
        .digest('hex');
      const outcome = await captureDispatch(
        () =>
          read('POST', `makercheckers/${commandId}?command=${action}`, {}, key),
        (raw) => {
          const result = object(raw);
          return action === 'approve'
            ? { resource_id: reference(result['resourceId']) }
            : { command_id: reference(result['commandId']) };
        },
      );
      return persistDispatch(outcome, (status, result) =>
        workflow(
          status === 'succeeded'
            ? action === 'approve'
              ? 'approved'
              : 'declined'
            : status === 'rejected'
              ? 'review_failed'
              : 'review_uncertain',
          id,
          hash,
          result['resource_id'] ?? null,
        ),
      );
    },
  );
}
