# Teller and cashier workflow

Managers create tellers and assign individual native staff to dated cashiers.
They record physical cash handed to a cashier. Cashiers record cash returned;
the four teller operations use the existing immutable independent review and
single-use dispatch protocol. This extension was explicitly approved on
6 December 2026 after the pinned engine was shown to lack CREATE_TELLER_CHECKER.
Savings and loan operations retain native maker-checker. No teller command posts
until a different verified manager approves and the original maker executes it.

The web **Cashier assignment and cash totals** panel loads assignments and their
native cash allocation, inward/outward cash, settlement and remaining-cash totals
through the operator-installed `Yapesa Cashier Cash v1` Table report.
Transactions are requested in 50-row pages. Exact strings and native dates are
preserved. Closing the panel or changing organisation clears transient records.
The standard teller action forms record create/assign/allocate/settle commands
and use the existing independent approval queue. A pending proposal does
not mean physical cash totals have changed.

## Physical cash-count worksheet

The assignment panel compares a manually counted nonnegative cash amount with
its loaded native net cash. The counter explicitly confirms currency precision;
nonzero extra fractions are rejected and all arithmetic uses integer minor units.
Positive variance is a surplus, negative variance a shortage. Multi-day assignments
are labelled as unsuitable for establishing a daily closing balance.

CSV worksheets contain the organisation, teller/cashier references, assignment
period, currency/confirmed precision, snapshot-load and comparison timestamps,
book cash, counted cash, variance and explanation. CSV fields use the existing
formula-injection protection. Changed inputs discard the prior result; fetching
another summary/page or closing the panel discards the worksheet. Refresh native
totals after any cash movement. No count or explanation is stored in the browser.

A worksheet is explicitly unapproved and transient. It does not save an immutable
count, verify freshness against concurrent posting, provide a second verifier,
settle cash, lock the drawer or close a day. Those controls remain required below.
Never use a matching preview as evidence that a day has been independently closed.

## Saved counts and independent recounts

A one-day native assignment can record a durable physical count. Only its current
native employee may submit it; a manager's ability to view other drawers does not
allow recording a count as their employee. The API re-reads native book totals and
stores exact signed 64-bit minor units at the confirmed precision, without
rounding. Future assignment days and unsupported amounts/precision are rejected.
Original observations, discrepancies, native identity/connection/scope, book totals,
notes and review hashes remain append-only. A repeated request preserves the
original observed book even if current totals have since moved.

A different current verified manager must enter their own physical recount and
explanation. Both the original variance and the recount variance must be zero,
as explicitly selected by the founder on 6 December 2026. The server re-reads the
book and rejects changed totals, assignment or connection evidence. A rejected
count is retained; recording a new count never edits its predecessor. Native
employee reuse cannot provide a second verifier. Direct table access, missing
gateway authentication, cross-organisation access and self-verification are denied.

The web distinguishes preview amounts from the saved server observation, reloads
history from the API, and exports saved/reviewed evidence separately from transient
worksheets. CSV includes original count, book cash, variance, identifiers, notes,
review hash, independent recount and actual recording/review times. No counts or
notes are persisted in browser storage. Money values remain exact strings.

**A verified count is not a closed day.** This release returns `closed: false` and
exposes no close action. Full posting locks, in-flight/uncertain-command handling
and coverage of every supported physical-cash path must be completed before a
close can be accepted. Verification does not freeze subsequent cash movement.
Original timestamps and evidence must not be presented as today's live balance.

## Identity and branch boundaries

The API re-authenticates the requesting native individual on every operation.
It validates the authenticated office's hierarchy against the teller's actual
office. The selected employee is also fetched under the current individual
identity and checked against that hierarchy when a cashier assignment is
submitted, approved and executed. The pinned native assignment service does not
check the employee office itself. A similarly prefixed sibling office is not accepted. Cashiers are checked
against their actual teller parent: pinned native `findCashier` ignores the URL's
teller ID. Ordinary tellers can read/settle only cashiers bound to their current
native staff ID; managers can manage cashiers within their permitted hierarchy.
Accountants/loan officers do not gain cashier access through this route. Native
credentials are never shared to represent a cashier.

The pinned read APIs do not consistently apply the later engine's READ_TELLER
permission boundary, so gateway membership, hierarchy and staff checks are
explicit. Native financial mutation permissions remain mandatory, along with actual private
engine access before hosted use. The existing gateway-only operator attestation
is not a substitute for network isolation. Native users
need READ_OFFICE for hierarchy checks and READ_STAFF for cashier assignment and the exact mutation/checker permissions.

## Pinned summary defect and the read adapter

The upstream 1.12 cashier summary filters non-allocation cashier transactions
using `created_date between start_date and end_date`. A return created during the
assignment's last day is later than its midnight end boundary and disappears from
both summary and transaction list, despite posting successfully. The real-engine
acceptance caught 100 cash still displayed after an approved 40 return.

Yapesa therefore requires the versioned native Table report defined in
`apps/api/src/sacco-cash-report.ts`. An operator installs its exact SQL using the
native reports API, as the disposable proof does. The gateway verifies the live
report name/type/enabled flag/SQL before each read and requires READ_REPORT plus
the exact report permission (or the existing native reporting read authority).
It fails closed if the report is missing/changed; it never falls back to the
incorrect endpoint. Parent, current employee and office checks still precede it.
No Fineract code or financial schema is modified and no second ledger is stored.

Operators can inspect setup with:

```sh
node --import tsx scripts/configure-cash-report.ts
```

Use a private environment with CASH_REPORT_ENDPOINT (the full native API base),
CASH_REPORT_TENANT, CASH_REPORT_USERNAME and CASH_REPORT_PASSWORD. Do not put
credentials in shell arguments, Git or chat. For the loopback development engine
only, explicitly set CASH_REPORT_LOCAL_TEST=1; the normal native client still
checks the exact host/port and refuses remote TLS bypass/default-tenant use.
The operator needs native report read/create permissions. After reviewing the
read-only inspection, add `--apply` to install a missing report. An exact existing
copy is left alone; a changed or disabled copy stops setup for operator review.
A lost response never causes an automatic write retry. Another invocation reads
the unique native name before deciding whether anything is missing. Setup changes
report configuration only, never financial records or staff-role permissions.
The same installer is reusable by the future isolated tenant-provisioning worker.

The report counts all allocation/return records explicitly linked to the drawer,
including those made on its last day. Native cash savings deposits/withdrawals,
loan disbursements/repayments/charge receipts and client cash-charge receipts use
the assignment's inclusive transaction dates and native payment/transfer records.
Noncash interest, waivers, write-offs, savings fee debits and account transfers
are excluded. No fee debit against a savings balance is invented as a cash receipt.
Cash transactions with no payment detail retain the native cash convention.

A single SQL read returns full totals and 50 deterministic transaction rows (or
an empty page carrying totals), so an omitted last-day return cannot remain hidden
behind a corrected total. All output is exact, scoped and bounded. Savings/loan
attribution uses the engine's current user-to-staff association; it does not create
an immutable historical assignment record. Product/payment examples and independent
closed-day acceptance remain necessary before accepting this as a daily close.

## Native accounting configuration

Pinned Fineract requires financial activity 101 (`CASH_AT_MAINVAULT`) and 102
(`CASH_AT_TELLER`) mapped to appropriate asset accounts before allocations or
settlements. The disposable proof installs separate vault and drawer assets;
these are fixture mappings, not an approved customer chart. The native service
posts equal debit/credit transfers between those accounts. A tenant template
must validate these mappings before exposing cash allocation/settlement.

## Period and reconciliation limits

The native summary endpoint aggregates the **cashier assignment period**; it
does not accept a day filter. Do not present a multi-day assignment as today's
closing cash. Daily reconciliation requires a daily assignment and independent
cash-count verification. An assignment summary is not a counted-cash record or
an approved end-of-day close. Variance sign-off, immutable count snapshots,
end-day locking and correction/reopen policy remain required for complete teller
acceptance. Never post a cash adjustment merely to make a count match.

Unit tests cover parent/branch/own-staff boundaries and exact summary values.
Desktop/phone tests cover assignment dates, exact amounts, pages and state
clearing. The disposable native proof creates individual staff bindings, opens
two assignments, checks independently approved allocations/returns and replay
protection, and denies another staff member's drawer. This remains synthetic
development acceptance, not acceptance of customer cash counts.

## Lender cash disbursement on PostgreSQL

The local Compose stack builds a Fineract 1.12.0 image with a corrected
cashier time comparison. The base engine and database migrations come from the
pinned release. The image replaces one class from the branch module and retains
Fineract's cashier balance validation.

Set `cashDisbursement: true` on the matching server-side `FINERACT_INSTANCES`
entry once that endpoint runs the verified image. Staff need separate dated
drawers and the verified drawer and custody reports. Cash disbursement requires
enough cash in the original and approving drawers. The gateway records a posted
cash payout only after matching the native transaction to the original maker,
drawer, approved amount and separate reviewer.
