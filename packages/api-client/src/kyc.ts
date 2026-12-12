export type KycCategory =
  'identity_front' | 'identity_back' | 'address' | 'supporting';
export interface KycScope {
  org: string;
  client?: string;
}
export interface KycProfile {
  identity_type: 'national_id' | 'passport' | 'refugee_id' | 'other';
  identity_number: string;
  address: string;
  town: string;
  country: string;
  next_of_kin: {
    name: string;
    phone: string;
    relationship: string;
    consent: true;
  };
  consent: true;
}
export interface KycDocument {
  id: string;
  category: KycCategory;
  mime: string;
  size: number;
  hash: string;
  expires: string | null;
  recorded_at: string;
  removed: boolean;
}
export interface KycSubmission {
  id: string;
  submitted_by: string;
  review_hash: string;
  evidence_hash: string;
  document_ids: string[];
  recorded_at: string;
  status: 'awaiting_review' | 'reviewed' | 'rejected' | 'evidence_removed';
  reviewer: string | null;
  note: string | null;
  reviewed_at: string | null;
}
export interface KycList {
  documents: KycDocument[];
  submissions: KycSubmission[];
}
export interface KycDetail {
  id: string;
  profile: KycProfile;
  review_hash: string;
  evidence_hash: string;
  current_evidence: string;
  documents: string[];
}
export interface KycUpload {
  request_id: string;
  category: KycCategory;
  mime: string;
  content: string;
  expires: string | null;
}
export interface KycSubmit {
  request_id: string;
  documents: string[];
  profile: KycProfile;
}
export function kycPath(scope: KycScope) {
  return scope.client
    ? `/api/saccos/${encodeURIComponent(scope.org)}/kyc/${encodeURIComponent(scope.client)}`
    : `/api/member/institutions/${encodeURIComponent(scope.org)}/kyc`;
}

export interface KycNativeReceipt {
  status: 'not_sent' | 'unconfirmed' | 'confirmed';
  native_id?: string | null;
  observed_at?: string | null;
  can_dispatch?: boolean | null;
}
