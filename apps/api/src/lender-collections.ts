import { createHash, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, Backend, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import { Fineract, fineractMinor } from './fineract.js';
import { openFineract } from './sacco-credentials.js';
import { verifyManagedReconnect } from './sacco-managed-reconnect.js';
import { accountingReportTemplates } from './sacco-report-templates.js';
import {
  nativeReportPath,
  nativeReportResult,
  reportDefinition,
} from './sacco-reports.js';
import { errorSchema } from './schema.js';

export const lenderCollectionsReport = accountingReportTemplates.find(
  (
    report,
  ): report is Extract<
    (typeof accountingReportTemplates)[number],
    { key: 'collections-due' }
  > => report.key === 'collections-due',
)!;

const columns = [
  'loan_reference',
  'account_number',
  'member_reference',
  'due_date',
  'principal_due',
  'interest_due',
  'fees_due',
  'penalties_due',
  'as_of_date',
];
const scalar = { type: 'string' } as const;
const uuid = { type: 'string', format: 'uuid' } as const;
const idPattern = /^[1-9]\d{0,18}$/;
const currencyPattern = /^[A-Z]{3}$/;
function shape<T extends Record<string, unknown>>(properties: T) {
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  };
}
const errors = {
  400: errorSchema,
  401: errorSchema,
  403: errorSchema,
  409: errorSchema,
  422: errorSchema,
  429: errorSchema,
  502: errorSchema,
  503: errorSchema,
};
function nativeId(value: unknown) {
  if (typeof value !== 'string' || !idPattern.test(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
}
function nativeDate(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return value;
}
function amount(value: unknown) {
  if (typeof value !== 'string')
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const minor = BigInt(fineractMinor(value, 6));
  if (minor < 0n) throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  return minor;
}
function decimal(minor: bigint) {
  return `${minor / 1000000n}.${String(minor % 1000000n).padStart(6, '0')}`.replace(
    /\.?0+$/,
    '',
  );
}

async function lenderCollectionsDefinition(client: Pick<Fineract, 'request'>) {
  const template = lenderCollectionsReport;
  const raw = await client.request('GET', 'reports?fields=id%2CreportName');
  if (!Array.isArray(raw)) throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const matches = raw
    .map(object)
    .filter((row) => row['reportName'] === template.name);
  if (!matches.length) return undefined;
  if (matches.length !== 1)
    throw new ApiError(409, 'LENDER_COLLECTIONS_REPORT_REQUIRED');
  const report = object(
    await client.request('GET', `reports/${nativeId(matches[0]?.['id'])}`),
  );
  if (
    report['reportSql'] !== template.sql ||
    report['reportCategory'] !== template.category
  )
    throw new ApiError(409, 'LENDER_COLLECTIONS_REPORT_REQUIRED');
  const definition = reportDefinition(report, [`READ_${template.name}`]);
  if (
    definition.name !== template.name ||
    definition.parameters
      .map(({ key }) => key)
      .sort()
      .join(',') !== 'currencyCode,officeId'
  )
    throw new ApiError(409, 'LENDER_COLLECTIONS_REPORT_REQUIRED');
  return definition;
}
export async function inspectLenderCollectionsReport(
  request: Fineract['request'],
) {
  const definition = await lenderCollectionsDefinition({ request });
  return { status: definition ? 'current' : 'missing' };
}
export async function installLenderCollectionsReport(
  request: Fineract['request'],
) {
  const before = await lenderCollectionsDefinition({ request });
  if (before) return { status: 'current', created: false };
  const template = lenderCollectionsReport;
  const available = object(await request('GET', 'reports/template'))[
    'allowedParameters'
  ];
  if (!Array.isArray(available))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  const reportParameters = template.parameters.map((key) => {
    const pattern = key === 'officeId' ? /office/i : /currency/i;
    const option = available
      .map(object)
      .find((row) => pattern.test(String(row['parameterName'])));
    return { parameterId: nativeId(option?.['id']), reportParameterName: key };
  });
  await request(
    'POST',
    'reports',
    {
      reportName: template.name,
      reportType: 'Table',
      reportCategory: template.category,
      reportSql: template.sql,
      useReport: true,
      reportParameters,
      description:
        'Current unpaid instalments for the requesting lender office',
    },
    randomUUID(),
  );
  if (!(await lenderCollectionsDefinition({ request })))
    throw new ApiError(409, 'LENDER_COLLECTIONS_REPORT_REQUIRED');
  return { status: 'current', created: true };
}

export async function readLenderCollections(
  client: Pick<Fineract, 'request'>,
  office: string,
  currency: string,
  permissions: string[],
) {
  nativeId(office);
  if (!currencyPattern.test(currency))
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  const template = lenderCollectionsReport;
  if (!permissions.includes(`READ_${template.name}`))
    throw new ApiError(403, 'PERMISSION_DENIED');
  const definition = await lenderCollectionsDefinition(client);
  if (!definition)
    throw new ApiError(409, 'LENDER_COLLECTIONS_REPORT_REQUIRED');
  const args = { officeId: office, currencyCode: currency };
  const results = nativeReportResult(
    definition,
    args,
    await client.request('GET', nativeReportPath(definition, args)),
  );
  if (results.columns.join(',') !== columns.join(','))
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  let as_of: string | null = null;
  let balance = 0n;
  const rows = results.rows.map((row) => {
    const [
      loan,
      number,
      member,
      date,
      principal,
      interest,
      fees,
      penalties,
      cutoff,
    ] = row;
    const asOf = nativeDate(cutoff);
    const due = nativeDate(date);
    if (
      (as_of && as_of !== asOf) ||
      due > asOf ||
      typeof number !== 'string' ||
      !number.trim() ||
      number.length > 100
    )
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    as_of = asOf;
    const outstanding =
      amount(principal) + amount(interest) + amount(fees) + amount(penalties);
    if (outstanding === 0n)
      throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
    balance += outstanding;
    return {
      loan: nativeId(loan),
      account: number,
      member: nativeId(member),
      due,
      principal: decimal(amount(principal)),
      interest: decimal(amount(interest)),
      fees: decimal(amount(fees)),
      penalties: decimal(amount(penalties)),
      total: decimal(outstanding),
      overdue: due < asOf,
    };
  });
  return { office, currency, as_of, total: decimal(balance), rows };
}

export type Authorise = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<{
  context: { person_id: string };
  tokens: { access_token: string };
}>;

export async function lenderStaff(
  backend: Backend,
  config: ApiConfig,
  user: Awaited<ReturnType<Authorise>>,
  org: string,
) {
  const binding = object(
    await backend.rpc(
      'lender_context',
      { p_org: org },
      user.tokens.access_token,
      true,
    ),
  );
  const endpoint =
    config.fineractInstances?.[textField(binding, 'instance_key')];
  if (!endpoint) throw new ApiError(503, 'FINERACT_NOT_CONFIGURED');
  if (
    createHash('sha256').update(new URL(endpoint.url).href).digest('hex') !==
    binding['endpoint_hash']
  )
    throw new ApiError(409, 'FINERACT_CONNECTION_CHANGED');
  const version = textField(binding, 'version');
  const userId = nativeId(binding['fineract_user_id']);
  const assignment = object(binding['assignment']);
  if (
    assignment['person_id'] !== user.context.person_id ||
    assignment['version'] !== version ||
    assignment['user_id'] !== userId ||
    assignment['username'] !== binding['username']
  )
    throw new ApiError(403, 'SACCO_MANAGED_IDENTITY_CHANGED');
  const sealed = await backend.lenderStaffCredential({
    p_org: org,
    p_person: user.context.person_id,
    p_subject: textField(binding, 'auth_subject'),
    p_session: textField(binding, 'auth_session'),
    p_version: version,
    p_user: userId,
  });
  if (typeof sealed !== 'string')
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  const credentials = openFineract(
    sealed,
    config.cookieKey,
    user.context.person_id,
    org,
    version,
    userId,
  );
  if (credentials.username !== assignment['username'])
    throw new ApiError(403, 'FINERACT_INDIVIDUAL_STAFF_REQUIRED');
  const client = new Fineract(
    endpoint,
    textField(binding, 'tenant_id'),
    credentials,
  );
  const auth = object(
    await client.request('POST', 'authentication', credentials),
  );
  const verified = verifyManagedReconnect(auth, assignment);
  const permissions = auth['permissions'];
  if (
    verified.user !== userId ||
    auth['userId'] !== userId ||
    auth['authenticated'] !== true ||
    !Array.isArray(permissions) ||
    !permissions.every((value): value is string => typeof value === 'string') ||
    permissions.includes('ALL_FUNCTIONS')
  )
    throw new ApiError(403, 'FINERACT_INDIVIDUAL_STAFF_REQUIRED');
  return {
    client,
    userId,
    version,
    office: nativeId(assignment['office']),
    staffId: nativeId(assignment['staff']),
    timeZone: textField(binding, 'time_zone'),
    username: credentials.username,
    currency: textField(binding, 'currency'),
    permissions,
    roles: assignment['roles'] as string[],
    localTest: endpoint.localTest,
    cashDisbursement: endpoint.cashDisbursement === true,
  };
}

export function registerLenderCollections(
  app: FastifyInstance,
  config: ApiConfig | undefined,
  authorise: Authorise,
) {
  const backend = config ? new Backend(config) : undefined;
  app.get(
    '/api/lenders',
    {
      schema: {
        response: {
          200: {
            type: 'array',
            items: shape({ id: uuid, name: scalar, currency: scalar }),
          },
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!backend) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
      reply.header('Cache-Control', 'no-store');
      return backend.rpc('lender_list', {}, user.tokens.access_token, true);
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/lenders/:id/collections',
    {
      schema: {
        params: shape({ id: uuid }),
        response: {
          200: shape({
            office: scalar,
            currency: scalar,
            as_of: { type: ['string', 'null'] },
            total: scalar,
            rows: {
              type: 'array',
              items: shape({
                loan: scalar,
                account: scalar,
                member: scalar,
                due: scalar,
                principal: scalar,
                interest: scalar,
                fees: scalar,
                penalties: scalar,
                total: scalar,
                overdue: { type: 'boolean' },
              }),
            },
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const user = await authorise(request, reply);
      if (!backend || !config) throw new ApiError(503, 'AUTH_NOT_CONFIGURED');
      const org = request.params.id;
      const { client, office, currency, permissions } = await lenderStaff(
        backend,
        config,
        user,
        org,
      );
      reply.header('Cache-Control', 'no-store');
      return readLenderCollections(client, office, currency, permissions);
    },
  );
}
