# System completion and acceptance

The approved build brief remains the system specification. A green pull request
proves its listed checks, not completion of the entire platform. This checklist
separates implemented development workflows from customer and operational
acceptance. Android compilation and offline workflows remain explicitly deferred.
No paid resources are required to continue development.

| Area                             | Current evidence                                                                                                                                                                                                                                                                                    | Required before accepting the complete system                                                                                                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity and Groups              | Live web workflows and Auth/RLS integration/browser suites; see WEB_COMPLETION.md                                                                                                                                                                                                                   | Founder review and supplied group examples; closed-record correction policy remains unresolved                                                  |
| SACCO connection                 | Fixed endpoints, unique tenant binding, encrypted staff identities; durable native staff creation/revocation, verified managed reconnect and local named-tenant/isolation acceptance runner                                                                                                         | Automatic tenant/product provisioning; hosted operator configuration and independent customer-tenant acceptance                                 |
| Native savings                   | Disposable verified Yapesa staff apply, approve, activate, deposit, withdraw and reconcile balanced native journals                                                                                                                                                                                 | Supplied SACCO statement and interest-period comparison; corrections, closures and outage recovery acceptance                                   |
| Native shares and dividends      | Independent share/dividend approval and native allocation; posting-job credit/repeat-run checks in verify-sacco-engine.mjs                                                                                                                                                                          | Supplied worked dividend method and member-by-member comparison; purchase/redemption acceptance                                                 |
| Native loans                     | Disposable apply, approve, disburse, exact interest/repayment, settlement and replay checks                                                                                                                                                                                                         | Supplied loan book/week repayments; arrears, guarantors/collateral, rescheduling, write-off and correction acceptance                           |
| Approval and uncertain outcomes  | Native maker-checker, single-use dispatch and immutable independent audit-match reconciliation; uncertain requests stay blocked                                                                                                                                                                     | Real outage/exception acceptance; hosted engine isolation; safe tenant-wide operational jobs                                                    |
| SACCO teller                     | Branch/staff-scoped assignments and native cash summaries; independent allocation/settlement approval, native GL conservation and same-day return read proof, replay protection, cash-count worksheets and saved count/recount evidence                                                             | Customer teller/payment examples, discrepancies, end-day posting guards, in-flight/uncertain-command handling and independent close acceptance  |
| Accounting and reports           | Individual native report execution with exact JSON/CSV/PDF output; versioned trial-balance, income, balance-sheet, current portfolio-risk and collections templates; scoped board summaries with exact source evidence                                                                              | Customer board presentation/risk definitions, report-template provisioning/upgrades, accruals, period close and supplied month comparison       |
| Migration                        | Private source converter and browser snapshot dry run: exact balances/components, duplicate and missing accounts, currency/status checks, file hashes                                                                                                                                               | Approved source mapping, native API import and immutable references, opening GL/history/schedule reconciliation and supplied-record acceptance  |
| Member services and KYC          | Independently reviewed person/client links; individual native self-service accounts and scoped CSV/PDF; encrypted consented identity/next-of-kin capture, private attachments, independent review, observed native reference receipts; configurable retention/holds and independent payload removal | New-account enrolment, institution-specific eligibility, approved policy/backup handling and key rotation; supplied identity-process acceptance |
| Lenders                          | Shared engine/client foundations; local named-tenant and cash lender-template acceptance runner                                                                                                                                                                                                     | Lender onboarding/templates, loan-book migration, collections, reports and supplied-record acceptance                                           |
| Notifications and administration | Existing Groups notification/admin foundations                                                                                                                                                                                                                                                      | Confirm SACCO/lender notification policy, cost/consent reporting, billing administration; use mocks until a provider is configured              |
| Operations                       | Supabase and Fineract independent-cluster restore proofs; no hosted Fineract                                                                                                                                                                                                                        | Budget-approved engine host, private access, encrypted off-site retention, scheduled backup/alerting and isolated hosted restore proof          |

## Technical release gates

A developer owns implementation, test evidence and operational failure handling.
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
latest full database/native CI result must be reviewed before acceptance. The
source of current verification is the required check runs on PR #22, rather than
an assumption that a prior green revision proves subsequent changes.
