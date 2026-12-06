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
