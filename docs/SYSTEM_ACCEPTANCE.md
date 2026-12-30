# System completion and acceptance

Use the [build brief](BUILD_BRIEF.md) for planned scope and
[verification](VERIFICATION.md) for reproducible evidence. The entries below
describe tested development scope and the remaining product work. Run acceptance
on the local stack or an isolated test environment with fictional records.

## Readiness decision

Yapesa is suitable for a guided evaluation with fictional records. Start with a
savings-group journey. Invite an institution to post transactions only after the
exact hosted release, database schema, staff roles and selected exercise have
passed a rehearsal. The full planned scope is open and production use with real
records requires separate sign-off.

| Area                      | Available on main or exercised on the disposable stack                                                                                                                                                                    | Remaining work or acceptance                                                                                                                                                                                                                                                                                                                   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groups / VSLA             | Meetings, shares, loans, fines, Social Fund, cash close, share-out and carry-forward. Independently approved refunds for closed share purchases, fine payments and Social Fund contributions can post in a later meeting. | Define policies for grants, loan movements and finalized share-out adjustments. Compare a complete group cycle against representative books.                                                                                                                                                                                                   |
| SACCO setup and identity  | Named Fineract tenants, individually linked staff, managed access and revocation, operator-led setup and replay, reviewed member registration and KYC evidence.                                                           | Verify the private hosted engine route and institution-specific identity policy, including member portal linking.                                                                                                                                                                                                                              |
| SACCO accounts and teller | Native savings, shares, dividends, loans, reviewed rescheduling, scoped drawers, independent recounts and final day close for eligible tenants. Native savings undo has been exercised in development.                    | Complete the drawer and journal proof for reversals and remaining cash paths. Independently compare interest, dividends, loan schedules and a closed month to institution books.                                                                                                                                                               |
| MFI / Lenders             | Borrower enrollment, loan application, disbursement, repayment, reviewed write-off, branch collections and read-only instalment schedules.                                                                                | Noncash corrections and instalment rescheduling are open in PRs [#43](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/43) and [#44](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/44). Cash corrections and hosted end-to-end proof remain open. |
| Shared administration     | Organisation and role management, country settings for 249 territories, 165 supported currencies, manual organisation invoicing and external payment recording.                                                           | Confirm local KYC, notification and billing policies. Payment collection and payment-provider integration remain separate from manual billing.                                                                                                                                                                                                 |
| Migration and recovery    | Opening imports and selected historical active-loan disbursement and repayment replay, native balance reconciliation and independent disposable restore proofs.                                                           | Complete full-history coverage, use approved source mappings, and reconcile a representative institutional export. Approve recovery objectives and offsite retention, enable hosted backups and rehearse recovery.                                                                                                                             |
| Web and mobile            | Desktop and phone browser workflows, checked-in Android source and CI pilot builds.                                                                                                                                       | Verify installation and the selected journey on the target device. Complete planned offline workflows and native acceptance.                                                                                                                                                                                                                   |

For the suggested sequence and evidence to capture, see the
[institution pilot guide](INSTITUTION_PILOT.md) and
[internal rehearsal](INTERNAL_PILOT.md).

The software must not invent institution accounting policies or silently convert
missing records into assumed balances. Before real financial operation:

- Demonstrate exact-once admissions, immutable results, independent approvals,
  isolated tenants and least-privilege access. A lost acknowledgement must not
  change an existing outcome or authorize another posting.
- Keep the engine reachable only through the trusted private gateway for all
  hosted financial writes. Verify the actual deployment network, not just the
  configuration flag. Direct engine administrators need separate controls.
- Require complete cash movement coverage, durable maker/drawer evidence and
  zero-variance independent recount before a closing receipt can exist. Drain
  pending approvals, freeze, and recheck; never invent balancing adjustments.
- Require independent reconciliation to supplied source statements and a
  qualified accounting reviewer before customer acceptance. Synthetic fixtures
  are engineering evidence only. Keep the supplied records private.

## Supplied records

See [account reconciliation](IMPORT_RECONCILIATION.md) for the implemented
read-only snapshot comparison and the event-by-event historical replay
comparator. Synthetic comparisons and trial-balance arithmetic provide test
evidence. The full rehearsal requires posting through Fineract, independent
target exports, an independently reviewed close, and institutional sign-off.

Exports from another system are suitable independent evidence. Work on anonymised
copies; retain stable member, account, loan and transaction references. Names,
phone numbers, addresses and identity documents are unnecessary for financial
acceptance. Never commit source exports or credentials to git or CI artifacts.
Keep the original export unchanged and record the source system, export time,
currency precision, SACCO timezone, date range and opening/closing conventions.

Request the following where available; missing pieces stay explicit:

- A closed SACCO month: opening/closing balances, dated transactions, trial
  balance and income/balance-sheet totals. Distinguish reversed/voided entries.
- Savings products and interest settings, statement balances and posted interest.
- Share holdings and movements, dividend period, approved distribution total,
  worked eligibility/weighting/rounding method and the actual member allocations.
- Loan products/terms, opening outstanding principal/interest/fees, schedules,
  repayments and arrears for a representative week; include rescheduled/written
  off loans if they are part of the acceptance set.
- Teller opening cash, allocations, deposits/withdrawals, counted closing cash,
  settlements and any actual discrepancy.

Do not infer missing business policy from a few records. Source exports first
support a dry run; importing financial history requires an approved mapping and
matching control totals. SACCO/lender records must be posted only through native
Fineract APIs, never through the Groups ledger.

## Dividend posting contract

Pinned upstream 1.12.0 selects every approved payout with initiated allocations
in the tenant for `Post Dividends For Shares`. Each allocation is credited through
the native savings domain service and linked to its savings transaction. Approval
alone does not mean a savings credit exists. The job may partially succeed before
reporting failure; inspect every allocation and transaction before deciding how
to proceed. A completed sequential repeat-run test is not proof that simultaneous
job executions are safe.

The disposable proof uses a separate restricted scheduler actor, disables the
job's schedule to avoid racing the acceptance run, waits for native job completion,
checks a 1,000 UGX credit and its posted allocation, runs the job again, and checks
that the balance is unchanged. Customer makers/checkers receive no scheduler
execution permission. No arbitrary job execution endpoint is exposed in Yapesa.
A tenant-wide operational release workflow remains required for hosting.

Native posting also requires financial activity `PAYABLE_DIVIDENDS` (201) mapped
to a liability account. The disposable setup creates a dedicated dividend-payable
liability and this mapping before posting; the running-engine check caught its
absence. A tenant template must include and validate this mapping. This fixture
does not define a customer's profit appropriation or dividend funding policy.

Upstream contracts:

- [Posting selection](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/shareaccounts/service/ShareAccountDividendReadPlatformServiceImpl.java)
- [Native savings credit](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/shareaccounts/service/ShareAccountSchedularServiceImpl.java)
- [Scheduled job API](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/infrastructure/jobs/api/SchedulerJobApiResource.java)

## Member and staff access verification

The member-access and private KYC workflows are implemented and exercised with
synthetic records. The corrected native KYC table uses an explicit PERSON subtype
and a lowercase name, so pinned upstream metadata can verify its unique index.
Native acceptance checks encrypted document readback, consented identity details,
independent review, exact native receipt readback, replay without another row,
cross-client denial and immediate member revocation. Managed staff can disconnect
and reconnect after fresh individual authentication without receiving a native
password. This does not close a cashier day or supply missing lender/import work.

All four required CI jobs passed at `e18a60d95306be087c92ab0aa88d37d221ed9c5c`,
including private KYC capture/review/native receipts and managed reconnect,
independent restores and tenant isolation.

Managed staff live-assignment and active-lease guards have local checks; their
latest full database/native CI result must be reviewed before acceptance. Review the required checks on the exact commit. See [verification history](VERIFICATION.md).
