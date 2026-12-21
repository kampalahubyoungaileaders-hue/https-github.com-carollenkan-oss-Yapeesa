# Cash custody and day-closing contract

The founder selected zero variance, including an independent manager's own
physical recount. The delegated custody decision keeps physical cash with the
original teller; the manager authorises a transaction. See DECISIONS.md.

Saved count/recount observations are implemented. Verification still returns
`closed:false`: it does not freeze posting, settle pending commands or close a day.
The existing `Yapesa Cashier Cash v1` read adapter fixes the pinned native summary's
last-day return omission. Its creator-based customer cash attribution is not yet
sufficient evidence for the original-teller custody decision.

## Current original-maker review

The cashier transaction list now offers a read-only custody review for supported
savings deposits/withdrawals and loan disbursements/repayments. The versioned
`Yapesa Cash Custody v1` report joins the actual domain transaction to its native
command by action, entity, office, parent account and transaction reference. It
requires native processed status `1`, result status `200` and matching serialized
result references. A disbursement uses the loan resource and transaction
subresource; a repayment uses its transaction resource. Ambiguous/missing audit
rows, an unsettled result, reversals, transfers, a noncash/unspecified payment
method or an out-of-assignment date cannot establish custody.

The review identifies the original maker separately from the checker and domain
row creator. It shows whether the maker's **current** native employee link matches
the selected drawer. Parent teller, branch and own-employee access are checked
before running the report. Only managers and tellers receive the dedicated report
permission; the general report API cannot bypass the drawer check. Report name,
SQL, enabled state and report type must exactly match the installed contract.
After the report is validated, non-manager tellers may only see movements they
made, movements recorded by their own native user, or movements attributed to
their own employee's drawer. Merely supplying a valid own-drawer reference must
not expose an unrelated transaction. Managers retain branch-scoped review access.

The native review uses the maker’s current employee link, not a historical
employment snapshot or proof of a physical handover. In particular, a native administrator
can change an employee link after a transaction. Durable admission-time staff and
drawer snapshots remain required for close acceptance. The review does not alter
the existing creator-based summary, count/recount records or any financial entry.
Shares, client charges, correction/refund paths, missing-payment classifications
and unknown native mappings remain outside this review and must block a complete
day-close assessment until separately resolved. Do not silently omit them.

Use the existing private operator environment described by
`node --import tsx scripts/configure-cash-report.ts --help`. Add `--custody` to
inspect this contract and `--custody --apply` to install it. Inspection is the
default. Re-run the current staff permission plan after installation so eligible
individual roles receive the new read permission. No setup changes financial
records, and the tool never automatically retries a lost write acknowledgement.

The native acceptance runner also posts a new deposit and withdrawal **after**
both native users have employee links and active daily drawer assignments. It
checks independent approval, exact customer balance changes, original-maker
custody, own-drawer access, replay protection, movement counts across both creator-
based summaries, and the matching native cash-asset/savings-liability movements.
This distinguishes actual assigned-staff posting from reviewing older audit rows
after an employee link has been attached. It still returns no day-close receipt.

## Confirmed native contracts

The pinned 1.12.0 source supplies the following distinctions. Keep them explicit
in the next custody adapter and its real-engine acceptance fixtures.

| Path                       | Native evidence                                                                                                                                    | Closing implication                                                                                                                                                                       |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Savings deposit/withdrawal | The result's resource ID is the transaction ID; savings ID identifies its parent account. `CommandSource.updateForAudit` persists both.            | Match action, entity, account, transaction and processed outcome before resolving the command maker. A checker recorded as transaction creator is not automatically the drawer custodian. |
| Loan disbursement          | The result contains the loan resource ID, disbursement transaction as subresource ID and the loan ID.                                              | Do not join a disbursement transaction to the loan resource ID as if they were the same identifier. Other loan transaction paths need their own proven mappings.                          |
| Share application          | `createShareAccount` immediately calls `createJournalEntriesForShares` with pending-for-approval purchase transactions.                            | Cash coverage cannot be restricted to active/approved share holdings. Match the actual native reference-account movements and preserve pending status.                                    |
| Share accounting bridge    | The pinned bridge supplies a null payment type and has no external payment-provider handoff in this path.                                          | An application is not proof of a debit from its linked savings account. Explicitly prove the supported cash/funding contract rather than omitting or inventing a transfer.                |
| Native audit result        | `CommandSource` stores maker/checker, status, result status code, resource/subresource/account IDs and serialised result.                          | A missing or ambiguous mapping, or a result still being persisted, must block close acceptance. Missing labels or an absent row do not prove a write never happened.                      |
| Cashier allocation/return  | Native cashier movements identify the actual cashier, date, currency and movement type. Existing acceptance verifies vault/drawer GL conservation. | Preserve the real parent assignment and count the actual movement once; never rebind a checker to another employee to change its drawer attribution.                                      |

Primary source, pinned tag:

- [CommandSource](https://github.com/apache/fineract/blob/1.12.0/fineract-core/src/main/java/org/apache/fineract/commands/domain/CommandSource.java)
- [Savings write service](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/savings/service/SavingsAccountWritePlatformServiceJpaRepositoryImpl.java)
- [Loan write service](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/loanaccount/service/LoanWritePlatformServiceJpaRepositoryImpl.java)
- [Share write service](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/shareaccounts/service/ShareAccountWritePlatformServiceJpaRepositoryImpl.java)

## Atomic admission foundation (not a close action)

New ordinary/native-checker command receipts and independent dispatch claims
now acquire the same transaction-level advisory lock for the organisation.
The claim transaction also creates an immutable `private.sacco_admission` row
binding the request, actor, native user, connection version, operation, hash and
organisation-local admission day. Existing RPC calls cannot bypass this gate.
The gateway's scoped prepare/claim wrappers additionally retain observed native
office/staff identifiers, target references and operation dates in a companion
immutable row, without financial values, identity documents or personal dates.
For supported savings and loan cash operations the gateway also reads a bounded
list of dated native cashier assignments using the original maker’s employee
and office references. It records a unique full-day observed assignment or an
explicit unknown/unassigned/ambiguous status; no assignment is invented. The
database binds observed drawer evidence to the scope and operation date.
Missing native assignment information remains unknown. Existing pre-migration
claims remain unscoped and must be detected by any future close evaluator.

An internal-only pause/resume event uses the same lock. A paused institution
rejects new native write claims but allows existing receipt completion and
idempotent replay. The pause is institution-wide (not drawer-specific) and is
not exposed to staff, does not itself attest cash, and never emits a day-close
receipt. A private inventory counts legacy/unscoped, in-flight, uncertain and
native-review claims; it always reports incomplete native coverage and no close.
The close workflow must still classify all pending/uncertain claims,
prove dated drawer ownership and full native cash movement coverage, and bind
fresh zero-variance counts to the frozen evidence before accepting a close.

## Match admitted drawer against actual native movement

Once the dedicated native custody report and drawer access checks pass, the
API searches the exact maker command receipt for that native audit reference.
It verifies one candidate, the original native user, operation, connection
version, account, transaction date and saved drawer/employee. The UI separates
current employee identity from immutable observed admission evidence. Missing,
ambiguous, conflicting and different-drawer evidence is labelled explicitly.
An observed match is still not a cash-handover or closing receipt.

## Dispatch outcome integrity

The gateway first reads the permanent receipt under the linked staff identity.
Successful/rejected replays return the original result even if native approval
configuration later changes. New commands must pass native approval and scope
preflight before the database creates the atomic admission claim. All hosted
financial write paths now require the private-gateway deployment contract;
the loopback disposable test engine is the explicit exception. If a known
pre-dispatch check fails after an independent claim, it records a rejected
no-post outcome rather than mistaking that failure for an engine call.

Once the native call is attempted, malformed success responses and lost receipt
acknowledgements are uncertain. The gateway must not issue a second contradictory
result write after a failed receipt acknowledgement. Ordinary dispatch outcomes
now accept only exact idempotent acknowledgement replays; contradictory outcomes
require the existing independent reconciliation workflow. Historical receipts are
not rewritten. Native checker commands are themselves new admissions: a freeze
cannot approve or reject queued native proposals. Drain outstanding approvals
first, then freeze and recheck. If a pending native approval remains, abort the
close attempt and resume the controlled review flow rather than bypass the gate.

## Remaining implementation and acceptance

Managers can open **Cashier day review** on a full-day cashier assignment. The
review reads dated allocations and returns for that drawer and investigates
savings, loan, client and share movements in the selected currency. Version 2
lets head-office managers see postings across the institution and includes each
posting office in the review. Branch managers remain scoped to the drawer's
branch. Existing version 1 installations still support branch-only review.
Version 3 also classifies share and member-fee entries as noncash when
every line of their linked native journal batches balances without
touching an asset or a mapped cash account. Cash-linked, incomplete,
reversed and ambiguous batches still block a close.

Supported customer cash requires both the processed Fineract audit and the
original teller's saved drawer at admission. A cashier's own transfer records
are counted once, and cash belonging to a verified different drawer is excluded.
Reversals, cash-labelled account transfers, missing payment evidence, client cash
charges, share movements and unmatched admissions are flagged for investigation.
The bounded report rejects a truncated review.

The subtotal covers verified movements. Shares, fees, reversals and other
accounting paths still require a complete coverage check. Install version 2
using the operator tool's `--day-review --apply` mode and refresh eligible
managers' permission plans. Both versions are excluded from general accounting
reports. Changing report versions invalidates the fingerprint of an in-progress
count review, so finish that review or allow the hold to expire before upgrading.

### Compare the general ledger

Head office can compare the booked movements with an independent native report
of the selected date and currency. It reads the vault, teller and other native
fund-source and product cash-reference accounts. The review checks the exact
sign and amount of matched savings and loan movements. It lists manual entries,
reversals, share and client-charge entries, and cash journal groups that lack
drawer evidence. It flags missing and extra vault-to-drawer journal pairs.

Native vault/drawer journals lack a cashier-transaction foreign key. The review
compares the number of pairs for each office, direction and exact amount
against the native transfers. This corroborates office-level totals. Equal
amounts do not identify an individual cashier journal. Treat the native cash
mapping as a review scope that requires verification before final closing.
The report applies a hard limit of 500 lines and 500 transfers and never returns
a partial result as a completed comparison.

Install with `scripts/configure-cash-report.ts --cash-journal --apply` and refresh
eligible manager permissions. The report is available only from the head-office
review. Its fingerprint is included in the held cash evidence when installed,
so a ledger-only change invalidates a pending recount. Install between holds
because the evidence fingerprint changes.

### Posting hold during review

A verified manager at the native root office can hold new Yapesa financial
postings for up to ten minutes while reviewing today's or an earlier cashier day. The scope is the
entire institution. Existing receipts remain readable and replayable. A
manager can release the hold early, and it expires even if the browser closes.
The organisation's admission lock serialises hold acquisition with new
posting claims. Outstanding gateway claims, unresolved dispatches and pending
or processing Fineract commands block acquisition. The gateway checks the
native queue again after acquisition and releases the hold if work is found.

The private queue report returns a count for the native root office. The normal
approval queue filters by checker permissions and cannot establish that all
native pending work has drained. Install the report with
`scripts/configure-cash-report.ts --posting-queue --apply` and refresh
eligible manager permissions. The hold applies to Yapesa admissions. Native
operators and scheduled jobs still require independent operational controls.

A head-office manager can save the exact figures and movement fingerprint while
the posting hold is active. The assigned teller then records the physical count
on that saved book. A different current manager with an independent native
employee identity records a recount and the server re-reads the evidence under
the same hold. Changed figures or an ended hold prevent a new recount. The UI
keeps the teller's physical amount hidden until the recount is saved.

Both amounts are retained unchanged after the hold ends. The outcome records
whether the physical counts agree, and differences remain reviewable. Matching
counts still require complete cash-movement coverage and comparison with the
authoritative posting balance before a final day-close receipt can be issued.

The admission foundation establishes the common lock; the close orchestrator
must use it and retain unresolved, in-flight and legacy-unscoped attempts as
explicit blockers. Checking a count
and then setting a boolean would leave a race with a posting already in flight.

After admission is frozen and all relevant outcomes are resolved, read fresh
native custody/assignment evidence, require the teller's zero-variance count and
a different current verified manager's zero-variance recount, and append the
close receipt against that exact frozen evidence. Include every supported cash
path and prove same-day receipt/refund/return behaviour. Corrections after close
need an explicit preserved-record policy; no adjustment may be invented simply
to make a physical count match.

Native source inspection establishes these constraints. It is not a substitute
for full cash-path coverage, actual close orchestration and close acceptance tests.

### Preserve signed-off posting periods

A private, append-only institution cutoff enforces an effective-date boundary
on new gateway admissions. Its insertion shares the posting transaction lock.
The guard reads the saved scope in the same transaction that reserves the
posting, including claims through older RPCs. It rejects a posting on or
before the cutoff and rolls back its reservation. Existing results can
still be read or replayed without re-dispatch.

For native approval, the guard resolves the immutable maker receipt and uses
the maker's posting date. Scoped native rejection remains available because
it does not execute the pending transaction. The guard currently recognizes
the dated deposit, withdrawal, disbursement, repayment, allocation and return
paths. It rejects operations with unverified financial dates once a cutoff
is set. Classify the remaining paths before enabling the cutoff in production.

The cutoff has no staff write endpoint. The final close service must insert it
in the same locked transaction as the institution's verified closing evidence,
after draining pending and uncertain items and checking native posting
isolation. A single drawer count cannot establish an institution-wide cutoff.

### Final close in a disposable institution

For each full-day drawer, start a posting hold, save the book, record the teller
count and obtain a different manager's recount. Release that hold before
working on the next drawer. Keep the last drawer's hold active while confirming
**Close cashier day**. The accounting period must already be closed in Fineract
for every office.

Install version 2 of the private close report with
`scripts/configure-cash-report.ts --cash-close --apply` and refresh manager
permissions. It inventories up to 20 full-day assignments and rejects ambiguous
assignments, unmapped asset journals and other currencies. Existing version 1
installations retain the single-drawer check.

The gateway re-reads every drawer under the last institution-wide hold and
compares each fresh book to the evidence signed during that drawer's original
hold. An outdated book, a missing count, any difference or a changed inventory
blocks the entire close. Under the institution lock, the database checks all
of the latest saved books and both counts, adds their exact minor-unit amounts,
and records the institution receipt and its drawer references together with
the cutoff and hold release. Staff can retrieve the same receipt from every
drawer it covered.

For a hosted institution, set the instance's `cashDayCloseTenants` to
include the specific tenant only after establishing its private gateway and
native posting perimeter. Hosted close requires `FINERACT_GATEWAY_ONLY=true`,
managed staff identity, day evidence version 3 and institution-close evidence
version 2. The workflow also requires a completed native period, complete
verified cash records and matching independent counts. Unsupported or undated
post-cutoff operations stay blocked.
