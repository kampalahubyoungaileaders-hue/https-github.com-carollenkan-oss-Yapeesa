export const saccoTellerText = {
  dayTitle: 'Cashier day review',
  dayLoad: 'Check cash for this day',
  dayBlocked:
    'Closing is blocked. Use the subtotal to investigate cash movements. A closing balance needs complete transaction evidence and an independent physical recount.',
  closeDay: 'Close cashier day',
  closeConfirm:
    'Confirm the closing receipt and prevent further postings to this period.',
  closeFailed:
    'The day could not be closed. Refresh the figures and check the closing requirements.',
  closeReceipt: 'Cashier day closed',
  closeReference: 'Closing receipt',
  closedDrawers: 'Cashier drawers closed',
  closeCashier: 'Cashier assignment to review',
  closeReasons: {
    cash_evidence: 'Both the held cash review and the ledger must reconcile.',
    counts:
      'Each drawer’s teller count and independent recount must match its ledger balance.',
    drawer_scope:
      'Review the cashier assignments for this date. The closing report requires complete full-day assignments.',
    native_period:
      'The accounting period must be closed in Fineract for every office.',
    journal_scope:
      'Unclassified or other-currency journal activity needs reconciliation.',
  },
  dayReceived: 'Verified cash received',
  dayPaid: 'Verified cash paid out',
  daySubtotal: 'Subtotal from verified movements',
  dayConfirmed: 'Verified customer cash movements',
  dayUnresolved: 'Branch movements to investigate',
  journalTitle: 'Cash entries in the general ledger',
  journalUnavailable: 'The general ledger comparison is unavailable.',
  journalMapping: 'Check the configured vault and teller cash accounts.',
  journalEntries: 'Cash-account journal lines reviewed',
  journalUnmatchedTransfers: 'Unmatched vault and drawer journal pairs',
  journalExceptions: 'Ledger entries to investigate',
  journalReasons: {
    manual: 'Manual journal',
    correction: 'Reversal or correction',
    ambiguous: 'Conflicting transaction references',
    share_or_fee: 'Share or client-fee posting needs cash evidence',
    unlinked: 'Journal has no confirmed source transaction',
    transfer_missing: 'Cashier transfer has no matching journal pair',
    amount_mismatch: 'Expected cash and journal amounts differ',
    custody_missing: 'Cash journal has no verified drawer transaction',
  },
  dayPostingOffice: 'Posting branch',
  dayDrawerEvidence: 'Original drawer could not be confirmed',
  dayNativeEvidence: 'Transaction, payment or approval evidence needs review',
  dayLimit:
    'This branch exceeds the review limit. A complete cash review is unavailable for this day.',
  dayDailyAssignment:
    'This review requires a single-day, full-day cashier assignment.',
  dayError: 'The cashier day review is unavailable. The day remains open.',
  holdConfirm:
    'Pause new Yapesa postings across this institution for up to 10 minutes.',
  holdStart: 'Start posting hold',
  holdRelease: 'Resume postings',
  holdUntil: 'Posting hold expires at',
  holdBusy:
    'Another cashier day review is holding new postings for this institution.',
  holdUnsettled:
    'Resolve pending approvals and uncertain postings before starting a hold.',
  holdFutureDay:
    'Posting holds are available for today and earlier business days.',
  holdError:
    'The hold could not be confirmed. Refresh the review to check its status.',
  holdSnapshot: 'These figures were read during this posting hold.',
  saveHeldFigures: 'Save figures for the cash count',
  heldFiguresSaved:
    'Figures saved. The teller can now record their physical count.',
  heldCountTitle: 'Counts for the saved cashier day',
  heldCountLoad: 'Check saved figures and counts',
  heldCountUnavailable:
    'A manager needs to save the figures during a posting hold.',
  heldCountAwaiting: 'Waiting for the teller’s physical count.',
  heldRecountAwaiting: 'Waiting for a different manager’s independent recount.',
  heldCountEnded: 'The posting hold ended before both counts were recorded.',
  heldCountAgree: 'The teller’s count and manager’s recount agree.',
  heldCountDiffer: 'The teller’s count and manager’s recount differ.',
  heldCountAmount: 'Physical cash you counted',
  heldCountSubmit: 'Record physical count',
  heldRecountSubmit: 'Record independent recount',
  heldCountTeller: 'Teller counted',
  heldCountManager: 'Manager recounted',
  heldCountError:
    'The count could not be confirmed. Check the saved figures and the posting hold.',
  heldCountChanged:
    'The figures or posting hold changed. Start a new review before recording a recount.',
  heldCountOpen:
    'The day remains open until cash-movement coverage is complete.',
  custody: 'Review cash custody',
  custodyTitle: 'Cash movement custody',
  custodyHelp:
    'Identify the original recorder and approving manager for a customer cash movement before reconciling the drawer.',
  custodyMaker: 'Originally recorded by',
  custodyChecker: 'Approved by',
  custodyMatch:
    'The original recorder is currently linked to this drawer’s employee.',
  custodyMismatch:
    'The original recorder’s current employee link does not match this drawer. Investigate before using these totals for a cash count.',
  custodyError:
    'Cash custody could not be verified. Check the audit, payment method, transaction date and cashier assignment before counting this movement.',
  custodyLimit:
    'This review does not change the book totals, record a physical count or close a day.',
  custodyReference: 'Evidence reference',
  admissionMatched:
    'The saved admission-time drawer matches this movement. This is not proof of physical handover.',
  admissionOther:
    'The saved admission-time drawer is different. Do not assign this movement to the selected drawer.',
  admissionMissing:
    'No complete admission-time drawer evidence is available. Do not assume historical custody.',
  admissionConflict:
    'Admission-time evidence is ambiguous or conflicts with the native movement. Investigate before closing.',
  savedTitle: 'Saved cash counts',
  ownCountOnly:
    'Only the employee assigned to this drawer can record its count.',
  savedHelp: 'Review recorded counts and independent recounts for this drawer.',
  loadSaved: 'Load saved counts',
  noSaved: 'No saved counts on this page.',
  savedRecord: 'Saved count',
  saveCount: 'Save count for independent review',
  saveCountHelp:
    'Saving requires an explanation and a one-day assignment. Current book totals are loaded again when you save.',
  savedAtRead:
    'These saved amounts use the book totals observed when the count was recorded.',
  savedCsv: 'Export saved count',
  savedCountError:
    'The count action was not confirmed. Reload saved counts before retrying.',
  countUnavailable: 'Amount unavailable',
  reviewCount: 'Review saved count',
  independentCount: 'Independent physical count',
  reviewNote: 'Review explanation',
  reviewedAt: 'Reviewed at',
  reviewRequired:
    'Enter a review explanation and your independent count before verification.',
  verifyCount: 'Verify matching count',
  rejectCount: 'Reject count',
  countChanged:
    'The book totals or assignment changed. Preserve this record and record a new count.',
  zeroVariance:
    'Both recorded and independently counted cash must exactly match book cash.',
  notClosed: 'Count verification does not lock or close a day.',
  awaiting_verification: 'Awaiting independent verification',
  variance_unresolved: 'Unresolved cash variance',
  verified: 'Count independently verified',
  rejected: 'Count rejected',

  countTitle: 'Physical cash-count worksheet',
  countHelp:
    'Confirm the currency precision, count physical cash and compare it with the loaded assignment balance. Refresh totals after any cash movement.',
  snapshotAt: 'Totals loaded at (UTC)',
  multiDay:
    'This assignment spans multiple dates. These are full assignment totals, so this worksheet cannot establish a daily closing balance.',
  precision: 'Confirmed currency decimal places',
  physical: 'Physical cash counted',
  countNote: 'Count explanation',
  compareCount: 'Compare cash count',
  countError:
    'Enter a nonnegative exact cash amount at the confirmed currency precision. No rounding is applied.',
  variance: 'Physical cash minus book cash',
  countResult: 'Cash comparison',
  balanced: 'Balanced',
  shortage: 'Shortage',
  surplus: 'Surplus',
  countLimit:
    'Unapproved worksheet. This count is not saved, independently verified or an approved day close. It does not post an adjustment or lock the drawer.',
  countCsv: 'Export cash-count worksheet',
  title: 'Cashier assignment and cash totals',
  close: 'Close cashier totals',
  teller: 'Teller reference',
  cashier: 'Cashier reference',
  load: 'Load assigned cashiers',
  view: 'View assignment totals',
  refresh: 'Refresh totals',
  select: 'Select…',
  error:
    'Unable to load this cash assignment. Check your branch, assigned staff identity and permissions.',
  help: 'Review assignment dates before using these totals for cash reconciliation. Cash allocations and returns require independent approval.',
  allocation: 'Cash allocated',
  inward: 'Cash received',
  outward: 'Cash paid out',
  settlement: 'Cash returned',
  remaining: 'Cash remaining',
  start: 'Assignment start',
  end: 'Assignment end',
  currency: 'Currency',
  previous: 'Previous page',
  next: 'Next page',
  working: 'Working…',
  date: 'Transaction date',
  amount: 'Amount',
  type: 'Transaction type',
  note: 'Explanation',
  empty: 'No cashiers assigned to your staff scope.',
  pending: 'Pending',
  active: 'Active',
  inactive: 'Inactive',
  closed: 'Closed',
} as const;
