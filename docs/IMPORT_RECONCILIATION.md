# Account import dry run

The SACCO web workspace includes **Import reconciliation**, available to staff
with workspace access even before an engine is connected. This is a local,
read-only comparison of two operator-prepared UTF-8 CSV snapshots. It is not an
importer, a source-backup decoder or proof of native engine provenance. Nothing
is sent to the API, saved in browser storage or posted to financial accounts.
The implementation and automated fixtures contain no customer data.

1. Keep the original backup unchanged in private storage. Prepare a reviewed,
   pseudonymous source export and record the original backup's hash separately.
2. Rehearse the reviewed mapping in an isolated native tenant. Export its closing
   account balances independently, retaining the original stable source reference.
3. Open the tool, download its header template, and prepare both CSVs in that
   exact column order. Select their common cutoff date and compare. The date is
   an operator assertion; this tool cannot verify the exports' reporting cutoff.
4. Resolve parse/duplicate errors first, then investigate every account mismatch.
   Download the JSON report for private review. It includes original CSV SHA-256
   hashes, errors, account differences and separate component control totals.
   Monetary report values are integer minor-unit strings; each group carries
   its own currency and precision. Do not commit reports or files to GitHub.
5. Closing the tool, switching organisation or signing out discards the loaded
   files and results. Downloaded reports remain wherever the operator saved them.

## Combined native migration rehearsal

The disposable named-tenant test combines general-ledger opening entries,
savings, member shares and four active loan cases. After all batches, it
compares the complete destination account inventory and external references
to the import receipts, reads balances independently from Fineract at the
final fixture cutoff, and verifies exact ledger balances and cleared bridges.
The test blocks completion if an account is missing, duplicated or foreign
to the source references. Customer mappings and histories require separate
approval and acceptance.

## Snapshot contract

| Column                               | Meaning                                                                                                        |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------- |
| source_ref                           | Stable pseudonymous account reference, 1–100 ASCII letters/digits or `. _ : / -`; first character alphanumeric |
| account_type                         | `savings` or `loan`; references are unique within each type                                                    |
| currency                             | Three uppercase letters; currencies are never combined                                                         |
| currency_digits                      | Integer 0–6; preserve source precision, including UGX two-decimal accounts                                     |
| status                               | Reviewed common status code, 1–80 ASCII letters/digits or `. _ -`; first character alphanumeric                |
| balance                              | Signed savings balance or nonnegative total loan outstanding                                                   |
| principal, interest, fees, penalties | Nonnegative loan outstanding components; their sum must equal loan balance                                     |
| overpayment                          | Nonnegative loan overpayment, kept separate from outstanding                                                   |

Savings rows leave all five loan-only fields empty. Loan rows provide every
component, including explicit zero values. Decimal inputs have no thousands
separators, exponent notation or arithmetic expressions; precision is validated
without rounding. There are at most 30 whole digits per amount. Balances are
parsed and compared using bigint, never binary floating point. Unknown columns,
malformed quoting, invalid metadata and excess precision fail validation.
Limits are 5 MiB per file, 20,000 account rows and 256 characters per field.

Both valid snapshots must contain accounts. Duplicate references block the
comparison. A successful comparison requires identical account sets, currencies,
precision, mapped statuses and every component, even when aggregate errors
cancel. Negative savings values are preserved and counted for separate overdraft
review; they are not automatically corrected or interpreted as unauthorised.
Only the first 100 errors/differences are displayed; the downloaded report carries
all results. Source amounts and source statuses are never rewritten by the tool.

## Remaining migration acceptance

This step does not supply approved source-to-native product/status mappings,
native API import dispatch, immutable import references, independent posting
approvals or interrupted-import recovery. It does not compare share units,
dividends, transactions, interest settings, loan schedules, GL accounts/journals,
opening-balance journals, dates, KYC or documents. A balance match cannot detect
offsetting historical transactions within an account. These checks and supplied
SACCO acceptance remain required. Do not double-count subledger-generated journals
when planning GL opening balances. All real SACCO posting must use native APIs;
the Groups ledger remains separate.

## Existing native loan book

The operator command reconciles a reviewed book against active Fineract loans
in one tenant, office, product, currency and cutoff per batch of up to 100 loans.
Use the existing loan
opening JSON contract with a top-level `book` property. For loans already in
Fineract under different external references, add a top-level `nativeLoanIds`
object mapping each source reference to its distinct native loan ID as a string.
Without this map the command looks up the deterministic migration reference.

```sh
node --import tsx scripts/reconcile-loan-book.mjs inspect reviewed-loans.json
node --import tsx scripts/reconcile-loan-book.mjs reconcile reviewed-loans.json private/new-report.json
```

Review the inspection totals against the source and set `LOAN_BOOK_FINGERPRINT`
to the approved fingerprint. It covers the reviewed book and explicit mapping.
Set `LOAN_BOOK_ENDPOINT`, `LOAN_BOOK_USERNAME` and `LOAN_BOOK_PASSWORD` in the
private operator environment. Use credentials scoped to the institution and
required native reads. For the loopback disposable engine set
`LOAN_BOOK_LOCAL_TEST=1`. Save the report in a private directory. The command
creates a new private report and returns status 2 for differences.

The checker reads each reviewed loan and compares borrower, product, status,
currency, balances, disbursement, repayments and allocation, and the
instalment schedule. Use a frozen pilot copy at the reviewed cutoff. Activity
posted after the cutoff will cause differences. The checker covers the same
active cash product families as the loan opening rehearsal and verifies the
reviewed loan set. Separately compare institution-wide account counts and
control totals to detect loans omitted from the supplied set.

## General-ledger opening balances

The migration preparation command produces a private plan for one office,
currency and cutoff:

```sh
node --import tsx scripts/prepare-opening-balances.mjs /private/input.json /private/opening-plan.json
```

Build the input from a net trial balance, a reviewed chart-of-accounts mapping
and control totals from the source report. The output contains the mapped
amounts, the proposed journal and a SHA-256 fingerprint for sign-off. The
command requires a new output path and creates the file with owner-only
permissions on POSIX systems.

```json
{
  "officeId": "1",
  "contraId": "50",
  "currencyCode": "UGX",
  "transactionDate": "2026-11-01",
  "digits": 2,
  "controls": { "debitMinor": "10000025", "creditMinor": "10000025" },
  "balances": [
    { "source": "CASH", "debit": "100000.25", "credit": "0" },
    { "source": "CAPITAL", "debit": "0", "credit": "100000.25" }
  ],
  "mapping": [
    { "source": "CASH", "glAccountId": "2", "kind": "ledger" },
    { "source": "CAPITAL", "glAccountId": "3", "kind": "ledger" }
  ]
}
```

Use the actual posting account IDs in the destination chart. Reserve a
dedicated equity clearing account for Fineract financial activity 300.
Classify accounts backed by member savings, loans, shares or other subsidiary
ledgers as `subledger`. The planner blocks nonzero balances on those accounts
until they can be introduced and reconciled through the underlying accounts.
The reviewer must compare the classifications against the product accounting
configuration and verify the source report's completeness and cutoff.

The pinned Fineract acceptance test uses synthetic cash and capital balances in
a randomly named local tenant. It requires an empty ledger before dispatching
the opening journal and verifies the exact posted rows, including the offsetting
debit and credit in the clearing account. It also verifies that the sibling
tenant ledger stays empty. The preparation command runs without Fineract
credentials and makes zero journal writes. Live migration still requires
approved source records, a linked subledger import, and hosted acceptance.

## Member savings opening balances

The savings importer accepts a reviewed batch for one tenant, office, savings
product, currency and cutoff. Each row carries an existing native member ID,
a stable source-account reference, an approved `active` status and a nonnegative
decimal balance. A separate source-control total must match in integer minor
units. Reuse the same source namespace for repeated exports from the same
institution. The native external account ID derives from that namespace and
source reference, independent of the cutoff and newly assigned native IDs.

The test stages any pre-existing savings liability as a credit to a dedicated
migration bridge account in the general-ledger opening. It then posts the
member-level balances through the product's dedicated migration payment type.
This debits the bridge and credits savings liabilities. The test independently
checks both journal sides for each deposit and verifies the bridge closes to
zero. Ordinary payment types continue to use their configured accounts.

Fineract must return the reviewed member, product and exact balance, with one
matching opening transaction for a positive balance. Zero-balance accounts use
no deposit. The importer stops on a conflicting account reference or an
uncertain write. An operator must reconcile any partially applied batch from
native records before continuing. The importer currently runs in the disposable
tenant test. Live operation requires durable execution and recovery evidence,
approved real source mappings and verified native accounting configuration.
Overdrawn or inactive savings, historical transactions, loans and shares need
their own migration workflows.

## Member share opening balances

The share importer accepts reviewed positive whole holdings in one currency at
a single fixed unit price. It reconciles both the number of shares and the
paid-up capital to separate source totals. Each source holding must link to an
active member and that member's existing active savings account. The stable
source reference is retained in the opening receipt and used to derive the
native external reference. Fineract generates the account number.

The disposable test credits the dedicated share migration bridge in the
general-ledger opening. Fineract then debits the bridge and credits share
suspense when the application is submitted. Approval debits suspense and
credits members' share capital. The test independently checks these journal
pairs per native purchase transaction, the zero balances of the bridge and
suspense accounts, each activated holding and the linked savings balances.
An existing holding blocks a repeat import.

This version covers fixed-price holdings with matching existing savings
accounts. Share products with charges or a market-price schedule, historical
purchases and redemptions, partial payments, and mismatched capital need separate
migration rules. The bridge mapping is for the controlled cutover only. Before
using the product for ordinary purchases, the operator must verify the normal
fund-source mapping and independently reconcile the opening. A hosted worker
with durable review and interrupted-batch recovery remains required.

## Loan-book migration

The loan importer accepts active, individually held loans with one
disbursement on a reviewed cash product. Supported products are principal-only
with or without one fixed scheduled fee, fee-free flat interest, and fee-free
declining balance with equal principal instalments. Both interest methods
require fixed schedules without interest recalculation.
For each active borrower, supply a stable source loan reference, the original
disbursement date and amount, dated repayments in source order and the source
schedule with amounts due and outstanding for every instalment. For an
interest-bearing loan, supply the approved rate and income account, as well as each
repayment's interest portion and each instalment's due and outstanding
interest. The batch must match separately reviewed principal and interest
controls. Set the interest method to `declining` for a declining-balance
product. The default is `flat`, which preserves fingerprints for existing
flat-interest batches. A regenerated native quote must match the source
instalment dates and amounts before the importer requests any loan creation.

Separate native staff identities submit and approve each write. The importer
reads back the native loan, dated transactions, outstanding principal and
each remaining instalment. An existing external source reference without a
matching durable creation receipt blocks the run. The test uses a dedicated
fund-source bridge and compares
the native disbursement and repayment journal entries. The reviewed bridge
amount is original principal less all replayed cash repayments. It must clear
to zero after the replay. Loan receivables must equal outstanding principal.
Interest actually collected credits the separately reviewed income account.
For cash accounting, unpaid scheduled interest remains on the loan schedule.
The pinned engine can also create an accrual record at disbursement. The
importer accepts this record only when it matches the full scheduled interest
and has no native general-ledger entries. This check requires the native
migration maker to have journal read permission.

For principal-only loans with a scheduled charge, supply the reviewed native
charge ID, fixed charge amount, fee income account, and batch outstanding fee
total. The charge must use the regular loan repayment method and a due date
matching one instalment. Supply each loan's fee due date and outstanding fee,
each repayment's fee portion, and each instalment's fee due and outstanding.
The importer checks the native charge record, the quote and active schedule,
and the fee allocation on each repayment. Collected fees post to the reviewed
fee income account.

Avoid counting interest or fees already collected twice in the opening ledger.
Replay credits the corresponding income. Remove that credit from the initial
ledger allocation when it represents the same receipts, and reconcile the
allocation against the reviewed source trial balance before cutover.

Declining-balance loans with equal total payments, interest recalculation,
combined interest and fees, penalties, other charge types, restructuring,
write-offs, overpayments and multiple disbursements require additional evidence.
Live operation requires approved institution records, verified normal accounting
mappings after cutover and a hosted worker with exclusive cutover controls.

### Restarting the loan importer

Use one persistent checkpoint database per native institution, bound to the
approved maker and checker. Keep it on a local filesystem with durable writes, inside an owner-only
directory. The file binds the reviewed batch, the native tenant and both user
IDs. It retains request fingerprints and native command IDs rather than
borrower data, request bodies or credentials.

The worker records each write reservation before dispatch and saves verified
native acknowledgements afterward. Restart with the same reviewed input, native
identities and checkpoint database. Confirmed writes are reused, then the loan
is read and reconciled again. An unacknowledged reservation blocks the worker
even after a restart. Use the pending entry's request key to investigate it in
the native audit trail. Keep that reservation and the institution's records
intact. Resolving an ambiguous write still needs an independently reviewed
native outcome. The disposable test closes and reopens the checkpoint database
after an acknowledged disbursement, then verifies that repayment resumes and
previous postings do not repeat.

## Full historical migration procedure

Use a frozen source extract and a destination with an independent test database.
Obtain source and destination sign-off for the account, product, transaction
type, date, status, and GL mappings before posting. Inventory every historical
event by stable source reference and retain the original effective date,
sequence, currency and precision, amount, and links to corrected or reversed
entries. Keep unsupported or unmapped events on the exception register. A
successful opening-balance import leaves those events outstanding.

1. Define the replay boundary. Use reconciled balances immediately before the
   first event only where history before that date is out of scope. Keep a
   separate trial balance at the final cutoff. Replay disbursements, repayments
   and only the event types supported by the reviewed native workflow. Post
   correct historical dates and preserve the source sequence within each date.
2. Build chronological partitions by institution, account and product. Bind
   every posting to its stable source reference and the payload that was
   approved. Reconcile native readback before checkpointing a partition.
   After a timeout, resolve the existing reference through an independent
   native read. Keep the batch stopped if it is absent or ambiguous until an
   operator can establish whether the request reached Fineract.
3. Match the ordered source and destination transaction sets per account,
   including amounts, dates, allocations, and correction links. Reconcile
   opening balance plus signed movement to closing balance for every account,
   comparing principal, interest, fees, penalties and overpayments separately
   where applicable. Match daily GL and subsidiary-ledger totals and verify
   that temporary migration clearing balances are zero. Preserve source
   journals outside the operational ledger where they would duplicate journals
   already generated by native account transactions.
4. Have an independent reviewer approve the count of imported accounts and
   transactions, the list of exclusions, the control totals, and the final
   balance and schedule comparisons. Freeze production writes at the cutover,
   repeat the validation for the final delta, and retain the original source
   extract, mapping, checkpoints, and review report under the institution's
   approved retention policy.

The existing active-loan rehearsal replays historical disbursement and
repayment dates for supported loan products. Savings and shares have tested
opening imports. Full history for savings, shares, closed loans, and unsupported
loan events still needs native replay coverage and independent reconciliation.

### Compare ordered transaction histories

After an isolated historical replay, compare two independently prepared
pseudonymous exports with the operator tool. It reads only local files.

```sh
node scripts/reconcile-transaction-history.mjs source.json destination.json private/history-report.json
```

Both input files use one currency and reporting window. This minimal example
represents a single tracked savings balance.

```json
{
  "currency": "UGX",
  "digits": 0,
  "from": "2026-12-01",
  "through": "2026-12-31",
  "accounts": [
    {
      "ref": "savings-1",
      "openingMinor": "100",
      "closingMinor": "130",
      "events": [
        {
          "ref": "deposit-1",
          "date": "2026-12-07",
          "type": "deposit",
          "deltaMinor": "30",
          "corrects": null
        }
      ]
    }
  ]
}
```

Use the approved source references in both files, and preserve transaction
order within each account, including events on the same date. Use integer
minor-unit strings and the same signed movement convention across exports.
Enter the stable reference of an earlier event in `corrects` when a posting
corrects or reverses it. Include that original event in the comparison window.
When comparing separate loan balance components, use distinct approved account
references for each component and review the component mappings before running
the tool.

The tool requires opening balances plus signed events to match closing balances
in both exports. It then compares the ordered references, dates, event types,
amounts and correction links per account, even when differences cancel at
closing. It writes a new owner-only report with both file hashes and returns
exit status 2 for differences. Unparseable or internally inconsistent inputs
return exit status 1. The tool does not post journals, establish export
provenance or approve a migration.
