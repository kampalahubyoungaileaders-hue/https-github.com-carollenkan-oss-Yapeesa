# Yapesa institution pilot readiness

**Readiness decision.** A guided walkthrough can use fictional records. Schedule
hands-on institutional testing after the selected journey passes a signed-in
rehearsal on the isolated hosted environment. Begin with the savings-group
workflow. For a SACCO or lender session, also verify private Fineract
connectivity, individual staff permissions and reconciliation after posting.
Use fictional money and identity evidence throughout the rehearsal.

Yapesa is a product of Solid Elf, managed and maintained by Fencher Technologies.

## What to show

| Audience                         | Test journey                                                                                                                                                                                       | Evidence to capture                                                                                                     |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Savings group or group programme | Open a meeting, record share purchases, count cash, obtain two officer approvals, and export the closing record. Show a previously prepared final share-out and one eligible closed-record refund. | Opening and closing figures, independent approval, the original close and a separate refund receipt.                    |
| SACCO staff                      | On the verified hosted training tenant, allocate a teller drawer, record a deposit and withdrawal for a fictional member, reconcile the drawer, and close it.                                      | Named maker and checker, ledger entries, drawer report, independent recount and final close receipt.                    |
| MFI staff                        | On the verified hosted training tenant, enrol a fictional borrower, independently approve a loan, disburse and record a noncash repayment, then read the schedule and collections figures.         | Approval, repayment receipt, revised outstanding balance and collections comparison against the prepared loan schedule. |

Also give one tester the wrong role and verify the operation is denied. Retry one
completed posting with the same request reference and verify there is still one
receipt. Demonstrate a blocked cash close using an intentional count difference.
Use separate staff accounts for each role. Keep operator setup credentials away
from testers.

### Introduction for the institution

> We’re inviting your team to evaluate Yapesa with fictional records in a
> supervised workspace. You’ll carry out a short financial workflow and inspect
> the approvals, receipts and reconciliation yourself. We want to learn where
> the workflow fits your operations and where it needs to change. The session
> does not require real money, customer records or identity documents.

## What is verified

- The AWS pilot responded to HTTPS health checks. Sign-in is configured.
  Signed-out requests to both SACCO and lender endpoints returned HTTP 401.
  These checks confirm public access and an authentication boundary.
- The running ECS image digest is
  `sha256:ecfe685b0e56b9cf136ece5e0ec0d85118a4bbaff90c4fe8d22b19b644f13e6d`.
  ECR maps it to `21db03c84f9a792febb15f400a306e715018ba58`. The current
  hosted image therefore predates the newer setup, group adjustments and
  lender schedule on main. A later rehearsal image for revision `ef7c447`
  was published to ECR. Its digest is
  `sha256:5f8bdbac2ec8460a7879090e5f2bd1d28aab30fb54edf7716d318b9af4484cc3`.
  The isolated app deployment and signed-in proof are pending.
  [Running revision](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/commit/21db03c84f9a792febb15f400a306e715018ba58) · [Rehearsal image](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/actions/runs/52081157182)
- The separate Frankfurt Supabase rehearsal project is healthy. The pinned
  schema was applied to an empty project. Enable phone sign-in for this project
  and provision fictional identities before running the signed-in verifier.
- The historical replay comparator is available on main. It detected changed
  synthetic movements despite equal closing balances. Full migration proof
  requires an independently exported target history after native posting.
  [Historical replay comparison](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/47)
- Main includes the lender schedule display, approved group share, fine and
  Social Fund refunds, worldwide setup, and manual invoicing. The Social Fund
  refund passed all required PR checks before merging.
  [Social Fund refund release](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/45)
- The pinned Fineract engine passed native repayment correction, rescheduling,
  and write-off checks. It reconciled the replacement repayment, revised
  schedule, and outstanding amounts. Build the Fineract image from this
  repository for the hosted run so it includes the payment-detail persistence
  fix. The hosted lender journey and cash repayment corrections need separate
  proof.
  [Correction PR](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/43) · [Rescheduling PR](https://github.com/kampalahubyoungaileaders-hue/https-github.com-carollenkan-oss-Yapeesa/pull/44)

## Release gates

1. **Pin the pilot build.** Record the running image digest, source revision and
   applied schema. Seed a resettable fictional workspace. Rehearse the exact
   journey with fresh staff accounts on that hosted deployment. Capture the
   receipts and make sure the support operator can reset the workspace.
2. **Prove the chosen financial workflow.** Prioritise one partner and one
   workflow. For SACCO or lending, establish the private Fineract link and verify
   posting, permissions and reconciled readback. For a teller demonstration,
   independently confirm the drawer totals and final close. If those steps fail,
   keep that institution's session to a guided walkthrough.
3. **Close exception workflows before operational use.** Rehearse noncash
   repayment corrections and rescheduling under the lender's individual staff
   roles. Test cash corrections and reversals against the original drawer,
   independently approved cash movement and subsequent day close. Use the existing
   native savings undo as the starting point for that proof. Leave unverified
   write paths outside the invited pilot.
4. **Require separate approval for real records.** Rehearse historical replay
   against a representative sanitised export with signed mappings and control
   totals. Obtain independent month-end reconciliation and acceptance of the
   institution's KYC policy. Approve recovery objectives and encrypted offsite
   retention, activate scheduled protection, and pass a hosted restore drill.
   These gates apply before handling live data or funds.

During the session record the tester's role, task, expected and actual result,
receipt reference, and whether the issue prevents the institution's daily work.
Use those findings to order the post-pilot work.

## Hosted group posting and access check

On the isolated HTTPS rehearsal deployment, prepare two empty groups whose
names start with `Rehearsal `, containing only fictional records. Use three
distinct, verified staff accounts with TOTP. The recorder is the secretary in
the first group, the reviewer belongs to the same group without permission to
record shares, and the outsider belongs only to the second group. Keep all
three accounts outside platform administration. Set up an active cycle and
member in the first group. Use its registered writer device if one is set.

In a private local JSON file outside version control, enter the rehearsal
`origin`, `groupId`, `otherGroupId`, `memberId`, `deviceId`, the planned
meeting `date` in ISO format, and a UUIDv7 `requestId`. Add `recorder`,
`reviewer`, and `outsider` objects, each with its fictional account's
`phone`, `pin`, `factorId`, and `totpSecret`. Protect the permissions on
the file and use the same request reference if the rehearsal is interrupted.
Never upload the fixture file with test evidence.

```sh
YAPESA_SYNTHETIC_REHEARSAL=1 \
YAPESA_REHEARSAL_ORIGIN=https://your-rehearsal-host.example \
node --import tsx scripts/verify-hosted-group-rehearsal.mjs /private/rehearsal.json
```

The check requires the hosted group names and roles to match, verifies that
anonymous and cross-group reads are denied, verifies that the reviewer cannot
post, and submits one synthetic share purchase as the recorder. It repeats the
same request and requires one matching receipt and journal reference in the
reviewer's signed-in readback. Record the printed result beside the deployed
image digest and schema revision. The remaining meeting-close, Fineract and
recovery exercises each require separate evidence.
