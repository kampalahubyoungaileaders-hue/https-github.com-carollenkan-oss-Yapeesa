import { verifyManagedReconnect } from './sacco-managed-reconnect.js';
import {
  cashCustodyReport,
  cashCloseReports,
  allowedCashCloseReport,
  readCashCloseEvidence,
  allowedCashierDayReport,
  cashierDayReports,
  cashPostingQueueReport,
  readCashCustody,
  readCashierDayRows,
  readCashJournalEvidence,
  readCashPostingQueue,
  scopedCashCustody,
} from './sacco-cash-custody.js';
import {
  admissionScope,
  canonical,
  commandFingerprint,
} from './sacco-admission.js';
import {
  pendingApprovalPermission,
  pendingApprovalReport,
  recoverPendingApprovals,
} from './sacco-pending-recovery.js';
import {
  captureDispatch,
  persistDispatch,
  requirePrivateGateway,
  type DispatchOutcome,
} from './sacco-dispatch.js';
import { observeDrawer } from './sacco-drawer-snapshot.js';
import { registerMemberAccess } from './member-access.js';
import { runSaccoStaffJob } from './sacco-staff-job.js';
import {
  physicalCash,
  cashAssignmentDate,
  cashCountEvidence,
  cashCountAmounts,
  sameCashEvidence,
} from './sacco-cash-count.js';
import { reviewCashierDay } from './sacco-cashier-day.js';
import { cashJournalReport } from './sacco-cash-journal.js';
import { readCashierCash, cashierCashReport } from './sacco-cash-report.js';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { ApiError, Backend, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import {
  Fineract,
  fineractJson,
  fineractMinor,
  type FineractCredentials,
} from './fineract.js';
import { openFineract, sealFineract } from './sacco-credentials.js';
import { saccoDividendRecord } from './sacco-dividends.js';
import {
  scopedTeller,
  tellerOfficeScope,
  cashierStaffScope,
} from './sacco-teller.js';
import {
  reportDefinition,
  nativeReportPath,
  nativeReportResult,
  renderNativeReport,
  reportRoleAllowed,
} from './sacco-reports.js';
import {
  nativeAuditEvidence,
  requireNewDispatch,
} from './sacco-reconciliation.js';
import {
  saccoOperations,
  saccoResources,
  saccoPayload,
} from './sacco-catalog.js';
import {
  scopedRescheduleLoan,
  scopedRescheduleRequest,
  verifyReschedule,
} from './sacco-loan-reschedule.js';
import {
  independentOperations,
  independentCommand,
  independentFingerprint,
} from './sacco-approval.js';
interface StaffIdentity {
  tokens: { access_token: string };
  context: { person_id: string; can_administer: boolean };
}
type Authorise = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<StaffIdentity>;
const uuid = { type: 'string', format: 'uuid' } as const;
const string = { type: 'string', maxLength: 500 } as const;
const errorSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['error'],
  properties: {
    error: { type: 'string' },
    fields: { type: 'array', items: { type: 'string' } },
  },
} as const;
const nativeSchema = {
  type: ['object', 'array', 'string', 'null', 'boolean'],
  additionalProperties: true,
} as const;
const obj = (
  properties: Record<string, unknown>,
  required = Object.keys(properties),
) => ({ type: 'object', additionalProperties: false, properties, required });
const id = (value: unknown) => {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
    throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
  return value;
};
const asArray = (v: unknown): Record<string, unknown>[] => {
  if (!Array.isArray(v)) throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return v.map(object);
};
export function registerSacco(
  app: FastifyInstance,
  config: ApiConfig | undefined,
  authorise: Authorise,
) {
  const backend = config ? new Backend(config) : undefined;
  const rpc = (name: string, args: unknown, user: StaffIdentity) => {
    if (!backend) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
    return backend.rpc(name, args, user.tokens.access_token, true);
  };
  const errors = {
    400: errorSchema,
    401: errorSchema,
    403: errorSchema,
    409: errorSchema,
    422: errorSchema,
    502: errorSchema,
    503: errorSchema,
  };
  async function context(user: StaffIdentity, org: string) {
    const c = object(await rpc('sacco_context', { p_org: org }, user));
    if (
      c['person_id'] !== user.context.person_id ||
      !Array.isArray(c['roles']) ||
      !c['roles'].every((r) => typeof r === 'string')
    )
      throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
    const instance = textField(c, 'instance_key'),
      tenant = textField(c, 'tenant_id'),
      version = textField(c, 'version');
    const endpoint = config?.fineractInstances?.[instance];
    if (
      endpoint &&
      createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
        c['endpoint_hash']
    )
      throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
    return { raw: c, roles: c['roles'] as string[], tenant, version, endpoint };
  }
  async function staff(user: StaffIdentity, org: string) {
    const c = await context(user, org);
    if (!config || !c.endpoint)
      throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
    if (!c.raw['link']) throw new ApiError(403, 'FINERACT_RELINK_REQUIRED');
    const link = object(c.raw['link']),
      userId = id(textField(link, 'user_id'));
    const credentials = openFineract(
      textField(link, 'credential'),
      config.cookieKey,
      user.context.person_id,
      org,
      c.version,
      userId,
    );
    const client = new Fineract(c.endpoint, c.tenant, credentials);
    const auth = object(
      await client.request('POST', 'authentication', credentials),
    );
    if (
      auth['authenticated'] !== true ||
      auth['userId'] !== userId ||
      auth['username'] !== credentials.username ||
      !Array.isArray(auth['permissions']) ||
      !auth['permissions'].every((p) => typeof p === 'string') ||
      (auth['permissions'] as string[]).includes('ALL_FUNCTIONS')
    )
      throw new ApiError(403, 'FINERACT_INDIVIDUAL_STAFF_REQUIRED');
    if (c.raw['managed_assignment']) {
      const expected = object(c.raw['managed_assignment']);
      if (
        expected['person_id'] !== user.context.person_id ||
        expected['version'] !== c.version
      )
        throw new ApiError(403, 'SACCO_MANAGED_IDENTITY_CHANGED');
      verifyManagedReconnect(auth, expected);
    }
    return {
      ...c,
      client,
      userId,
      credentials,
      officeId: auth['officeId'],
      staffId: auth['staffId'],
      permissions: auth['permissions'] as string[],
    };
  }
  async function rescheduleScope(
    user: StaffIdentity,
    org: string,
    c: Awaited<ReturnType<typeof staff>>,
    operation: string,
    body: Record<string, unknown>,
    request: unknown,
  ) {
    if (!c.permissions.includes('READ_RESCHEDULELOAN'))
      throw new ApiError(403, 'PERMISSION_DENIED');
    await verifyReschedule(
      (p) => c.client.request('GET', p),
      c.officeId,
      operation,
      body,
      request,
    );
    if (
      operation === 'loan.reschedule.approve' &&
      (await rpc(
        'sacco_reschedule_reviewable',
        { p_org: org, p_reschedule: id(request) },
        user,
      )) !== true
    )
      throw new ApiError(409, 'SACCO_RESCHEDULE_REVIEW_REQUIRED');
  }
  async function independentScope(
    user: StaffIdentity,
    org: string,
    input: Record<string, unknown>,
    c: Awaited<ReturnType<typeof staff>>,
    command: ReturnType<typeof independentCommand>,
  ) {
    const read = (path: string) => c.client.request('GET', path);
    if (command.operation.id === 'loan.reschedule.approve')
      await rescheduleScope(
        user,
        org,
        c,
        command.operation.id,
        command.body,
        input['record'],
      );
    if (command.operation.id === 'member.close') {
      const match = /^clients\/([1-9]\d*)\?command=close$/.exec(command.path);
      if (!match) throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
      const client = object(await read(`clients/${match[1]}`));
      await tellerOfficeScope(read, c.officeId, client['officeId']);
    }
    if (command.operation.id === 'teller.create')
      await tellerOfficeScope(read, c.officeId, command.body['officeId']);
    if (command.operation.id === 'cashier.assign')
      await cashierStaffScope(read, c.officeId, command.body['staffId']);
    if (command.operation.id.startsWith('cashier.')) {
      const match =
        /^tellers\/([1-9]\d*)\/cashiers(?:\/([1-9]\d*)\/(?:allocate|settle))?$/.exec(
          command.path,
        );
      if (!match) throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
      await scopedTeller(
        read,
        c.officeId,
        c.roles,
        c.staffId,
        match[1]!,
        match[2],
      );
    }
  }
  async function approvalQueue(
    user: StaffIdentity,
    org: string,
    c: Awaited<ReturnType<typeof staff>>,
  ) {
    const scope = c.roles.includes('manager')
      ? asArray(await rpc('sacco_approval_scope', { p_org: org }, user))
      : [];
    const local = asArray(
      await rpc(
        'sacco_review',
        { p_org: org, p_action: 'list', p_id: null, p_user: c.userId },
        user,
      ),
    );
    const raw = c.roles.includes('manager')
      ? asArray(await c.client.request('GET', 'makercheckers?includeJson=true'))
      : [];
    const byCommand = new Map(scope.map((s) => [s['command_id'], s]));
    let recovered: Awaited<ReturnType<typeof recoverPendingApprovals>> = [];
    if (
      c.roles.includes('manager') &&
      c.permissions.includes(pendingApprovalPermission) &&
      (c.endpoint?.localTest || config?.fineractGatewayOnly)
    ) {
      try {
        recovered = await recoverPendingApprovals(
          c.client.request.bind(c.client),
          c.permissions,
          raw.filter((item) => !byCommand.has(item['id'])),
          { person: user.context.person_id, engineUser: c.userId },
          (references) =>
            rpc(
              'sacco_pending_approval_recovery',
              {
                p_org: org,
                p_user: c.userId,
                p_version: c.version,
                p_requests: references,
              },
              user,
            ),
        );
      } catch (error) {
        // Failed recovery evidence must not enable an approval or stop
        // unrelated approvals that already have normal receipts.
        app.log.warn(
          { code: error instanceof ApiError ? error.code : 'UNAVAILABLE' },
          'SACCO pending approval recovery unavailable',
        );
      }
    }
    return [
      ...local,
      ...recovered,
      ...raw.flatMap((item) => {
        const bound = byCommand.get(item['id']);
        if (!bound) return [];
        const body =
          typeof item['commandAsJson'] === 'string'
            ? fineractJson(item['commandAsJson'])
            : null;
        const hash = createHash('sha256').update(canonical(body)).digest('hex');
        if (!body || hash !== bound['body_hash']) return [];
        return [
          {
            id: item['id'],
            name: bound['actor_name'],
            operation: bound['operation'],
            status: item['processingResult'],
            date: item['madeOnDate'],
            review_hash: hash,
            values: body,
            can_check:
              bound['fineract_user_id'] !== c.userId &&
              bound['actor_id'] !== user.context.person_id,
          },
        ];
      }),
    ];
  }
  registerMemberAccess(app, config, authorise, { staff, rpc });
  app.get(
    '/api/saccos',
    {
      schema: {
        response: {
          200: {
            type: 'array',
            items: obj({
              id: uuid,
              name: string,
              currency: string,
              time_zone: string,
              instance_key: string,
              tenant_id: string,
              can_work: { type: 'boolean' },
            }),
          },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      return rpc('sacco_list', {}, user);
    },
  );
  app.get<{ Params: { id: string } }>(
    '/api/saccos/:id',
    {
      schema: {
        params: obj({ id: uuid }),
        response: {
          200: obj(
            {
              configured: { type: 'boolean' },
              linked: { type: 'boolean' },
              roles: { type: 'array', items: string },
              username: { type: ['string', 'null'] },
              expected_username: { type: ['string', 'null'] },
              can_reconnect: { type: 'boolean' },
            },
            ['configured', 'linked', 'roles', 'username', 'expected_username'],
          ),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        c = await context(user, request.params.id);
      return {
        configured: !!c.endpoint,
        linked: !!c.raw['link'],
        can_reconnect:
          !c.raw['link'] &&
          object(
            await rpc(
              'sacco_managed_reconnect',
              { p_org: request.params.id, p_action: 'status' },
              user,
            ),
          )['available'] === true,
        roles: c.roles,
        expected_username: c.raw['expected_identity']
          ? textField(object(c.raw['expected_identity']), 'username')
          : null,
        username: c.raw['link']
          ? textField(object(c.raw['link']), 'username')
          : null,
      };
    },
  );
  app.post<{
    Params: { id: string };
    Body: { username: string; password: string; device_id: string };
  }>(
    '/api/saccos/:id/connect',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          username: { type: 'string', minLength: 1, maxLength: 100 },
          password: { type: 'string', minLength: 1, maxLength: 200 },
          device_id: uuid,
        }),
        response: { 200: obj({ id: uuid }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        org = request.params.id,
        c = await context(user, org);
      if (!config || !c.endpoint)
        throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
      const assigned = c.raw['expected_identity']
        ? object(c.raw['expected_identity'])
        : null;
      if (!assigned || request.body.username !== assigned['username'])
        throw new ApiError(403, 'FINERACT_IDENTITY_NOT_ASSIGNED');
      const credentials: FineractCredentials = {
          username: request.body.username,
          password: request.body.password,
        },
        client = new Fineract(c.endpoint, c.tenant, credentials);
      const auth = object(
        await client.request('POST', 'authentication', credentials),
      );
      if (
        auth['authenticated'] !== true ||
        auth['username'] !== credentials.username ||
        auth['userId'] !== assigned['user_id'] ||
        !Array.isArray(auth['permissions']) ||
        auth['permissions'].includes('ALL_FUNCTIONS')
      )
        throw new ApiError(403, 'FINERACT_INDIVIDUAL_STAFF_REQUIRED');
      const userId = id(auth['userId']);
      return rpc(
        'sacco_link',
        {
          p_org: org,
          p_user: userId,
          p_username: credentials.username,
          p_credential: sealFineract(
            credentials,
            config.cookieKey,
            user.context.person_id,
            org,
            c.version,
            userId,
          ),
          p_version: c.version,
          p_device: request.body.device_id,
        },
        user,
      );
    },
  );
  app.post<{ Params: { id: string }; Body: { device_id: string } }>(
    '/api/saccos/:id/reconnect',
    {
      config: { rateLimit: { max: 5, timeWindow: '1 minute' } },
      schema: {
        params: obj({ id: uuid }),
        body: obj({ device_id: uuid }),
        response: { 200: obj({ id: uuid }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        org = request.params.id,
        c = await context(user, org);
      if (!config || !c.endpoint)
        throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
      if (c.raw['link']) {
        await staff(user, org);
        return { id: user.context.person_id };
      }
      const saved = object(
        await rpc(
          'sacco_managed_reconnect',
          { p_org: org, p_action: 'context' },
          user,
        ),
      );
      if (
        saved['person_id'] !== user.context.person_id ||
        saved['version'] !== c.version
      )
        throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
      const nativeUser = textField(saved, 'user_id'),
        credentials = openFineract(
          textField(saved, 'credential'),
          config.cookieKey,
          user.context.person_id,
          org,
          c.version,
          nativeUser,
        ),
        native = new Fineract(c.endpoint, c.tenant, credentials);
      const verified = verifyManagedReconnect(
        await native.request('POST', 'authentication', credentials),
        saved,
      );
      return rpc(
        'sacco_managed_reconnect',
        {
          p_org: org,
          p_action: 'finish',
          p_user: verified.user,
          p_username: verified.username,
          p_version: c.version,
          p_device: request.body.device_id,
        },
        user,
      );
    },
  );
  app.post<{ Params: { id: string }; Body: { device_id: string } }>(
    '/api/saccos/:id/disconnect',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({ device_id: uuid }),
        response: { 200: obj({ id: uuid }), ...errors },
      },
    },
    async (request, reply) =>
      rpc(
        'sacco_unlink',
        { p_org: request.params.id, p_device: request.body.device_id },
        await authorise(request, reply),
      ),
  );
  app.get<{ Params: { id: string } }>(
    '/api/saccos/:id/catalog',
    {
      schema: {
        params: obj({ id: uuid }),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const c = await staff(await authorise(request, reply), request.params.id);
      return {
        resources: Object.entries(saccoResources)
          .filter(
            ([key, r]) =>
              r.roles.some((role) => c.roles.includes(role)) &&
              (key !== 'loan-reschedules' ||
                c.permissions.includes('READ_RESCHEDULELOAN')),
          )
          .map(([key, r]) => ({
            id: key,
            label: r.label,
            detail: !!r.detail,
            template: !!r.template,
            page: !!r.page,
          })),
        operations: saccoOperations
          .filter(
            (op) =>
              op.roles.some((role) => c.roles.includes(role)) &&
              (op.checker || c.permissions.includes(op.permission)) &&
              (!op.id.startsWith('loan.reschedule.') ||
                c.permissions.includes('READ_RESCHEDULELOAN')),
          )
          .map(({ id, label, resource, fields, target, subTarget, quote }) => ({
            id,
            label,
            resource,
            fields,
            target,
            sub_target: subTarget ?? false,
            quote: quote ?? false,
          })),
      };
    },
  );
  app.get<{
    Params: { id: string; resource: string };
    Querystring: {
      record?: string;
      template?: string;
      offset?: string;
      client?: string;
      product?: string;
      search?: string;
      from?: string;
      to?: string;
      office?: string;
      operation?: 'member.close';
    };
  }>(
    '/api/saccos/:id/records/:resource',
    {
      schema: {
        params: obj({ id: uuid, resource: string }),
        querystring: obj(
          {
            record: string,
            template: { type: 'string', enum: ['true'] },
            operation: { type: 'string', enum: ['member.close'] },
            offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,6})$' },
            client: string,
            product: string,
            search: { type: 'string', maxLength: 100 },
            from: { type: 'string', format: 'date' },
            to: { type: 'string', format: 'date' },
            office: string,
          },
          [],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        c = await staff(user, request.params.id),
        r = saccoResources[request.params.resource],
        q = request.query;
      if (!r || !r.roles.some((role) => c.roles.includes(role)))
        throw new ApiError(403, 'PERMISSION_DENIED');
      if (request.params.resource === 'approvals') {
        const queue = await approvalQueue(user, request.params.id, c);
        if (q.record) {
          const found = queue.find((item) => item.id === q.record);
          if (!found) throw new ApiError(404, 'SACCO_APPROVAL_NOT_AVAILABLE');
          return found;
        }
        return { pageItems: queue, totalFilteredRecords: String(queue.length) };
      }
      if (request.params.resource === 'tellers') {
        const read = (path: string) => c.client.request('GET', path);
        if (q.record)
          return (
            await scopedTeller(
              read,
              c.officeId,
              c.roles,
              c.staffId,
              id(q.record),
            )
          ).teller;
        const office = q.office ?? id(c.officeId);
        await tellerOfficeScope(read, c.officeId, office);
        return asArray(await read(`tellers?officeId=${id(office)}`)).filter(
          (row) => row['officeId'] === office,
        );
      }
      if (request.params.resource === 'loan-reschedules') {
        if (!c.permissions.includes('READ_RESCHEDULELOAN'))
          throw new ApiError(403, 'PERMISSION_DENIED');
        const read = (path: string) => c.client.request('GET', path);
        if (q.template) return read('rescheduleloans/template');
        if (q.record)
          return scopedRescheduleRequest(read, c.officeId, q.record);
        const loanId = id(q.search);
        await scopedRescheduleLoan(read, c.officeId, loanId);
        return asArray(await read(`rescheduleloans?loanId=${loanId}`)).filter(
          (row) => row['loanId'] === loanId,
        );
      }
      if (request.params.resource === 'reports') {
        return asArray(await c.client.request('GET', r.path)).filter(
          (row) =>
            typeof row['reportName'] === 'string' &&
            row['reportName'] !== cashierCashReport.name &&
            row['reportName'] !== cashCustodyReport.name &&
            !cashierDayReports.some(({ name }) => name === row['reportName']) &&
            row['reportName'] !== cashPostingQueueReport.name &&
            row['reportName'] !== cashJournalReport.name &&
            !cashCloseReports.some(({ name }) => name === row['reportName']) &&
            row['reportName'] !== pendingApprovalReport.name &&
            reportRoleAllowed(c.roles, String(row['reportCategory'] ?? '')) &&
            c.permissions.some((p) =>
              [
                `READ_${row['reportName']}`,
                'REPORTING_SUPER_USER',
                'ALL_FUNCTIONS_READ',
              ].includes(p),
            ),
        );
      }
      let path = q.template ? r.template : q.record ? r.detail : r.path;
      if (!path) throw new ApiError(400, 'INVALID_SACCO_OPERATION');
      if (request.params.resource === 'dividends') {
        if (!q.product) throw new ApiError(400, 'SACCO_PRODUCT_REQUIRED');
        if (q.record)
          return saccoDividendRecord(
            (path) => c.client.request('GET', path),
            q.product,
            q.record,
            q.offset ?? '0',
          );
        path = path.replace('{product}', id(q.product));
      }
      if (q.record) path = path.replace('{id}', id(q.record));
      const params = new URLSearchParams();
      if (q.operation) {
        if (
          request.params.resource !== 'members' ||
          !q.template ||
          !c.roles.includes('manager') ||
          !c.permissions.includes('CLOSE_CLIENT')
        )
          throw new ApiError(403, 'PERMISSION_DENIED');
        params.set('commandParam', 'close');
      }
      if (r.page && !q.record && !q.template) {
        params.set('limit', '50');
        params.set('offset', q.offset ?? '0');
      }
      if (q.client) params.set('clientId', id(q.client));
      if (q.product && request.params.resource !== 'dividends')
        params.set('productId', id(q.product));
      if (q.search && request.params.resource === 'members')
        params.set('displayName', q.search);
      if (request.params.resource === 'journals') {
        if (!q.from || !q.to || q.from > q.to || !q.office)
          throw new ApiError(400, 'SACCO_REPORT_PERIOD_REQUIRED');
        params.set('fromDate', q.from);
        params.set('toDate', q.to);
        params.set('officeId', id(q.office));
        params.set('dateFormat', 'yyyy-MM-dd');
        params.set('locale', 'en');
      }
      const suffix = params.toString();
      return c.client.request(
        'GET',
        path + (suffix ? (path.includes('?') ? '&' : '?') + suffix : ''),
      );
    },
  );
  async function countContext(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
  ) {
    const c = await staff(user, org);
    if (
      !c.permissions.includes('READ_REPORT') ||
      !c.permissions.some((p) =>
        [
          `READ_${cashierCashReport.name}`,
          'REPORTING_SUPER_USER',
          'ALL_FUNCTIONS_READ',
        ].includes(p),
      )
    )
      throw new ApiError(403, 'PERMISSION_DENIED');
    const read = (path: string) => c.client.request('GET', path);
    const scope = await scopedTeller(
      read,
      c.officeId,
      c.roles,
      c.staffId,
      teller,
      cashier,
    );
    return { c, read, assignment: scope.cashier };
  }
  app.get<{
    Params: {
      id: string;
      teller: string;
      cashier: string;
      source: string;
      transaction: string;
    };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/custody/:source/:transaction',
    {
      schema: {
        params: obj({
          id: uuid,
          teller: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          cashier: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          source: { type: 'string', enum: ['savings', 'loan'] },
          transaction: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
        }),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const p = request.params;
      const user = await authorise(request, reply);
      const { c } = await countContext(user, p.id, p.teller, p.cashier);
      const evidence = await readCashCustody(
        (method, path, body, key) => c.client.request(method, path, body, key),
        c.permissions,
        p.source,
        p.transaction,
        p.cashier,
      );
      scopedCashCustody(evidence, c.roles, c.userId, c.staffId);
      const operation = (
        {
          DEPOSIT: 'savings.deposit',
          WITHDRAWAL: 'savings.withdraw',
          DISBURSE: 'loan.disburse',
          REPAYMENT: 'loan.repay',
        } as Record<string, string>
      )[evidence.action];
      if (!operation) throw new ApiError(409, 'SACCO_CASH_CUSTODY_UNVERIFIED');
      const admission = object(
        await rpc(
          'sacco_custody_admission',
          {
            p_org: p.id,
            p_user: c.userId,
            p_audit: evidence.audit,
            p_maker: evidence.maker,
            p_operation: operation,
            p_account: evidence.account,
            p_day: evidence.day,
            p_teller: p.teller,
            p_cashier: p.cashier,
            p_staff: evidence.drawer_staff,
          },
          user,
        ),
      );
      const status = admission['status'];
      if (
        typeof status !== 'string' ||
        ![
          'matched',
          'other_drawer',
          'unavailable',
          'ambiguous',
          'conflict',
        ].includes(status)
      )
        throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
      return { ...evidence, admission_status: status };
    },
  );
  async function countBook(
    org: string,
    teller: string,
    cashier: string,
    c: Awaited<ReturnType<typeof staff>>,
    read: (path: string) => Promise<unknown>,
    assignment: unknown,
    currency: string,
    digits: number,
  ) {
    const row = object(assignment);
    return cashCountEvidence(
      {
        organisation: org,
        version: c.version,
        endpoint_hash: textField(c.raw, 'endpoint_hash'),
        teller,
        cashier,
        staff: id(row['staffId']),
        currency,
        digits,
      },
      assignment,
      await readCashierCash(
        read,
        c.permissions,
        teller,
        cashier,
        currency,
        '0',
      ),
    );
  }
  const countParams = obj({
    id: uuid,
    teller: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
    cashier: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
  });
  function dailyDrawer(assignment: unknown) {
    const drawer = object(assignment);
    const day = cashAssignmentDate(drawer['startDate']);
    if (
      day !== cashAssignmentDate(drawer['endDate']) ||
      drawer['isFullDay'] !== true
    )
      throw new ApiError(422, 'SACCO_DAILY_ASSIGNMENT_REQUIRED');
    return { day, staffId: id(drawer['staffId']) };
  }
  async function dayContext(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
    current?: Awaited<ReturnType<typeof countContext>>,
  ) {
    const { c, assignment, read } =
      current ?? (await countContext(user, org, teller, cashier));
    if (!c.roles.includes('manager') || !allowedCashierDayReport(c.permissions))
      throw new ApiError(403, 'PERMISSION_DENIED');
    const { day, staffId } = dailyDrawer(assignment);
    let canControl = false;
    if (
      (c.endpoint?.localTest || config?.fineractGatewayOnly) &&
      c.permissions.includes(`READ_${cashPostingQueueReport.name}`)
    ) {
      const officeId = id(c.officeId);
      const office = object(await read(`offices/${officeId}`));
      canControl =
        office['id'] === officeId &&
        office['parentId'] == null &&
        (office['hierarchy'] === '.' ||
          office['hierarchy'] === `.${officeId}.`);
    }
    const control = async (
      action: 'status' | 'start' | 'release',
      reference?: string,
    ) =>
      object(
        await rpc(
          'sacco_cash_review_control',
          {
            p_org: org,
            p_user: c.userId,
            p_version: c.version,
            p_teller: teller,
            p_cashier: cashier,
            p_day: day,
            p_action: action,
            ...(reference ? { p_id: reference } : {}),
          },
          user,
        ),
      );
    const request = c.client.request.bind(c.client);
    return { c, request, day, staffId, canControl, control };
  }
  function cashHoldFingerprint(
    org: string,
    version: string,
    hold: unknown,
    evidence: string,
    journal?: string,
  ) {
    return createHash('sha256')
      .update(
        canonical([
          org,
          version,
          hold,
          evidence,
          ...(journal ? [journal] : []),
        ]),
      )
      .digest('hex');
  }

  async function heldDayReview(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
    currency: string,
    ctx: Awaited<ReturnType<typeof dayContext>>,
  ) {
    const { c, request: engine, day, staffId, canControl, control } = ctx;
    const before = await control('status');
    const { rows, hasPostingOffice } = await readCashierDayRows(
      engine,
      c.permissions,
      cashier,
      currency,
    );
    const { journal_movements, ...review } = await reviewCashierDay(
      { teller, cashier, staff: staffId, currency, day },
      rows,
      (items) =>
        rpc(
          'sacco_cashier_day_evidence',
          {
            p_org: org,
            p_user: c.userId,
            p_teller: teller,
            p_cashier: cashier,
            p_staff: staffId,
            p_day: day,
            p_items: items,
          },
          user,
        ),
      hasPostingOffice,
    );
    const cashJournal =
      canControl &&
      hasPostingOffice &&
      c.permissions.includes(`READ_${cashJournalReport.name}`)
        ? await readCashJournalEvidence(
            engine,
            day,
            currency,
            journal_movements,
          )
        : null;
    const pending =
      canControl && before['status'] === 'held'
        ? await readCashPostingQueue(engine, c.permissions)
        : null;
    const after = await control('status');
    const heldSnapshot =
      pending === '0' &&
      after['status'] === 'held' &&
      before['id'] === after['id'];
    return {
      ...review,
      evidence_available: true,
      cash_journal: cashJournal,
      hold: after,
      can_control_hold: canControl,
      held_evidence_hash: heldSnapshot
        ? cashHoldFingerprint(
            org,
            c.version,
            after['id'],
            review.evidence_hash,
            cashJournal?.evidence_hash,
          )
        : null,
    };
  }
  function cashierClose(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
    ctx: Awaited<ReturnType<typeof dayContext>>,
  ) {
    // Activation in hosted tenants needs acceptance of all ordinary
    // post-cutoff operations and a verified native administration perimeter.
    const contract = allowedCashCloseReport(ctx.c.permissions);
    if (!ctx.canControl || !ctx.c.endpoint?.localTest || !contract) return null;
    const finalise = async (proof: Record<string, unknown> = {}) =>
      object(
        await rpc(
          'sacco_cashier_day_close',
          {
            p_org: org,
            p_user: ctx.c.userId,
            p_version: ctx.c.version,
            p_teller: teller,
            p_cashier: cashier,
            p_day: ctx.day,
            ...proof,
          },
          user,
        ),
      );
    return { finalise, contract };
  }

  function closeLedgerReady(review: Awaited<ReturnType<typeof heldDayReview>>) {
    const journal = review.cash_journal;
    return (
      review.held_evidence_hash !== null &&
      review.unresolved.length === 0 &&
      journal?.mapping_ready === true &&
      journal.exceptions.length === 0 &&
      journal.unmatched_transfers === 0 &&
      journal.unmatched_portfolio === 0
    );
  }
  async function institutionCashCloseProof(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
    currency: string,
    ctx: Awaited<ReturnType<typeof dayContext>>,
    contract: NonNullable<ReturnType<typeof allowedCashCloseReport>>,
    review: Awaited<ReturnType<typeof heldDayReview>>,
  ) {
    if (!closeLedgerReady(review)) return { status: 'cash_evidence' as const };
    const coverage = await readCashCloseEvidence(
      ctx.request,
      ctx.day,
      currency,
      contract,
    );
    if (coverage.status !== 'complete') return { status: coverage.status };
    const drawers = coverage.drawers ?? [
      { teller, cashier, staff: ctx.staffId },
    ];
    if (
      !drawers.some(
        (d) =>
          d.teller === teller &&
          d.cashier === cashier &&
          d.staff === ctx.staffId,
      )
    )
      return { status: 'drawer_scope' as const };

    const reviewed = await Promise.all(
      drawers.map(async (drawer) => {
        const activeDrawer = drawer.cashier === cashier;
        const counts = object(
          await rpc(
            'sacco_held_cash_review',
            {
              p_org: org,
              p_user: ctx.c.userId,
              p_version: ctx.c.version,
              p_teller: drawer.teller,
              p_cashier: drawer.cashier,
              p_day: ctx.day,
              p_drawer_staff: drawer.staff,
              p_staff: ctx.c.staffId ?? null,
              p_action: 'read',
            },
            user,
          ),
        );
        if (
          counts['status'] !== 'counts_agree' ||
          typeof counts['digits'] !== 'number' ||
          typeof counts['hold_id'] !== 'string' ||
          counts['currency'] !== currency ||
          (activeDrawer && counts['hold_id'] !== review.hold['id'])
        )
          return { status: 'counts' as const, cashier: drawer.cashier };
        // Earlier drawers were counted under their own holds. Re-read each book
        // while the final institution-wide hold is active.
        const current = activeDrawer
          ? review
          : await heldDayReview(
              user,
              org,
              drawer.teller,
              drawer.cashier,
              currency,
              { ...ctx, staffId: drawer.staff },
            );
        if (
          !closeLedgerReady(current) ||
          current.hold['id'] !== review.hold['id'] ||
          current.cash_journal?.evidence_hash !==
            review.cash_journal?.evidence_hash
        )
          return { status: 'cash_evidence' as const, cashier: drawer.cashier };
        const hash = cashHoldFingerprint(
          org,
          ctx.c.version,
          counts['hold_id'],
          current.evidence_hash,
          current.cash_journal?.evidence_hash,
        );
        if (
          hash !== counts['evidence_hash'] ||
          fineractMinor(current.confirmed_subtotal, counts['digits']) !==
            counts['count_minor']
        )
          return { status: 'counts' as const, cashier: drawer.cashier };
        return {
          status: 'complete' as const,
          proof: { ...drawer, hold: counts['hold_id'], hash },
        };
      }),
    );
    const failure = reviewed.find((item) => item.status !== 'complete');
    if (failure) return { status: failure.status, cashier: failure.cashier };
    const fresh = await readCashCloseEvidence(
      ctx.request,
      ctx.day,
      currency,
      contract,
    );
    const pending = await readCashPostingQueue(ctx.request, ctx.c.permissions);
    const hold = await ctx.control('status');
    if (
      fresh.status !== 'complete' ||
      fresh.hash !== coverage.hash ||
      pending !== '0' ||
      hold['id'] !== review.hold['id'] ||
      hold['status'] !== 'held'
    )
      return { status: 'cash_evidence' as const };
    return {
      status: 'complete' as const,
      native: coverage.hash,
      drawers: reviewed.flatMap((item) =>
        item.status === 'complete' ? [item.proof] : [],
      ),
    };
  }

  app.get<{
    Params: { id: string; teller: string; cashier: string };
    Querystring: { currency: string };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/day-review',
    {
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        params: countParams,
        querystring: obj({
          currency: { type: 'string', pattern: '^[A-Z]{3}$' },
        }),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      const { id: org, teller, cashier } = request.params;
      const { currency } = request.query;
      const ctx = await dayContext(user, org, teller, cashier);
      const close = cashierClose(user, org, teller, cashier, ctx);
      const receipt = await close?.finalise();
      if (receipt?.['closed'] === true)
        return { day: ctx.day, currency, closed: true, receipt };
      try {
        const review = await heldDayReview(
          user,
          org,
          teller,
          cashier,
          currency,
          ctx,
        );
        if (!close) return review;
        const proof = await institutionCashCloseProof(
          user,
          org,
          teller,
          cashier,
          currency,
          ctx,
          close.contract,
          review,
        );
        return {
          ...review,
          close_status: proof.status,
          ...(proof.cashier ? { close_cashier: proof.cashier } : {}),
        };
      } catch (error) {
        if (!ctx.canControl) throw error;
        const hold = await ctx.control('status');
        if (hold['status'] !== 'held') throw error;
        // A report can fail while the posting hold is still active. Keep the
        // scoped manager's release control available without any stale figures.
        return {
          day: ctx.day,
          currency,
          hold,
          can_control_hold: true,
          evidence_available: false,
          coverage_complete: false,
          closed: false,
        };
      }
    },
  );
  app.post<{
    Params: { id: string; teller: string; cashier: string };
    Body: {
      action: 'start' | 'release' | 'close';
      id: string;
      currency?: string;
      evidence_hash?: string;
    };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/day-review',
    {
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        params: countParams,
        body: obj(
          {
            action: { type: 'string', enum: ['start', 'release', 'close'] },
            id: uuid,
            currency: { type: 'string', pattern: '^[A-Z]{3}$' },
            evidence_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
          ['id', 'action'],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      const { id: org, teller, cashier } = request.params;
      const { action, id: reference } = request.body;
      const ctx = await dayContext(user, org, teller, cashier);
      const { c, request: engine, canControl, control } = ctx;
      if (!canControl) throw new ApiError(403, 'PERMISSION_DENIED');
      if (action === 'release') return control('release', reference);
      const close = cashierClose(user, org, teller, cashier, ctx);
      if (action === 'close') {
        if (!close) throw new ApiError(403, 'PERMISSION_DENIED');
        const { currency, evidence_hash } = request.body;
        if (!currency || !evidence_hash)
          throw new ApiError(400, 'INVALID_SACCO_FIELDS');
        const existing = await close.finalise();
        if (existing['closed'] === true) return existing;
        const review = await heldDayReview(
          user,
          org,
          teller,
          cashier,
          currency,
          ctx,
        );
        if (
          !closeLedgerReady(review) ||
          review.hold['id'] !== reference ||
          review.held_evidence_hash !== evidence_hash
        )
          throw new ApiError(409, 'SACCO_CASH_CLOSE_INCOMPLETE');
        const proof = await institutionCashCloseProof(
          user,
          org,
          teller,
          cashier,
          currency,
          ctx,
          close.contract,
          review,
        );
        if (!proof.drawers || !proof.native)
          throw new ApiError(409, 'SACCO_CASH_CLOSE_INCOMPLETE');
        return close.finalise({
          p_hold: reference,
          p_hash: evidence_hash,
          p_native: proof.native,
          p_drawers: proof.drawers,
        });
      }
      if ((await close?.finalise())?.['closed'] === true)
        throw new ApiError(409, 'SACCO_POSTING_CUTOFF');
      if ((await readCashPostingQueue(engine, c.permissions)) !== '0')
        return { status: 'unsettled' };
      const started = await control('start', reference);
      if (started['status'] !== 'held' || started['id'] !== reference)
        return started;
      try {
        // A maker request may have queued between the first native read and
        // acquiring the admission lock. Release rather than strand the queue.
        if ((await readCashPostingQueue(engine, c.permissions)) === '0')
          return await control('status');
      } catch (error) {
        // Expiration limits the impact if the release acknowledgement is lost.
        await control('release', reference).catch(() => undefined);
        throw error;
      }
      await control('release', reference);
      return { status: 'unsettled' };
    },
  );
  async function heldCountContext(
    user: StaffIdentity,
    org: string,
    teller: string,
    cashier: string,
  ) {
    const native = await countContext(user, org, teller, cashier);
    const { c, assignment } = native;
    const { day, staffId } = dailyDrawer(assignment);
    const heldCount = (args: Record<string, unknown>) =>
      rpc(
        'sacco_held_cash_review',
        {
          p_org: org,
          p_user: c.userId,
          p_version: c.version,
          p_teller: teller,
          p_cashier: cashier,
          p_day: day,
          p_drawer_staff: staffId,
          p_staff: typeof c.staffId === 'string' ? c.staffId : null,
          ...args,
        },
        user,
      );
    return { native, heldCount };
  }
  app.get<{ Params: { id: string; teller: string; cashier: string } }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/day-count',
    {
      schema: {
        params: countParams,
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      const { id: org, teller, cashier } = request.params;
      const { heldCount } = await heldCountContext(user, org, teller, cashier);
      return heldCount({ p_action: 'read' });
    },
  );
  app.post<{
    Params: { id: string; teller: string; cashier: string };
    Body: {
      id: string;
      action: 'save' | 'count' | 'recount';
      amount?: string;
      currency?: string;
      evidence_hash?: string;
    };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/day-count',
    {
      config: { rateLimit: { max: 15, timeWindow: '1 minute' } },
      schema: {
        params: countParams,
        body: obj(
          {
            id: uuid,
            action: { type: 'string', enum: ['save', 'count', 'recount'] },
            amount: {
              type: 'string',
              pattern: '^(0|[1-9][0-9]{0,18})(\\.[0-9]{1,6})?$',
            },
            currency: { type: 'string', pattern: '^[A-Z]{3}$' },
            evidence_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
          ['id', 'action'],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      const { id: org, teller, cashier } = request.params;
      const b = request.body;
      const { native, heldCount } = await heldCountContext(
        user,
        org,
        teller,
        cashier,
      );
      const args = { p_action: b.action, p_hold: b.id };
      if (b.action !== 'save') {
        if (
          b.amount === undefined ||
          b.currency !== undefined ||
          b.evidence_hash !== undefined
        )
          throw new ApiError(400, 'INVALID_SACCO_FIELDS');
        if (b.action === 'count')
          return heldCount({ ...args, p_amount: b.amount });
      } else if (!b.currency || !b.evidence_hash || b.amount !== undefined) {
        throw new ApiError(400, 'INVALID_SACCO_FIELDS');
      }
      const ctx = await dayContext(user, org, teller, cashier, native);
      if (!ctx.canControl) throw new ApiError(403, 'PERMISSION_DENIED');
      let currency = b.currency;
      let expectedHash = b.evidence_hash;
      if (b.action === 'recount') {
        const existing = object(
          await heldCount({ p_action: 'read', p_hold: b.id }),
        );
        if (
          ['counts_agree', 'counts_differ'].includes(String(existing['status']))
        )
          return heldCount({ ...args, p_amount: b.amount });
        if (existing['can_recount'] !== true)
          throw new ApiError(409, 'SACCO_HELD_COUNT_UNAVAILABLE');
        currency = textField(existing, 'currency');
        expectedHash = textField(existing, 'evidence_hash');
      }
      const review = await heldDayReview(
        user,
        org,
        teller,
        cashier,
        currency!,
        ctx,
      );
      const hash = review.held_evidence_hash;
      if (!hash || review.hold['id'] !== b.id || hash !== expectedHash)
        throw new ApiError(409, 'SACCO_CASH_COUNT_CHANGED');
      return heldCount({
        ...args,
        p_snapshot: {
          hash,
          currency,
          subtotal: review.confirmed_subtotal,
          unresolved: review.unresolved.length,
        },
        ...(b.action === 'recount' ? { p_amount: b.amount } : {}),
      });
    },
  );
  app.get<{
    Params: { id: string; teller: string; cashier: string };
    Querystring: { offset?: string };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/counts',
    {
      schema: {
        params: countParams,
        querystring: obj(
          { offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,6})$' } },
          [],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        p = request.params,
        { c } = await countContext(user, p.id, p.teller, p.cashier);
      return rpc(
        'sacco_cash_counts',
        {
          p_org: p.id,
          p_user: c.userId,
          p_action: 'list',
          p_teller: p.teller,
          p_cashier: p.cashier,
          p_reviewer_staff: typeof c.staffId === 'string' ? c.staffId : null,
          p_offset: Number(request.query.offset ?? '0'),
        },
        user,
      );
    },
  );
  app.post<{
    Params: { id: string; teller: string; cashier: string };
    Body: {
      action: 'submit' | 'verify' | 'reject';
      id: string;
      note: string;
      physical?: string;
      currency?: string;
      digits?: number;
      review_hash?: string;
    };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers/:cashier/counts',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        params: countParams,
        body: obj(
          {
            action: { type: 'string', enum: ['submit', 'verify', 'reject'] },
            id: uuid,
            note: { type: 'string', minLength: 1, maxLength: 500 },
            physical: {
              type: 'string',
              maxLength: 40,
              pattern: '^(0|[1-9][0-9]{0,29})(\\.[0-9]{1,6})?$',
            },
            currency: { type: 'string', pattern: '^[A-Z]{3}$' },
            digits: { type: 'integer', minimum: 0, maximum: 6 },
            review_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
          ['action', 'id', 'note'],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        p = request.params,
        b = request.body,
        { c, read, assignment } = await countContext(
          user,
          p.id,
          p.teller,
          p.cashier,
        );
      const base = {
        p_org: p.id,
        p_user: c.userId,
        p_action: b.action,
        p_teller: p.teller,
        p_cashier: p.cashier,
        p_id: b.id,
        p_note: b.note,
        p_reviewer_staff: typeof c.staffId === 'string' ? c.staffId : null,
      };
      async function persist(args: Record<string, unknown>) {
        await rpc('sacco_cash_counts', args, user);
        const records = asArray(
          await rpc('sacco_cash_counts', { ...base, p_action: 'get' }, user),
        );
        if (!records[0])
          throw new ApiError(409, 'SACCO_CASH_COUNT_NOT_CONFIRMED');
        return records[0];
      }
      if (b.action === 'submit') {
        if (
          b.currency === undefined ||
          b.digits === undefined ||
          b.physical === undefined ||
          b.review_hash !== undefined
        )
          throw new ApiError(400, 'INVALID_SACCO_FIELDS');
        if (
          typeof c.staffId !== 'string' ||
          object(assignment)['staffId'] !== c.staffId
        )
          throw new ApiError(403, 'SACCO_OWN_CASHIER_REQUIRED');
        const book = await countBook(
            p.id,
            p.teller,
            p.cashier,
            c,
            read,
            assignment,
            b.currency,
            b.digits,
          ),
          counted = physicalCash(b.physical, b.digits);
        cashCountAmounts(book.totals['expected']!, counted);
        return persist({ ...base, p_book: book, p_counted: counted });
      }
      if (!c.roles.includes('manager'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      if (
        b.review_hash === undefined ||
        b.currency !== undefined ||
        b.digits !== undefined ||
        (b.action === 'reject' && b.physical !== undefined)
      )
        throw new ApiError(400, 'INVALID_SACCO_FIELDS');
      const rows = asArray(
          await rpc('sacco_cash_counts', { ...base, p_action: 'get' }, user),
        ),
        record = rows[0];
      if (!record) throw new ApiError(404, 'SACCO_CASH_COUNT_NOT_AVAILABLE');
      if (b.action === 'reject')
        return persist({ ...base, p_review_hash: b.review_hash });
      const digits = record['digits'];
      if (typeof digits !== 'number' || b.physical === undefined)
        throw new ApiError(400, 'INVALID_SACCO_FIELDS');
      if (['verified', 'rejected'].includes(String(record['status'])))
        return persist({
          ...base,
          p_counted: physicalCash(b.physical, digits),
          p_review_hash: b.review_hash,
        });
      const book = await countBook(
          p.id,
          p.teller,
          p.cashier,
          c,
          read,
          assignment,
          textField(record, 'currency'),
          digits,
        ),
        counted = physicalCash(b.physical, digits);
      if (!sameCashEvidence(book, record['book']))
        throw new ApiError(409, 'SACCO_CASH_COUNT_CHANGED');
      if (
        textField(record, 'variance_minor') !== '0' ||
        textField(record, 'counted_minor') !== counted
      )
        throw new ApiError(409, 'SACCO_CASH_COUNT_VARIANCE');
      return persist({
        ...base,
        p_book: book,
        p_counted: counted,
        p_review_hash: b.review_hash,
      });
    },
  );
  app.get<{
    Params: { id: string; teller: string };
    Querystring: { cashier?: string; currency?: string; offset?: string };
  }>(
    '/api/saccos/:id/tellers/:teller/cashiers',
    {
      schema: {
        params: obj({
          id: uuid,
          teller: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
        }),
        querystring: obj(
          {
            cashier: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
            currency: { type: 'string', pattern: '^[A-Z]{3}$' },
            offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,6})$' },
          },
          [],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const c = await staff(await authorise(request, reply), request.params.id),
        teller = request.params.teller,
        q = request.query;
      const read = (path: string) => c.client.request('GET', path);
      const scope = await scopedTeller(
        read,
        c.officeId,
        c.roles,
        c.staffId,
        teller,
        q.cashier,
      );
      if (q.cashier) {
        if (!q.currency) throw new ApiError(400, 'SACCO_CURRENCY_REQUIRED');
        const result = await readCashierCash(
          read,
          c.permissions,
          teller,
          q.cashier,
          q.currency,
          q.offset ?? '0',
        );
        return {
          ...result,
          assignment: scope.cashier,
          currency: q.currency,
          can_record_count:
            typeof c.staffId === 'string' &&
            scope.cashier?.['staffId'] === c.staffId,
          can_review_cash_day:
            c.roles.includes('manager') &&
            Boolean(allowedCashierDayReport(c.permissions)),
        };
      }
      const listed = object(await read(`tellers/${teller}/cashiers`));
      if (listed['tellerId'] !== teller)
        throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
      const cashiers = asArray(listed['cashiers']).filter(
        (row) =>
          row['tellerId'] === teller &&
          (c.roles.includes('manager') ||
            (typeof c.staffId === 'string' && row['staffId'] === c.staffId)),
      );
      return { teller: scope.teller, cashiers };
    },
  );
  async function reportingContext(
    user: StaffIdentity,
    org: string,
    report: string,
  ) {
    const c = await staff(user, org);
    if (
      !c.roles.some((role) =>
        ['manager', 'accountant', 'loan_officer'].includes(role),
      )
    )
      throw new ApiError(403, 'PERMISSION_DENIED');
    const raw = object(await c.client.request('GET', `reports/${id(report)}`));
    if (
      [
        cashierCashReport.name,
        cashCustodyReport.name,
        ...cashierDayReports.map(({ name }) => name),
        cashPostingQueueReport.name,
        cashJournalReport.name,
        ...cashCloseReports.map(({ name }) => name),
        pendingApprovalReport.name,
      ].some((name) => name === raw['reportName'])
    )
      throw new ApiError(403, 'PERMISSION_DENIED');
    const definition = reportDefinition(raw, c.permissions);
    if (!reportRoleAllowed(c.roles, definition.category))
      throw new ApiError(403, 'PERMISSION_DENIED');
    return { c, definition };
  }
  app.get<{ Params: { id: string; report: string } }>(
    '/api/saccos/:id/reports/:report',
    {
      schema: {
        params: obj({
          id: uuid,
          report: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
        }),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) =>
      (
        await reportingContext(
          await authorise(request, reply),
          request.params.id,
          request.params.report,
        )
      ).definition,
  );
  for (const format of ['json', 'pdf'] as const) {
    app.post<{
      Params: { id: string; report: string };
      Body: { parameters: Record<string, string> };
    }>(
      `/api/saccos/:id/reports/:report/${format}`,
      {
        schema: {
          params: obj({
            id: uuid,
            report: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          }),
          body: obj({
            parameters: {
              type: 'object',
              maxProperties: 25,
              additionalProperties: { type: 'string', maxLength: 64 },
            },
          }),
          response: {
            200:
              format === 'pdf'
                ? { type: 'string', format: 'binary' }
                : { type: 'object', additionalProperties: true },
            ...errors,
          },
        },
      },
      async (request, reply) => {
        const { c, definition } = await reportingContext(
          await authorise(request, reply),
          request.params.id,
          request.params.report,
        );
        const parameters = request.body.parameters;
        const result = nativeReportResult(
          definition,
          parameters,
          await c.client.request(
            'GET',
            nativeReportPath(definition, parameters),
          ),
        );
        if (format === 'json') return result;
        const pdf = await renderNativeReport(result, request.params.id);
        return reply
          .header('Content-Type', 'application/pdf')
          .header(
            'Content-Disposition',
            'attachment; filename="yapesa-accounting-report.pdf"',
          )
          .send(pdf);
      },
    );
  }
  app.get<{ Params: { id: string }; Querystring: { offset?: string } }>(
    '/api/saccos/:id/reconciliation',
    {
      schema: {
        params: obj({ id: uuid }),
        querystring: obj(
          { offset: { type: 'string', pattern: '^(0|[1-9][0-9]{0,6})$' } },
          [],
        ),
        response: { 200: nativeSchema, ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        c = await staff(user, request.params.id);
      return rpc(
        'sacco_reconciliation',
        {
          p_org: request.params.id,
          p_user: c.userId,
          p_action: 'list',
          p_offset: Number(request.query.offset ?? '0'),
        },
        user,
      );
    },
  );
  app.get<{ Params: { id: string; audit: string } }>(
    '/api/saccos/:id/reconciliation/audits/:audit',
    {
      schema: {
        params: obj({
          id: uuid,
          audit: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
        }),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const c = await staff(await authorise(request, reply), request.params.id);
      if (!c.permissions.includes('READ_AUDIT'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      return nativeAuditEvidence(
        await c.client.request('GET', `audits/${id(request.params.audit)}`),
        request.params.audit,
      );
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      id: string;
      action: 'prepare' | 'decide';
      kind?: string;
      request?: string;
      audit: string;
      evidence_hash: string;
      review_hash?: string;
      approved?: boolean;
      note: string;
    };
  }>(
    '/api/saccos/:id/reconciliation',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj(
          {
            id: uuid,
            action: { type: 'string', enum: ['prepare', 'decide'] },
            kind: { type: 'string', enum: ['command', 'independent'] },
            request: uuid,
            audit: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
            evidence_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            review_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            approved: { type: 'boolean' },
            note: { type: 'string', minLength: 1, maxLength: 500 },
          },
          ['id', 'action', 'audit', 'evidence_hash', 'note'],
        ),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        org = request.params.id,
        c = await staff(user, org),
        b = request.body;
      if (!c.permissions.includes('READ_AUDIT'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      if (
        b.action === 'prepare' &&
        (!b.kind ||
          !b.request ||
          b.review_hash !== undefined ||
          b.approved !== undefined)
      )
        throw new ApiError(400, 'INVALID_SACCO_FIELDS');
      if (
        b.action === 'decide' &&
        (!b.review_hash ||
          b.approved === undefined ||
          b.kind !== undefined ||
          b.request !== undefined)
      )
        throw new ApiError(400, 'INVALID_SACCO_FIELDS');
      if (b.action === 'decide' && b.approved === false) {
        return rpc(
          'sacco_reconciliation',
          {
            p_org: org,
            p_user: c.userId,
            p_action: 'decide',
            p_id: b.id,
            p_evidence_hash: b.evidence_hash,
            p_note: b.note,
            p_review_hash: b.review_hash,
            p_approved: false,
          },
          user,
        );
      }
      // Re-read live native evidence at both stages. The client cannot replace it
      // with a fabricated or stale command snapshot.
      const evidence = nativeAuditEvidence(
        await c.client.request('GET', `audits/${id(b.audit)}`),
        b.audit,
      );
      if (evidence.evidenceHash !== b.evidence_hash)
        throw new ApiError(409, 'SACCO_REVIEW_CHANGED');
      return rpc(
        'sacco_reconciliation',
        {
          p_org: org,
          p_user: c.userId,
          p_action: b.action,
          p_id: b.id,
          p_kind: b.kind ?? null,
          p_request: b.request ?? null,
          p_evidence: evidence.proof,
          p_evidence_hash: evidence.evidenceHash,
          p_note: b.note,
          p_review_hash: b.review_hash ?? null,
          p_approved: b.approved ?? null,
        },
        user,
      );
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      request_id: string;
      operation: string;
      record?: string;
      sub_record?: string;
      review_hash?: string;
      values: Record<string, string>;
    };
  }>(
    '/api/saccos/:id/commands',
    {
      config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
      schema: {
        params: obj({ id: uuid }),
        body: obj(
          {
            request_id: uuid,
            operation: string,
            record: string,
            sub_record: string,
            review_hash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            values: {
              type: 'object',
              maxProperties: 60,
              additionalProperties: { type: 'string', maxLength: 500 },
            },
          },
          ['request_id', 'operation', 'values'],
        ),
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply),
        org = request.params.id,
        c = await staff(user, org),
        input = request.body,
        op = saccoOperations.find((v) => v.id === input.operation);
      if (
        !op ||
        !op.roles.some((role) => c.roles.includes(role)) ||
        (!op.checker && !c.permissions.includes(op.permission))
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      const localReview =
        op.checker && input.record && /^[0-9a-f-]{36}$/i.test(input.record);
      if (localReview) {
        const queue = await approvalQueue(user, org, c);
        const proposal = queue.find((row) => row.id === input.record);
        if (!proposal || proposal['review_hash'] !== input.review_hash)
          throw new ApiError(409, 'SACCO_REVIEW_CHANGED');
        const frozen = object(proposal['values']);
        const checked = independentCommand(frozen, c.roles, c.permissions);
        if (op.id !== 'checker.reject')
          await independentScope(user, org, frozen, c, checked);
        if (independentFingerprint(checked) !== frozen['command_hash'])
          throw new ApiError(409, 'SACCO_REVIEW_CHANGED');
        const args = {
          p_org: org,
          p_id: input.record,
          p_user: c.userId,
          p_hash: input.review_hash,
        };
        if (op.id === 'checker.approve' || op.id === 'checker.reject') {
          return rpc(
            'sacco_review',
            {
              ...args,
              p_action: 'decide',
              p_approved: op.id === 'checker.approve',
            },
            user,
          );
        }
        if (op.id !== 'approval.execute')
          throw new ApiError(400, 'INVALID_SACCO_OPERATION');
        requirePrivateGateway(
          c.endpoint?.localTest,
          config?.fineractGatewayOnly,
        );
        // Native controls must not be silently disabled by the gateway.
        const policies = asArray(
          await c.client.request('GET', 'permissions?makerCheckerable=true'),
        );
        if (
          !policies.some(
            (p) =>
              p['code'] === checked.operation.permission &&
              p['selected'] === false,
          )
        )
          throw new ApiError(409, 'FINERACT_APPROVAL_CONFIGURATION_CHANGED');
        const claim = object(
          await rpc(
            'sacco_claim_scoped',
            {
              ...args,
              p_scope: admissionScope(
                c,
                checked.operation,
                frozen,
                object(frozen['values']),
              ),
            },
            user,
          ),
        );
        if (claim['status'] !== 'claimed') return claim;
        // Revalidate the exact claimed proposal before dispatch. A failure at
        // this stage is known no-post, not an uncertain native outcome.
        let outcome: DispatchOutcome;
        let command: ReturnType<typeof independentCommand> | undefined;
        try {
          const payload = object(claim['payload']);
          command = independentCommand(payload, c.roles, c.permissions);
          if (
            independentFingerprint(command) !== independentFingerprint(checked)
          )
            throw new ApiError(409, 'SACCO_REVIEW_CHANGED');
          await independentScope(user, org, payload, c, command);
        } catch (error) {
          outcome = {
            status: 'rejected',
            result: {
              error:
                error instanceof ApiError
                  ? error.code
                  : 'ADMISSION_PREFLIGHT_FAILED',
            },
            error,
          };
          return persistDispatch(outcome, (status, result) =>
            rpc(
              'sacco_review',
              {
                ...args,
                p_action: 'finish',
                p_status: status,
                p_result: result,
              },
              user,
            ),
          );
        }
        outcome = await captureDispatch(
          () =>
            c.client.request(
              command.operation.method,
              command.path,
              command.body,
              input.record,
            ),
          (raw) => {
            const response = object(raw),
              result: Record<string, string> = {
                body_hash: createHash('sha256')
                  .update(canonical(command.body))
                  .digest('hex'),
              };
            for (const [source, key] of [
              ['commandId', 'command_id'],
              ['resourceId', 'resource_id'],
              ['subResourceId', 'sub_resource_id'],
            ] as const)
              if (response[source] !== undefined && response[source] !== null)
                result[key] = id(response[source]);
            return result;
          },
        );
        return persistDispatch(outcome, (status, result) =>
          rpc(
            'sacco_review',
            { ...args, p_action: 'finish', p_status: status, p_result: result },
            user,
          ),
        );
      }
      if (op.id === 'approval.execute')
        throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
      if (independentOperations.has(op.id)) {
        const native = independentCommand(input, c.roles, c.permissions);
        await independentScope(user, org, input, c, native);
        return rpc(
          'sacco_review',
          {
            p_org: org,
            p_action: 'submit',
            p_id: input.request_id,
            p_user: c.userId,
            p_payload: {
              operation: input.operation,
              command_hash: independentFingerprint(native),
              values: input.values,
              ...(input.record ? { record: input.record } : {}),
              ...(input.sub_record ? { sub_record: input.sub_record } : {}),
            },
          },
          user,
        );
      }
      const body = saccoPayload(op, input.values);
      let path = op.path;
      if (op.target) path = path.replace('{id}', id(input.record));
      else if (input.record) throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
      if (op.subTarget) path = path.replace('{subId}', id(input.sub_record));
      else if (input.sub_record)
        throw new ApiError(400, 'INVALID_SACCO_REFERENCE');
      if (op.id === 'teller.create')
        await tellerOfficeScope(
          (p) => c.client.request('GET', p),
          c.officeId,
          body['officeId'],
        );
      if (op.id.startsWith('cashier.'))
        await scopedTeller(
          (p) => c.client.request('GET', p),
          c.officeId,
          c.roles,
          c.staffId,
          id(input.record),
          op.subTarget ? id(input.sub_record) : undefined,
        );
      if (op.quote)
        return {
          status: 'preview',
          data: await c.client.request(op.method, path, body),
        };
      const hash = commandFingerprint(op.id, path, body, input.review_hash);
      const receiptArgs = {
        p_org: org,
        p_request: input.request_id,
        p_operation: op.id,
        p_hash: hash,
        p_user: c.userId,
      };
      const existing = object(
        await rpc('sacco_command_status', receiptArgs, user),
      );
      if (['succeeded', 'rejected'].includes(String(existing['status'])))
        return {
          id: input.request_id,
          status: existing['status'],
          result: existing['result'],
        };
      if (existing['status'] !== 'missing')
        throw new ApiError(409, 'FINERACT_OUTCOME_UNCERTAIN');
      if (op.id === 'loan.reschedule.request')
        await rescheduleScope(user, org, c, op.id, body, undefined);
      requirePrivateGateway(c.endpoint?.localTest, config?.fineractGatewayOnly);
      // A reschedule request creates a draft only and cannot revise a schedule.
      // The separate application is bound to Yapesa's independent review.
      const recordDraft = op.id === 'loan.reschedule.request';
      const settings = object(await c.client.request('GET', 'configurations'));
      if (
        !asArray(settings['globalConfiguration']).some(
          (setting) =>
            setting['name'] === 'maker-checker' && setting['enabled'] === true,
        )
      )
        throw new ApiError(409, 'FINERACT_APPROVAL_CONTROLS_REQUIRED');
      if (!op.checker) {
        const policies = asArray(
          await c.client.request('GET', 'permissions?makerCheckerable=true'),
        );
        if (
          !policies.some(
            (policy) =>
              policy['code'] === op.permission &&
              policy['selected'] === !recordDraft,
          )
        )
          throw new ApiError(409, 'FINERACT_APPROVAL_CONTROLS_REQUIRED');
      }
      if (op.checker) {
        const queue = await approvalQueue(user, org, c),
          item = queue.find((item) => item.id === input.record);
        if (!item || !item.can_check || item.review_hash !== input.review_hash)
          throw new ApiError(409, 'SACCO_REVIEW_CHANGED');
      }
      const drawer = await observeDrawer(
        (p) => c.client.request('GET', p),
        c,
        op,
        input.values,
      );
      const prior = object(
        await rpc(
          'sacco_prepare_scoped',
          {
            p_org: org,
            p_request: input.request_id,
            p_operation: op.id,
            p_hash: hash,
            p_user: c.userId,
            p_scope: {
              ...admissionScope(c, op, input, input.values),
              ...(drawer ? { drawer } : {}),
            },
          },
          user,
        ),
      );
      if (['succeeded', 'rejected'].includes(String(prior['status'])))
        return {
          id: input.request_id,
          status: prior['status'],
          result: prior['result'],
        };
      // A permanent receipt, rather than an engine key's retention period,
      // determines whether dispatch is allowed. Only the first atomic prepare
      // may reach the engine. A process crash also requires reconciliation.
      requireNewDispatch(prior['status']);
      const outcome = await captureDispatch(
        () => c.client.request(op.method, path, body, input.request_id),
        (raw) => {
          const response = object(raw),
            result: Record<string, string> = {
              body_hash: createHash('sha256')
                .update(canonical(body))
                .digest('hex'),
            };
          for (const [source, key] of [
            ['commandId', 'command_id'],
            ['resourceId', 'resource_id'],
            ['subResourceId', 'sub_resource_id'],
          ] as const)
            if (response[source] !== undefined && response[source] !== null)
              result[key] = id(response[source]);
          result['status'] =
            !op.checker && response['commandId'] && !response['resourceId']
              ? 'awaiting_checker'
              : 'recorded';
          return result;
        },
      );
      const saved = await persistDispatch(outcome, (status, result) =>
        rpc(
          'sacco_finish',
          {
            p_org: org,
            p_request: input.request_id,
            p_status: status,
            p_result: result,
          },
          user,
        ),
      );
      if (outcome.status === 'uncertain')
        throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
      if (outcome.status === 'rejected') throw outcome.error;
      return saved;
    },
  );
  app.get(
    '/api/admin/sacco-staff-sync',
    { schema: { response: { 200: nativeSchema, ...errors } } },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      return rpc('sacco_staff_sync', { p_action: 'list' }, user);
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      request_id: string;
      person: string;
      office: string;
      staff: string;
      roles: string[];
      reason: string;
    };
  }>(
    '/api/admin/saccos/:id/staff-sync',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          request_id: uuid,
          person: uuid,
          office: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          staff: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          roles: {
            type: 'array',
            maxItems: 5,
            uniqueItems: true,
            items: {
              type: 'string',
              enum: [
                'manager',
                'accountant',
                'loan_officer',
                'teller',
                'field_officer',
              ],
            },
          },
          reason: { type: 'string', minLength: 1, maxLength: 500 },
        }),
        response: { 200: obj({ id: uuid, status: string }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      const b = request.body;
      return rpc(
        'sacco_staff_sync',
        {
          p_action: 'queue',
          p_id: b.request_id,
          p_org: request.params.id,
          p_person: b.person,
          p_office: b.office,
          p_staff: b.staff,
          p_roles: b.roles,
          p_reason: b.reason,
        },
        user,
      );
    },
  );
  app.post<{ Params: { id: string } }>(
    '/api/admin/sacco-staff-sync/:id/run',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({}),
        response: { 200: obj({ id: uuid, status: string }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      if (!backend || !config) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
      return runSaccoStaffJob(
        backend,
        user.tokens.access_token,
        request.params.id,
        config,
      );
    },
  );
  app.post<{
    Params: { id: string };
    Body: {
      request_id: string;
      device_id: string;
      person: string;
      user: string;
      username: string;
      reason: string;
    };
  }>(
    '/api/admin/saccos/:id/identities',
    {
      schema: {
        params: obj({ id: uuid }),
        body: obj({
          request_id: uuid,
          device_id: uuid,
          person: uuid,
          user: { type: 'string', pattern: '^[1-9][0-9]{0,18}$' },
          username: { type: 'string', minLength: 1, maxLength: 100 },
          reason: { type: 'string', minLength: 1, maxLength: 500 },
        }),
        response: { 200: obj({ id: uuid }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      const b = request.body;
      return rpc(
        'sacco_assign_identity',
        {
          p_request: b.request_id,
          p_device: b.device_id,
          p_org: request.params.id,
          p_person: b.person,
          p_user: b.user,
          p_username: b.username,
          p_reason: b.reason,
        },
        user,
      );
    },
  );
  app.get(
    '/api/admin/saccos',
    {
      schema: {
        response: {
          200: { type: 'object', additionalProperties: true },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      return {
        saccos: await rpc('sacco_list', {}, user),
        ...object(await rpc('sacco_administration', {}, user)),
        instances: Object.keys(config?.fineractInstances ?? {}),
      };
    },
  );
  app.post<{
    Body: {
      request_id: string;
      device_id: string;
      action: 'create' | 'create_lender' | 'role';
      org?: string;
      name?: string;
      country?: string;
      currency?: string;
      zone?: string;
      instance?: string;
      tenant?: string;
      person?: string;
      role?: string;
      enabled?: boolean;
      reason: string;
    };
  }>(
    '/api/admin/saccos',
    {
      schema: {
        body: obj(
          {
            request_id: uuid,
            device_id: uuid,
            action: {
              type: 'string',
              enum: ['create', 'create_lender', 'role'],
            },
            org: uuid,
            name: string,
            country: string,
            currency: string,
            zone: string,
            instance: string,
            tenant: string,
            person: uuid,
            role: {
              type: 'string',
              enum: [
                'manager',
                'accountant',
                'loan_officer',
                'teller',
                'field_officer',
              ],
            },
            enabled: { type: 'boolean' },
            reason: { type: 'string', minLength: 1, maxLength: 500 },
          },
          ['request_id', 'device_id', 'action', 'reason'],
        ),
        response: { 200: obj({ id: uuid }), ...errors },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!user.context.can_administer)
        throw new ApiError(403, 'PERMISSION_DENIED');
      const b = request.body;
      if (b.action !== 'role') {
        const endpoint = config?.fineractInstances?.[b.instance ?? ''];
        if (!endpoint) throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
        new Fineract(endpoint, b.tenant ?? '', {
          username: 'configuration-check',
          password: 'configuration-check',
        });
      }
      return rpc(
        'sacco_admin',
        {
          p_request: b.request_id,
          p_device: b.device_id,
          p_action: b.action,
          p_org: b.org ?? null,
          p_name: b.name ?? null,
          p_country: b.country ?? null,
          p_currency: b.currency ?? null,
          p_zone: b.zone ?? null,
          p_instance: b.instance ?? null,
          p_tenant: b.tenant ?? null,
          p_person: b.person ?? null,
          p_role: b.role ?? null,
          p_enabled: b.enabled ?? null,
          p_reason: b.reason,
          p_endpoint_hash:
            b.action !== 'role'
              ? createHash('sha256')
                  .update(
                    new URL(config!.fineractInstances![b.instance!]!.url).href,
                  )
                  .digest('hex')
              : null,
        },
        user,
      );
    },
  );
}
