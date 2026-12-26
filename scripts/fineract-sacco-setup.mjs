import { fineractMinor } from '../apps/api/src/fineract.ts';
import { accountingReportTemplates } from '../apps/api/src/sacco-report-templates.ts';
import { reportDefinition } from '../apps/api/src/sacco-reports.ts';
import {
  installLenderAdapters,
  installLenderTemplate,
  validateInstitution,
} from './fineract-provisioning.mjs';

const account = (key, code, name, type) => ({ key, code, name, type });
const accounts = [
  account('tellerCash', 'YP101', 'Cashier drawers', '1'),
  account('savingsSuspense', 'YP223', 'Savings transfers suspense', '2'),
  account('savings', 'YP220', 'Member savings', '2'),
  account('shareSuspense', 'YP221', 'Member shares pending allocation', '2'),
  account('dividendPayable', 'YP222', 'Dividends payable', '2'),
  account('shareEquity', 'YP310', 'Member share capital', '3'),
  account('savingsInterest', 'YP510', 'Interest on member savings', '5'),
];
const checkedActions = [
  'CREATE_SAVINGSACCOUNT',
  'APPROVE_SAVINGSACCOUNT',
  'ACTIVATE_SAVINGSACCOUNT',
  'DEPOSIT_SAVINGSACCOUNT',
  'WITHDRAWAL_SAVINGSACCOUNT',
  'WRITEOFF_LOAN',
];
const savingsFields = [
  'nominalAnnualInterestRate',
  'minRequiredOpeningBalance',
  'interestCompoundingPeriodType',
  'interestPostingPeriodType',
  'interestCalculationType',
  'interestCalculationDaysInYearType',
];
const shareFields = [
  'totalShares',
  'sharesIssued',
  'unitPrice',
  'minimumShares',
  'nominalShares',
  'maximumShares',
  'minimumActivePeriodForDividends',
  'minimumactiveperiodFrequencyType',
  'lockinPeriodFrequency',
  'lockinPeriodFrequencyType',
  'allowDividendCalculationForInactiveClients',
];
const integer = (value) =>
  typeof value === 'string' && /^(0|[1-9]\d{0,12})$/.test(value);
const amount = (value) =>
  typeof value === 'string' && /^(0|[1-9]\d{0,12})(\.\d{1,6})?$/.test(value);
const explicit = (terms, fields) =>
  terms &&
  typeof terms === 'object' &&
  Object.keys(terms).length === fields.length &&
  fields.every((field) => Object.hasOwn(terms, field));

export function validateSaccoInstitution(plan) {
  validateInstitution(plan);
  const { savings, shares, terms } = plan;
  const digits = Number(terms.digitsAfterDecimal);
  if (
    plan.kind !== 'sacco' ||
    !explicit(savings, savingsFields) ||
    !explicit(shares, shareFields) ||
    !amount(savings.nominalAnnualInterestRate) ||
    !amount(savings.minRequiredOpeningBalance) ||
    !savingsFields.slice(2).every((field) => integer(savings[field])) ||
    !amount(shares.unitPrice) ||
    !shareFields
      .filter(
        (field) =>
          field !== 'unitPrice' &&
          field !== 'allowDividendCalculationForInactiveClients',
      )
      .every((field) => integer(shares[field])) ||
    typeof shares.allowDividendCalculationForInactiveClients !== 'boolean' ||
    BigInt(fineractMinor(shares.unitPrice, digits)) <= 0n ||
    BigInt(fineractMinor(savings.minRequiredOpeningBalance, digits)) < 0n ||
    BigInt(shares.minimumShares) <= 0n ||
    BigInt(shares.minimumShares) > BigInt(shares.nominalShares) ||
    BigInt(shares.nominalShares) > BigInt(shares.maximumShares) ||
    BigInt(shares.maximumShares) > BigInt(shares.sharesIssued) ||
    BigInt(shares.sharesIssued) > BigInt(shares.totalShares)
  )
    throw new Error('Invalid or incomplete approved savings and share terms');
  return plan;
}

async function installAccountingReports(native) {
  const patterns = {
    officeId: /office/i,
    currencyCode: /currency/i,
    startDate: /start.*date|date.*start/i,
    endDate: /end.*date|date.*end/i,
    asOfDate: /as.?of.*date|end.*date|date.*end/i,
  };
  const { allowedParameters } = await native.request('GET', 'reports/template');
  const entries = await native.request('GET', 'reports?fields=id%2CreportName');
  if (!Array.isArray(entries) || !Array.isArray(allowedParameters))
    throw new Error('Native accounting report catalogue unavailable');
  for (const template of accountingReportTemplates) {
    const matches = entries.filter(
      (entry) => entry.reportName === template.name,
    );
    if (matches.length > 1)
      throw new Error('Duplicate native SACCO accounting report');
    const reportCategory = template.category ?? 'Accounting';
    const reportParameters = template.parameters.map((key) => {
      const parameterId = allowedParameters.find(({ parameterName }) =>
        patterns[key].test(parameterName),
      )?.id;
      if (
        typeof parameterId !== 'string' ||
        !/^[1-9]\d{0,18}$/.test(parameterId)
      )
        throw new Error('Required native accounting report parameter missing');
      return { parameterId, reportParameterName: key };
    });
    const id =
      matches[0]?.id ??
      (
        await native.request('POST', 'reports', {
          reportName: template.name,
          reportType: 'Table',
          reportCategory,
          reportSql: template.sql,
          useReport: true,
          reportParameters,
          description: 'Versioned Yapesa SACCO accounting report',
        })
      ).resourceId;
    if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id))
      throw new Error('Invalid native accounting report reference');
    const saved = await native.request('GET', `reports/${id}`);
    const definition = reportDefinition(saved, [`READ_${template.name}`]);
    if (
      saved.reportSql !== template.sql ||
      definition.category !== reportCategory ||
      [...definition.parameters.map(({ key }) => key)].sort().join(',') !==
        [...template.parameters].sort().join(',')
    )
      throw new Error(
        'Native accounting report differs from the versioned definition',
      );
  }
}

export async function installSaccoSetup(native, plan, step) {
  validateSaccoInstitution(plan);
  step('SACCO loan products and approval settings');
  const template = await installLenderTemplate(
    native,
    plan,
    true,
    accounts,
    checkedActions,
  );
  const gl = template.accounts;
  const read = (path) => native.request('GET', path);
  const ensure = async (path, matches, values, detail = true) => {
    const inventory = await read(path);
    const list = Array.isArray(inventory) ? inventory : inventory?.pageItems;
    if (
      !Array.isArray(list) ||
      (!Array.isArray(inventory) &&
        inventory.totalFilteredRecords !== String(list.length))
    )
      throw new Error(`Invalid native SACCO inventory at ${path}`);
    const existing = list.filter(matches);
    if (existing.length > 1)
      throw new Error(`Duplicate native SACCO configuration at ${path}`);
    const id =
      existing[0]?.id ??
      (await native.request('POST', path, values)).resourceId;
    if (typeof id !== 'string' || !/^[1-9]\d{0,18}$/.test(id))
      throw new Error(`Invalid native SACCO reference at ${path}`);
    return detail
      ? read(`${path}/${id}`)
      : (await read(path)).find((row) => row.id === id);
  };
  const currency = {
    currencyCode: plan.terms.currencyCode,
    digitsAfterDecimal: plan.terms.digitsAfterDecimal,
    inMultiplesOf: plan.terms.inMultiplesOf,
    accountingRule: '2',
    locale: 'en',
  };
  const digits = Number(currency.digitsAfterDecimal);
  const productMatches = (saved, body) =>
    saved.name === body.name &&
    saved.shortName === body.shortName &&
    saved.currency?.code === currency.currencyCode &&
    saved.currency?.decimalPlaces === currency.digitsAfterDecimal &&
    saved.accountingRule?.id === currency.accountingRule;
  const savingProduct = {
    ...currency,
    ...plan.savings,
    name: 'Member savings',
    shortName: 'YPSV',
    withdrawalFeeForTransfers: false,
    allowOverdraft: false,
    savingsReferenceAccountId: gl.cash,
    savingsControlAccountId: gl.savings,
    transfersInSuspenseAccountId: gl.savingsSuspense,
    interestOnSavingsAccountId: gl.savingsInterest,
    incomeFromFeeAccountId: gl.fees,
    incomeFromPenaltyAccountId: gl.penalties,
    overdraftPortfolioControlId: gl.portfolio,
    incomeFromInterestId: gl.interest,
    writeOffAccountId: gl.expense,
  };
  step('SACCO savings product');
  const savings = await ensure(
    'savingsproducts',
    (row) => row.shortName === savingProduct.shortName,
    savingProduct,
  );
  if (
    !productMatches(savings, savingProduct) ||
    fineractMinor(savings.nominalAnnualInterestRate, 6) !==
      fineractMinor(plan.savings.nominalAnnualInterestRate, 6) ||
    fineractMinor(savings.minRequiredOpeningBalance ?? '0', digits) !==
      fineractMinor(plan.savings.minRequiredOpeningBalance, digits) ||
    savingsFields
      .slice(2)
      .some((field) => savings[field]?.id !== plan.savings[field]) ||
    savings.allowOverdraft !== false ||
    savings.accountingMappings?.savingsReferenceAccount?.id !== gl.cash ||
    savings.accountingMappings?.savingsControlAccount?.id !== gl.savings ||
    savings.accountingMappings?.transfersInSuspenseAccount?.id !==
      gl.savingsSuspense
  )
    throw new Error('Native savings product differs from approved terms');

  const shareProduct = {
    ...currency,
    ...plan.shares,
    name: 'Member shares',
    shortName: 'YPSH',
    description: 'Fixed-price member share product',
    shareReferenceId: gl.cash,
    shareSuspenseId: gl.shareSuspense,
    shareEquityId: gl.shareEquity,
    incomeFromFeeAccountId: gl.fees,
  };
  step('SACCO share product');
  const shares = await ensure(
    'products/share',
    (row) => row.shortName === shareProduct.shortName,
    shareProduct,
  );
  if (
    !productMatches(shares, shareProduct) ||
    fineractMinor(shares.unitPrice, digits) !==
      fineractMinor(plan.shares.unitPrice, digits) ||
    shares.totalShares !== plan.shares.totalShares ||
    shares.totalSharesIssued !== plan.shares.sharesIssued ||
    shares.minimumShares !== plan.shares.minimumShares ||
    shares.nominalShares !== plan.shares.nominalShares ||
    shares.maximumShares !== plan.shares.maximumShares ||
    shares.allowDividendCalculationForInactiveClients !==
      plan.shares.allowDividendCalculationForInactiveClients ||
    shares.lockinPeriod !== plan.shares.lockinPeriodFrequency ||
    shares.lockPeriodTypeEnum?.id !== plan.shares.lockinPeriodFrequencyType ||
    shares.minimumActivePeriod !==
      plan.shares.minimumActivePeriodForDividends ||
    shares.minimumActivePeriodForDividendsTypeEnum?.id !==
      plan.shares.minimumactiveperiodFrequencyType ||
    shares.accountingMappings?.shareReferenceId?.id !== gl.cash ||
    shares.accountingMappings?.shareSuspenseId?.id !== gl.shareSuspense ||
    shares.accountingMappings?.shareEquityId?.id !== gl.shareEquity
  )
    throw new Error('Native member shares differ from approved terms');

  step('SACCO cash and dividend account mappings');
  for (const [financialActivityId, glAccountId] of [
    ['101', gl.cash],
    ['102', gl.tellerCash],
    ['201', gl.dividendPayable],
  ]) {
    const mapping = await ensure(
      'financialactivityaccounts',
      (row) => row.financialActivityData?.id === financialActivityId,
      { financialActivityId, glAccountId },
      false,
    );
    if (mapping?.glAccountData?.id !== glAccountId)
      throw new Error('Native SACCO cash or dividend account mapping differs');
  }
  step('SACCO cash payment type');
  const paymentType = {
    name: 'Yapesa SACCO cash',
    isCashPayment: true,
    position: '1',
  };
  const cash = await ensure(
    'paymenttypes',
    (row) => row.name === paymentType.name,
    paymentType,
    false,
  );
  if (cash?.isCashPayment !== true)
    throw new Error('Native SACCO cash payment type differs');
  const transferType = {
    name: 'Yapesa SACCO transfer',
    isCashPayment: false,
    position: '2',
  };
  const transfer = await ensure(
    'paymenttypes',
    (row) => row.name === transferType.name,
    transferType,
    false,
  );
  if (transfer?.isCashPayment !== false)
    throw new Error('Native SACCO transfer payment type differs');
  step('SACCO cash and KYC adapters');
  await installLenderAdapters(native);
  step('SACCO accounting and arrears reports');
  await installAccountingReports(native);
  return {
    ...template,
    products: { ...template.products, savings: savings.id, shares: shares.id },
    cashPaymentType: cash.id,
    transferPaymentType: transfer.id,
  };
}
