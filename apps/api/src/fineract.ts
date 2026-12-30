import https from 'node:https';
import { Buffer } from 'node:buffer';
import { ApiError } from './backend.js';
export type FineractValue =
  null | boolean | string | FineractValue[] | { [key: string]: FineractValue };
/** Node 24 supplies the original numeric token to JSON.parse's reviver. */
export function fineractJson(raw: string): FineractValue {
  if (Buffer.byteLength(raw) > 4 * 1024 * 1024)
    throw new ApiError(502, 'FINERACT_RESPONSE_LIMIT');
  try {
    const parse = JSON.parse as (
      text: string,
      reviver: (
        key: string,
        value: unknown,
        context?: { source?: string },
      ) => unknown,
    ) => unknown;
    return parse(raw, (_key, value, context) => {
      if (typeof value !== 'number') return value;
      if (
        !context?.source ||
        !/^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(context.source)
      )
        throw new Error('Exact number source required');
      return context.source;
    }) as FineractValue;
  } catch {
    throw new ApiError(502, 'INVALID_FINERACT_RESPONSE');
  }
}
export function fineractMinor(decimal: string, digits: number): string {
  if (
    !Number.isInteger(digits) ||
    digits < 0 ||
    digits > 6 ||
    decimal.length > 100
  )
    throw new ApiError(502, 'INVALID_FINERACT_AMOUNT');
  const m = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?(?:[eE]([+-]?\d{1,2}))?$/.exec(
    decimal,
  );
  if (!m) throw new ApiError(502, 'INVALID_FINERACT_AMOUNT');
  const exponent =
    BigInt(m[4] ?? '0') + BigInt(digits) - BigInt((m[3] ?? '').length);
  if (exponent < -40n || exponent > 40n)
    throw new ApiError(502, 'INVALID_FINERACT_AMOUNT');
  const coefficient = BigInt(`${m[1]}${m[2]}${m[3] ?? ''}`);
  const divisor = 10n ** (exponent < 0n ? -exponent : 0n);
  if (coefficient % divisor !== 0n)
    throw new ApiError(502, 'FINERACT_FRACTIONAL_MINOR_UNIT');
  return (
    exponent >= 0n ? coefficient * 10n ** exponent : coefficient / divisor
  ).toString();
}
export interface FineractCredentials {
  username: string;
  password: string;
}
export interface FineractEndpoint {
  url: string;
  localTest?: boolean;
}
export class Fineract {
  private readonly base: URL;
  constructor(
    endpoint: FineractEndpoint,
    readonly tenant: string,
    private readonly actor: FineractCredentials,
  ) {
    this.base = new URL(endpoint.url);
    const local = ['127.0.0.1', 'localhost'].includes(this.base.hostname);
    if (
      this.base.protocol !== 'https:' ||
      this.base.username ||
      this.base.password ||
      this.base.search ||
      this.base.hash ||
      this.base.pathname !== '/fineract-provider/api/v1/' ||
      !/^[a-z][a-z0-9_-]{0,62}$/.test(tenant) ||
      !actor.username ||
      actor.username.includes(':') ||
      /[\r\n]/.test(actor.username) ||
      !actor.password ||
      (endpoint.localTest && (!local || this.base.port !== '8443')) ||
      (tenant === 'default' && !endpoint.localTest)
    )
      throw new ApiError(503, 'INVALID_FINERACT_CONFIGURATION');
    this.localTest = endpoint.localTest === true;
  }
  private readonly localTest: boolean;
  async request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    requestId?: string,
  ): Promise<FineractValue> {
    if (
      !/^[a-z][A-Za-z0-9/_?=&.%+-]*$/.test(path) ||
      path.includes('..') ||
      /%2f|%5c|%2e/i.test(path)
    )
      throw new ApiError(400, 'INVALID_FINERACT_OPERATION');
    const url = new URL(path, this.base);
    if (
      url.origin !== this.base.origin ||
      !url.pathname.startsWith(this.base.pathname)
    )
      throw new ApiError(400, 'INVALID_FINERACT_OPERATION');
    const mutating = method !== 'GET' && path !== 'authentication';
    const payload =
      body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    if (payload && payload.length > 64 * 1024)
      throw new ApiError(413, 'FINERACT_REQUEST_LIMIT');
    // No redirects, automatic retries, global TLS exceptions, or shared actor.
    return new Promise((resolve, reject) => {
      const req = https.request(
        url,
        {
          method,
          rejectUnauthorized: !this.localTest,
          timeout: 20000,
          headers: {
            Accept: 'application/json',
            'Fineract-Platform-TenantId': this.tenant,
            Authorization: `Basic ${Buffer.from(`${this.actor.username}:${this.actor.password}`).toString('base64')}`,
            ...(payload
              ? {
                  'Content-Type': 'application/json',
                  'Content-Length': String(payload.length),
                }
              : {}),
            ...(requestId ? { 'Idempotency-Key': requestId } : {}),
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let length = 0;
          res.on('data', (chunk: Buffer) => {
            length += chunk.length;
            if (length > 4 * 1024 * 1024)
              req.destroy(new Error('Response limit'));
            else chunks.push(chunk);
          });
          res.on('error', () =>
            reject(
              new ApiError(
                503,
                !mutating
                  ? 'FINERACT_UNAVAILABLE'
                  : 'FINERACT_OUTCOME_UNCERTAIN',
              ),
            ),
          );
          res.on('end', () => {
            if (
              !res.statusCode ||
              res.statusCode < 200 ||
              res.statusCode >= 300
            ) {
              const status = res.statusCode ?? 503;
              if (
                mutating &&
                ![400, 401, 403, 404, 405, 409, 422].includes(status)
              ) {
                reject(new ApiError(503, 'FINERACT_OUTCOME_UNCERTAIN'));
                return;
              }
              let fields: string[] = [];
              let diagnostic: string | undefined;
              try {
                const result = fineractJson(
                  Buffer.concat(chunks).toString('utf8'),
                );
                if (
                  this.localTest &&
                  result &&
                  typeof result === 'object' &&
                  !Array.isArray(result)
                ) {
                  const code = result['userMessageGlobalisationCode'];
                  if (
                    typeof code === 'string' &&
                    /^error\.msg\.[a-zA-Z0-9_.-]{1,120}$/.test(code)
                  )
                    diagnostic = code;
                  if (
                    code === 'error.msg.data.integrity.issue' &&
                    Array.isArray(result['errors'])
                  ) {
                    // Keep the actionable PostgreSQL identifier and discard raw
                    // messages, SQL, values and native error arguments.
                    for (const item of [result, ...result['errors']]) {
                      if (
                        !item ||
                        typeof item !== 'object' ||
                        Array.isArray(item)
                      )
                        continue;
                      const message =
                        item['defaultUserMessage'] ?? item['developerMessage'];
                      if (typeof message !== 'string') continue;
                      const constraint =
                        /violates (?:unique|foreign key|check|exclusion) constraint "([a-zA-Z_][a-zA-Z_0-9]{0,62})"/.exec(
                          message,
                        );
                      const column =
                        /null value in column "([a-zA-Z_][a-zA-Z_0-9]{0,62})"[^\n]{0,160}violates not-null constraint/.exec(
                          message,
                        );
                      const association =
                        /not-null property references a null or transient value\s*:\s*((?:org\.apache\.fineract\.)[a-zA-Z0-9_.$]{1,160})/.exec(
                          message,
                        );
                      const sqlState = /\bSQLState\s*:\s*([0-9A-Z]{5})\b/.exec(
                        message,
                      );
                      const knownFailure =
                        /\b(EclipseLink-[0-9]{1,6}|TransientPropertyValueException|ObjectOptimisticLockingFailureException|NullPointerException|duplicate key value|could not execute statement|could not commit|must be assigned|detached entity|unsaved transient instance|transient instance|No row with the given identifier|Row was updated or deleted by another transaction|identifier of an instance|Unexpected row count|could not initialize proxy|SQL grammar|Query did not return a unique result|No EntityManager with actual transaction|A new object was found through a relationship|The primary key read from the row|Missing descriptor|entity provided must be managed|is not a known Entity type|Parameter value.*did not match expected type)\b/i.exec(
                          message,
                        );
                      const detail = constraint
                        ? `constraint ${constraint[1]}`
                        : column
                          ? `required column ${column[1]}`
                          : association
                            ? `required association ${association[1]}`
                            : sqlState
                              ? `SQLSTATE ${sqlState[1]}`
                              : knownFailure?.[0].startsWith('Parameter value')
                                ? 'parameter type mismatch'
                                : knownFailure?.[0];
                      if (detail) {
                        diagnostic = `${code} (${detail})`;
                        break;
                      }
                    }
                  }
                }
                if (
                  result &&
                  typeof result === 'object' &&
                  !Array.isArray(result) &&
                  Array.isArray(result['errors'])
                )
                  fields = result['errors']
                    .flatMap((value) =>
                      value &&
                      typeof value === 'object' &&
                      !Array.isArray(value) &&
                      typeof value['parameterName'] === 'string' &&
                      /^[A-Za-z0-9_]{1,80}$/.test(value['parameterName'])
                        ? [value['parameterName']]
                        : [],
                    )
                    .slice(0, 20);
              } catch {
                /* Never expose raw upstream error bodies. */
              }

              const error = new ApiError(
                status === 401
                  ? 401
                  : status === 403
                    ? 403
                    : status >= 500
                      ? 503
                      : status === 409
                        ? 409
                        : 422,
                status === 401
                  ? 'FINERACT_CREDENTIALS_REJECTED'
                  : status === 403
                    ? 'FINERACT_PERMISSION_DENIED'
                    : status === 409
                      ? 'FINERACT_CONFLICT'
                      : status >= 500
                        ? 'FINERACT_UNAVAILABLE'
                        : 'FINERACT_REQUEST_REJECTED',
                fields,
              );
              if (diagnostic)
                Object.defineProperty(error, 'cause', {
                  value: new Error(diagnostic),
                });
              reject(error);
              return;
            }
            try {
              const raw = Buffer.concat(chunks).toString('utf8');
              resolve(raw ? fineractJson(raw) : null);
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.on('timeout', () => req.destroy(new Error('Timed out')));
      req.on('error', () =>
        reject(
          new ApiError(
            503,
            !mutating ? 'FINERACT_UNAVAILABLE' : 'FINERACT_OUTCOME_UNCERTAIN',
          ),
        ),
      );
      req.end(payload);
    });
  }
}
