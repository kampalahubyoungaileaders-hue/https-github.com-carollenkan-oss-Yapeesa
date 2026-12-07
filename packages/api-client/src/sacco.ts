export type SaccoJson =
  null | boolean | string | SaccoJson[] | { [key: string]: SaccoJson };
export interface SaccoField {
  key: string;
  label: string;
  type: 'text' | 'id' | 'decimal' | 'integer' | 'date' | 'boolean';
  required: boolean;
}
export interface SaccoOperation {
  id: string;
  label: string;
  resource: string;
  fields: SaccoField[];
  target: boolean;
  sub_target: boolean;
  quote: boolean;
}
export interface SaccoCatalog {
  resources: {
    id: string;
    label: string;
    detail: boolean;
    template: boolean;
    page: boolean;
  }[];
  operations: SaccoOperation[];
}
export interface SaccoReconciliationAttempt {
  kind: 'command' | 'independent';
  id: string;
  actor: string;
  engine_user: string;
  operation: string;
  request_hash: string;
  date: string;
  status: string;
  resolved: boolean;
  review: null | {
    id: string;
    evidence: Record<string, string>;
    evidence_hash: string;
    note: string;
    review_hash: string;
    actor: string;
    decision: null | { approved: boolean; actor: string; note: string };
    can_check: boolean;
  };
}
export interface SaccoAuditEvidence {
  proof: Record<string, string>;
  evidenceHash: string;
  command: SaccoJson;
}
export interface SaccoReportDefinition {
  id: string;
  name: string;
  description: string;
  category?: string;
  parameters: {
    key: string;
    label: string;
    type: 'date' | 'integer' | 'currency';
  }[];
}
export interface SaccoReportResult {
  report: SaccoReportDefinition;
  parameters: Record<string, string>;
  generated: string;
  columns: string[];
  rows: (string | null)[][];
}

export interface SaccoCashCount {
  id: string;
  actor: string;
  engine_user: string;
  day: string;
  currency: string;
  digits: number;
  expected_minor: string;
  counted_minor: string;
  variance_minor: string;
  note: string;
  review_hash: string;
  recorded_at: string;
  status:
    'awaiting_verification' | 'variance_unresolved' | 'verified' | 'rejected';
  can_review: boolean;
  can_verify: boolean;
  review_actor: string | null;
  review_note: string | null;
  recounted_minor: string | null;
  reviewed_at: string | null;
  closed: false;
}
export type SaccoCashCountCommand =
  | {
      action: 'submit';
      id: string;
      currency: string;
      digits: number;
      physical: string;
      note: string;
    }
  | {
      action: 'verify';
      id: string;
      physical: string;
      note: string;
      review_hash: string;
    }
  | { action: 'reject'; id: string; note: string; review_hash: string };
export type SaccoStaffRole =
  'manager' | 'accountant' | 'loan_officer' | 'teller' | 'field_officer';
export interface SaccoStaffPlan {
  request_id: string;
  person: string;
  office: string;
  staff: string;
  roles: SaccoStaffRole[];
  reason: string;
}
export interface SaccoStaffJob {
  id: string;
  organisation: string;
  person: string;
  office: string;
  staff: string;
  roles: SaccoStaffRole[];
  reason: string;
  status: 'pending' | 'running' | 'completed';
  recorded_at: string;
  completed_at: string | null;
}
export interface MemberInstitution {
  id: string;
  name: string;
  currency: string;
  kind: 'sacco' | 'lender';
}
export interface MemberCandidate {
  id: string;
  name: string;
  phone: string;
}
export interface MemberPreview {
  profile: Record<string, SaccoJson>;
  evidence: string;
}
export interface MemberBinding {
  id: string;
  person: string;
  name: string;
  client: string;
  office: string;
  evidence_hash: string;
  reason: string;
  review_hash: string;
  actor: string;
  created: string;
  status: 'awaiting_review' | 'approved' | 'active' | 'rejected' | 'revoked';
  can_review: boolean;
  native_cleanup: boolean;
  decision_note: string | null;
  reviewer: string | null;
}
export interface MemberReview {
  id: string;
  person: string;
  client: string;
  office: string;
  evidence_hash: string;
  review_hash: string;
  person_name: string;
  person_phone: string;
  profile: Record<string, SaccoJson>;
  current_evidence: string;
}
export interface MemberProposal {
  request_id: string;
  person: string;
  client: string;
  reason: string;
  identity_confirmed: true;
  evidence_hash: string;
}
export type MemberRecordKind =
  'profile' | 'accounts' | 'savings' | 'loans' | 'shares';
export interface MemberRecord {
  generated: string;
  kind: MemberRecordKind;
  data: SaccoJson;
}
