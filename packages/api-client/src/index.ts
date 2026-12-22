import type {
  KycRetentionPolicy,
  KycPolicyCommand,
  KycRetentionView,
  KycRetentionReview,
  KycRetentionCommand,
} from './kyc-retention.js';
export type {
  KycRetentionPolicy,
  KycPolicyCommand,
  KycRetentionView,
  KycRetentionReview,
  KycRetentionCommand,
  KycBundle,
} from './kyc-retention.js';
import type { KycNativeReceipt } from './kyc.js';
export type { KycNativeReceipt } from './kyc.js';
import {
  kycPath,
  type KycScope,
  type KycList,
  type KycDetail,
  type KycUpload,
  type KycSubmit,
} from './kyc.js';
export type {
  KycScope,
  KycList,
  KycDetail,
  KycUpload,
  KycSubmit,
  KycProfile,
  KycDocument,
  KycSubmission,
  KycCategory,
} from './kyc.js';
import type {
  MemberInstitution,
  MemberCandidate,
  MemberPreview,
  MemberBinding,
  MemberReview,
  MemberProposal,
  MemberRecordKind,
  MemberRecord,
} from './sacco.js';
export type {
  MemberInstitution,
  MemberCandidate,
  MemberPreview,
  MemberBinding,
  MemberReview,
  MemberProposal,
  MemberRecordKind,
  MemberRecord,
} from './sacco.js';
import type { SaccoStaffJob, SaccoStaffPlan } from './sacco.js';
export type { SaccoStaffJob, SaccoStaffPlan, SaccoStaffRole } from './sacco.js';
import type { SaccoCashCount, SaccoCashCountCommand } from './sacco.js';
export type { SaccoCashCount, SaccoCashCountCommand } from './sacco.js';
import type {
  SaccoCatalog,
  SaccoJson,
  SaccoReconciliationAttempt,
  SaccoAuditEvidence,
} from './sacco';
export type { SaccoReconciliationAttempt, SaccoAuditEvidence } from './sacco';
import type { SaccoReportDefinition, SaccoReportResult } from './sacco';
export type { SaccoReportDefinition, SaccoReportResult } from './sacco';
export type {
  SaccoCatalog,
  SaccoJson,
  SaccoField,
  SaccoOperation,
} from './sacco';
import { v7 } from 'uuid';
import type { paths } from './schema';
export type ProgrammeList =
  paths['/api/programmes']['get']['responses'][200]['content']['application/json'];
export type ProgrammeReport =
  paths['/api/programmes/{id}']['get']['responses'][200]['content']['application/json'];
export type AdminProgrammeWorkspace =
  paths['/api/admin/programmes']['get']['responses'][200]['content']['application/json'];
export type AdminProgrammeInput =
  paths['/api/admin/programmes']['post']['requestBody']['content']['application/json'];
export type Recovery =
  paths['/api/auth/recovery/verify']['post']['responses'][200]['content']['application/json'];
export type Session =
  paths['/api/session']['get']['responses'][200]['content']['application/json'];
export type GroupList =
  paths['/api/groups']['get']['responses'][200]['content']['application/json'];
export type SavedWorkspace =
  paths['/api/groups/{id}']['get']['responses'][200]['content']['application/json'];
export type SharePurchase =
  paths['/api/groups/{id}/shares']['post']['requestBody']['content']['application/json'];
export type Receipt =
  paths['/api/groups/{id}/shares']['post']['responses'][200]['content']['application/json'];
export type ShareReversal =
  paths['/api/groups/{id}/reversals']['post']['requestBody']['content']['application/json'];
export type FinalShareout =
  paths['/api/groups/{id}/shareout']['get']['responses'][200]['content']['application/json'];
export type FinalShareoutCommand =
  paths['/api/groups/{id}/shareout']['post']['requestBody']['content']['application/json'];
export type ShareOutPreview =
  paths['/api/groups/{id}/shareout-preview']['get']['responses'][200]['content']['application/json'];
export type Factor =
  paths['/api/auth/mfa/enroll']['post']['responses'][200]['content']['application/json'];
export type AdminWorkspace =
  paths['/api/admin/workspace']['get']['responses'][200]['content']['application/json'];
export type ReviewWorkspace =
  paths['/api/groups/{id}/reviews']['get']['responses'][200]['content']['application/json'];
export type ReviewCommand =
  paths['/api/groups/{id}/reviews']['post']['requestBody']['content']['application/json'];
export type RecoveryWorkspace =
  paths['/api/admin/authenticator-recovery']['get']['responses'][200]['content']['application/json'];
export type StaffWorkspace =
  paths['/api/admin/staff']['get']['responses'][200]['content']['application/json'];
export type StaffInviteInput =
  paths['/api/admin/staff/invitations']['post']['requestBody']['content']['application/json'];
export type AdminNewCycleInput =
  paths['/api/admin/groups/{id}/cycles']['post']['requestBody']['content']['application/json'];
export type AdminGroupInput =
  paths['/api/admin/groups']['post']['requestBody']['content']['application/json'];
export type AdminSettingsInput =
  paths['/api/admin/groups/{id}/settings']['post']['requestBody']['content']['application/json'];
export type AdminMemberInput =
  paths['/api/admin/groups/{id}/members']['post']['requestBody']['content']['application/json'];
export type AdminRoleInput =
  paths['/api/admin/groups/{id}/roles']['post']['requestBody']['content']['application/json'];
export class ClientError extends Error {
  constructor(
    public status: number,
    public code: string,
    public fields?: string[],
  ) {
    super(code);
  }
}
export type LoanWorkspace =
  paths['/api/groups/{id}/loans']['get']['responses'][200]['content']['application/json'];
export type LoanCommand =
  paths['/api/groups/{id}/loans']['post']['requestBody']['content']['application/json'];
export type LoanPolicyInput =
  paths['/api/admin/groups/{id}/loans']['post']['requestBody']['content']['application/json'];
export type LoanQuoteInput =
  paths['/api/groups/{id}/loans/quote']['post']['requestBody']['content']['application/json'];
export type LoanQuote =
  paths['/api/groups/{id}/loans/quote']['post']['responses'][200]['content']['application/json'];
export type FineWorkspace =
  paths['/api/groups/{id}/fines']['get']['responses'][200]['content']['application/json'];
export type FineCommand =
  paths['/api/groups/{id}/fines']['post']['requestBody']['content']['application/json'];
export type FinePolicyInput =
  paths['/api/admin/groups/{id}/fines']['post']['requestBody']['content']['application/json'];
export type SocialWorkspace =
  paths['/api/groups/{id}/social']['get']['responses'][200]['content']['application/json'];
export type SocialCommand =
  paths['/api/groups/{id}/social']['post']['requestBody']['content']['application/json'];
export type SocialRuleInput =
  paths['/api/admin/groups/{id}/social']['post']['requestBody']['content']['application/json'];
export type MeetingWorkspace =
  paths['/api/groups/{id}/meetings']['get']['responses'][200]['content']['application/json'];
export type MeetingCommand =
  paths['/api/groups/{id}/meetings']['post']['requestBody']['content']['application/json'];
async function request<T>(url: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      // Allow a sleeping host to start. Never retry a financial/auth mutation
      // automatically: the first request may already have been processed.
      signal: AbortSignal.timeout(90000),
    });
  } catch {
    throw new ClientError(0, 'NETWORK_ERROR');
  }
  let value: unknown;
  try {
    value = await response.json();
  } catch {
    // A starting host can return an HTML loading page instead of API JSON.
    throw new ClientError(503, 'BACKEND_UNAVAILABLE');
  }
  if (!response.ok) {
    const code =
      value &&
      typeof value === 'object' &&
      'error' in value &&
      typeof value.error === 'string'
        ? value.error
        : 'REQUEST_FAILED';
    const fields =
      value &&
      typeof value === 'object' &&
      'fields' in value &&
      Array.isArray(value.fields)
        ? value.fields
            .filter(
              (f: unknown) =>
                typeof f === 'string' && /^[A-Za-z0-9_]{1,80}$/.test(f),
            )
            .slice(0, 20)
        : undefined;
    throw new ClientError(response.status, code, fields);
  }
  return value as T;
}
async function downloadPdf(path: string, body?: unknown): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(path, {
      credentials: 'same-origin',
      signal: AbortSignal.timeout(90000),
      ...(body
        ? {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
          }
        : {}),
    });
  } catch {
    throw new ClientError(0, 'NETWORK_ERROR');
  }
  if (!response.ok) {
    let value: unknown;
    try {
      value = await response.json();
    } catch {
      throw new ClientError(503, 'BACKEND_UNAVAILABLE');
    }
    throw new ClientError(
      response.status,
      value &&
        typeof value === 'object' &&
        'error' in value &&
        typeof value.error === 'string'
        ? value.error
        : 'REQUEST_FAILED',
    );
  }
  if (!response.headers.get('Content-Type')?.startsWith('application/pdf'))
    throw new ClientError(503, 'BACKEND_UNAVAILABLE');
  return response.blob();
}
export type LenderList =
  paths['/api/lenders']['get']['responses'][200]['content']['application/json'];
export type LenderCollections =
  paths['/api/lenders/{id}/collections']['get']['responses'][200]['content']['application/json'];
export type LenderLoanView =
  paths['/api/lenders/{id}/loans']['get']['responses'][200]['content']['application/json'];
export type LenderLoanInput =
  paths['/api/lenders/{id}/loans']['post']['requestBody']['content']['application/json'];
type LenderLoanReview =
  paths['/api/lenders/{id}/loans/{command}/review']['post']['requestBody']['content']['application/json'];
type LenderLoanReceipt =
  paths['/api/lenders/{id}/loans']['post']['responses'][200]['content']['application/json'];
export type LenderLoanBalance =
  paths['/api/lenders/{id}/loans/{application}']['get']['responses'][200]['content']['application/json'];
export type LenderBorrowers =
  paths['/api/lenders/{id}/borrowers']['get']['responses'][200]['content']['application/json'];
export type LenderBorrowerProfile =
  paths['/api/lenders/{id}/borrowers/{enrollment}']['get']['responses'][200]['content']['application/json'];
export type LenderEnrollment =
  paths['/api/lenders/{id}/borrowers']['post']['requestBody']['content']['application/json'];
type LenderActivation =
  paths['/api/lenders/{id}/borrowers/{enrollment}/activate']['post']['requestBody']['content']['application/json'];
type LenderEnrollmentReceipt =
  paths['/api/lenders/{id}/borrowers']['post']['responses'][200]['content']['application/json'];
type LenderBorrowerDecision =
  paths['/api/lenders/{id}/borrowers/{enrollment}/review']['post']['requestBody']['content']['application/json'];
export type SaccoList =
  paths['/api/saccos']['get']['responses'][200]['content']['application/json'];
export type SaccoSummary =
  paths['/api/saccos/{id}']['get']['responses'][200]['content']['application/json'];
export type SaccoCommand =
  paths['/api/saccos/{id}/commands']['post']['requestBody']['content']['application/json'];
export type SaccoSetup =
  paths['/api/admin/saccos']['post']['requestBody']['content']['application/json'];
export const api = {
  lenders: () => request<LenderList>('/api/lenders'),
  lenderCollections: (org: string) =>
    request<LenderCollections>(
      `/api/lenders/${encodeURIComponent(org)}/collections`,
    ),
  lenderLoans: (org: string) =>
    request<LenderLoanView>(`/api/lenders/${encodeURIComponent(org)}/loans`),
  lenderLoanBalance: (org: string, application: string) =>
    request<LenderLoanBalance>(
      `/api/lenders/${encodeURIComponent(org)}/loans/${encodeURIComponent(application)}`,
    ),
  lenderLoanSubmit: (org: string, input: LenderLoanInput) =>
    request<LenderLoanReceipt>(
      `/api/lenders/${encodeURIComponent(org)}/loans`,
      input,
    ),
  lenderLoanReview: (org: string, command: string, input: LenderLoanReview) =>
    request<LenderLoanReceipt>(
      `/api/lenders/${encodeURIComponent(org)}/loans/${encodeURIComponent(command)}/review`,
      input,
    ),
  lenderBorrowers: (org: string) =>
    request<LenderBorrowers>(
      `/api/lenders/${encodeURIComponent(org)}/borrowers`,
    ),
  lenderBorrowerProfile: (org: string, enrollment: string) =>
    request<LenderBorrowerProfile>(
      `/api/lenders/${encodeURIComponent(org)}/borrowers/${encodeURIComponent(enrollment)}`,
    ),
  lenderEnroll: (org: string, body: LenderEnrollment) =>
    request<LenderEnrollmentReceipt>(
      `/api/lenders/${encodeURIComponent(org)}/borrowers`,
      body,
    ),
  lenderActivateBorrower: (
    org: string,
    enrollment: string,
    body: LenderActivation,
  ) =>
    request<LenderEnrollmentReceipt>(
      `/api/lenders/${encodeURIComponent(org)}/borrowers/${encodeURIComponent(enrollment)}/activate`,
      body,
    ),
  lenderReviewBorrower: (
    org: string,
    id: string,
    body: LenderBorrowerDecision,
  ) =>
    request<LenderEnrollmentReceipt>(
      `/api/lenders/${encodeURIComponent(org)}/borrowers/${encodeURIComponent(id)}/review`,
      body,
    ),
  kycRetentionPolicy: (org: string) =>
    request<KycRetentionPolicy | null>(
      `/api/admin/saccos/${encodeURIComponent(org)}/kyc-retention-policy`,
    ),
  kycSetRetentionPolicy: (org: string, body: KycPolicyCommand) =>
    request<KycRetentionPolicy>(
      `/api/admin/saccos/${encodeURIComponent(org)}/kyc-retention-policy`,
      body,
    ),
  kycRetention: (scope: KycScope) =>
    request<KycRetentionView>(kycPath(scope) + '/retention'),
  kycRetentionReview: (scope: KycScope, id: string) =>
    request<KycRetentionReview>(
      kycPath(scope) + '/retention/' + encodeURIComponent(id),
    ),
  kycRetentionCommand: (scope: KycScope, body: KycRetentionCommand) =>
    request<Record<string, unknown>>(kycPath(scope) + '/retention', body),
  kycNativeStatus: (scope: KycScope, id: string) =>
    request<KycNativeReceipt>(
      kycPath(scope) + '/submissions/' + encodeURIComponent(id) + '/native',
    ),
  kycNativeSync: (scope: KycScope, id: string) =>
    request<KycNativeReceipt>(
      kycPath(scope) + '/submissions/' + encodeURIComponent(id) + '/native',
      {},
    ),
  kycList: (scope: KycScope) => request<KycList>(kycPath(scope)),
  kycUpload: (scope: KycScope, body: KycUpload) =>
    request<{ id: string; hash: string; removed?: boolean }>(
      kycPath(scope) + '/documents',
      body,
    ),
  kycDocument: (scope: KycScope, id: string) =>
    request<{ content: string; mime: string; size: number; filename: string }>(
      kycPath(scope) + '/documents/' + encodeURIComponent(id),
    ),
  kycSubmit: (scope: KycScope, body: KycSubmit) =>
    request<{ id: string; review_hash: string }>(
      kycPath(scope) + '/submissions',
      body,
    ),
  kycDetail: (scope: KycScope, id: string) =>
    request<KycDetail>(
      kycPath(scope) + '/submissions/' + encodeURIComponent(id),
    ),
  kycReview: (
    scope: KycScope,
    id: string,
    body: {
      review_hash: string;
      approved: boolean;
      note: string;
      identity_confirmed: boolean;
    },
  ) =>
    request<{ id: string; reviewed: boolean }>(
      kycPath(scope) + '/submissions/' + encodeURIComponent(id) + '/review',
      body,
    ),
  memberStatementPdf: (
    org: string,
    kind: 'savings' | 'loans' | 'shares',
    record: string,
    range?: { from: string; to: string },
  ) =>
    downloadPdf(
      `/api/member/institutions/${org}/statements/${kind}/${record}.pdf${range ? '?' + new URLSearchParams(range) : ''}`,
    ),
  memberInstitutions: () =>
    request<MemberInstitution[]>('/api/member/institutions'),
  memberRecord: (org: string, kind: MemberRecordKind, record?: string) =>
    request<MemberRecord>(
      `/api/member/institutions/${org}/records/${kind}${record ? '?record=' + encodeURIComponent(record) : ''}`,
    ),
  memberBindings: (org: string) =>
    request<MemberBinding[]>(`/api/saccos/${org}/member-access`),
  memberCandidate: (org: string, phone: string) =>
    request<MemberCandidate | null>(`/api/saccos/${org}/member-candidate`, {
      phone,
    }),
  memberPreview: (org: string, client: string) =>
    request<MemberPreview>(
      `/api/saccos/${org}/member-client/${encodeURIComponent(client)}`,
    ),
  memberPropose: (org: string, body: MemberProposal) =>
    request<{ id: string; status: string }>(
      `/api/saccos/${org}/member-access`,
      body,
    ),
  memberReview: (org: string, id: string) =>
    request<MemberReview>(`/api/saccos/${org}/member-access/${id}`),
  memberAccessDecision: (
    org: string,
    id: string,
    body: {
      action: 'approve' | 'reject' | 'activate' | 'revoke';
      review_hash?: string;
      reason?: string;
      identity_confirmed?: boolean;
    },
  ) =>
    request<{ id: string; status: string }>(
      `/api/saccos/${org}/member-access/${id}`,
      body,
    ),
  saccoStaffJobs: () => request<SaccoStaffJob[]>('/api/admin/sacco-staff-sync'),
  saccoStaffQueue: (org: string, body: SaccoStaffPlan) =>
    request<{ id: string; status: string }>(
      `/api/admin/saccos/${org}/staff-sync`,
      body,
    ),
  saccoStaffRun: (id: string) =>
    request<{ id: string; status: string }>(
      `/api/admin/sacco-staff-sync/${id}/run`,
      {},
    ),
  saccoCashCounts: (id: string, teller: string, cashier: string, offset = 0) =>
    request<SaccoCashCount[]>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/counts?offset=${offset}`,
    ),
  saccoCashDayReview: (
    id: string,
    teller: string,
    cashier: string,
    currency: string,
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/day-review?${new URLSearchParams({ currency })}`,
    ),
  saccoCashReviewHold: (
    id: string,
    teller: string,
    cashier: string,
    body: {
      action: 'start' | 'release' | 'close';
      id: string;
      currency?: string;
      evidence_hash?: string;
    },
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/day-review`,
      body,
    ),
  saccoCashCount: (
    id: string,
    teller: string,
    cashier: string,
    body: SaccoCashCountCommand,
  ) =>
    request<SaccoCashCount>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/counts`,
      body,
    ),
  saccoHeldCashCount: (
    id: string,
    teller: string,
    cashier: string,
    body?: {
      id: string;
      action: 'save' | 'count' | 'recount';
      currency?: string;
      evidence_hash?: string;
      amount?: string;
    },
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/day-count`,
      body,
    ),

  saccoCashiers: (
    id: string,
    teller: string,
    query: Record<string, string> = {},
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/tellers/${teller}/cashiers?${new URLSearchParams(query)}`,
    ),
  saccoCashCustody: (
    id: string,
    teller: string,
    cashier: string,
    source: 'savings' | 'loan',
    transaction: string,
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/tellers/${teller}/cashiers/${cashier}/custody/${source}/${transaction}`,
    ),
  saccoReportDefinition: (id: string, report: string) =>
    request<SaccoReportDefinition>(`/api/saccos/${id}/reports/${report}`),
  saccoRunReport: (
    id: string,
    report: string,
    parameters: Record<string, string>,
  ) =>
    request<SaccoReportResult>(`/api/saccos/${id}/reports/${report}/json`, {
      parameters,
    }),
  saccoReportPdf: (
    id: string,
    report: string,
    parameters: Record<string, string>,
  ) => downloadPdf(`/api/saccos/${id}/reports/${report}/pdf`, { parameters }),
  saccoReconciliation: (id: string, offset = 0) =>
    request<SaccoReconciliationAttempt[]>(
      `/api/saccos/${id}/reconciliation?offset=${offset}`,
    ),
  saccoAuditEvidence: (id: string, audit: string) =>
    request<SaccoAuditEvidence>(
      `/api/saccos/${id}/reconciliation/audits/${audit}`,
    ),
  saccoReconcile: (
    id: string,
    body: {
      id: string;
      action: 'prepare' | 'decide';
      kind?: string;
      request?: string;
      audit: string;
      evidence_hash: string;
      review_hash?: string;
      approved?: boolean;
      note: string;
    },
  ) => request(`/api/saccos/${id}/reconciliation`, body),
  saccos: () => request<SaccoList>('/api/saccos'),
  saccoSummary: (id: string) => request<SaccoSummary>(`/api/saccos/${id}`),
  saccoConnect: (
    id: string,
    body: { username: string; password: string; device_id: string },
  ) => request(`/api/saccos/${id}/connect`, body),
  saccoReconnect: (id: string, device_id: string) =>
    request(`/api/saccos/${id}/reconnect`, { device_id }),
  saccoDisconnect: (id: string, device_id: string) =>
    request(`/api/saccos/${id}/disconnect`, { device_id }),
  saccoCatalog: (id: string) =>
    request<SaccoCatalog>(`/api/saccos/${id}/catalog`),
  saccoRecords: (
    id: string,
    resource: string,
    query: Record<string, string> = {},
  ) =>
    request<SaccoJson>(
      `/api/saccos/${id}/records/${resource}?${new URLSearchParams(query).toString()}`,
    ),
  saccoCommand: (id: string, body: SaccoCommand) =>
    request<{
      id?: string;
      status: string;
      result?: Record<string, string>;
      data?: SaccoJson;
    }>(`/api/saccos/${id}/commands`, body),
  saccoAdministration: () =>
    request<{
      saccos: (SaccoList[number] & { kind?: 'lender' | 'sacco' })[];
      instances: string[];
      staff: {
        organisation_id: string;
        person_id: string;
        name: string;
        role: string;
        engine_username: string | null;
        engine_user_id: string | null;
      }[];
    }>('/api/admin/saccos'),
  saccoAssignIdentity: (
    id: string,
    body: {
      request_id: string;
      device_id: string;
      person: string;
      user: string;
      username: string;
      reason: string;
    },
  ) => request<{ id: string }>(`/api/admin/saccos/${id}/identities`, body),
  saccoSetup: (body: SaccoSetup) =>
    request<{ id: string }>('/api/admin/saccos', body),
  loans: (id: string) =>
    request<LoanWorkspace>(`/api/groups/${encodeURIComponent(id)}/loans`),
  loanCommand: (id: string, input: LoanCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/loans`,
      input,
    ),
  loanPolicy: (id: string, input: LoanPolicyInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/loans`,
      input,
    ),
  loanQuote: (id: string, input: LoanQuoteInput) =>
    request<LoanQuote>(
      `/api/groups/${encodeURIComponent(id)}/loans/quote`,
      input,
    ),
  fines: (id: string) =>
    request<FineWorkspace>(`/api/groups/${encodeURIComponent(id)}/fines`),
  fineCommand: (id: string, input: FineCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/fines`,
      input,
    ),
  finePolicy: (id: string, input: FinePolicyInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/fines`,
      input,
    ),
  social: (id: string) =>
    request<SocialWorkspace>(`/api/groups/${encodeURIComponent(id)}/social`),
  socialCommand: (id: string, input: SocialCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/social`,
      input,
    ),
  socialRule: (id: string, input: SocialRuleInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/social`,
      input,
    ),
  meetings: (id: string) =>
    request<MeetingWorkspace>(`/api/groups/${encodeURIComponent(id)}/meetings`),
  meetingCommand: (id: string, input: MeetingCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/meetings`,
      input,
    ),
  recoveryCode: (phone: string) =>
    request<{ ok: boolean }>('/api/auth/recovery/code', { phone }),
  recoveryVerify: (phone: string, code: string) =>
    request<Recovery>('/api/auth/recovery/verify', { phone, code }),
  recoveryMfa: (factor_id: string, code: string) =>
    request<Recovery>('/api/auth/recovery/mfa', { factor_id, code }),
  recoveryComplete: (pin: string) =>
    request<{ ok: boolean; cleanup_complete: boolean }>(
      '/api/auth/recovery/complete',
      { pin },
    ),
  recoveryFinish: () =>
    request<{ ok: boolean; cleanup_complete: boolean }>(
      '/api/auth/recovery/finish',
      {},
    ),
  recoveryCancel: () =>
    request<{ ok: boolean }>('/api/auth/recovery/cancel', {}),
  statement: (id: string, memberId?: string) =>
    downloadPdf(
      `/api/groups/${encodeURIComponent(id)}/statement.pdf${memberId ? `?member_id=${encodeURIComponent(memberId)}` : ''}`,
    ),
  audit: (id: string, from: string, to: string, reference?: string) =>
    downloadPdf(
      `/api/groups/${encodeURIComponent(id)}/audit.pdf?${new URLSearchParams({ from, to, ...(reference ? { reference } : {}) })}`,
    ),
  billing: () =>
    request<{
      organisations: {
        id: string;
        name: string;
        currency: string;
        minor_digits: number;
      }[];
      invoices: {
        id: string;
        organisation: string;
        currency: string;
        minor_digits: number;
        amount_minor: string;
        description: string;
        due_on: string;
        payment_reference: string | null;
      }[];
    }>('/api/admin/billing'),
  issueInvoice: (invoice: {
    id: string;
    organisation: string;
    amount_minor: string;
    description: string;
    due_on: string;
  }) => request<{ id: string }>('/api/admin/billing/invoices', invoice),
  settleInvoice: (id: string, reference: string) =>
    request<{ id: string }>(
      `/api/admin/billing/invoices/${encodeURIComponent(id)}/payment`,
      { reference },
    ),
  adminWorkspace: () => request<AdminWorkspace>('/api/admin/workspace'),
  programmes: () => request<ProgrammeList>('/api/programmes'),
  programmeReport: (id: string, asOf?: string) =>
    request<ProgrammeReport>(
      `/api/programmes/${encodeURIComponent(id)}${asOf ? `?${new URLSearchParams({ as_of: asOf })}` : ''}`,
    ),
  adminProgrammes: () =>
    request<AdminProgrammeWorkspace>('/api/admin/programmes'),
  adminProgramme: (input: AdminProgrammeInput) =>
    request<{ id: string }>('/api/admin/programmes', input),

  reviews: (id: string) =>
    request<ReviewWorkspace>(`/api/groups/${encodeURIComponent(id)}/reviews`),
  reviewCommand: (id: string, input: ReviewCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/reviews`,
      input,
    ),
  recoveryRequest: (request_id: string, reason: string) =>
    request<{ id: string }>('/api/auth/recovery/lost-authenticator', {
      request_id,
      reason,
    }),
  recoveryEnroll: () => request<Factor>('/api/auth/recovery/enroll', {}),
  recoveryWorkspace: () =>
    request<RecoveryWorkspace>('/api/admin/authenticator-recovery'),
  recoveryApprove: (
    id: string,
    request_id: string,
    evidence: string,
    identity_verified: boolean,
  ) =>
    request<{ id: string }>(
      `/api/admin/authenticator-recovery/${encodeURIComponent(id)}/approve`,
      { request_id, evidence, identity_verified },
    ),
  recoveryReset: (id: string) =>
    request<{ id: string }>(
      `/api/admin/authenticator-recovery/${encodeURIComponent(id)}/reset`,
      {},
    ),
  staffWorkspace: () => request<StaffWorkspace>('/api/admin/staff'),
  staffInvite: (input: StaffInviteInput) =>
    request<{ id: string }>('/api/admin/staff/invitations', input),
  staffInviteRetry: (id: string) =>
    request<{ id: string }>(
      `/api/admin/staff/invitations/${encodeURIComponent(id)}/retry`,
      {},
    ),
  finishStaffActivation: () =>
    request<Session>('/api/auth/invitation/finish', {}),
  adminStartCycle: (id: string, input: AdminNewCycleInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/cycles`,
      input,
    ),
  adminCreateGroup: (input: AdminGroupInput) =>
    request<{ id: string }>('/api/admin/groups', input),
  adminSettings: (id: string, input: AdminSettingsInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/settings`,
      input,
    ),
  adminAddMember: (id: string, input: AdminMemberInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/members`,
      input,
    ),
  adminRole: (id: string, input: AdminRoleInput) =>
    request<{ id: string }>(
      `/api/admin/groups/${encodeURIComponent(id)}/roles`,
      input,
    ),
  session: () => request<Session>('/api/session'),
  login: (phone: string, pin: string) =>
    request<Session>('/api/auth/login', { phone, pin }),
  requestInvitationCode: (phone: string) =>
    request<{ ok: boolean }>('/api/auth/invitation/code', { phone }),
  acceptInvitation: (phone: string, code: string, pin: string) =>
    request<Session>('/api/auth/invitation/accept', { phone, code, pin }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', {}),
  enroll: () => request<Factor>('/api/auth/mfa/enroll', {}),
  verify: (factor_id: string, code: string) =>
    request<Session>('/api/auth/mfa/verify', { factor_id, code }),
  groups: () => request<GroupList>('/api/groups'),
  workspace: (id: string) =>
    request<SavedWorkspace>(`/api/groups/${encodeURIComponent(id)}`),
  finalShareout: (id: string) =>
    request<FinalShareout>(`/api/groups/${encodeURIComponent(id)}/shareout`),
  shareoutCommand: (id: string, input: FinalShareoutCommand) =>
    request<{ id: string }>(
      `/api/groups/${encodeURIComponent(id)}/shareout`,
      input,
    ),
  shareOutPreview: (id: string) =>
    request<ShareOutPreview>(
      `/api/groups/${encodeURIComponent(id)}/shareout-preview`,
    ),
  recordShares: (id: string, input: SharePurchase) =>
    request<Receipt>(`/api/groups/${encodeURIComponent(id)}/shares`, input),
  reverseShares: (id: string, input: ShareReversal) =>
    request<Receipt>(`/api/groups/${encodeURIComponent(id)}/reversals`, input),
};
export function newTransactionId(): string {
  return v7();
}
