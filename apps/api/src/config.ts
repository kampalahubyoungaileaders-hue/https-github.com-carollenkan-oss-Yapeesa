export type FineractInstance = {
  url: string;
  localTest?: boolean;
  cashDisbursement?: boolean;
  cashDayCloseTenants?: string[];
};

export interface ApiConfig {
  supabaseUrl: string;
  publishableKey: string;
  pinPepper: string;
  gatewayKey: string;
  cookieKey: Buffer;
  kycKey?: Buffer;
  webOrigin: string;
  secureCookies: boolean;
  trustedProxyHops?: number;
  authAdminKey?: string;
  fineractGatewayOnly?: boolean;
  fineractProvisioners?: Record<
    string,
    Record<string, { username: string; password: string }>
  >;
  fineractInstances?: Record<string, FineractInstance>;
}
export function readConfig(): ApiConfig | undefined {
  const env = process.env;
  const values = [
    'SUPABASE_URL',
    'SUPABASE_PUBLISHABLE_KEY',
    'PIN_PEPPER',
    'AUTH_GATEWAY_KEY',
    'SESSION_COOKIE_KEY',
  ] as const;
  if (values.every((name) => !env[name])) return undefined;
  if (values.some((name) => !env[name]))
    throw new Error('Complete the server authentication configuration');
  const url = new URL(env['SUPABASE_URL']!);
  if (
    url.protocol !== 'https:' &&
    !(
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1'].includes(url.hostname)
    )
  )
    throw new Error('Supabase requires HTTPS');
  if (!/^[a-f0-9]{64}$/i.test(env['SESSION_COOKIE_KEY']!))
    throw new Error('SESSION_COOKIE_KEY must be 32 random bytes in hex');
  if (env['PIN_PEPPER']!.length < 32 || env['AUTH_GATEWAY_KEY']!.length < 32)
    throw new Error(
      'Authentication secrets must contain at least 32 characters',
    );
  const origin = new URL(
    env['WEB_ORIGIN'] ?? env['RENDER_EXTERNAL_URL'] ?? 'http://127.0.0.1:5173',
  ).origin;
  const trustedProxyHops = Number(env['TRUSTED_PROXY_HOPS'] ?? '0');
  if (
    !Number.isInteger(trustedProxyHops) ||
    trustedProxyHops < 0 ||
    trustedProxyHops > 3
  )
    throw new Error('Invalid TRUSTED_PROXY_HOPS');
  if (env['NODE_ENV'] === 'production' && !origin.startsWith('https://'))
    throw new Error('Production WEB_ORIGIN requires HTTPS');
  if (env['KYC_STORAGE_KEY'] && !/^[a-f0-9]{64}$/i.test(env['KYC_STORAGE_KEY']))
    throw new Error('KYC_STORAGE_KEY must be 32 random bytes in hex');
  let fineractInstances: ApiConfig['fineractInstances'];
  if (env['FINERACT_INSTANCES']) {
    const raw: unknown = JSON.parse(env['FINERACT_INSTANCES']);
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('Invalid FINERACT_INSTANCES');
    fineractInstances = {};
    for (const [id, item] of Object.entries(raw)) {
      if (
        !/^[a-z][a-z0-9_-]{0,62}$/.test(id) ||
        !item ||
        typeof item !== 'object' ||
        !('url' in item) ||
        typeof item.url !== 'string'
      )
        throw new Error('Invalid Fineract instance');
      const endpoint = item as FineractInstance;
      if (endpoint.localTest && env['NODE_ENV'] === 'production')
        throw new Error(
          'Local Fineract test bypass is forbidden in production',
        );
      const base = new URL(endpoint.url);
      if (
        base.protocol !== 'https:' ||
        base.username ||
        base.password ||
        base.search ||
        base.hash ||
        base.pathname !== '/fineract-provider/api/v1/'
      )
        throw new Error('Invalid Fineract URL');
      const allowedTenants: unknown = endpoint.cashDayCloseTenants;
      if (
        allowedTenants !== undefined &&
        (!Array.isArray(allowedTenants) ||
          allowedTenants.some(
            (tenant) =>
              typeof tenant !== 'string' ||
              tenant === 'default' ||
              !/^[a-z][a-z0-9_-]{0,62}$/.test(tenant),
          ))
      )
        throw new Error('Invalid Fineract cash close tenants');
      fineractInstances[id] = {
        url: base.href,
        ...(allowedTenants
          ? { cashDayCloseTenants: allowedTenants as string[] }
          : {}),
        ...(endpoint.localTest === true ? { localTest: true } : {}),
        ...(endpoint.cashDisbursement === true
          ? { cashDisbursement: true }
          : {}),
      };
    }
  }
  let fineractProvisioners: ApiConfig['fineractProvisioners'];
  if (env['FINERACT_PROVISIONERS']) {
    const value: unknown = JSON.parse(env['FINERACT_PROVISIONERS']);
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Invalid Fineract provisioners');
    fineractProvisioners = {};
    for (const [instance, tenants] of Object.entries(value)) {
      if (
        !fineractInstances?.[instance] ||
        !tenants ||
        typeof tenants !== 'object' ||
        Array.isArray(tenants)
      )
        throw new Error('Invalid Fineract provisioners');
      fineractProvisioners[instance] = {};
      for (const [tenant, raw] of Object.entries(tenants)) {
        if (
          !/^[a-z][a-z0-9_-]{0,62}$/.test(tenant) ||
          !raw ||
          typeof raw !== 'object' ||
          Array.isArray(raw) ||
          !('username' in raw) ||
          !('password' in raw) ||
          typeof raw.username !== 'string' ||
          typeof raw.password !== 'string' ||
          !raw.username ||
          !raw.password
        )
          throw new Error('Invalid Fineract provisioners');
        fineractProvisioners[instance][tenant] = {
          username: raw.username,
          password: raw.password,
        };
      }
    }
  }
  return {
    ...(fineractProvisioners ? { fineractProvisioners } : {}),
    fineractGatewayOnly: env['FINERACT_GATEWAY_ONLY'] === 'true',
    ...(fineractInstances ? { fineractInstances } : {}),
    supabaseUrl: url.origin,
    publishableKey: env['SUPABASE_PUBLISHABLE_KEY']!,
    pinPepper: env['PIN_PEPPER']!,
    gatewayKey: env['AUTH_GATEWAY_KEY']!,
    cookieKey: Buffer.from(env['SESSION_COOKIE_KEY']!, 'hex'),
    ...(env['KYC_STORAGE_KEY']
      ? { kycKey: Buffer.from(env['KYC_STORAGE_KEY'], 'hex') }
      : {}),
    webOrigin: origin,
    secureCookies: env['NODE_ENV'] === 'production',
    trustedProxyHops,
    ...(env['SUPABASE_AUTH_ADMIN_KEY']
      ? { authAdminKey: env['SUPABASE_AUTH_ADMIN_KEY'] }
      : {}),
  };
}
