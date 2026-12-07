# Cash custody and day-closing contract

The founder selected zero variance, including an independent manager's own
physical recount. The delegated custody decision keeps physical cash with the
original teller; the manager authorises a transaction. See DECISIONS.md.

Saved count/recount observations are implemented. Verification still returns
`closed:false`: it does not freeze posting, settle pending commands or close a day.
The existing `Yapesa Cashier Cash v1` read adapter fixes the pinned native summary's
last-day return omission. Its creator-based customer cash attribution is not yet
sufficient evidence for the original-teller custody decision.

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

## Remaining implementation and acceptance

A close requires a single admission/closing protocol across ordinary financial
commands, independent proposal execution and native checker execution. It must
serialize new admissions against a closing attempt and retain unresolved,
in-flight and legacy-unscoped attempts as explicit blockers. Checking a count
and then setting a boolean would leave a race with a posting already in flight.

After admission is frozen and all relevant outcomes are resolved, read fresh
native custody/assignment evidence, require the teller's zero-variance count and
a different current verified manager's zero-variance recount, and append the
close receipt against that exact frozen evidence. Include every supported cash
path and prove same-day receipt/refund/return behaviour. Corrections after close
need an explicit preserved-record policy; no adjustment may be invented simply
to make a physical count match.

Native source inspection establishes these constraints. It is not a substitute
for the missing custody adapter, atomic posting guards and actual close tests.
