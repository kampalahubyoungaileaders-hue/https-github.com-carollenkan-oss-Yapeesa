# Private legacy account extraction

The optional local converter prepares the account CSV consumed by the web import
reconciliation tool. It reads a MariaDB/MySQL gzip SQL dump as literal data;
it does not execute SQL, restore a database, call a hosted service, create native
accounts, change balances or import customer history.

Run with the repository's pinned Node/pnpm tools. Keep both input and output
outside Git working trees, in a private directory:

```sh
node --import tsx scripts/extract-account-snapshot.ts \
  /secure/staging/legacy.sql.gz /secure/staging/new-account-preview
```

For another extraction using the same source-account reference namespace:

```sh
node --import tsx scripts/extract-account-snapshot.ts \
  /secure/staging/another.sql.gz /secure/staging/another-preview \
  /secure/staging/new-account-preview/reference.key
```

The output directory must not already exist. The converter generates a private
32-byte reference key unless one is supplied. New directories use mode 0700 and
files mode 0600; supplied keys must also be private on Unix. Keep the reference
key confidential and retain it securely for repeat extraction and approved
reference mapping. Losing it prevents reproduction of the same pseudonyms. Use separate reference
keys for independent source organisations/account namespaces; reuse a key only
for repeated exports of the same source namespace.

Outputs are a CSV, reference key and manifest with compressed-source SHA-256,
key fingerprint, exact minor-unit controls, source record counts, null-derived
field counts and amount-format normalisations. The source's original numeric
statuses are retained as `source_<code>`; this is not an approved mapping to
target statuses. HMAC references bind account type and original account ID.
Target exports must carry that reviewed source reference/crosswalk; applying
HMAC to a newly assigned target ID would be incorrect.

Only savings balances and loan outstanding principal, interest, fees, penalties
and separate overpayments are exported. Names, phone numbers, NIN/KYC data,
credentials, descriptions and original numeric account IDs are not output.
Pseudonymous balances are still private financial data: never commit exports,
keys or manifests to GitHub or CI. Original source bytes remain unchanged.

The parser bounds gzip expansion, statements and account rows. It supports
backtick CREATE TABLE layouts and literal INSERT VALUES, including multiline
values, SQL escape sequences and routine delimiters. Procedures/triggers/views
are never executed or treated as account rows. SQL expressions, malformed
quoting, incompatible layouts, duplicate accounts, unsupported precision and
loan component mismatches fail the extraction. Unsupported top-level writes,
including incremental updates/deletes, REPLACE and nonliteral/qualified INSERTs,
are rejected rather than omitted from a seemingly successful snapshot. The manifest is written last;
an interrupted output without its manifest is not a completed snapshot.

Derived balance NULLs are represented as zero, matching the native derived-field
read convention, and explicitly counted in the manifest for review. Extra SQL
decimal scale is removed only when every digit beyond currency precision is zero;
no nonzero fraction is rounded. Negative savings balances, source statuses and
loan overpayments stay distinguishable. Source dates and posting history are not
rewritten or exported by this account-only tool.

Review the manifest, mappings and source cutoff before loading the CSV into
**Import reconciliation**. A successful extraction or balance comparison does
not verify original transactions, schedules, GL openings, share holdings,
interest policy, overdraft exceptions or an independently approved closed month.
Real posting still requires a reviewed mapping and native API import workflow.
The automated parser tests use synthetic data only.
