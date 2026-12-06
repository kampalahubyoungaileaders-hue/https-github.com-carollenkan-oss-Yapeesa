# Accounting reports

The SACCO workspace can execute configured native Table reports, display exact
result strings, page through 50 rows at a time, export all displayed results to
formula-safe CSV, and generate an embedded-font PDF. Report generation reads the
accounting engine under the requesting staff member's current individual identity.
No report writes financial records or changes an approval state.

The caller must be a current verified manager/accountant with access to the
organisation and native report metadata. Execution additionally requires that
report's exact native `READ_<report name>` permission, or the native reporting
read/supervisor permission. A catalogue listing alone does not authorise execution.
The API retrieves the definition by numeric report ID and validates it again for
each execution; client report names, SQL and permission flags are not accepted.

Only enabled Table reports with supported scalar parameters run in this version.
Inputs are complete, bounded integer references (`-1` only if a configured report
supports it), real ISO calendar dates, or three-letter currency codes. Unknown,
duplicate or injected parameters fail before native execution. The caller cannot
set `parameterType`, export options or native user-hierarchy substitutions. Native
report parameters are SQL substitutions, so free-text SQL/report parameters are
intentionally unsupported.

Outputs retain native decimal strings and large references without floating-point
conversion or added rounding. Results above 5,000 rows or 40 columns fail explicitly;
no financial result is silently truncated. The native transport also caps response
bytes. PDFs additionally reject over 1,000 records or 150,000 cell characters.
Choose a narrower scope for larger reports. A PDF reruns the report with the saved
parameters and carries its fresh generation timestamp and organisation reference;
the CSV exports the exact displayed snapshot.

## Versioned native templates

`apps/api/src/sacco-report-templates.ts` contains operator-owned PostgreSQL 17
definitions for the pinned unmodified Fineract 1.12 engine:

- Trial balance of posted accounts, with separate positive debit/credit balances.
- Current active individual-loan portfolio principal and principal exposed to
  unpaid instalments more than 1, 30 and 90 days past due.
- Current due collections, retaining separate native principal, interest, fee and
  penalty components and stable loan/member references.
- Income, expenses and surplus/deficit for an explicit date range.
- Assets, liabilities, capital/reserves, unclosed income less expenses and a
  double-entry balance check at an explicit cutoff.

Templates run inside the native reporting service and query its authoritative
GL. They include original and reversing entries, whose signs cancel according to
their accounting dates. Currency is an explicit filter; branch filtering also
applies the authenticated native user's office hierarchy. They use the pinned
native CREDIT=1/DEBIT=2 contract, verified against upstream source and disposable
journals. The JSON/CSV/PDF gateway does not implement a second SACCO ledger.

The local acceptance runner installs these through native configuration APIs
before restricted staff roles are assigned. It then exercises the actual API
after savings, loans, shares and dividend fixture postings, checks balanced trial
totals and a zero balance-sheet difference, verifies known loan interest in income,
and downloads a real PDF under the individual checker identity. Fixture records
are synthetic and contain no customer exports.

Template installation/upgrade must be part of durable tenant provisioning; no
public endpoint accepts SQL or creates reports. Existing customer reports must not
be overwritten silently. These statements do not replace a regulator's prescribed
chart/presentation, accrual/period-close policy, audited statements, customer board/regulator risk definitions or supplied SACCO month comparison. Those acceptance items remain separate.

Portfolio reports use the engine business date and current native derived balances;
they do not reconstruct a historical loan book at an arbitrary cutoff. PAR
exposure is remaining principal for active individual loans with any unpaid
scheduled component past the named threshold. Written-off/overpaid/closed loans
are outside that current active-principal measure. Collections subtract the
native paid, waived and written-off schedule components without adding interest
or penalties. Native report permission is still required; loan officers can run
only reports in the Loans category, while accounting reports require a manager
or accountant. Customer board definitions and real-book acceptance remain.

## Board dashboard

The linked SACCO workspace includes an explicit-load board summary for a chosen
branch scope, currency and financial period. It locates the three exact configured
Table reports (Yapesa Balance Sheet, Yapesa Income Statement and Yapesa Portfolio
At Risk), then uses the same individually authorised definition/execution APIs.
Duplicate names, changed columns/categories/parameters, inconsistent statement
arithmetic, unsupported decimal precision and contradictory risk exposures fail
explicitly. An unavailable source remains visibly unavailable; it is never a zero.
The dashboard grants no new role or report permission.

Balance-sheet figures use the chosen cutoff; income uses the chosen period.
Current portfolio risk retains its separate engine business date. Each source
shows its own report reference and generation timestamp: the three reads are not
an atomic snapshot or a locked period. The dashboard highlights a nonzero balance
difference. Source amounts and loan counts remain exact strings, including values
above JavaScript's safe integer range. PAR percentages use integer arithmetic,
half-up rounding to two decimal places, and N/A for a zero principal denominator.
Changing scope clears the whole previous summary and ignores late responses.

CSV exports the displayed sources with organisation, branch, currency, original
parameters, report references, generation times and metric labels. Unavailable
sources remain marked in that export. Closing the dashboard or changing the
organisation discards its in-memory results. No customer data is saved in browser
storage. The native disposable acceptance checks the dashboard reader against
real engine report output; desktop and phone browser tests cover precision,
permissions, date distinctions, balance warnings, CSV provenance and scope resets.
Customer board presentation, approved risk definitions and supplied month
comparison remain acceptance work.
