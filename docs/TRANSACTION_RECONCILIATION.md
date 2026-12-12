# Interrupted transaction reconciliation

Every SACCO request retains its permanent Yapesa reference. A timed-out native
request may already have been recorded, queued or posted. A native idempotency
key is not permanent evidence of absence after its retention period expires.

Only a newly created atomic prepare receipt authorises a savings/loan dispatch.
Previously successful/rejected requests return their saved receipt; pending or
uncertain requests are blocked before the next native write. Independently
approved share/dividend attempts retain their existing single-use dispatch claim.
Neither reconciliation nor changing the UI permits another dispatch of either
kind. Interrupted requests without a result appear after one minute; explicit
uncertain receipts appear immediately.

## Web workflow

1. Open **Transaction reconciliation** and refresh interrupted requests. Ordinary
   staff see their own attempts; managers/accountants can investigate their SACCO.
   Queue pages contain at most 50 rows. Org switching or closing the desk clears
   transient evidence.
2. Inspect the permanent reference, operation, original actor, native staff
   reference and timestamp. Locate the native audit through authorised accounting
   investigation. Absence from a bounded audit search is never proof of failure.
3. Load the accounting audit by reference. Native READ_AUDIT permission and a
   current individual linked identity are required. Only supported financial and
   client audit entities are accepted; credential/user audit bodies are rejected.
4. Check the request, actor, operation, amounts and resulting records. Provide a
   written explanation and submit the proposed audit match. This is a **manual
   evidence match**, not automated proof that the audit belongs to the request.
   Native detail reads may replace IDs with display names, so their hash is not
   claimed to equal the original dispatch payload hash.
5. A different current manager, distinct from both preparer and original maker
   in Yapesa and native identities, inspects the audit again and approves/rejects
   the match. Approval re-fetches native evidence and rejects changed evidence or
   changed attempt state. Rejection remains possible when evidence changes or
   the preparer loses access, permitting a corrected proposal.

An accepted match records the accounting audit's own processing result. If the
pinned engine omits its enum label, the state remains explicitly not reported
and the reviewer must verify the resulting accounting records. It does
not infer that a pending native approval has posted money. Finish any existing
native maker-checker approval through the authorised original workflow; never
create a replacement cash posting. An accepted evidence match cannot be reused
to reconcile another request with the same native audit reference.

## Recover a pending approval

If a maker's response is lost while the native command is awaiting approval,
the **Approvals** queue can recover eligible savings deposits and withdrawals,
loan disbursements and repayments on individual accounts. A manager with the
operation's native checker permission opens the row marked as recovered, checks
the original reference and details, and approves or rejects it. The original
maker cannot decide the approval. Reopen **Transaction reconciliation** to
confirm the processed or rejected outcome through the accounting audit.

The versioned private report reads the exact native request key, action, account
and maker within the checker's native branch hierarchy. The gateway compares
those fields with the current tenant connection and immutable Yapesa admission.
It recomputes the complete original command fingerprint from the pending native
body, and repeats the check immediately before a checker decision. A recovered
approval never creates a replacement transaction or rewrites its original
uncertain receipt. Missing, conflicting, already reconciled, legacy unscoped and
unsupported commands remain outside recovery. The report is bounded to 100
candidates and fails closed if the bound is exceeded.

Operators can inspect the definition with `node --import tsx
scripts/configure-cash-report.ts --pending-recovery` and install it by adding
`--apply`. Use the private operator environment described by `--help`, the
isolated gateway configuration, and the current managed staff permission plan.
Only eligible managers need this report permission. The report is excluded
from the ordinary accounting report list and execution routes.

## Storage and security

Proposals, decisions and accepted resolutions are append-only private metadata.
The gateway obtains evidence from the engine, not from a client-supplied body.
Stored evidence contains audit/record references, maker, action, processing
result and a command fingerprint; the customer command body is displayed only
transiently to authorised reviewers. The immutable proposal also binds the
original attempt fingerprint, organisation and connection version. Current
session/MFA/recovery status, membership and linked native identity are checked
again at decision time. Direct table writes and anonymous RPC calls are denied.
Cross-org access, self-review, changed proposals and conflicting replay fail.
Advisory locks and unique keys serialise decisions and prevent duplicate accepted
resolutions. Audit logs record proposal and decision actors and hashes.

The narrow private privileged functions join metadata owned by different roles;
they validate the gateway and live linked scope before reading it. Their public
wrappers are security invokers. No credentials or financial table access is
granted through the desk. No financial receipt, ledger or balance is rewritten.

## Verification and remaining operations

Unit tests cover exact audit references, rejected credential entities and the
permanent retry gate. Auth/RLS tests cover isolation, immutable evidence,
independent decisions, concurrency and preservation of the uncertain receipt.
Desktop/phone tests cover preparation, changed evidence, disabled self-review
and confirmation without any command repost. The disposable native runner
deliberately loses a real deposit response, rejects replay, completes its existing
native approval under the individual checker, then independently reconciles its
audit and confirms a single credit.

An attempt with no matching authoritative audit remains unresolved. This release
does not support declaring it unposted from absence, unlocking a request,
automatic replacement, automatic reversal or tenant-wide scheduler reruns. Such
cases require further operational investigation; retaining the block is deliberate.
Real customer exceptions and hosted outage drills still need acceptance.
