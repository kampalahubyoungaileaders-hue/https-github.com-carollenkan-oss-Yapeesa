# Managed native staff lifecycle

The administration workspace can save a complete desired staff role set, run or
reconcile its durable job, and revoke access with an empty role set. Select the
existing native employee and that employee's branch. A grant requires verified
Yapesa phone/authenticator enrolment. No native password is entered or returned
in this workflow. Each staff member receives an individual native application
user; customer financial requests continue to execute as that person.

Queueing commits suspension of all that person's financial roles and removes
their saved credential link before any network request. The native worker revokes
the old application user, creates narrowly scoped versioned roles if missing,
creates the new individual user, checks its exact branch/employee/role bindings,
authenticates it and verifies the exact effective permission set. Only then does
the database publish the mapping, sealed credential and desired Yapesa roles.
Native soft deletion retains the original audit identity. Old pending maker
commands may therefore need independent reconciliation; a role change must not
be used to replay them under a new identity.

Switching an organisation to managed staff is permanent. The earlier manual
role and identity endpoints cannot change managed organisations. Job plans and
terminal outcomes are immutable; one unresolved job per person/organisation and
exclusive expiring leases prevent overlapping plans. Each native mutation has
its own deterministic step key. A repeated run first reads actual native state,
checks unused empty managed roles before repairing interrupted initial setup,
and authenticates an existing generated username with its job-bound secret.
Conflicting definitions are not overwritten. Missing responses never cause an
automatic write retry. Failed/incomplete jobs leave the person suspended.

## Private operator configuration

Set FINERACT_PROVISIONERS in the API's private environment as a mapping from
configured instance key to tenant key to username/password. Supply a dedicated
operator with native user/role management permissions. The disposable acceptance
uses its local bootstrap operator; a hosted account must be restricted and kept
on the private operator/gateway network. Ordinary financial staff never receive
operator permissions. FINERACT_GATEWAY_ONLY must be true for hosted execution.
No new host or paid resource is provisioned by enabling this code.

Job credentials use a separate AES-GCM key derivation and associated job reference;
completed jobs erase that temporary envelope. Staff links retain their existing
person/organisation/connection-version/native-user binding. Preserve the server
master key through the documented encrypted backup/recovery procedure. Neither
job-list responses nor audit events contain passwords or ciphertext.

Local tests cover acknowledgement loss, conflicting roles and identities,
secret/step binding and full revocation. PostgreSQL acceptance verifies immediate
quarantine, gateway/admin boundaries, exclusive leases, replay, immutable history,
secret erasure and denial of manual bypass. Native acceptance creates and links
an actual individual staff user, rejects the old login, replays without creating
a duplicate, then revokes both application and native access. Desktop/phone
browser acceptance preserves an interrupted plan's UUID through explicit retry.

Managed access policy v2 uses names containing a digest of the exact permission
set. Existing roles are never expanded in place. The fixed KYC reference data
table is installed before granting a new native identity; only managers receive
its read/create permissions. The operator therefore also needs native data-table
setup and the narrowly scoped permission-configuration capability for that table.
See `IDENTITY_VERIFICATION.md` for the separate immutable KYC review and native
receipt workflow.

Managed staff can disconnect and reconnect without receiving a native password.
Disconnect removes the active link so all financial RPCs and catalogue reads stop.
Only a sealed recovery copy for a completed managed identity is kept privately.
Reconnect requires a current MFA session, unchanged membership/job/connection and
assigned identity; the server authenticates that individual native account and
checks the employee, office and exact permission bounds before restoring the link.
Role-job creation erases recovery material in the same transaction as quarantine.
Restoring a link consumes the recovery copy. Manual staff accounts retain their
existing password-based reconnect; no credential is returned to the browser.

Managed assignment bounds also remain live on every brokered staff request. The
core context supplies the latest completed role job and its office/employee
bindings; native authentication must match the exact current role permission
bounds. External native privilege changes are denied until they are reconciled
through an explicit staff synchronisation. The native acceptance fixture adds an
unrequested user-management privilege, verifies denial and restores the original
role before continuing.
