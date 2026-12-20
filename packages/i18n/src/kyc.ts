export const kycText = {
  nativeTitle: 'Institution record synchronisation',
  nativeHelp:
    'The independent identity review and its institution record are tracked separately. Only a confirmed receipt proves the review reference was saved in the institution record.',
  nativeRefresh: 'Check institution record receipt',
  nativeSend: 'Save reviewed reference to institution record',
  nativeReconcile: 'Reconcile institution record receipt',
  nativeReviewer:
    'The original independent reviewer must send this reviewed reference.',
  nativeError:
    'The institution record receipt was not confirmed. Check its status before continuing. A reconciliation checks the existing attempt without sending another write.',
  nativeStates: {
    not_sent: 'Reviewed reference not sent',
    unconfirmed: 'Institution record outcome unconfirmed',
    confirmed: 'Institution record receipt confirmed',
  },
  title: 'Identity verification',
  staffTitle: 'Member identity verification',
  help: 'Upload clear identity evidence, then submit your details for independent staff review. Documents remain private. Do not upload documents for another person.',
  staffHelp:
    'Open the client reference, capture evidence with consent and request an independent review. A review records the evidence checked; it does not guarantee eligibility for a financial product.',
  open: 'Open identity verification',
  close: 'Close identity verification',
  client: 'Client reference',
  load: 'Load identity records',
  refresh: 'Refresh identity records',
  working: 'Working…',
  error:
    'Unable to complete this identity request. Check your access and the document requirements, then retry.',
  fileError: 'Choose a PDF, PNG or JPEG no larger than 512 KiB.',
  document: 'Identity document',
  category: 'Document category',
  expires: 'Document expiry date (if applicable)',
  upload: 'Upload private document',
  retry: 'Retry the same request',
  abandon: 'Clear pending request',
  pending:
    'The response was not confirmed. Retry the same request before starting another. Leaving this page clears the local request; refresh the saved records before uploading again.',
  categories: {
    identity_front: 'Identity document front',
    identity_back: 'Identity document back',
    address: 'Address evidence',
    supporting: 'Supporting evidence',
  },
  documents: 'Saved evidence',
  chooseDocuments:
    'Select evidence for this submission (at least the identity front)',
  download: 'Download private document',
  removed: 'Evidence removed',
  noDocuments: 'No evidence uploaded.',
  profile: 'Identity details',
  identity_type: 'Identity document type',
  identity_number: 'Identity document number',
  address: 'Home address',
  town: 'Town or district',
  country: 'Country code (two letters)',
  name: 'Next of kin name',
  phone: 'Next of kin phone (international format)',
  relationship: 'Next of kin relationship',
  types: {
    national_id: 'National ID',
    passport: 'Passport',
    refugee_id: 'Refugee ID',
    other: 'Other identity document',
  },
  staffConsent:
    'The client consented to this institution storing and reviewing these details and documents.',
  consent:
    'I consent to this institution storing and reviewing these identity details and documents.',
  kinConsent: 'I have permission to provide these next of kin details.',
  submit: 'Submit identity details for review',
  submissions: 'Identity submissions',
  view: 'Open submitted evidence',
  note: 'Review note',
  confirm:
    'I compared the identity details and all selected documents with this client and confirmed they match.',
  approve: 'Confirm independent identity review',
  reject: 'Reject identity submission',
  changed:
    'The client identity has changed. Capture and submit fresh evidence before approval.',
  statuses: {
    awaiting_review: 'Awaiting independent review',
    reviewed: 'Evidence reviewed',
    rejected: 'Rejected',
    evidence_removed: 'Evidence removed',
  },
  saved: 'Identity request saved.',
  privateHelp:
    'Keep downloaded copies secure. Identity numbers and documents are never included in financial CSV exports.',
} as const;
