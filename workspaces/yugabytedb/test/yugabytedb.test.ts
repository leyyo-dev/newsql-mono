import { afterEach, describe, expect, it } from 'vitest';
import {
  SqlConstraintError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { PostgresDatabase } from '@leyyo/sql-postgres';
import { YugabyteDatabase } from '@leyyo/newsql-yugabytedb';

// Runs against a real server when YUGABYTE_URL is set
// (postgres://user:password@host:port/database); skipped otherwise.
const url = process.env['YUGABYTE_URL'];

/** The options of `.sql(...)` from a connection URL. */
function optionsOf(value: string): SqlServerOptions {
  const parsed = new URL(value);
  return {
    host: parsed.hostname,
    ...(parsed.port === '' ? {} : { port: Number(parsed.port) }),
    database: parsed.pathname.slice(1),
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
  };
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(url === undefined)('[2] YugabyteDB server', () => {
  sqlSuite(2, {
    attach: (name) =>
      YugabyteDatabase.create(name)
        .sql(optionsOf(url ?? ''))
        .attach(),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = $2 WHERE id = $1`,
      params: (id, name) => [id, name],
    },
  });
});

describe('[3.1] setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.1.1] is a PostgreSQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = YugabyteDatabase.create('yb').sql(SQL).attach();
    expect(db).toBeInstanceOf(YugabyteDatabase);
    expect(db.tech).toBe('yugabytedb');
    expect(sqls.get(YugabyteDatabase, 'yb')).toBe(db);
    expect(sqls.get(PostgresDatabase, 'yb')).toBe(db);
  });

  it('[3.1.2] connects to port 5433 when none is given', async () => {
    const db = YugabyteDatabase.create()
      .sql({ ...SQL, host: '127.0.0.1', connectTimeoutMs: 1000 })
      .attach();
    const error = await db.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SqlUnavailableError);
    expect(((error as SqlUnavailableError).$causes[0] as { port?: number }).port).toBe(5433);
  });

  it('[3.1.3] a port of .pg(...) is kept', async () => {
    const db = YugabyteDatabase.create()
      .sql({ ...SQL, host: '127.0.0.1', connectTimeoutMs: 1000 })
      .pg({ port: 1 })
      .attach();
    const error = await db.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(((error as SqlUnavailableError).$causes[0] as { port?: number }).port).toBe(1);
  });
});

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as pg gives it. */
  const pgError = (message: string, code: string): Error =>
    Object.assign(new Error(message), { code });

  it('[3.2.1] internal errors of DocDB to retry are SqlDeadlockError', () => {
    const db = YugabyteDatabase.create().sql(SQL).attach();
    for (const message of [
      'Restart read required at: { read: ... }',
      'Operation failed. Try again',
      'Transaction 1234 conflicts with higher priority transaction: 5678',
      'Transaction aborted: kAborted',
    ]) {
      expect(db.mapError(pgError(message, 'XX000')), message).toBeInstanceOf(SqlDeadlockError);
    }
  });

  it('[3.2.2] internal errors of an unreachable tablet are SqlUnavailableError', () => {
    const db = YugabyteDatabase.create().sql(SQL).attach();
    expect(db.mapError(pgError('Leader not ready to serve requests', 'XX000'))).toBeInstanceOf(
      SqlUnavailableError,
    );
    expect(db.mapError(pgError('something else', 'XX000'))).toBeInstanceOf(SqlDatabaseError);
  });

  it('[3.2.3] keeps the codes of PostgreSQL', () => {
    const db = YugabyteDatabase.create().sql(SQL).attach();
    expect(db.mapError(pgError('serialize', '40001'))).toBeInstanceOf(SqlDeadlockError);
    expect(db.mapError(pgError('duplicate', '23505'))).toBeInstanceOf(SqlConstraintError);
  });
});
