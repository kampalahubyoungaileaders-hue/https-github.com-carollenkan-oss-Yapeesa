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
const mobilePattern = /^\+[1-9]\d{6,14}$/;
const identifier = /^[1-9]\d{0,18}$/;
const errors = Object.fromEntries(
  [400, 401, 403, 409, 422, 429, 502, 503].map((status) => [
    status,
    errorSchema,
  ]),
);
const shape = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({
  type: 'object',
  additionalProperties: false,
  required,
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
  mobile_number?: string;
};
function borrowerReference(id: string) {
  return `YPB-${id.toLowerCase()}`;
}
function borrowerDate(date: string) {
  if (
    !/^20\d{2}-\d\d-\d\d$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new ApiError(400, 'INVALID_BORROWER_DATE');
  return date;
}
export function borrowerCommand(input: Enrollment, office: string) {
  return {
    officeId: reference(office),
    firstname: name(input.first_name),
    lastname: name(input.last_name),
    ...(input.mobile_number ? { mobileNo: input.mobile_number } : {}),
    externalId: borrowerReference(input.request_id),
    active: false,
    legalFormId: '1',
    submittedOnDate: borrowerDate(input.enrollment_date),
    dateFormat: 'yyyy-MM-dd',
    locale: 'en',
  };
}
const fingerprint = (body: unknown) =>
  createHash('sha256').update(canonical(body)).digest('hex');
type Request = Fineract['request'];
export async function requireBorrowerChecker(
  request: Request,
  permission: 'CREATE_CLIENT' | 'ACTIVATE_CLIENT' = 'CREATE_CLIENT',
) {
  const configuration = object(await request('GET', 'configurations'));
  if (
    !records(configuration['globalConfiguration']).some(
      (row) => row['name'] === 'maker-checker' && row['enabled'] === true,
    ) ||
    !records(await request('GET', 'permissions?makerCheckerable=true')).some(
      (row) => row['code'] === permission && row['selected'] === true,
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
    typeof body['submittedOnDate'] !== 'string'
  )
    return null;
  return {
    first_name: body['firstname'],
    last_name: body['lastname'],
    enrollment_date: body['submittedOnDate'],
    mobile_number:
      typeof body['mobileNo'] === 'string' ? body['mobileNo'] : null,
    review_hash: String(entry['body_hash']),
  };
}

type Activation = { request_id: string; activation_date: string };

export function activationCommand(date: string) {
  return {
    activationDate: borrowerDate(date),
    dateFormat: 'yyyy-MM-dd',
    locale: 'en',
  };
}

export async function verifyActivationBorrower(
  request: Request,
  enrollment: string,
  borrower: string,
  office: string,
  active: boolean,
) {
  const client = object(await request('GET', `clients/${reference(borrower)}`));
  if (
    client['id'] !== borrower ||
    client['officeId'] !== office ||
    client['externalId'] !== borrowerReference(enrollment) ||
    client['active'] !== active
  )
    throw new ApiError(409, 'LENDER_BORROWER_STATE_CHANGED');
  return client;
}

export function activationReview(
  entry: Record<string, unknown>,
  item: Record<string, unknown> | undefined,
) {
  if (
    !item ||
    item['entityName'] !== 'CLIENT' ||
    item['actionName'] !== 'ACTIVATE' ||
    item['resourceId'] !== entry['borrower_id'] ||
    typeof item['commandAsJson'] !== 'string'
  )
    return null;
  const body = object(fineractJson(item['commandAsJson']));
  if (
    fingerprint(body) !== entry['body_hash'] ||
    typeof body['activationDate'] !== 'string'
  )
    return null;
  return {
    activation_date: body['activationDate'],
    review_hash: String(entry['body_hash']),
  };
}

function checkerPermission(activation: boolean) {
  return activation ? 'ACTIVATE_CLIENT_CHECKER' : 'CREATE_CLIENT_CHECKER';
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
    const profileBorrower = (enrollment: string) =>
      backend.rpc(
        'lender_borrower_profile_reference',
        { p_org: org, p_enrollment: enrollment },
        user.tokens.access_token,
        true,
      );
    return {
      staff,
      workflow,
      profileBorrower,
      gatewayOnly: config.fineractGatewayOnly,
    };
  }
  const params = shape({ id: uuid });
  const receipt = shape({ id: uuid, status: string, borrower_id: nullable });
  const review = shape({
    first_name: string,
    last_name: string,
    enrollment_date: string,
    mobile_number: nullable,
    review_hash: string,
  });

  const activationDetails = shape({
    activation_date: string,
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
                activation_of: nullable,
                activation_status: nullable,
                can_activate: { type: 'boolean' },
                can_view_profile: { type: 'boolean' },
                review: {
                  anyOf: [review, activationDetails, { type: 'null' }],
                },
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
      const queue = rows.some(
        (row) =>
          row['can_review'] === true &&
          staff.permissions.includes(
            checkerPermission(row['activation_of'] != null),
          ),
      )
        ? records(
            await staff.client.request('GET', 'makercheckers?includeJson=true'),
          )
        : [];
      return {
        can_enroll:
          staff.permissions.includes('CREATE_CLIENT') &&
          staff.roles.some(
            (role) => role === 'manager' || role === 'loan_officer',
          ),
        enrollments: rows.map((row) => {
          const isActivation = row['activation_of'] != null;
          const item =
            row['can_review'] === true &&
            staff.permissions.includes(checkerPermission(isActivation))
              ? queue.find((candidate) => candidate['id'] === row['command_id'])
              : undefined;
          return {
            id: row['request_id'],
            status: row['status'],
            borrower_id: row['borrower_id'],
            recorded_at: row['recorded_at'],
            activation_of: row['activation_of'],
            activation_status: row['activation_status'],
            can_activate:
              row['can_activate'] === true &&
              staff.permissions.includes('ACTIVATE_CLIENT'),
            can_view_profile:
              !isActivation &&
              row['status'] === 'approved' &&
              row['activation_status'] === 'approved' &&
              staff.permissions.includes('READ_CLIENT'),
            review: isActivation
              ? activationReview(row, item)
              : borrowerReview(row, item, staff.office),
          };
        }),
      };
    },
  );

  app.get<{ Params: { id: string; enrollment: string } }>(
    '/api/lenders/:id/borrowers/:enrollment',
    {
      schema: {
        params: shape({ id: uuid, enrollment: uuid }),
        response: {
          200: shape({
            borrower_id: string,
            first_name: string,
            last_name: string,
            mobile_number: nullable,
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const { id, enrollment } = request.params;
      const { staff, profileBorrower } = await scope(request, reply, id);
      if (!staff.permissions.includes('READ_CLIENT'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      const borrower = reference(await profileBorrower(enrollment));
      const client = await verifyActivationBorrower(
        staff.client.request.bind(staff.client),
        enrollment,
        borrower,
        staff.office,
        true,
      );
      const firstName = client['firstname'];
      const lastName = client['lastname'];
      const mobile = client['mobileNo'];
      if (typeof firstName !== 'string' || typeof lastName !== 'string')
        throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
      return {
        borrower_id: borrower,
        first_name: firstName,
        last_name: lastName,
        mobile_number:
          typeof mobile === 'string' && mobile.length <= 32 ? mobile : null,
      };
    },
  );

  app.post<{ Params: { id: string }; Body: Enrollment }>(
    '/api/lenders/:id/borrowers',
    {
      schema: {
        params,
        body: shape(
          {
            request_id: uuid,
            first_name: { ...string, minLength: 1, maxLength: 50 },
            last_name: { ...string, minLength: 1, maxLength: 50 },
            enrollment_date: { ...string, format: 'date' },
            mobile_number: { ...string, pattern: mobilePattern.source },
          },
          ['request_id', 'first_name', 'last_name', 'enrollment_date'],
        ),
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

  app.post<{ Params: { id: string; enrollment: string }; Body: Activation }>(
    '/api/lenders/:id/borrowers/:enrollment/activate',
    {
      schema: {
        params: shape({ id: uuid, enrollment: uuid }),
        body: shape({
          request_id: uuid,
          activation_date: { ...string, format: 'date' },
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
        !staff.permissions.includes('ACTIVATE_CLIENT')
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const parent = request.params.enrollment;
      const target = object(await workflow('activation_target', parent));
      const borrower = reference(target['borrower_id']);
      const id = request.body.request_id;
      const command = activationCommand(request.body.activation_date);
      const hash = fingerprint(command);
      const read = staff.client.request.bind(staff.client);
      // A target already activated in Fineract must never admit a new request.
      const existing = object(
        await workflow('activation_existing', id, hash, parent),
      );
      if (existing['status'] !== 'missing') return existing;
      await verifyActivationBorrower(
        read,
        parent,
        borrower,
        staff.office,
        false,
      );
      await requireBorrowerChecker(read, 'ACTIVATE_CLIENT');
      const claim = object(
        await workflow('submit_activation', id, hash, parent),
      );
      if (claim['status'] !== 'claimed') return claim;
      const outcome = await captureDispatch(
        async () => {
          const result = object(
            await read(
              'POST',
              `clients/${borrower}?command=activate`,
              command,
              id,
            ),
          );
          // The native acknowledgement can include the target client ID even while approval is pending.
          await verifyActivationBorrower(
            read,
            parent,
            borrower,
            staff.office,
            false,
          ).catch(() => {
            throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
          });
          return result;
        },
        (result) => ({ command_id: reference(object(result)['commandId']) }),
      );
      return persistDispatch(outcome, (status, result) =>
        workflow(
          status === 'succeeded'
            ? 'submitted'
            : status === 'rejected'
              ? 'submit_failed'
              : 'submit_uncertain',
          id,
          hash,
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
      if (!staff.roles.includes('manager'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const id = request.params.enrollment;
      const { action, review_hash: hash } = request.body;
      const entry = records(await workflow('list')).find(
        (row) => row['request_id'] === id,
      );
      if (!entry || entry['can_review'] !== true)
        throw new ApiError(403, 'PERMISSION_DENIED');
      const activation =
        typeof entry['activation_of'] === 'string'
          ? entry['activation_of']
          : null;
      if (!staff.permissions.includes(checkerPermission(activation !== null)))
        throw new ApiError(403, 'PERMISSION_DENIED');
      const commandId = reference(entry['command_id']);
      const read = staff.client.request.bind(staff.client);
      const queue = records(
        await read('GET', 'makercheckers?includeJson=true'),
      );
      const item = queue.find((item) => item['id'] === commandId);
      const details = activation
        ? activationReview(entry, item)
        : borrowerReview(entry, item, staff.office);
      if (!details || details.review_hash !== hash)
        throw new ApiError(409, 'LENDER_BORROWER_REVIEW_CHANGED');
      const borrower = activation ? reference(entry['borrower_id']) : null;
      if (activation && borrower)
        await verifyActivationBorrower(
          read,
          activation,
          borrower,
          staff.office,
          false,
        );
      await requireBorrowerChecker(
        read,
        activation ? 'ACTIVATE_CLIENT' : 'CREATE_CLIENT',
      );
      const claim = object(await workflow(action, id, hash));
      if (claim['status'] !== 'claimed') return claim;
      const key = createHash('sha256')
        .update(`lender-borrower-review/${id}/${action}`)
        .digest('hex');
      const outcome = await captureDispatch(
        async () => {
          const result = await read(
            'POST',
            `makercheckers/${commandId}?command=${action}`,
            {},
            key,
          );
          if (activation && borrower)
            await verifyActivationBorrower(
              read,
              activation,
              borrower,
              staff.office,
              action === 'approve',
            ).catch(() => {
              throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
            });
          return result;
        },
        (raw) => {
          const result = object(raw);
          return action === 'approve'
            ? { resource_id: borrower ?? reference(result['resourceId']) }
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
