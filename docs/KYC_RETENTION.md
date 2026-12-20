# Identity retention and stored-payload removal

An administrator configures the institution's **approved policy reference** and
minimum retention period in days. There is no default period or claim that a
particular period satisfies a country's law. The administrator must attest to the
policy. Settings are immutable versions, scoped to the institution and country;
a changed country or policy requires a new current policy and fresh proposals.

A currently linked, MFA-verified manager can place a retention hold immediately.
Only a different verified manager with a different native identity can release
that hold, with a recorded explanation. An unreleased hold blocks removal.

The manager opens the client's retention controls. The server obtains the native
client profile through that manager's branch-scoped individual identity. Pinned
Fineract 1.12 CLOSED status is `600`; its timeline must contain a valid
`closedOnDate`. A caller cannot supply or invent either value. The member
workspace also supports native client closure with an independent manager and
original-maker execution through the existing review queue. Pinned 1.12 has no
`CLOSE_CLIENT_CHECKER` permission. Closure reasons load from the native template. Native account/obligation checks
remain enforced; closing is not a way to bypass outstanding financial records.

The earliest removal date is the later of the native client closure date and
last KYC capture/review date, plus the configured policy period. Dates use the
institution's time zone. Accesses and creation of a disposal request do not reset
that clock. There must be live payloads, no active hold and no unresolved native
KYC dispatch. Active clients and future eligibility dates cannot be proposed.

## Two-manager removal

A request binds the exact displayed policy, closure date, native identity
fingerprint, eligible date and immutable document/profile references, hashes and
capture times. The initial screen hash must still match when proposed. A different
current verified manager reviews that exact saved request, independently confirms
policy, evidence, holds and backup handling, and records a note. A bound data
subject cannot approve their own removal. Changing policy, closure evidence,
eligibility, holds, native settlement or captured evidence prevents approval of a
stale request. Rejection preserves all payloads.

Approval atomically removes only the selected client's current-connection
**encrypted document and profile payload rows**. Document/profile metadata,
content hashes, reviews, native reference receipts, holds, decisions and audit
history remain. Counts in the immutable receipt identify what was removed. A
repeat request returns its original receipt; conflicting decisions fail. A newer
capture requires a new retention assessment and cannot be erased by replaying an
old approval. Other clients and all financial records remain unchanged.

The existing organisation advisory lock serializes erasure with uploads, profile
admission, positive KYC reviews and native KYC dispatch admission. Payloads are
rechecked after waiting for that lock. An in-flight submission or native claim
cannot rely on an earlier snapshot of evidence that has since been removed.
The protocol deliberately does not take the submission lock after the common
organisation lock, avoiding a reversed lock order with existing submissions.

## Recovery and operational boundaries

This is a live application-storage disposal workflow. It does not erase copies
already downloaded, archives or old backups. The institution must apply its
approved backup policy and retain disposal receipts outside an old restore point
when required. Before restoring service from an older backup, reconcile retained
disposal receipts and reapply authorised removals. Do not claim permanent erasure
of every copy based only on the application receipt.

Only references and case/policy explanations belong in retention notes. Do not
enter identity numbers, addresses or other personal details into immutable notes.
No customer policy or retention period is selected by the test fixtures. Fixture
periods of zero/one/ten days exist solely to prove boundary behaviour.

Unit and HTTP coverage proves closure evidence validation, admin attestation,
caller-scope rejection and decided-request replay. Database acceptance covers
no-policy/early-period denial, policy/evidence changes, holds, independent review,
exact removal counts, immutable history, tenant isolation and admission racing
with erasure. Desktop/phone browser coverage exercises explicit policy settings,
hold release, fresh independent confirmation and lost-response retries. Native
acceptance closes a synthetic client, verifies the actual timeline, removes its
payloads, checks HTTP 410 and preserves another client's records.
