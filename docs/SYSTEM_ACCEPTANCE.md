# System completion and acceptance

Use the [build brief](BUILD_BRIEF.md) for planned scope and
[verification](VERIFICATION.md) for reproducible evidence. The entries below
describe tested development scope and the remaining product work. Run acceptance
on the local stack or an isolated test environment with fictional records.

| Area                            | Implemented and exercised                                                                                                                                                                                                                            | Remaining work or independent acceptance                                                                                                                                                                      |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Groups / VSLA                   | Organisation and member administration, meetings and approvals, shares and corrections, loans, fines, Social Fund, cash close, final share-out, payout receipts, carry-forward, statements, audit and programme reports                              | Approved cash refunds for closed share purchases post to a later meeting in the same cycle. Other closed-record adjustments require a worked policy. Compare the lifecycle against representative VSLA books. |
| SACCO staffing and setup        | Unique Fineract tenant binding, individual staff identities, managed grants, revocation, reconnect, automatic operator-led setup with replay and independently approved member registration and activation                                           | Verify an institution's full identity process, including member portal linking and its KYC policy.                                                                                                            |
| SACCO accounts and lending      | Native savings, shares, dividends, loans, repayments, arrears and reviewed rescheduling. Engine tests exercise write-off, repayment correction and savings reversals.                                                                                | Staff-facing correction and reversal coverage. Independently compare savings interest, dividend allocations and loan schedules against representative institution records.                                    |
| SACCO teller and reconciliation | Scoped drawers, cash movements, dual count and recount, final multi-drawer close, cutoff, replay and uncertain-outcome reconciliation                                                                                                                | Cover and verify remaining reversal, share and fee cash paths before enabling them in a real drawer close.                                                                                                    |
| SACCO accounting and reports    | Native journals, trial balance, income statement, balance sheet, board summaries, reports and PDF/CSV export                                                                                                                                         | Work through an independently reviewed month-end example, including applicable accrual and closing policies.                                                                                                  |
| Lenders                         | Operator-led tenant/product setup, borrower enrolment and activation, loan application through cash and noncash servicing, independently approved write-offs, collections ageing, CSV export and loan-book reconciliation for supported active loans | Verify legacy portfolio migration against a full representative loan book. Complete dedicated repayment corrections and rescheduling for lenders.                                                             |
| Shared administration           | Organisation registration, role assignments, scoped branch access, an initial Uganda country pack, staff provisioning, SMS recovery, audits and controlled reads                                                                                     | Broader country configuration, full administration and billing, and acceptance of notification policy, consent and cost tracking.                                                                             |
| Imports and recovery            | Private snapshot comparison, combined native import rehearsal covering nine accounts and six cleared clearing accounts, plus independent-cluster inventory and restore checks                                                                        | Rehearse a representative source export with approved mappings and verify a full institution recovery.                                                                                                        |
| Web and mobile                  | Desktop and phone web journeys, checked-in Android source and JavaScript export                                                                                                                                                                      | Native device acceptance and offline operation.                                                                                                                                                               |

See the [internal pilot rehearsal](INTERNAL_PILOT.md) for expected outcomes.
The tested product scope is independent of paid hosting.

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
read-only snapshot comparison and its limits. It does not post customer records
or replace full migration acceptance.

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
