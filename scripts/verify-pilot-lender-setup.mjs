import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { buildApp } from '../apps/api/src/app.ts';
import { readConfig } from '../apps/api/src/config.ts';
import { Fineract } from '../apps/api/src/fineract.ts';
import { totp } from './totp.ts';

assert.equal(process.env.FINERACT_LOCAL_LENDER_PROOF, '1');
const config = readConfig();
assert(config);
assert(
  ['127.0.0.1', 'localhost'].includes(new URL(config.supabaseUrl).hostname),
);
const origin = new URL(config.webOrigin);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert(origin.port, 'Disposable gateway requires an explicit local port');
const endpoint = {
  url: 'https://127.0.0.1:8443/fineract-provider/api/v1/',
  localTest: true,
};
config.fineractInstances = {
  local_lender: { ...endpoint, cashDisbursement: true },
};
const app = buildApp(config);
const prefix = `yp_sc_${randomBytes(5).toString('hex')}`;
let cookie;
async function authenticate(path, payload) {
  const response = await app.inject({
    method: 'POST',
    url: path,
    headers: {
      origin: config.webOrigin,
      ...(cookie ? { cookie: `yapesa_session=${cookie}` } : {}),
    },
    payload,
  });
  assert.equal(
    response.statusCode,
    200,
    `Disposable administrator request failed at ${path}`,
  );
  cookie = response.cookies.find(
    ({ name }) => name === 'yapesa_session',
  )?.value;
  assert(cookie, 'Disposable administrator session missing');
}
async function verifyPilotSetup() {
  await app.listen({ host: origin.hostname, port: Number(origin.port) });
  const directory = await mkdtemp(join(tmpdir(), 'yapesa-lender-setup-'));
  const setupFile = join(directory, 'reviewed.json');
  const reservationFile = join(directory, 'reservation.json');
  const plan = {
    tenant: `${prefix}_pilot`,
    name: 'Disposable automatic lender',
    country: 'UG',
    timezone: 'Africa/Kampala',
    instance: 'local_lender',
    terms: {
      currencyCode: 'UGX',
      digitsAfterDecimal: '0',
      inMultiplesOf: '0',
      principal: '100000',
      numberOfRepayments: '1',
      repaymentEvery: '1',
      repaymentFrequencyType: '2',
      interestRatePerPeriod: '1',
      interestRateFrequencyType: '2',
      amortizationType: '1',
      interestCalculationPeriodType: '1',
      transactionProcessingStrategyCode: 'mifos-standard-strategy',
      daysInMonthType: '1',
      daysInYearType: '1',
      accountingRule: '2',
      isInterestRecalculationEnabled: false,
      charges: [],
    },
  };
  try {
    await writeFile(setupFile, JSON.stringify(plan), {
      mode: 0o600,
      flag: 'wx',
    });
    const execute = promisify(execFile);
    const environment = {
      ...process.env,
      PILOT_YAPESA_ORIGIN: origin.origin,
      PILOT_YAPESA_SESSION: cookie,
    };
    const run = async () => {
      try {
        const { stdout } = await execute(
          process.execPath,
          [
            '--import',
            'tsx',
            'scripts/provision-lender.mjs',
            setupFile,
            reservationFile,
          ],
          { env: environment, timeout: 300000 },
        );
        return JSON.parse(stdout);
      } catch (error) {
        const diagnostic = error.stderr
          ?.split('\n')
          .find((line) => line.startsWith('Institution setup stopped at '));
        throw new Error(diagnostic ?? 'Automatic lender setup command failed', {
          cause: error,
        });
      }
    };
    const first = await run();
    assert.equal(first.tenant, plan.tenant);
    assert.match(first.organisation, /^[0-9a-f-]{36}$/);
    assert.deepEqual(await run(), first);
    const reservation = JSON.parse(await readFile(reservationFile, 'utf8'));
    const pilotOperator = new Fineract(endpoint, plan.tenant, {
      username: process.env.FINERACT_LOCAL_ADMIN_USER ?? 'mifos',
      password: reservation.operatorPassword,
    });
    assert.equal(
      (await pilotOperator.request('GET', 'loanproducts')).length,
      2,
    );
    assert.equal(
      (await pilotOperator.request('GET', 'journalentries?limit=1&offset=0'))
        .totalFilteredRecords,
      '0',
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

try {
  await authenticate('/api/auth/login', {
    phone: process.env.TEST_MEETING_ADMIN_PHONE,
    pin: process.env.TEST_PIN,
  });
  await authenticate('/api/auth/mfa/verify', {
    factor_id: process.env.TEST_MEETING_ADMIN_FACTOR,
    code: totp(process.env.TEST_MEETING_ADMIN_TOTP),
  });
  await verifyPilotSetup();
  console.log(
    JSON.stringify({
      proof: 'automatic-lender-setup',
      automaticLenderSetupAndBindingReplayVerified: true,
      twoProductsAndEmptyLedgerVerified: true,
    }),
  );
} finally {
  await app.close();
}
