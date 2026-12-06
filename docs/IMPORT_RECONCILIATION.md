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
