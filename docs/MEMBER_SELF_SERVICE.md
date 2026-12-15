# Individual member online access

The pinned Fineract 1.12 runtime must enable its native self-service module:
`FINERACT_MODULE_SELF_SERVICE_ENABLED=true`. Upstream disables these routes by
default. The local Compose configuration enables them; hosted installations must
set the same flag before member activation. This exposes no shared credentials
and does not replace the individual client mapping or permission checks below.

Members use the existing phone/PIN session. Staff verify an exact registered phone
account, compare it with a branch-scoped native client and propose the binding.
A different currently verified, individually linked manager reviews the saved
identity/evidence hash. Approval alone discloses no accounts. Activation creates
an individual native self-service user with exactly three read permissions and
exactly one mapped client. Its generated strong password is sealed on the server;
no staff account or shared member credential is used for these reads.

Every read checks the live Yapesa membership, unrevoked grant, organisation status,
connection version, endpoint hash, individual native authentication, exact mapped
client and exact read permission set. Requests use native self-service routes,
which also enforce client/account mappings. The gateway verifies account client
ownership again and removes staff-only notes, user names and payment identifiers
from transaction detail. There is no member financial posting endpoint. Current
balances/repayments remain exact source strings. CSV exports the displayed source
with retrieval time and safely quotes spreadsheet formulas. A server-generated, embedded-font PDF re-reads the member-owned native account.
Optional transaction/due dates narrow its output; current summaries remain labelled
as current, and reversed/pending rows retain their status. The view does not
invent opening/closing balances for a historical cutoff.

Revocation blocks Yapesa access immediately. It then removes the individual native
user and verifies its absence. Failed cleanup remains explicitly reconcilable;
an in-flight or unresolved pre-grant account creation cannot be reported removed
merely because a subsequent lookup returned no user. Already-published grants are
immutable, and revocations preserve identity and accounting audit history.

Proposals, independent decisions, grants and revocations are append-only private
records. Public clients cannot read ciphertext or query the native tenant. The
API's gateway credential is required even for narrow SQL wrappers; JWT membership
alone does not authorise identity operations. Only the API's private operator
configuration creates/removes native users. Hosted use requires private gateway
isolation and the operator configuration described in SACCO_STAFF_SYNCHRONISATION.

This module links an already verified phone account. New-account enrolment,
KYC documents/next of kin, lending onboarding and historical statement acceptance
are separate work; a member identity link is not KYC approval or proof of financial
opening balances. Source migration records must never be imported through this
member read path.
