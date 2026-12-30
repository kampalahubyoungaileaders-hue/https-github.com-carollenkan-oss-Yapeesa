import { createHash, randomBytes } from 'node:crypto';
import { execFile as exec } from 'node:child_process';
import { constants } from 'node:fs';
import { link, mkdtemp, open, readFile, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import pg from 'pg';
import { v7 } from 'uuid';
import { canonical } from '../apps/api/src/sacco-admission.ts';
import { Fineract } from '../apps/api/src/fineract.ts';
import { generatedNativePassword } from '../apps/api/src/sacco-staff-job.ts';
import { root } from './command.mjs';
import { compose } from './infra.mjs';
import {
  installLenderAdapters,
  installLenderTemplate,
  registerNativeInstitution,
  validateInstitution,
} from './fineract-provisioning.mjs';

import {
  installSaccoSetup,
  validateSaccoInstitution,
} from './fineract-sacco-setup.mjs';

const run = promisify(exec);
const endpoint = {
  url: 'https://127.0.0.1:8443/fineract-provider/api/v1/',
  localTest: true,
};
const docker = (...args) =>
  run('docker', args, { cwd: root, timeout: 90000 }).then((r) =>
    r.stdout.trim(),
  );
const composeRun = (...args) => docker(...compose, ...args);
const bootstrap = {
  username: process.env.FINERACT_LOCAL_ADMIN_USER ?? 'mifos',
  password: process.env.FINERACT_LOCAL_ADMIN_PASSWORD ?? 'password',
};

async function openReservation(file, plan) {
  const directory = await stat(dirname(file));
  if (
    !directory.isDirectory() ||
    directory.uid !== process.getuid() ||
    directory.mode & 0o077
  )
    throw new Error('Use an owner-only directory for tenant reservations');
  const hash = createHash('sha256').update(canonical(plan)).digest('hex');
  const load = async () => {
    const existing = await open(
      file,
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      const metadata = await existing.stat();
      if (
        !metadata.isFile() ||
        metadata.uid !== process.getuid() ||
        metadata.mode & 0o077
      )
        throw new Error('Invalid secret reservation file');
      const saved = JSON.parse(await existing.readFile('utf8'));
      if (saved.hash !== hash)
        throw new Error('Reviewed plan changed after reservation');
      return saved;
    } finally {
      await existing.close();
    }
  };
  try {
    return await load();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const saved = {
    hash,
    requestId: v7(),
    deviceId: v7(),
    reservation: randomBytes(16).toString('hex'),
    password: randomBytes(40).toString('base64url'),
    operatorPassword: generatedNativePassword(),
  };
  const staging = await mkdtemp(join(dirname(file), '.yapesa-reservation-'));
  try {
    const temporary = join(staging, 'reservation.json');
    const handle = await open(temporary, 'wx', 0o600);
    try {
      await handle.writeFile(JSON.stringify(saved) + '\n');
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link(temporary, file);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      return await load();
    }
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  const parent = await open(dirname(file), 'r');
  try {
    await parent.sync();
  } finally {
    await parent.close();
  }
  return saved;
}

async function inspect(service) {
  const id = await composeRun('ps', '-a', '-q', service);
  if (!/^[0-9a-f]{12,64}$/.test(id))
    throw new Error('Local pilot stack service unavailable');
  const [info] = JSON.parse(await docker('inspect', id));
  if (
    info.Config.Labels['com.docker.compose.project'] !== 'yapesa-fineract' ||
    info.Config.Labels['com.docker.compose.service'] !== service
  )
    throw new Error('Unexpected Compose service');
  return info;
}

async function waitForTenant(client) {
  const until = Date.now() + 180000;
  while (Date.now() < until) {
    try {
      return await client.request('GET', 'offices');
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 2500));
    }
  }
  throw new Error('Native tenant did not finish its migrations');
}

function bindingSettings(plan) {
  const value = process.env.PILOT_YAPESA_ORIGIN;
  const cookie = process.env.PILOT_YAPESA_SESSION;
  if (!value || !cookie || !/^[a-z][a-z0-9_-]{0,62}$/.test(plan.instance ?? ''))
    throw new Error(
      'A verified Yapesa administrator session and configured engine instance are required',
    );
  const origin = new URL(value);
  if (
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    !['http:', 'https:'].includes(origin.protocol) ||
    !['localhost', '127.0.0.1'].includes(origin.hostname) ||
    origin.pathname !== '/'
  )
    throw new Error('Invalid Yapesa pilot gateway URL');
  return { origin: origin.origin, cookie };
}

async function bindToYapesa(plan, reservation, binding) {
  const response = await fetch(new URL('/api/admin/saccos', binding.origin), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(25000),
    headers: {
      origin: binding.origin,
      cookie: `yapesa_session=${binding.cookie}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      action: plan.kind === 'sacco' ? 'create' : 'create_lender',
      request_id: reservation.requestId,
      device_id: reservation.deviceId,
      reason: 'Verified named institution setup',
      name: plan.name,
      country: plan.country,
      currency: plan.terms.currencyCode,
      zone: plan.timezone,
      instance: plan.instance,
      tenant: plan.tenant,
    }),
  });
  if (!response.ok)
    throw new Error(
      `Yapesa institution registration rejected (${response.status})`,
    );
  const { id } = await response.json();
  if (typeof id !== 'string' || !/^[a-f\d-]{36}$/i.test(id))
    throw new Error('Yapesa registration receipt missing');
  return id;
}

async function verifyGatewaySession(binding) {
  const response = await fetch(new URL('/api/session', binding.origin), {
    headers: { cookie: `yapesa_session=${binding.cookie}` },
    signal: AbortSignal.timeout(25000),
    redirect: 'error',
  });
  if (!response.ok)
    throw new Error('Verified Yapesa administrator session required');
  const { user } = await response.json();
  if (!user?.mfa_verified || !user.can_administer)
    throw new Error('Verified Yapesa administrator session required');
}

let stage = 'reviewed setup plan';
let db;
let paused = false;
try {
  const input = process.argv[2];
  const reservationPath = process.argv[3];
  if (!input || !reservationPath || !process.env.FINERACT_DB_PASSWORD)
    throw new Error(
      'Provide a reviewed plan and private reservation destination',
    );
  const reviewed = JSON.parse(await readFile(input, 'utf8'));
  if (
    reviewed?.kind !== undefined &&
    !['sacco', 'lender'].includes(reviewed.kind)
  )
    throw new Error('Unknown institution kind');
  const sacco = reviewed?.kind === 'sacco';
  const plan = (sacco ? validateSaccoInstitution : validateInstitution)(
    reviewed,
  );
  const binding = bindingSettings(plan);
  await verifyGatewaySession(binding);
  const reservation = await openReservation(reservationPath, plan);
  stage = 'local Compose scope';
  const [server, database] = await Promise.all([
    inspect('fineract'),
    inspect('db'),
  ]);
  const setting = 'FINERACT_DEFAULT_TENANTDB_MASTER_PASSWORD=';
  const master = process.env.FINERACT_TENANT_MASTER_PASSWORD || 'fineract';
  if (
    (server.Config.Env.find((x) => x.startsWith(setting))?.slice(
      setting.length,
    ) ?? 'fineract') !== master
  )
    throw new Error('Tenant master setting differs from the running engine');
  const networks = Object.values(database.NetworkSettings.Networks);
  if (
    networks.length !== 1 ||
    !/^\d+\.\d+\.\d+\.\d+$/.test(networks[0].IPAddress)
  )
    throw new Error('Unexpected local database network');
  stage = 'native tenant registry';
  db = new pg.Client({
    host: networks[0].IPAddress,
    port: 5432,
    user: 'fineract',
    password: process.env.FINERACT_DB_PASSWORD,
    database: 'fineract_tenants',
    connectionTimeoutMillis: 5000,
  });
  await db.connect();
  await db.query(
    "set log_statement='none'; set log_min_error_statement='panic'; set log_parameter_max_length_on_error=0",
  );
  if (
    !(
      await db.query(
        "select pg_try_advisory_lock(hashtextextended('yapesa-institution-setup',0)) as locked",
      )
    ).rows[0].locked
  )
    throw new Error('Another institution setup is in progress');
  const registered =
    (await db.query('select 1 from tenants where identifier=$1', [plan.tenant]))
      .rowCount === 1;
  if (!registered) {
    paused = true;
    await composeRun('stop', 'fineract');
  }
  await registerNativeInstitution(db, plan, reservation, master);
  if (paused || !server.State.Running) {
    await composeRun('start', 'fineract');
    paused = false;
  }
  stage = 'individual tenant operator';
  const credentials = {
    username: bootstrap.username,
    password: reservation.operatorPassword,
  };
  const operator = new Fineract(endpoint, plan.tenant, credentials);
  const fresh = new Fineract(endpoint, plan.tenant, bootstrap);
  // Restarts can land on either side of the operator password rotation.
  try {
    await operator.request('GET', 'offices');
  } catch {
    await waitForTenant(new Fineract(endpoint, 'default', bootstrap));
    try {
      await operator.request('GET', 'offices');
    } catch {
      await waitForTenant(fresh);
      const account = await fresh.request('POST', 'authentication', bootstrap);
      if (
        account.authenticated !== true ||
        !/^[1-9]\d*$/.test(account.userId ?? '')
      )
        throw new Error('Native operator identity unavailable');
      await fresh.request('PUT', `users/${account.userId}`, {
        password: credentials.password,
        repeatPassword: credentials.password,
      });
      await operator.request('GET', 'offices');
    }
  }
  stage = sacco
    ? 'SACCO products and cash reports'
    : 'lender products and cash reports';
  const template = sacco
    ? await installSaccoSetup(operator, plan, (current) => {
        stage = current;
      })
    : await installLenderTemplate(operator, plan);
  if (!sacco) await installLenderAdapters(operator);
  stage = 'Yapesa institution binding';
  const organisation = await bindToYapesa(plan, reservation, binding);
  console.log(
    JSON.stringify({
      tenant: plan.tenant,
      organisation,
      products: template.products,
      accounts: template.accounts,
      roles: template.roles,
      ...(sacco
        ? {
            cashPaymentType: template.cashPaymentType,
            transferPaymentType: template.transferPaymentType,
          }
        : {}),
    }),
  );
} catch (error) {
  const hint =
    typeof error?.code === 'string' && /^[A-Z0-9_]{1,70}$/.test(error.code)
      ? ` (${error.code})`
      : '';
  console.error(
    `Institution setup stopped at ${stage}${hint}. Preserve the private reservation for retry.`,
  );
  process.exitCode = 1;
} finally {
  if (paused)
    await composeRun('start', 'fineract').catch(() => {
      process.exitCode = 1;
    });
  if (db) await db.end();
}
