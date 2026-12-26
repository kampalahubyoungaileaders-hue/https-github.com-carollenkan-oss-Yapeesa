import type { FastifyInstance } from 'fastify';
import { ApiError, Backend, object, textField } from './backend.js';
import type { ApiConfig } from './config.js';
import { fineractMinor, type Fineract } from './fineract.js';
import { verifyActivationBorrower } from './lender-borrowers.js';
import { lenderStaff, type Authorise } from './lender-collections.js';
import {
  captureDispatch,
  persistDispatch,
  requirePrivateGateway,
} from './sacco-dispatch.js';
import {
  correctionDetails,
  lenderLoanPath,
  lenderLoanPayload,
  lenderRecords,
  lenderSchedule,
  loanActions,
  loanCurrency,
  loanExternalId,
  loanHash,
  nativeLoanId,
  requireLoanChecker,
  requireLoanStage,
  verifyLoanAudit,
  requireWriteoffBalance,
  writeoffDetails,
  type LoanAction,
  type LoanInput,
} from './lender-loan-native.js';
import {
  canHandleLenderCash,
  confirmLoanCash,
  currentBusinessDay,
  prepareLoanCash,
} from './lender-loan-cash.js';
import { verifyReschedule } from './sacco-loan-reschedule.js';
import { errorSchema } from './schema.js';

const string = { type: 'string' } as const;
const bool = { type: 'boolean' } as const;
const uuid = { ...string, format: 'uuid' } as const;
const nullable = { type: ['string', 'null'] } as const;
const nativeRef = { ...string, pattern: '^[1-9][0-9]{0,18}$' } as const;
const date = { ...string, format: 'date' } as const;
const amount = {
  ...string,
  pattern: '^(0|[1-9][0-9]{0,18})(\\.[0-9]{1,6})?$',
} as const;
const errors = Object.fromEntries(
  [400, 401, 403, 409, 422, 429, 502, 503].map((code) => [code, errorSchema]),
);
function shape<T extends Record<string, unknown>>(
  properties: T,
  required: (keyof T)[] = Object.keys(properties),
) {
  return { type: 'object', additionalProperties: false, required, properties };
}
const operation = { ...string, enum: Object.keys(loanActions) };
const option = shape({ id: nativeRef, name: string });
const receipt = shape(
  {
    id: uuid,
    status: string,
    resource_id: nullable,
    cashier: nullable,
    cash_transaction: nullable,
  },
  ['id', 'status', 'resource_id'],
);
type Request = Fineract['request'];
type Params = { id: string };
type Row = Record<string, unknown>;

function operationOf(entry: Row): LoanAction {
  const value = entry['operation'];
  if (typeof value !== 'string' || !Object.hasOwn(loanActions, value))
    throw new ApiError(502, 'INVALID_BACKEND_RESPONSE');
  return value as LoanAction;
}
function options(rows: unknown) {
  return lenderRecords(rows).map((row) => ({
    id: nativeLoanId(row['id']),
    name: textField(row, 'name'),
  }));
}
async function paymentMethods(read: Request, permissions: string[]) {
  if (!permissions.includes('READ_PAYMENTTYPE')) return [];
  return lenderRecords(await read('GET', 'paymenttypes')).flatMap((method) => {
    const cash = method['isCashPayment'];
    if (typeof cash !== 'boolean') return [];
    return [
      { id: nativeLoanId(method['id']), name: textField(method, 'name'), cash },
    ];
  });
}
async function isCashPayment(
  read: Request,
  permissions: string[],
  payment: unknown,
) {
  const method = (await paymentMethods(read, permissions)).find(
    (item) => item.id === payment,
  );
  if (!method) throw new ApiError(409, 'LENDER_PAYMENT_METHOD_REQUIRED');
  return method.cash;
}
async function readScopedLoan(
  read: Request,
  application: string,
  loan: string,
  client: string,
  currency: string,
  includeSchedule = false,
) {
  const path = `loans/${nativeLoanId(loan)}`;
  const data = object(
    await read(
      'GET',
      includeSchedule ? `${path}?associations=repaymentSchedule` : path,
    ),
  );
  if (
    data['id'] !== loan ||
    data['clientId'] !== client ||
    data['externalId'] !== loanExternalId(application)
  )
    throw new ApiError(409, 'LENDER_LOAN_STATE_CHANGED');
  loanCurrency(data, currency);
  return data;
}
function summaryAmount(loan: Row, field: string) {
  const summary = object(loan['summary'] ?? {});
  return typeof summary[field] === 'string' ? summary[field] : '0';
}
function checkRepaymentLimit(body: Row, loan: Row, currency: string) {
  const digits = loanCurrency(loan, currency);
  if (
    BigInt(fineractMinor(textField(body, 'transactionAmount'), digits)) >
    BigInt(fineractMinor(summaryAmount(loan, 'totalOutstanding'), digits))
  )
    throw new ApiError(409, 'LENDER_REPAYMENT_EXCEEDS_BALANCE');
}

async function repaymentTransaction(
  read: Request,
  loan: string,
  transaction: string,
) {
  const result = object(
    await read('GET', `loans/${loan}/transactions/${transaction}`),
  );
  if (
    result['id'] !== transaction ||
    object(result['type'])['repayment'] !== true
  )
    throw new ApiError(409, 'LENDER_REPAYMENT_CORRECTION_UNAVAILABLE');
  return result;
}

function transactionDate(row: Row) {
  const parts = row['date'];
  return Array.isArray(parts) && parts.length === 3
    ? parts
        .map((part, index) => String(part).padStart(index === 0 ? 4 : 2, '0'))
        .join('-')
    : null;
}

function transactionPayment(row: Row) {
  return nativeLoanId(
    object(object(row['paymentDetailData'])['paymentType'])['id'],
  );
}

async function checkCorrection(
  read: Request,
  permissions: string[],
  body: Row,
  loan: string,
  account: Row,
  currency: string,
) {
  const proposal = correctionDetails(body);
  if (!proposal) throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
  const original = await repaymentTransaction(read, loan, proposal.transaction);
  const method = transactionPayment(original);
  const digits = loanCurrency(account, currency);
  const amount = BigInt(
    fineractMinor(textField(body, 'transactionAmount'), digits),
  );
  const previous = BigInt(fineractMinor(textField(original, 'amount'), digits));
  const available = BigInt(
    fineractMinor(summaryAmount(account, 'totalOutstanding'), digits),
  );
  if (
    original['manuallyReversed'] !== false ||
    transactionDate(original) !== body['transactionDate'] ||
    method !== body['paymentTypeId'] ||
    (await isCashPayment(read, permissions, method)) ||
    amount <= 0n ||
    amount === previous ||
    amount > available + previous
  )
    throw new ApiError(409, 'LENDER_REPAYMENT_CORRECTION_UNAVAILABLE');
  return proposal;
}

async function requireReschedulePolicy(read: Request, permission: string) {
  const config = object(await read('GET', 'configurations'));
  if (
    !lenderRecords(config['globalConfiguration']).some(
      (item) => item['name'] === 'maker-checker' && item['enabled'] === true,
    ) ||
    lenderRecords(await read('GET', 'permissions?makerCheckerable=true')).some(
      (item) => item['code'] === permission && item['selected'] !== false,
    )
  )
    throw new ApiError(409, 'FINERACT_APPROVAL_CONTROLS_REQUIRED');
}

export async function readRescheduleDraft(
  read: Request,
  id: string,
  body: Row,
  client: string,
) {
  const draft = object(await read('GET', `rescheduleloans/${id}`));
  const variations = lenderRecords(draft['loanTermVariationsData']);
  const variation = variations[0];
  if (
    draft['id'] !== id ||
    draft['loanId'] !== body['loanId'] ||
    draft['clientId'] !== client ||
    draft['recalculateInterest'] !== false ||
    object(draft['statusEnum'])['pendingApproval'] !== true ||
    transactionDate({ date: draft['rescheduleFromDate'] }) !==
      body['rescheduleFromDate'] ||
    transactionDate({ date: object(draft['timeline'])['submittedOnDate'] }) !==
      body['submittedOnDate'] ||
    object(draft['rescheduleReasonCodeValue'])['id'] !==
      body['rescheduleReasonId'] ||
    draft['rescheduleReasonComment'] !== body['rescheduleReasonComment'] ||
    variations.length !== 1 ||
    !variation ||
    object(variation['termType'])['id'] !== '4' ||
    transactionDate({ date: variation['termVariationApplicableFrom'] }) !==
      body['rescheduleFromDate'] ||
    transactionDate({ date: variation['dateValue'] }) !==
      body['adjustedDueDate']
  )
    throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
  return nativeLoanId(draft['rescheduleFromInstallment']);
}

export function registerLenderLoans(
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
    const read = staff.client.request.bind(staff.client);
    reply.header('Cache-Control', 'no-store');
    const workflow = (
      action: string,
      id: string | null = null,
      link: string | null = null,
      kind: LoanAction | null = null,
      hash: string | null = null,
      native: string | null = null,
      cash: Row | null = null,
    ) =>
      backend.rpc(
        'lender_loan_workflow',
        {
          p_org: org,
          p_action: action,
          p_id: id,
          p_link: link,
          p_kind: kind,
          p_hash: hash,
          p_native: native,
          p_cash: cash,
        },
        user.tokens.access_token,
        true,
      );
    async function borrower(activation: string) {
      const record = object(await workflow('borrower', activation));
      const id = nativeLoanId(record['client']);
      await verifyActivationBorrower(
        read,
        textField(record, 'enrollment'),
        id,
        staff.office,
        true,
      );
      return id;
    }
    async function account(application: string, includeSchedule = false) {
      const row = object(await workflow('read', application));
      if (row['operation'] !== 'apply' || row['status'] !== 'posted')
        throw new ApiError(409, 'LENDER_LOAN_STATE_CHANGED');
      const loan = nativeLoanId(row['resource_id']);
      const client = await borrower(textField(row, 'activation'));
      return {
        loan,
        data: await readScopedLoan(
          read,
          application,
          loan,
          client,
          staff.currency,
          includeSchedule,
        ),
        client,
      };
    }
    return {
      staff,
      workflow,
      read,
      borrower,
      account,
      gatewayOnly: config.fineractGatewayOnly,
    };
  }

  app.get<{ Params: Params }>(
    '/api/lenders/:id/loans',
    {
      schema: {
        params: shape({ id: uuid }),
        response: {
          200: shape({
            currency: string,
            borrowers: {
              type: 'array',
              items: shape({ id: uuid, borrower_id: nativeRef }),
            },
            products: { type: 'array', items: option },
            payments: {
              type: 'array',
              items: shape({ id: nativeRef, name: string, cash: bool }),
            },
            can_apply: bool,
            can_approve: bool,
            can_disburse: bool,
            can_disburse_cash: bool,
            can_repay: bool,
            can_writeoff: bool,
            can_correct: bool,
            reschedule_reasons: { type: 'array', items: option },
            commands: {
              type: 'array',
              items: shape({
                id: uuid,
                operation,
                application: nullable,
                activation: uuid,
                status: string,
                resource_id: nullable,
                last_stage: nullable,
                blocked: bool,
                cashier: nullable,
                cash_transaction: nullable,
                review: {
                  anyOf: [
                    shape({
                      hash: string,
                      date,
                      amount: nullable,
                      reason: nullable,
                      transaction: nullable,
                      previous_due: nullable,
                      new_due: nullable,
                      reason_code: nullable,
                      product: nullable,
                      payment: nullable,
                      borrower: nullable,
                      expected_disbursement: nullable,
                      interest_rate: nullable,
                      interest_type: nullable,
                      repayments: nullable,
                      repayment_every: nullable,
                      repayment_period: nullable,
                    }),
                    { type: 'null' },
                  ],
                },
              }),
            },
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const { staff, workflow, read } = await scope(
        request,
        reply,
        request.params.id,
      );
      const canApply =
        staff.permissions.includes('CREATE_LOAN') &&
        staff.roles.some(
          (role) => role === 'manager' || role === 'loan_officer',
        );
      const manager = staff.roles.includes('manager');
      const view = object(await workflow('list'));
      const commands = lenderRecords(view['commands']);
      const canReview = (row: Row) =>
        row['can_review'] === true &&
        (operationOf(row) === 'reschedule'
          ? staff.permissions.includes('READ_RESCHEDULELOAN') &&
            staff.permissions.some((permission) =>
              ['APPROVE_RESCHEDULELOAN', 'REJECT_RESCHEDULELOAN'].includes(
                permission,
              ),
            )
          : staff.permissions.includes(
              `${loanActions[operationOf(row)].permission}_CHECKER`,
            ));
      const [products, payments, queue, reasons] = await Promise.all([
        canApply ? read('GET', 'loanproducts').then(lenderRecords) : [],
        paymentMethods(read, staff.permissions).then((methods) =>
          methods.filter(
            (method) => !method.cash || canHandleLenderCash(staff.permissions),
          ),
        ),
        commands.some(
          (row) => operationOf(row) !== 'reschedule' && canReview(row),
        )
          ? read('GET', 'makercheckers?includeJson=true').then(lenderRecords)
          : [],
        manager &&
        staff.permissions.includes('CREATE_RESCHEDULELOAN') &&
        staff.permissions.includes('READ_RESCHEDULELOAN')
          ? read('GET', 'rescheduleloans/template').then((template) =>
              options(object(template)['rescheduleReasons'] ?? []),
            )
          : [],
      ]);
      return {
        currency: staff.currency,
        borrowers: view['borrowers'],
        products: options(
          products.filter(
            (product) =>
              object(product['currency'])['code'] === staff.currency &&
              product['multiDisburseLoan'] !== true &&
              product['isMultiDisburseLoan'] !== true,
          ),
        ),
        payments,
        can_apply: canApply,
        can_approve: manager && staff.permissions.includes('APPROVE_LOAN'),
        can_disburse:
          manager &&
          staff.permissions.includes('DISBURSE_LOAN') &&
          payments.some(({ cash }) => !cash || staff.cashDisbursement),
        can_disburse_cash: staff.cashDisbursement,
        can_repay:
          manager &&
          staff.permissions.includes('REPAYMENT_LOAN') &&
          !!payments.length,
        reschedule_reasons: reasons,
        can_correct:
          manager &&
          staff.permissions.includes('ADJUST_LOAN') &&
          payments.some((item) => !item.cash),
        can_writeoff: manager && staff.permissions.includes('WRITEOFF_LOAN'),
        commands: commands.map((row) => {
          const kind = operationOf(row);
          const hash = textField(row, 'fingerprint');
          const item = canReview(row)
            ? queue.find((entry) => entry['id'] === row['command'])
            : undefined;
          const parent = commands.find(
            (entry) => entry['id'] === row['application'],
          );
          const matched =
            kind === 'reschedule' && canReview(row)
              ? object(row['rescheduling'])
              : item && (kind === 'apply' || parent)
                ? verifyLoanAudit(
                    kind,
                    item,
                    hash,
                    String(row['id']),
                    parent ? nativeLoanId(parent['resource_id']) : undefined,
                  )
                : null;
          const writeoff =
            matched && kind === 'writeoff' ? writeoffDetails(matched) : null;
          const correction =
            matched && kind === 'correct' ? correctionDetails(matched) : null;
          const review =
            matched && (kind !== 'writeoff' || writeoff)
              ? {
                  hash,
                  date: matched[
                    {
                      apply: 'submittedOnDate',
                      approve: 'approvedOnDate',
                      disburse: 'actualDisbursementDate',
                      repay: 'transactionDate',
                      correct: 'transactionDate',
                      reschedule: 'submittedOnDate',
                      writeoff: 'transactionDate',
                    }[kind]
                  ],
                  amount:
                    writeoff?.amount ??
                    matched['principal'] ??
                    matched['transactionAmount'] ??
                    null,
                  reason:
                    writeoff?.reason ??
                    correction?.reason ??
                    (kind === 'reschedule'
                      ? matched['rescheduleReasonComment']
                      : null),
                  previous_due:
                    kind === 'reschedule'
                      ? matched['rescheduleFromDate']
                      : null,
                  new_due:
                    kind === 'reschedule' ? matched['adjustedDueDate'] : null,
                  reason_code:
                    kind === 'reschedule'
                      ? matched['rescheduleReasonId']
                      : null,
                  transaction: correction?.transaction ?? null,
                  product: matched['productId'] ?? null,
                  payment: matched['paymentTypeId'] ?? null,
                  borrower: matched['clientId'] ?? null,
                  expected_disbursement:
                    matched['expectedDisbursementDate'] ?? null,
                  interest_rate: matched['interestRatePerPeriod'] ?? null,
                  interest_type: matched['interestType'] ?? null,
                  repayments: matched['numberOfRepayments'] ?? null,
                  repayment_every: matched['repaymentEvery'] ?? null,
                  repayment_period: matched['repaymentFrequencyType'] ?? null,
                }
              : null;
          return {
            id: row['id'],
            operation: kind,
            application: row['application'],
            activation: row['activation'],
            status: row['status'],
            resource_id: row['resource_id'],
            last_stage: row['last_stage'],
            blocked: row['blocked'],
            cashier: row['cashier'],
            cash_transaction: row['cash_transaction'],
            review,
          };
        }),
      };
    },
  );

  app.get<{ Params: Params & { application: string } }>(
    '/api/lenders/:id/loans/:application',
    {
      schema: {
        params: shape({ id: uuid, application: uuid }),
        response: {
          200: shape({
            loan: nativeRef,
            currency: string,
            active: bool,
            outstanding: string,
            repaid: string,
            schedule: {
              type: 'array',
              items: shape({
                installment: nativeRef,
                due_on: date,
                outstanding: string,
              }),
            },
          }),
          ...errors,
        },
      },
    },
    async (request, reply) => {
      const { staff, account } = await scope(request, reply, request.params.id);
      const { loan, data } = await account(request.params.application, true);
      return {
        loan,
        currency: staff.currency,
        active: object(data['status'])['active'] === true,
        outstanding: summaryAmount(data, 'totalOutstanding'),
        repaid: summaryAmount(data, 'totalRepayment'),
        schedule: lenderSchedule(data, staff.currency),
      };
    },
  );

  app.post<{ Params: Params; Body: LoanInput }>(
    '/api/lenders/:id/loans',
    {
      schema: {
        params: shape({ id: uuid }),
        body: shape(
          {
            request_id: uuid,
            link: uuid,
            operation,
            date,
            amount,
            product: nativeRef,
            payment: nativeRef,
            transaction: nativeRef,
            installment_date: date,
            new_due_date: date,
            reason_code: nativeRef,
            disbursement_date: date,
            reason: { ...string, minLength: 1, maxLength: 200 },
          },
          ['request_id', 'link', 'operation', 'date'],
        ),
        response: { 200: receipt, ...errors },
      },
    },
    async (request, reply) => {
      const { staff, workflow, read, borrower, account, gatewayOnly } =
        await scope(request, reply, request.params.id);
      const input = request.body;
      const kind = input.operation;
      const permission = loanActions[kind].permission;
      if (
        !staff.permissions.includes(permission) ||
        !(
          staff.roles.includes('manager') ||
          (kind === 'apply' && staff.roles.includes('loan_officer'))
        )
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const intent = loanHash(input);
      const prior = object(
        await workflow('existing', input.request_id, input.link, kind, intent),
      );
      if (prior['status'] !== 'missing') return prior;

      const target =
        kind === 'apply'
          ? null
          : await account(input.link, kind === 'reschedule');
      const client = target?.client ?? (await borrower(input.link));
      const product =
        kind === 'apply' && input.product
          ? object(
              await read('GET', `loanproducts/${nativeLoanId(input.product)}`),
            )
          : undefined;
      const body = lenderLoanPayload(
        input,
        client,
        staff.currency,
        product,
        target?.data,
      );
      if (target) requireLoanStage(kind, target.data);
      if (kind === 'repay' && target)
        checkRepaymentLimit(body, target.data, staff.currency);
      if (kind === 'correct' && target) {
        await workflow(
          'correction_source',
          input.link,
          null,
          null,
          null,
          input.transaction,
        );
        await checkCorrection(
          read,
          staff.permissions,
          body,
          target.loan,
          target.data,
          staff.currency,
        );
      }
      const cashMethod = input.payment
        ? await isCashPayment(read, staff.permissions, input.payment)
        : false;
      if (cashMethod && kind === 'disburse' && !staff.cashDisbursement)
        throw new ApiError(409, 'LENDER_CASH_DISBURSEMENT_UNAVAILABLE');
      const cash =
        cashMethod && target && (kind === 'repay' || kind === 'disburse')
          ? await prepareLoanCash(read, staff, kind, body, target.data)
          : null;
      if (cash && kind === 'disburse') body['transactionAmount'] = cash.amount;
      if (kind === 'reschedule' && target) {
        if (
          !staff.permissions.includes('READ_RESCHEDULELOAN') ||
          input.date !== currentBusinessDay(staff.timeZone)
        )
          throw new ApiError(409, 'LENDER_RESCHEDULE_DATE_REQUIRED');
        await requireReschedulePolicy(read, permission);
        await verifyReschedule(
          (path) => read('GET', path),
          staff.office,
          'loan.reschedule.request',
          body,
          null,
        );
      } else {
        await requireLoanChecker(read, kind);
      }
      const hash = loanHash(body);
      const claim = object(
        await workflow(
          'claim',
          input.request_id,
          input.link,
          kind,
          hash,
          intent,
          kind === 'reschedule' ? body : (cash?.drawer ?? null),
        ),
      );
      if (claim['status'] !== 'claimed') return claim;

      const outcome = await captureDispatch(
        async () => {
          const result = await read(
            'POST',
            lenderLoanPath(kind, target?.loan, input.transaction),
            body,
            input.request_id,
          );
          if (target) {
            try {
              const after = (await account(input.link, kind === 'reschedule'))
                .data;
              requireLoanStage(kind, after);
              if (kind === 'reschedule') {
                await readRescheduleDraft(
                  read,
                  nativeLoanId(object(result)['resourceId']),
                  body,
                  client,
                );
                if (
                  loanHash(lenderSchedule(after, staff.currency)) !==
                  loanHash(lenderSchedule(target.data, staff.currency))
                )
                  throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
              }
              if (kind === 'correct')
                await checkCorrection(
                  read,
                  staff.permissions,
                  body,
                  target.loan,
                  after,
                  staff.currency,
                );
              if (kind === 'writeoff')
                requireWriteoffBalance(body, after, staff.currency);
              if (
                kind === 'repay' &&
                summaryAmount(after, 'totalRepayment') !==
                  summaryAmount(target.data, 'totalRepayment')
              )
                throw new ApiError(409, 'LENDER_LOAN_STATE_CHANGED');
            } catch {
              throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
            }
          }
          return result;
        },
        (raw) => {
          const result = object(raw);
          if (kind === 'apply' && result['resourceId'] != null)
            throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
          return {
            command_id: nativeLoanId(
              result[kind === 'reschedule' ? 'resourceId' : 'commandId'],
            ),
          };
        },
      );
      const saved = await persistDispatch(outcome, (status, result) =>
        workflow(
          status === 'succeeded'
            ? 'submitted'
            : status === 'rejected'
              ? 'failed'
              : 'uncertain',
          input.request_id,
          input.link,
          kind,
          hash,
          result['command_id'] ?? null,
        ),
      );
      if (outcome.status === 'rejected') throw outcome.error;
      return saved;
    },
  );

  app.post<{
    Params: Params & { command: string };
    Body: { decision: 'approve' | 'reject'; hash: string };
  }>(
    '/api/lenders/:id/loans/:command/review',
    {
      schema: {
        params: shape({ id: uuid, command: uuid }),
        body: shape({
          decision: { ...string, enum: ['approve', 'reject'] },
          hash: { ...string, pattern: '^[a-f0-9]{64}$' },
        }),
        response: { 200: receipt, ...errors },
      },
    },
    async (request, reply) => {
      const { staff, workflow, read, account, borrower, gatewayOnly } =
        await scope(request, reply, request.params.id);
      if (!staff.roles.includes('manager'))
        throw new ApiError(403, 'PERMISSION_DENIED');
      requirePrivateGateway(staff.localTest, gatewayOnly);
      const id = request.params.command;
      const entry = object(await workflow('read', id));
      const kind = operationOf(entry);
      const { decision, hash } = request.body;
      if (kind === 'reschedule') {
        const permission =
          decision === 'approve'
            ? 'APPROVE_RESCHEDULELOAN'
            : 'REJECT_RESCHEDULELOAN';
        if (
          entry['can_review'] !== true ||
          !staff.permissions.includes(permission) ||
          !staff.permissions.includes('READ_RESCHEDULELOAN')
        )
          throw new ApiError(403, 'PERMISSION_DENIED');
        const body = object(entry['rescheduling']);
        if (hash !== entry['fingerprint'] || hash !== loanHash(body))
          throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
        const application = textField(entry, 'application');
        const target = await account(application, true);
        const draft = nativeLoanId(entry['command']);
        const installment = await readRescheduleDraft(
          read,
          draft,
          body,
          target.client,
        );
        if (body['loanId'] !== target.loan)
          throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
        if (decision === 'approve')
          await verifyReschedule(
            (path) => read('GET', path),
            staff.office,
            'loan.reschedule.request',
            body,
            null,
          );
        await requireReschedulePolicy(read, permission);
        const claim = object(await workflow(decision, id, null, null, hash));
        if (claim['status'] !== 'claimed') return claim;
        const outcome = await captureDispatch(
          async () => {
            await read(
              'POST',
              `rescheduleloans/${draft}?command=${decision}`,
              {
                [decision === 'approve' ? 'approvedOnDate' : 'rejectedOnDate']:
                  currentBusinessDay(staff.timeZone),
                dateFormat: 'yyyy-MM-dd',
                locale: 'en',
              },
              loanHash(['lender-loan-review', id, decision]),
            );
            try {
              const after = object(
                await read('GET', `rescheduleloans/${draft}`),
              );
              if (
                after['id'] !== draft ||
                after['loanId'] !== target.loan ||
                object(after['statusEnum'])[
                  decision === 'approve' ? 'approved' : 'rejected'
                ] !== true
              )
                throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
              if (decision === 'approve') {
                const { data } = await account(application, true);
                const moved = lenderSchedule(data, staff.currency).find(
                  (row) => row.installment === installment,
                );
                const precision = loanCurrency(data, staff.currency);
                if (
                  moved?.due_on !== body['adjustedDueDate'] ||
                  fineractMinor(
                    summaryAmount(data, 'totalOutstanding'),
                    precision,
                  ) !==
                    fineractMinor(
                      summaryAmount(target.data, 'totalOutstanding'),
                      precision,
                    )
                )
                  throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
              }
            } catch {
              throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
            }
            return draft;
          },
          (resource) => ({ resource_id: nativeLoanId(resource) }),
        );
        const saved = await persistDispatch(outcome, (status, result) =>
          workflow(
            status === 'succeeded'
              ? decision === 'approve'
                ? 'posted'
                : 'declined'
              : status === 'rejected'
                ? 'check_failed'
                : 'check_uncertain',
            id,
            null,
            null,
            hash,
            result['resource_id'] ?? null,
          ),
        );
        if (outcome.status === 'rejected') throw outcome.error;
        return saved;
      }
      if (
        entry['can_review'] !== true ||
        !staff.permissions.includes(`${loanActions[kind].permission}_CHECKER`)
      )
        throw new ApiError(403, 'PERMISSION_DENIED');
      const command = nativeLoanId(entry['command']);
      const application =
        kind === 'apply' ? id : textField(entry, 'application');
      const target = kind === 'apply' ? null : await account(application);
      const client =
        target?.client ?? (await borrower(textField(entry, 'activation')));
      const queue = lenderRecords(
        await read('GET', 'makercheckers?includeJson=true'),
      );
      const body = verifyLoanAudit(
        kind,
        queue.find((row) => row['id'] === command),
        hash,
        application,
        target?.loan,
      );
      if (
        !body ||
        hash !== entry['fingerprint'] ||
        (kind === 'apply' && body['clientId'] !== client)
      )
        throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
      const proposedWriteoff =
        decision === 'approve' && kind === 'writeoff' && target
          ? requireWriteoffBalance(body, target.data, staff.currency)
          : null;
      const correction =
        decision === 'approve' && kind === 'correct' && target
          ? await checkCorrection(
              read,
              staff.permissions,
              body,
              target.loan,
              target.data,
              staff.currency,
            )
          : null;
      if (correction)
        await workflow(
          'correction_source',
          application,
          null,
          null,
          null,
          correction.transaction,
        );
      let cash: Awaited<ReturnType<typeof prepareLoanCash>> | null = null;
      if (decision === 'approve') {
        if (target && (kind === 'disburse' || kind === 'repay')) {
          const cashMethod = await isCashPayment(
            read,
            staff.permissions,
            body['paymentTypeId'],
          );
          if (cashMethod !== (entry['drawer'] != null))
            throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
          if (cashMethod && kind === 'disburse' && !staff.cashDisbursement)
            throw new ApiError(409, 'LENDER_CASH_DISBURSEMENT_UNAVAILABLE');
          if (cashMethod)
            cash = await prepareLoanCash(
              read,
              staff,
              kind,
              body,
              target.data,
              object(entry['drawer']),
            );
          if (
            cash &&
            kind === 'disburse' &&
            fineractMinor(cash.amount, cash.digits) !==
              fineractMinor(textField(body, 'transactionAmount'), cash.digits)
          )
            throw new ApiError(409, 'LENDER_LOAN_REVIEW_CHANGED');
        }
        if (target) requireLoanStage(kind, target.data);
        if (kind === 'repay' && target)
          checkRepaymentLimit(body, target.data, staff.currency);
        await requireLoanChecker(read, kind);
      }
      const claim = object(await workflow(decision, id, null, null, hash));
      if (claim['status'] !== 'claimed') return claim;
      const outcome = await captureDispatch(
        async () => {
          const result = object(
            await read(
              'POST',
              `makercheckers/${command}?command=${decision}`,
              {},
              loanHash(['lender-loan-review', id, decision]),
            ),
          );
          try {
            if (decision === 'reject') {
              if (result['commandId'] !== command)
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
              return { command_id: command };
            }
            const resource = nativeLoanId(result['resourceId']);
            const loan = target?.loan ?? resource;
            const after = await readScopedLoan(
              read,
              application,
              loan,
              client,
              staff.currency,
            );
            if (kind === 'repay') {
              const transaction = object(
                await read('GET', `loans/${loan}/transactions/${resource}`),
              );
              const digits = loanCurrency(after, staff.currency);
              if (
                transaction['id'] !== resource ||
                transaction['manuallyReversed'] !== false ||
                object(transaction['type'])['repayment'] !== true ||
                fineractMinor(textField(transaction, 'amount'), digits) !==
                  fineractMinor(textField(body, 'transactionAmount'), digits)
              )
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
            } else if (kind === 'correct') {
              if (!correction || resource === correction.transaction)
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
              const [original, replacement] = await Promise.all([
                repaymentTransaction(read, loan, correction.transaction),
                repaymentTransaction(read, loan, resource),
              ]);
              const digits = loanCurrency(after, staff.currency);
              if (
                original['manuallyReversed'] !== true ||
                replacement['manuallyReversed'] !== false ||
                transactionDate(replacement) !== body['transactionDate'] ||
                transactionPayment(replacement) !== body['paymentTypeId'] ||
                fineractMinor(textField(replacement, 'amount'), digits) !==
                  fineractMinor(textField(body, 'transactionAmount'), digits)
              )
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
            } else if (kind === 'writeoff') {
              const digits = loanCurrency(after, staff.currency);
              const writtenOff = (data: Row) =>
                BigInt(
                  fineractMinor(summaryAmount(data, 'totalWrittenOff'), digits),
                );
              if (
                !proposedWriteoff ||
                !target ||
                object(after['status'])['closedWrittenOff'] !== true ||
                fineractMinor(
                  textField(object(after['summary']), 'totalOutstanding'),
                  digits,
                ) !== '0' ||
                writtenOff(after) - writtenOff(target.data) !==
                  BigInt(fineractMinor(proposedWriteoff.amount, digits))
              )
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
            } else {
              const state = {
                apply: 'pendingApproval',
                approve: 'waitingForDisbursal',
                disburse: 'active',
              }[kind];
              if (object(after['status'])[state] !== true)
                throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
            }
            const custody =
              cash && (kind === 'repay' || kind === 'disburse')
                ? await confirmLoanCash(
                    read,
                    staff,
                    cash,
                    kind,
                    loan,
                    command,
                    nativeLoanId(entry['native_maker']),
                    kind === 'repay'
                      ? resource
                      : nativeLoanId(result['subResourceId']),
                  )
                : null;
            return {
              resource_id: ['repay', 'writeoff', 'correct'].includes(kind)
                ? resource
                : loan,
              custody,
            };
          } catch {
            throw new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN');
          }
        },
        (result) => {
          const confirmed = object(result);
          return decision === 'approve'
            ? {
                resource_id: nativeLoanId(confirmed['resource_id']),
                ...(confirmed['custody']
                  ? {
                      cash_transaction: nativeLoanId(
                        object(confirmed['custody'])['transaction'],
                      ),
                      custody_hash: textField(
                        object(confirmed['custody']),
                        'hash',
                      ),
                    }
                  : {}),
              }
            : { command_id: nativeLoanId(confirmed['command_id']) };
        },
      );
      const saved = await persistDispatch(outcome, (status, result) =>
        workflow(
          status === 'succeeded'
            ? decision === 'approve'
              ? 'posted'
              : 'declined'
            : status === 'rejected'
              ? 'check_failed'
              : 'check_uncertain',
          id,
          null,
          null,
          hash,
          result['resource_id'] ?? null,
          result['cash_transaction']
            ? {
                transaction: result['cash_transaction'],
                hash: result['custody_hash'],
              }
            : null,
        ),
      );
      if (outcome.status === 'rejected') throw outcome.error;
      return saved;
    },
  );
}
