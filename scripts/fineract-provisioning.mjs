import { encryptTenantPassword } from '../apps/api/src/fineract-tenant-format.ts';
import {
  lenderProduct,
  lenderTemplate,
} from '../apps/api/src/lender-template.ts';
import { fineractMinor } from '../apps/api/src/fineract.ts';

import { installLenderCollectionsReport } from '../apps/api/src/lender-collections.ts';
import { installKycTable } from '../apps/api/src/kyc-native.ts';
import { installCashReport } from '../apps/api/src/sacco-report-setup.ts';
import {
  installCashCloseReport,
  installCashCustodyReport,
  installCashierDayReport,
  installCashJournalReport,
  installCashPostingQueueReport,
} from '../apps/api/src/sacco-cash-custody.ts';
import { installPendingApprovalReport } from '../apps/api/src/sacco-pending-recovery.ts';

export function validateInstitution(plan) {
  if (
    !plan ||
    typeof plan !== 'object' ||
    !/^yp_[a-z][a-z0-9_]{2,40}$/.test(plan.tenant ?? '') ||
    typeof plan.name !== 'string' ||
    !plan.name.trim() ||
    plan.name.length > 160 ||
    !/^[A-Z]{2}$/.test(plan.country ?? '') ||
    typeof plan.timezone !== 'string' ||
    plan.timezone.length > 64
  )
    throw new Error('Invalid institution name, tenant, country or timezone');
  new Intl.DateTimeFormat('en', { timeZone: plan.timezone });
  const fake = Object.fromEntries(
    lenderTemplate.accounts.map(({ key: name }, i) => [name, String(i + 1)]),
  );
  lenderProduct('flat', plan.terms, fake);
  if (plan.terms.charges.length)
    throw new Error(
      'A new tenant requires explicit empty charges; existing charge IDs are tenant-specific',
    );
  return plan;
}

export async function installLenderTemplate(
  native,
  plan,
  enableApprovals = true,
  extraAccounts = [],
  extraActions = [],
) {
  validateInstitution(plan);
  const request = async (method, path, body) => {
    try {
      return await native.request(method, path, body);
    } catch (error) {
      throw new Error(
        `Native template request ${method} ${path} failed (${error.code ?? 'FAILED'})`,
        { cause: error },
      );
    }
  };
  const read = (path) => request('GET', path);
  const write = (method, path, body) => request(method, path, body);
  const pick = (rows, matches) => {
    if (!Array.isArray(rows))
      throw new Error('Invalid native template response');
    const values = rows.filter(matches);
    if (values.length > 1) throw new Error('Duplicate native template item');
    return values[0];
  };
  const identity = (value) => {
    if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
      throw new Error('Invalid native setup reference');
    return value;
  };
  const currencies = await read('currencies');
  const selected = currencies.selectedCurrencyOptions.map((row) => row.code);
  if (!selected.includes(plan.terms.currencyCode))
    await write('PUT', 'currencies', {
      currencies: [...selected, plan.terms.currencyCode],
    });
  const accounts = {};
  for (const account of [...lenderTemplate.accounts, ...extraAccounts]) {
    const existing = pick(
      await read('glaccounts'),
      (row) => row.glCode === account.code,
    );
    const id =
      existing?.id ??
      (
        await write('POST', 'glaccounts', {
          name: account.name,
          glCode: account.code,
          type: account.type,
          usage: '1',
          manualEntriesAllowed: true,
        })
      ).resourceId;
    const saved = await read(`glaccounts/${identity(id)}`);
    if (
      saved.name !== account.name ||
      saved.glCode !== account.code ||
      saved.type?.id !== account.type ||
      saved.usage?.id !== '1' ||
      saved.manualEntriesAllowed !== true ||
      saved.disabled === true
    )
      throw new Error('Native chart differs from the lender template');
    accounts[account.key] = id;
  }
  const products = {};
  for (const product of lenderTemplate.products) {
    const terms = lenderProduct(product.key, plan.terms, accounts);
    const existing = pick(
      await read('loanproducts'),
      (row) => row.shortName === product.shortName,
    );
    const id =
      existing?.id ?? (await write('POST', 'loanproducts', terms)).resourceId;
    const saved = await read(`loanproducts/${identity(id)}`);
    const digits = Number(terms.digitsAfterDecimal);
    if (
      saved.name !== terms.name ||
      saved.shortName !== terms.shortName ||
      saved.interestType?.id !== terms.interestType ||
      saved.currency?.code !== terms.currencyCode ||
      saved.currency?.decimalPlaces !== terms.digitsAfterDecimal ||
      fineractMinor(saved.principal, digits) !==
        fineractMinor(terms.principal, digits) ||
      fineractMinor(saved.interestRatePerPeriod, 6) !==
        fineractMinor(terms.interestRatePerPeriod, 6) ||
      saved.numberOfRepayments !== terms.numberOfRepayments ||
      saved.repaymentEvery !== terms.repaymentEvery ||
      saved.repaymentFrequencyType?.id !== terms.repaymentFrequencyType ||
      saved.interestRateFrequencyType?.id !== terms.interestRateFrequencyType ||
      saved.amortizationType?.id !== terms.amortizationType ||
      saved.interestCalculationPeriodType?.id !==
        terms.interestCalculationPeriodType ||
      saved.transactionProcessingStrategyCode !==
        terms.transactionProcessingStrategyCode ||
      saved.accountingRule?.id !== terms.accountingRule ||
      saved.accountingMappings?.fundSourceAccount?.id !== accounts.cash ||
      saved.accountingMappings?.loanPortfolioAccount?.id !==
        accounts.portfolio ||
      saved.isInterestRecalculationEnabled === true ||
      saved.multiDisburseLoan === true ||
      (saved.charges ?? []).length
    )
      throw new Error(
        'Native loan product differs from the approved lender terms',
      );
    products[product.key] = id;
  }
  const roles = {};
  for (const role of lenderTemplate.roles) {
    const name = `Yapesa ${role.key}`;
    const existing = pick(await read('roles'), (row) => row.name === name);
    const id =
      existing?.id ??
      (
        await write('POST', 'roles', {
          name,
          description: lenderTemplate.version,
        })
      ).resourceId;
    const rolePath = `roles/${identity(id)}/permissions`;
    const permissions = (await read(rolePath)).permissionUsageData;
    const selected = permissions
      .filter((item) => item.selected)
      .map((item) => item.code)
      .sort();
    const expected = [...role.permissions].sort();
    if (
      role.permissions.some(
        (code) => !permissions.some((item) => item.code === code),
      )
    )
      throw new Error('Lender template role includes unsupported permissions');
    const rescheduling = [
      'READ_RESCHEDULELOAN',
      'CREATE_RESCHEDULELOAN',
      'APPROVE_RESCHEDULELOAN',
      'REJECT_RESCHEDULELOAN',
    ];
    const corrections = [
      'ADJUST_LOAN',
      'ADJUST_LOAN_CHECKER',
      'READ_PAYMENTTYPE',
      ...rescheduling,
    ];
    const upgraded = ['WRITEOFF_LOAN', 'WRITEOFF_LOAN_CHECKER', ...corrections];
    const legacyManager =
      role.key === 'manager' &&
      [rescheduling, corrections, upgraded].some(
        (missing) =>
          JSON.stringify(selected) ===
          JSON.stringify(expected.filter((code) => !missing.includes(code))),
      );
    if (!selected.length || legacyManager)
      await write('PUT', rolePath, {
        permissions: Object.fromEntries(expected.map((code) => [code, true])),
      });
    const after = (await read(rolePath)).permissionUsageData
      .filter((item) => item.selected)
      .map((item) => item.code)
      .sort();
    if (JSON.stringify(after) !== JSON.stringify(expected))
      throw new Error('Native lender role differs from the template');
    roles[role.key] = id;
  }
  const findChecker = (data) =>
    data.globalConfiguration.find((row) => row.name === 'maker-checker');
  const rule = findChecker(await read('configurations'));
  const required = [...lenderTemplate.nativeCheckedActions, ...extraActions];
  const policies = async () => await read('permissions?makerCheckerable=true');
  const before = rule?.enabled ? await policies() : [];
  if (
    !required.every((code) =>
      before.some((entry) => entry.code === code && entry.selected),
    )
  ) {
    await write('PUT', 'permissions', {
      permissions: Object.fromEntries(required.map((code) => [code, true])),
    });
  }
  if (enableApprovals && !rule?.enabled)
    await write('PUT', `configurations/${identity(rule?.id)}`, {
      enabled: true,
    });
  if (enableApprovals) {
    const after = await policies();
    if (
      !findChecker(await read('configurations'))?.enabled ||
      !required.every((code) =>
        after.some((entry) => entry.code === code && entry.selected),
      )
    )
      throw new Error('Native lender approvals were not enabled');
  }
  return { accounts, products, roles, makerCheckerId: identity(rule?.id) };
}

export async function installLenderAdapters(operator) {
  const request = operator.request.bind(operator);
  for (const install of [
    installKycTable,
    installLenderCollectionsReport,
    installCashReport,
    installCashCustodyReport,
    installCashierDayReport,
    installCashJournalReport,
    installCashPostingQueueReport,
    installCashCloseReport,
    installPendingApprovalReport,
  ]) {
    await install(request);
  }
}

export async function registerNativeInstitution(db, plan, secret, masterKey) {
  validateInstitution(plan);
  const { tenant, name, timezone } = plan;
  const identifier = '"' + tenant + '"';
  const marker = 'yapesa:' + secret.reservation;
  if (
    !/^[A-Za-z0-9_-]{40,90}$/.test(secret.password) ||
    !/^[a-f0-9]{32}$/.test(secret.reservation)
  )
    throw new Error('Invalid private tenant reservation');
  const alreadyRegistered = async () =>
    (
      await db.query(
        'select t.name,t.timezone_id,c.schema_name,c.schema_username,t.oltp_id,t.report_id from tenants t join tenant_server_connections c on c.id=t.oltp_id where t.identifier=$1',
        [tenant],
      )
    ).rows[0];
  const role = (
    await db.query(
      "select shobj_description(oid,'pg_authid') as marker, rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls from pg_roles where rolname=$1",
      [tenant],
    )
  ).rows[0];
  if (
    role &&
    (role.marker !== marker ||
      !role.rolcanlogin ||
      role.rolsuper ||
      role.rolcreatedb ||
      role.rolcreaterole ||
      role.rolreplication ||
      role.rolbypassrls)
  )
    throw new Error(
      'Tenant database role is already in use or exceeds its privileges',
    );
  const database = (
    await db.query(
      'select pg_get_userbyid(datdba) as owner from pg_database where datname=$1',
      [tenant],
    )
  ).rows[0];
  if (database && (!role || database.owner !== tenant))
    throw new Error('Tenant database is already in use');
  const registered = await alreadyRegistered();
  if (registered) {
    if (
      !database ||
      !role ||
      registered.name !== name ||
      registered.timezone_id !== timezone ||
      registered.schema_name !== tenant ||
      registered.schema_username !== tenant ||
      registered.oltp_id !== registered.report_id
    )
      throw new Error(
        'Native institution registration conflicts with the reservation',
      );
    return;
  }
  if (!role) {
    await db.query('begin');
    try {
      await db.query(
        `create role ${identifier} login nosuperuser nocreatedb nocreaterole noreplication nobypassrls password '${secret.password}'`,
      );
      await db.query(`comment on role ${identifier} is '${marker}'`);
      await db.query('commit');
    } catch (error) {
      await db.query('rollback');
      throw error;
    }
  }
  if (!database)
    await db.query(
      `create database ${identifier} owner ${identifier} template template0`,
    );
  await db.query(`revoke all on database ${identifier} from public`);
  const master = (
    await db.query(
      "select c.master_password_hash from tenants t join tenant_server_connections c on c.id=t.oltp_id where t.identifier='default'",
    )
  ).rows[0]?.master_password_hash;
  if (!/^\$2[aby]\$/.test(master ?? ''))
    throw new Error('Native bootstrap configuration unavailable');
  const encrypted = encryptTenantPassword(masterKey, secret.password);
  await db.query('begin');
  try {
    await db.query(
      "select pg_advisory_xact_lock(hashtextextended('yapesa-local-tenant-provision',0))",
    );
    const connection = (
      await db.query(
        'select (coalesce(max(id),0)+1)::text id from tenant_server_connections',
      )
    ).rows[0].id;
    const id = (
      await db.query('select (coalesce(max(id),0)+1)::text id from tenants')
    ).rows[0].id;
    await db.query(
      `insert into tenant_server_connections(id,schema_server,schema_name,schema_server_port,schema_username,schema_password,
         master_password_hash,pool_initial_size,pool_max_active,pool_min_idle,pool_max_idle,readonly_schema_server,
         readonly_schema_name,readonly_schema_server_port,readonly_schema_username,readonly_schema_password)
       values($1,'db',$2,'5432',$2,$3,$4,1,4,1,2,'db',$2,'5432',$2,$3)`,
      [connection, tenant, encrypted, master],
    );
    await db.query(
      'insert into tenants(id,identifier,name,timezone_id,oltp_id,report_id) values($1,$2,$3,$4,$5,$5)',
      [id, tenant, name, timezone, connection],
    );
    await db.query('commit');
  } catch (error) {
    await db.query('rollback');
    throw error;
  }
}
