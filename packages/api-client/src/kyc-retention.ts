export interface KycRetentionPolicy {
  id: string;
  minimum_days: number;
  policy_reference: string;
  reason: string;
  country_code: string;
  recorded_at: string;
}
export interface KycPolicyCommand {
  request_id: string;
  minimum_days: number;
  policy_reference: string;
  reason: string;
  policy_attested: true;
}
export interface KycBundle {
  documents: {
    id: string;
    hash: string;
    metadata: string;
    recorded_at: string;
  }[];
  profiles: {
    id: string;
    hash: string;
    metadata: string;
    recorded_at: string;
  }[];
  last_activity: string | null;
}
export interface KycRetentionProposal {
  id: string;
  actor: string;
  reason: string;
  closed_on: string;
  eligible_on: string;
  recorded_at: string;
  review_hash: string;
  policy_id: string;
  bundle: KycBundle;
  status: 'awaiting_review' | 'approved' | 'rejected';
  note: string | null;
  documents_removed: number | null;
  profiles_removed: number | null;
  can_review: boolean;
}
export interface KycRetentionView {
  policy: KycRetentionPolicy | null;
  closed_on: string | null;
  eligible_on: string | null;
  today: string;
  held: boolean;
  native_pending: boolean;
  view_hash: string;
  can_propose: boolean;
  bundle: KycBundle;
  holds: {
    id: string;
    actor: string;
    reason: string;
    recorded_at: string;
    released: boolean;
    release_reason: string | null;
    can_release: boolean;
  }[];
  proposals: KycRetentionProposal[];
}
export interface KycRetentionReview {
  id: string;
  actor_id: string;
  reason: string;
  closed_on: string;
  eligible_on: string;
  review_hash: string;
  policy: KycRetentionPolicy;
  bundle: KycBundle;
  decided: boolean;
  can_approve: boolean;
}
export type KycRetentionCommand =
  | { action: 'hold' | 'release_hold'; request_id: string; reason: string }
  | {
      action: 'propose';
      request_id: string;
      reason: string;
      view_hash: string;
      confirmed: true;
    }
  | {
      action: 'decide';
      request_id: string;
      reason: string;
      review_hash: string;
      approved: boolean;
      confirmed?: boolean;
    };
