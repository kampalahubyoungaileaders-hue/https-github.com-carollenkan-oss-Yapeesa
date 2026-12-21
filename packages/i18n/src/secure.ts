export const secure = {
  forgotPin: 'Forgot your PIN?',
  recoveryTitle: 'Recover your PIN',
  recoveryHelp:
    'Verify your registered phone by SMS. Staff and accounts with an authenticator must also verify their existing authenticator. This does not replace a lost authenticator.',
  recoveryRequested:
    'If this phone has an eligible account, an SMS code has been requested. Check your phone before requesting another.',
  recoveryVerify: 'Verify SMS code',
  recoverySave: 'Set new PIN',
  recoverySuccess: 'Your PIN is updated. Sign in again using your new PIN.',
  recoveryCleanup:
    'Your PIN is updated, but session cleanup is not confirmed. Retry cleanup; do not submit your PIN again.',
  recoveryRetry: 'Retry session cleanup',
  recoveryError:
    'Recovery could not be completed. Check the SMS or authenticator code. If this attempt expired, return to sign-in and start again. A missing authenticator needs verified support recovery.',
  recoveryUncertain:
    'The connection was interrupted. Your PIN may already have changed. Try signing in with the new PIN before requesting another SMS code.',
  exportPdf: 'Download PDF statement',
  pdfStatement: 'Share purchase statement',
  pdfAmount: 'Amount',
  pdfGenerated: 'Generated (UTC)',
  pdfRecords: 'Records',
  pdfShareValue: 'Recorded share value',
  pdfScope:
    'Includes all share purchases visible to your account in the selected group or member filter. This is a record of shares, not a cash balance or payment receipt.',
  pdfEmpty: 'No share purchases are visible for this selection.',
  pdfRecorded: 'Recorded (UTC)',
  pdfNote: 'Note',
  pdfReview: 'Calculation difference flagged for review.',
  pdfPage: 'Page',
  pdfTooLarge:
    'This statement exceeds 5,000 records. Select a member to make a smaller statement.',
  administration: 'Administration',
  formerMember: 'Former member · view records',
  adminDescription:
    'Create a group, add its members and assign verified staff before recording shares.',
  adminBack: 'Back to saved records',
  adminCreateGroup: 'Create a savings group',
  adminManageGroup: 'Manage a group',
  adminChooseGroup: 'Choose a group',
  adminGroupName: 'Group name',
  adminCountry: 'Country code',
  adminCurrency: 'Currency',
  adminChooseCurrency: 'Choose a currency',
  adminTimeZone: 'Time zone',
  adminMaxShares: 'Maximum shares per member per meeting',
  adminCycleStart: 'Cycle starts',
  adminCycleEnd: 'Cycle ends',
  adminSharePrice: 'Price per share',
  adminPriceHelp:
    'Enter whole smallest currency units. For UGX, enter whole shillings.',
  adminFixedPrice: 'The price per share is fixed for this cycle.',
  adminZoneHelp:
    'Use a two-letter country code such as UG and a time zone such as Africa/Kampala.',
  adminSaveSettings: 'Save group settings',
  adminSettings: 'Group and cycle settings',
  adminSettingsLocked:
    'This group has posted transactions. Its financial settings are locked to preserve the recorded cycle.',
  adminNoGroups: 'Create your first group to begin.',
  adminAddMember: 'Add a member',
  adminMemberKind: 'Member source',
  adminNewPerson: 'New person',
  adminExistingPerson: 'Existing person',
  adminChoosePerson: 'Choose a person',
  adminPersonName: 'Full name',
  adminOptionalPhone: 'Phone number (optional)',
  adminMemberHelp:
    'Registering a member creates a ledger identity. It does not create a sign-in account or send an SMS.',
  adminRoles: 'Group roles',
  adminRolePerson: 'Person to update',
  adminRole: 'Role',
  adminRoleMember: 'Member',
  adminRoleSecretary: 'Secretary',
  adminRoleTreasurer: 'Treasurer',
  adminRoleChair: 'Chair',
  adminRoleAction: 'Action',
  adminGrant: 'Assign role',
  adminRevoke: 'Remove role',
  adminSaveRole: 'Save role assignment',
  adminStaffHelp:
    'Staff roles require an existing sign-in account with a verified phone and authenticator. Only the secretary role can record share purchases.',
  adminStaffReady: 'Phone and authenticator verified',
  adminMemberOnly: 'Member registration only',
  adminCurrentRoles: 'Current group memberships',
  adminNoMembers: 'No members have been added to this group yet.',
  adminSaved: 'Administration change saved and audited.',
  adminInvalid:
    'Check the settings. Staff need a verified phone and authenticator; posted financial settings cannot be changed.',
  adminDuplicate:
    'This phone, membership or request reference already exists. Select the existing person or refresh the records.',
  adminPending:
    'This change is not confirmed. Retry the same form without changing its values; its original request reference will be reused.',
  adminRetry: 'Retry this change',
  adminRefresh: 'Refresh administration',
  adminSavedRefresh:
    'The change was saved, but the list could not refresh. Use Refresh administration.',
  firstTimeSetup: 'First-time account setup',
  connectingSecurely: 'Connecting securely… Please keep this page open.',
  invitationDescription:
    'Use your invited phone number and SMS code, then choose a private PIN. You will set up an authenticator next.',
  requestSms: 'Request an SMS code',
  smsRequested:
    'If a pending invitation exists, a code has been requested. Check your phone and use the latest code.',
  smsCode: 'SMS verification code',
  choosePin: 'Choose a 6-digit PIN',
  confirmPin: 'Confirm your PIN',
  pinMismatch: 'The PINs do not match.',
  invitationError:
    'Setup could not be completed. Check your invitation and code. If your phone was already verified, try signing in with your chosen PIN or contact your administrator.',
  activateInvitation: 'Verify phone and save PIN',
  backToSignIn: 'Back to sign in',
  allSavedRecords: 'All saved records',
  savedWorkspace: 'Saved workspace',
  openSaved: 'Open saved records',
  sampleWorkspace: 'Explore sample workspace',
  signIn: 'Sign in',
  signOut: 'Sign out',
  loginHeading: 'Sign in to Yapesa',
  loginSampleHeading: 'Sample workspace',
  loginSampleDescription: 'Browse fictional records without signing in.',
  openSampleDemo: 'Open demo',
  loginDescription: 'Sign in to access the organisations you belong to.',
  phoneNumber: 'Phone number',
  pinLabel: '6-digit PIN',
  authPreparing:
    'Sign-in is being set up. You can still explore the sample workspace.',
  loadingRecords: 'Loading your records…',
  secondFactor: 'Verify your sign-in',
  factorDescription: 'Enter the code from your authenticator app to continue.',
  authenticator: 'Authenticator',
  verificationCode: 'Authenticator code',
  verifyCode: 'Verify code',
  setupAuthenticator: 'Set up an authenticator',
  setupDescription:
    'Add this setup key to your authenticator app, then enter its six-digit code.',
  setupKey: 'Setup key',
  noGroups: 'No savings groups assigned yet',
  noGroupsHelp:
    'Your organisation administrator needs to add your membership and an active cycle.',
  databaseSaved: 'Saved to your organisation',
  refreshRecords: 'Refresh records',
  savedTitle: 'Organisation records',
  savedDescription:
    'Share purchases and matching ledger entries from your group.',
  contributionsTotal: 'Share contributions',
  savedRecord: 'Share purchase saved.',
  savedReference: 'Saved reference',
  flaggedRecord:
    'Recorded with a calculation difference. The submitted value is preserved for review.',
  saveToGroup: 'Save to group',
  savingRecord: 'Saving…',
  retrySave: 'Retry this save',
  liveFormHelp:
    'The group’s cycle settings determine the amount. The server checks it before posting.',
  readOnlyRole: 'Your membership has read-only access to these records.',
  noActiveCycle:
    'This group needs an active savings cycle before recording shares.',
  pendingRetry:
    'The save has not been confirmed. Retry it before starting another record.',
  allMembers: 'All members',
  viewJournal: 'View journal',
  loginError: 'The phone number or PIN could not be verified.',
  lockedPin:
    'Sign-in is locked after five unsuccessful PIN attempts. Contact your administrator for account recovery.',
  permissionError:
    'Your current membership or assigned recording device does not allow this action.',
  mfaError: 'Complete authenticator verification to continue.',
  requestError: 'The request could not be completed. Please try again.',
  connectionError:
    'A connection could not be made. Your last confirmed records are still shown.',
  invalidShares:
    'Check the member, meeting date and share count against this group’s cycle settings.',
  duplicateRequest:
    'This reference was used for a different request. Refresh the records before trying again.',
  rateLimited: 'Too many attempts. Please wait before trying again.',
  sessionExpired: 'Please sign in again to continue.',
  showAllMembers: 'Show all members',
  secureGroupStatus: 'Connected organisation',
} as const;
