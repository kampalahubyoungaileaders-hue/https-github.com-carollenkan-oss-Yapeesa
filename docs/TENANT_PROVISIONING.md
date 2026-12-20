# Named tenant and lender setup

The pilot operator can set up a cash-accounting lender on the isolated local
Yapesa and Fineract Compose stack. The command registers an empty tenant database,
runs native migrations, sets up the lender chart, flat and declining loan
products, roles and financial reports, enables separate transaction approvals,
and attaches the tenant to the lender organisation in Yapesa.

Run during an agreed maintenance window. New tenant registration briefly pauses
the local engine so Fineract can load the new registry on startup. Start with a
local pilot stack and a Yapesa administrator session that passed MFA. Configure
the local application's engine instance before running setup. Its ID goes in
`instance` in the reviewed setup JSON, alongside `tenant` (a fresh `yp_...` ID),
`name`, `country`, `timezone` and `terms`. Use the `LenderTerms` fields in
`apps/api/src/lender-template.ts` and explicitly approve every term. A fresh
tenant starts with `charges: []`.

Set `PILOT_YAPESA_ORIGIN` to the local Yapesa site and
`PILOT_YAPESA_SESSION` to the session value using private environment settings.

```sh
mkdir -m 700 pilot-private
node --env-file=.env --import tsx scripts/provision-lender.mjs reviewed-lender.json pilot-private/reservation.json
```

Return to the same plan and reservation file after an interruption. The file
contains the generated native credentials and the binding request ID. Store it
privately and keep it off GitHub. The command returns the Yapesa organisation ID
and native chart, product and template role IDs on success. Staff still need
their own verified accounts before they can transact. For managed staff setup,
configure the private operator credential for this tenant in the staff worker
using the existing `FINERACT_PROVISIONERS` setting.

## Automatic SACCO setup

Use the same operator command with `"kind": "sacco"` in the reviewed setup
JSON and an engine instance configured in the local gateway. Supply explicit
`savings` and `shares` terms alongside the existing reviewed loan `terms`.
The accepted fields are listed in
[`fineract-sacco-setup.mjs`](../scripts/fineract-sacco-setup.mjs).
The SACCO path provisions a separate vault and drawer account, member savings,
fixed-price shares, dividend payable and cash payment configuration. It binds
the provisioned tenant to a SACCO in Yapesa after verifying native setup.
The financial proof supplies fictional terms for testing.

## Disposable acceptance

```sh
FINERACT_LOCAL_TENANT_PROOF=1 node --env-file=.env --import tsx scripts/verify-fineract-tenants.mjs
```

Run after the pinned local Fineract service is ready. The test requires the
exact `yapesa-fineract` Compose database, development credentials and loopback
engine. It uses two disposable institutions and synthetic financial data.

## Verified contracts required by the test

1. Pause the local engine. Create two randomly named empty PostgreSQL databases,
   each with a distinct generated login, owner and password. Neither login has
   superuser, role-creation, database-creation, replication or RLS-bypass rights.
   Revoke PUBLIC access to each new database.
2. Register only the new connection/tenant metadata in Fineract's existing tenant
   registry. Use its encrypted password format and the native master-password hash.
   Registry IDs are allocated under an advisory transaction lock; the default
   tenant and financial tables are not rewritten.
3. Restart the engine so **Fineract's own Liquibase migrations** create both native
   schemas. The new databases are not clones of another customer's tenant.
4. Rotate each new tenant's bootstrap password. Apply the versioned cash chart,
   flat/declining loan products and restricted officer/manager roles through the
   native API. Activate native maker-checker after setup and verify its settings.
5. Use overlapping native client IDs with different synthetic profiles. Each staff
   account must read its own tenant and fail authentication in the other tenant.
   A valid database login must also be denied connection to the other database.
6. Confirm both ledgers start empty. Post and reconcile a synthetic opening
   journal and member savings deposits in the first tenant, then confirm the
   second remains empty. See
   [the opening-balance rehearsal](IMPORT_RECONCILIATION.md#general-ledger-opening-balances).
   Cleanup pauses the engine and removes only this run's random test databases,
   configuration and roles. It checks the full journal rows against the
   verified synthetic entries before dropping the first database and requires
   an empty ledger in the second, then restarts the original service.

The template in `infra/templates/lender-v1.json` defines configuration structure,
account classifications and role permissions. The product builder requires explicit
currency, precision, principal, rates, frequencies, amortisation, day conventions,
processing strategy and charges. It rejects missing terms, numeric money values,
fractional minor units and unexpected mapping overrides. The first version is an
explicitly selected cash-accounting configuration, not an accrual template.

The proof uses labelled one-month, 100,000 UGX, 1% products and an explicit empty
charge list as disposable protocol fixtures. These values are not customer defaults
or accepted lending policy. Product creation is not a full declining-loan lifecycle
or real loan-book acceptance.

## Native password compatibility

`fineract-tenant-format.ts` matches the pinned upstream EncryptionUtil format:
PBKDF2-HMAC-SHA1, its specified iteration count, and AES-CBC with IV/salt prefix.
The upstream Java decryption vector is tested locally and native startup must
successfully decrypt each new database password. This is compatibility with the
native registry; it is not an authenticated-envelope design. Yapesa staff password
envelopes retain their separate AES-GCM implementation. Registry access and the
master key remain privileged operator responsibilities. No new crypto dependency
or Fineract code/schema fork is introduced.

The operator session suppresses statement/parameter logging before password DDL;
script errors never relay raw SQL, passwords, ciphertext or upstream response
bodies. No password is passed in shell arguments or printed as test evidence.

## Remaining production work

A hosted implementation needs an isolated operator worker, approved infrastructure,
a durable request/step ledger, exclusive provisioning leases, interrupted-outcome
reconciliation, secret retention/rotation, organisation/connection binding, staff
identity synchronisation, template upgrades and separately approved customer terms.
Do not give the public API Docker access or registry-administrator credentials.
Hosted operator automation, self-service and acceptance against each
institution’s own books remain pending.

Pinned upstream contracts:

- [Native tenant registry](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/resources/db/changelog/tenant-store/parts/0001_initial_schema.xml)
- [Startup tenant upgrades](https://github.com/apache/fineract/blob/1.12.0/fineract-provider/src/main/java/org/apache/fineract/infrastructure/core/service/migration/TenantDatabaseUpgradeService.java)
- [Native password encryptor](https://github.com/apache/fineract/blob/1.12.0/fineract-core/src/main/java/org/apache/fineract/infrastructure/core/service/database/DatabasePasswordEncryptor.java)
- [Native encryption format and test](https://github.com/apache/fineract/blob/1.12.0/fineract-core/src/test/java/org/apache/fineract/infrastructure/security/utils/EncryptionUtilTest.java)

## Tenant-key setting and existing local volumes

The native properties distinguish `fineract.tenant.master-password`
(`FINERACT_DEFAULT_TENANTDB_MASTER_PASSWORD`) from the database fallback master
setting. Runtime acceptance exposed that the original Compose file only set the
latter; the tenant registry consequently used the upstream default key.

New development environments now explicitly map `FINERACT_TENANT_MASTER_PASSWORD`
to the actual native tenant setting. Existing ignored `.env` files without that
variable retain the historical native key via the Compose fallback, so this
change does not silently rotate or invalidate their registry ciphertext. The
operator test compares its selected key with the running container privately
before writing anything. Recovery needs this actual tenant key, not merely the
older database-fallback variable.

Do not add/change the tenant-key value on an already-initialised registry by
copying the new example value. That requires a separately verified offline
rotation of encrypted connection records and native master-password hashes.
No existing volume is deleted or automatically re-encrypted here. Example keys
remain development-only; hosted operation needs separately protected secrets.

## Lender collections workspace

A platform administrator can register an existing named lender tenant under
**Register institution**. Select **Lender**, then enter the configured
Fineract instance and tenant identifier. The managed staff sync assigns
each manager, accountant, or loan officer an individual native identity.

Install the exact `Yapesa Collections Due` report before provisioning staff:

```sh
node --import tsx scripts/configure-cash-report.ts --lender-collections --apply
```

Use the private `CASH_REPORT_ENDPOINT`, `CASH_REPORT_TENANT`,
`CASH_REPORT_USERNAME`, and `CASH_REPORT_PASSWORD` variables for the report
operator. Omit `--apply` to inspect. An existing report with conflicting SQL
or parameters blocks installation and execution. The managed staff sync
grants the report's read permission when present.

Staff open **Lender collections** to see unpaid instalments as of the native
business date for their assigned office and the institution currency. The
worklist displays principal, interest, fees and penalties separately. The collections worklist reads the current book. Office collections ageing groups
the same unpaid instalments by days past due, checks the total against the
source report, and exports the verified bands as CSV. The borrower and loan tabs support reviewed enrolment, activation,
disbursement and repayment. Operator-led automatic local setup is described above.
Field receipts and hosted self-service remain open.
