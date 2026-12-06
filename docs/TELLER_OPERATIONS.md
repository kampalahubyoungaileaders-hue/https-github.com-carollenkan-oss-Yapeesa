# Teller and cashier workflow

Managers create tellers and assign individual native staff to dated cashiers.
They record physical cash handed to a cashier. Cashiers record cash returned;
the four teller operations use the existing immutable independent review and
single-use dispatch protocol. This extension was explicitly approved on
6 December 2026 after the pinned engine was shown to lack CREATE_TELLER_CHECKER.
Savings and loan operations retain native maker-checker. No teller command posts
until a different verified manager approves and the original maker executes it.

The web **Cashier assignment and cash totals** panel loads assignments and their
native cash allocation, inward/outward cash, settlement and remaining-cash totals.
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
