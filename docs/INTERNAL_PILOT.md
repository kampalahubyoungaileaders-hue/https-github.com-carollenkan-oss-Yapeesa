# Internal pilot rehearsal

Use a disposable stack, fictional member and borrower details, and explicit
product terms. Give each tester a verified identity with the minimum role needed.
Keep the setup operator separate from day-to-day staff. Review the
[institution pilot guide](INSTITUTION_PILOT.md) before inviting an external
tester. Confirm the exact running build and database revision.

| Exercise                                                                                   | Expected result                                                                                                                                                       |
| ------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Set up a SACCO and a lender, then repeat the same setup request                            | Each institution gets one tenant and one Yapesa binding. The second request returns the same identifiers.                                                             |
| Create a member and verify a read-only account link for an existing verified phone account | A second staff member reviews the link. The member can read only their own accounts.                                                                                  |
| Allocate teller cash, post receipts and withdrawals, return the cash, then close the day   | The assigned drawer and ledger match. A changed count or unreconciled posting blocks the close.                                                                       |
| Configure a loan, enrol a borrower and record a repayment                                  | The borrower, transaction and collections balances agree. Approval and replay checks protect against duplicate posting.                                               |
| Reschedule a SACCO loan                                                                    | Staff propose a later unpaid instalment date, review the request, and obtain separate approval for the schedule change. Principal and interest totals stay unchanged. |
| Import the migration rehearsal records                                                     | Three savings accounts, two share accounts and four loans match the source. Controlled opening balances agree and all six migration accounts clear.                   |
| Restore the disposable database in a separate cluster                                      | Verify restored access rules and recoverable records before any institution trial is considered.                                                                      |

The rescheduling workflow is scoped to cash-accounted, single-disbursement
loans without interest recalculation. Configure approved rescheduling reasons in
Fineract. On the pinned engine, the native checker permissions for rescheduling
are unavailable. Keep the native reschedule approval flag disabled and use
Yapesa's independent approval queue. In **Loan rescheduling**, create the draft,
locate it by loan reference, and submit it for review. A different manager
approves the change before the original proposer can apply it.

For this rehearsal, route repayment corrections and cash reversals through the
existing reviewed operator procedures on disposable records. The Yapesa cashier
workflow still needs correction coverage before staff can use those operations
on a real drawer. New-account member enrolment, customer-data migration and
billing are separate from the exercises above.
