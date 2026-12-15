import { createHash } from 'node:crypto';
import { constants, closeSync, fstatSync, lstatSync, openSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { canonical } from './sacco-admission.js';

type Ack = { commandId: string; resourceId?: string; subResourceId?: string };
type Batch = {
  tenant: string;
  fingerprint: string;
  rows: { externalId: string }[];
};
type Step = {
  fingerprint: string;
  key: string;
  externalId: string;
  action: string;
  path: string;
  body: unknown;
};

const checkId = /^[1-9]\d{0,18}$/;

function acknowledge(value: unknown): Ack {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Native loan acknowledgement is missing');
  const { commandId, resourceId, subResourceId } = value as Record<
    string,
    unknown
  >;
  if (
    typeof commandId !== 'string' ||
    !checkId.test(commandId) ||
    (resourceId != null &&
      (typeof resourceId !== 'string' || !checkId.test(resourceId))) ||
    (subResourceId != null &&
      (typeof subResourceId !== 'string' || !checkId.test(subResourceId)))
  )
    throw new Error('Native loan acknowledgement is incomplete');
  return {
    commandId,
    ...(typeof resourceId === 'string' ? { resourceId } : {}),
    ...(typeof subResourceId === 'string' ? { subResourceId } : {}),
  };
}

export class LoanMigrationUncertain extends Error {
  readonly code = 'LOAN_MIGRATION_RECONCILIATION_REQUIRED';
  constructor(
    readonly requestKey: string,
    readonly action: string,
    cause?: unknown,
  ) {
    super('Loan migration write requires independent reconciliation', {
      cause,
    });
  }
}

/** Private worker storage. A reservation survives process failure and is never sent twice. */
export class LoanMigrationJournal {
  private readonly db: DatabaseSync;
  readonly tenant: string;

  constructor(
    path: string,
    scope: { instance: string; tenant: string; maker: string; checker: string },
  ) {
    const identity = /^[a-z][a-z0-9_-]{0,62}$/;
    if (
      !isAbsolute(path) ||
      !identity.test(scope.instance) ||
      !identity.test(scope.tenant) ||
      !checkId.test(scope.maker) ||
      !checkId.test(scope.checker) ||
      scope.maker === scope.checker
    )
      throw new Error('Invalid loan migration journal scope');
    const directory = lstatSync(dirname(path));
    const owner = process.getuid?.();
    if (
      !directory.isDirectory() ||
      directory.mode & 0o077 ||
      directory.uid !== owner
    )
      throw new Error(
        'Loan migration journal requires an owner-only directory',
      );
    const fd = openSync(
      path,
      constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW,
      0o600,
    );
    try {
      const file = fstatSync(fd);
      if (
        !file.isFile() ||
        file.uid !== owner ||
        file.mode & 0o077 ||
        file.nlink !== 1
      )
        throw new Error('Loan migration journal requires an owner-only file');
    } finally {
      closeSync(fd);
    }
    this.tenant = scope.tenant;
    this.db = new DatabaseSync(path);
    try {
      this.db.exec(`
        pragma busy_timeout=5000;
        pragma synchronous=extra;
        pragma foreign_keys=on;
        create table if not exists migration_scope (
          id integer primary key check (id=1), binding text not null
        ) strict;
        create table if not exists loan_source (
          external_id text primary key, fingerprint text not null,
          unique(external_id,fingerprint)
        ) strict;
        create table if not exists native_write (
          request_key text primary key,
          external_id text not null,
          fingerprint text not null,
          action text not null,
          request_hash text not null,
          acknowledgement text,
          foreign key (external_id,fingerprint) references loan_source(external_id,fingerprint)
        ) strict;
      `);
      const binding = canonical(scope);
      this.db
        .prepare(
          'insert into migration_scope values(1,?) on conflict do nothing',
        )
        .run(binding);
      if (
        this.db.prepare('select binding from migration_scope where id=1').get()
          ?.binding !== binding
      )
        throw new Error(
          'Loan migration journal belongs to different native actors or institution',
        );
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  pending() {
    return this.db
      .prepare(
        `
      select request_key as requestKey, action from native_write
      where acknowledgement is null order by rowid
    `,
      )
      .all();
  }

  close() {
    this.db.close();
  }

  bind(batch: Batch) {
    if (batch.tenant !== this.tenant)
      throw new Error(
        'Loan migration journal belongs to a different institution',
      );
    this.db.exec('begin immediate');
    try {
      const claim = this.db.prepare(
        'insert into loan_source values(?,?) on conflict do nothing',
      );
      const read = this.db.prepare(
        'select fingerprint from loan_source where external_id=?',
      );
      for (const { externalId } of batch.rows) {
        claim.run(externalId, batch.fingerprint);
        if (read.get(externalId)?.fingerprint !== batch.fingerprint)
          throw new Error(
            'Loan source reference belongs to a different migration batch',
          );
      }
      this.db.exec('commit');
    } catch (error) {
      this.db.exec('rollback');
      throw error;
    }
  }

  get(step: Step): Ack | undefined {
    const stored = this.db
      .prepare('select * from native_write where request_key=?')
      .get(step.key);
    if (!stored) return undefined;
    if (stored.request_hash !== this.hash(step))
      throw new Error(
        'Loan migration checkpoint request differs from the reviewed batch',
      );
    if (typeof stored.acknowledgement !== 'string')
      throw new LoanMigrationUncertain(step.key, step.action);
    return acknowledge(JSON.parse(stored.acknowledgement));
  }

  private hash(step: Step) {
    return createHash('sha256').update(canonical(step)).digest('hex');
  }

  async dispatch(step: Step, send: () => Promise<unknown>): Promise<Ack> {
    const previous = this.get(step);
    if (previous) return previous;
    const claimed = this.db
      .prepare(
        `
      insert into native_write (request_key, external_id, fingerprint, action, request_hash)
      values (?,?,?,?,?) on conflict do nothing
    `,
      )
      .run(
        step.key,
        step.externalId,
        step.fingerprint,
        step.action,
        this.hash(step),
      );
    if (!claimed.changes) {
      const concurrent = this.get(step);
      if (concurrent) return concurrent;
      throw new LoanMigrationUncertain(step.key, step.action);
    }
    try {
      const ack = acknowledge(await send());
      const saved = this.db
        .prepare(
          `
        update native_write set acknowledgement=? where request_key=? and acknowledgement is null
      `,
        )
        .run(JSON.stringify(ack), step.key);
      if (saved.changes !== 1)
        throw new Error('Loan migration checkpoint could not be saved');
      return ack;
    } catch (error) {
      throw new LoanMigrationUncertain(step.key, step.action, error);
    }
  }
}
