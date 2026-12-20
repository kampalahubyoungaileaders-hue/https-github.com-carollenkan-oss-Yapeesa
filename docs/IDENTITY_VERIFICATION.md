# Private identity evidence and independent review

Members with an activated individual client binding can capture their own KYC
profile and evidence from **My SACCO and lender accounts → Identity verification**.
A currently linked, MFA-verified manager can capture evidence for a branch-scoped
client from the SACCO workspace. Staff capture also works before the client has an
online account. Capture requires recorded client consent and next-of-kin consent.
National ID, passport, refugee ID and other identifiers remain text, including
leading zeros. The profile includes address, town, country and next-of-kin details.

PDF, PNG and JPEG uploads are limited to 512 KiB each and checked for canonical
base64, allowed MIME and matching signatures. At least an identity-front document
is required; a submission binds one to five documents and the current native
client identity fingerprint. A changed native identity requires fresh evidence.
Expiry is checked in the institution's configured time zone at approval.

A different current verified manager must compare the saved profile and documents
with that client, affirm the comparison and record a reason. The reviewer cannot
be the subject, submitter or an uploader, or reuse a native user that captured any
of the evidence. Approval of an expired, superseded, removed or changed submission
is rejected. Decisions and evidence metadata are immutable. Rejection does not
overwrite an earlier submission; corrections create a new submission.

## Storage and access

Set a separate server-only `KYC_STORAGE_KEY` to 32 random bytes in hex. Local test
provisioning generates it independently of the session-cookie key. Without this
key the KYC routes fail closed with 503; unrelated workflows remain available.
Preserve the key in the institution's secured backup process. Do not replace it
on a deployment: existing evidence requires its original key. Managed key rotation remains outstanding. Institution-approved retention periods,
holds and independent disposal are described in KYC_RETENTION.md.

Profiles and documents use AES-256-GCM with independently derived purpose keys.
Associated data binds organisation, connection version, client, uploader, record,
purpose and a digest of the actual metadata. Raw-content hashes are verified on
read. Ciphertext is kept in separate private RLS-protected payload tables; public
API responses never expose ciphertext or credentials. Metadata lists include
references, hashes, dates and review states, not identity numbers or profiles.
Only an authorised explicit profile or attachment read decrypts the payload.
Audits record accesses, hashes and decisions without raw identity values.

Access checks use the current native client and the live institution/member or
staff identity. A member cannot supply another client ID. Native client branch
scoping applies to manager reads. Revoking member access immediately also removes
member KYC access. Financial CSV exports do not include KYC payloads. The browser
keeps pending requests and entered details only in memory and clears them when
changing institution or closing the form. Downloads are attachments; downloaded
copies need their own secure handling.

The current storage budget is 20 live documents per client and 128 MiB of raw
document bytes per institution, plus bounded profiles. No public object bucket,
new paid resource, outbound message or third-party identity check is used. These
limits are explicit capacity controls, not a retention policy. Encrypted payloads are retained until an eligible closed-client removal request
is approved by a different verified manager under a configured institution policy.
Backups and downloaded copies require their own retention handling.

## Scope and verification

The review state says **Evidence reviewed**. It does not claim a government
identity check, customer due-diligence completion or product eligibility. Institution-specific eligibility rules remain outstanding. A separate sync action
records approved review references in a fixed, versioned Fineract client data table
without duplicating plaintext identity details.

Unit/HTTP tests cover authenticated encryption bindings, tampered metadata,
unsupported files, canonical encoding, consent and exact identifiers. Disposable
Supabase tests cover caller isolation, gateway/MFA enforcement, replay conflicts,
independent review, expiry and immutable records. Browser coverage exercises an
interrupted upload with the same request ID, consent, identifier preservation,
attachment download and institution changes. Native-engine acceptance exercises
capture, decrypt/readback, review and revocation using synthetic evidence only.

## Native client data table

The versioned `yapesa_kyc_review_v1` table is a multi-row native client data table. It
stores the unique submission reference, immutable profile/evidence/review hashes,
reviewing native user, review time and outcome. Evidence attachments and raw
profile values remain encrypted in the private KYC store. Native client access
and office scoping apply when reading or appending a review reference.

Run `node --import tsx scripts/configure-kyc-table.ts --help` for the private
operator configuration. Inspection is read-only; `--apply` installs/verifies the
fixed schema and configures only `CREATE_yapesa_kyc_review_v1` to use Yapesa's
independent evidence review rather than a second native approval. No financial
permission or maker/checker setting changes. Staff synchronisation installs this
same fixed metadata adapter before assigning new managed identities. Conflicting
schemas are rejected, never overwritten. Manager templates alone receive the two
explicit native read/create permissions. New managed role names contain policy
version 2 and a digest of the exact permission set, so changing installed adapter
permissions never rewrites an existing role or its users. Existing staff need an
explicit staff synchronisation to receive the new permissions.

The actual independent reviewer must initiate the first sync using their own
current native identity. The gateway checks the native schema, dedicated approval
setting, explicit native permissions and current evidence before storing a durable
dispatch marker. Only its first claimant may POST. Subsequent attempts read and
compare the exact native row, including client and reviewer, and cannot POST again.
A lost response, queued native command or absent row remains **unconfirmed**.
A different current manager may reconcile an already written matching row. The
core receipt is appended only after an authoritative native read verifies every
field; it remains separate from the original evidence-review decision.

The fixed table name is lowercase because the pinned native table creator
lowercases unique-index prefixes but its metadata reader compares index names
case-sensitively. A mixed-case name therefore cannot prove uniqueness through
that reader. The adapter preserves the strict native uniqueness check rather
than accepting an unverified schema.

Client closure is available through the member workspace with independent manager
approval and original-maker execution through the existing review queue. Closure reasons come from the native closure template; the engine
continues to enforce its account/obligation preconditions. Retention cannot be
used to close a client, adjust a balance or erase a financial journal.
