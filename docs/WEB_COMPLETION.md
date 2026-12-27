# Web product status

The full-system checklist is in [SYSTEM_ACCEPTANCE.md](SYSTEM_ACCEPTANCE.md).
Current institution test scope is in the [pilot guide](INSTITUTION_PILOT.md).

Implemented and verified in development: group administration, shares and corrections, Social fund,
fines, scheduled loans, meetings with two-officer closing, final share-out and
individual payout receipts, share statements, PIN recovery, new-cycle setup with
post-share-out cash/Social carry-forward, calculation-review resolution and
closed-record review requests, staff activation, and two-administrator
lost-authenticator recovery. Verified platform administrators retain oversight
reads; money approvals still require actual current group-officer membership.

Audit extracts add original recorded actions and financial evidence with linked
balanced journals, inclusive dates and optional record references. See
`AUDIT_EXPORTS.md` for permissions, limits and verification. The local backup
restore proof is documented separately in `BACKUP_RESTORE.md`; it must not be
represented as a production backup service.

Programme reports add audited parent links and officer assignments, 21-day meeting
attention, attendance and repayment trends, exact arrears ageing, separate currency
totals and aggregate CSV exports. Programme officers receive no member identities,
individual group records or money permissions. See `PROGRAMME_REPORTS.md` for
scope, historical-date semantics and the current 500-group report bound.

Local Fineract identity proof verifies distinct staff users, exact restricted roles,
individual audit attribution, write revocation and rejected unknown tenants on the
pinned unmodified service. It creates no financial accounts. See
`FINERACT_STAFF_PROOF.md`; this is not a hosted tenant or SACCO/lender release.

## SACCO and Lenders workspaces

The web app exposes staff identity and role management, native maker/checker and
Yapesa approval queues, member-linked self-service, teller operations, accounting
reports, and import and transaction reconciliation. Local automatic setup
creates named SACCOs and lenders. The Lenders workspace has borrower enrolment
and activation, loan applications and repayments, write-offs, read-only repayment schedules,
and office collections.

Engine tests verify financial exception behaviour. Staff-facing repayment
corrections, full teller reversal coverage and new-account member enrolment remain
open. Validate each institution's products and financial controls independently.
See [current acceptance scope](SYSTEM_ACCEPTANCE.md).

Android pilot APK builds run in CI. Native device acceptance and planned offline
operation remain open. Groups can post approved refunds of closed share purchases,
fine payments and Social Fund contributions to a later meeting. The original
close is preserved. Other adjustments require an agreed accounting policy.
