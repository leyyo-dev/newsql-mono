import { afterEach, describe, expect, it } from 'vitest';
import {
  SqlConstraintError,
  SqlDeadlockError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { PostgresDatabase } from '@leyyo/sql-postgres';
import { CockroachDatabase } from '@leyyo/newsql-cockroachdb';

// Runs against a real server when COCKROACH_URL is set
// (postgres://user:password@host:port/database); skipped otherwise.
const url = process.env['COCKROACH_URL'];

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

describe.skipIf(url === undefined)('[2] CockroachDB server', () => {
  sqlSuite(2, {
    attach: (name) =>
      CockroachDatabase.create(name)
        .sql(optionsOf(url ?? ''))
        .attach(),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INT8 PRIMARY KEY, name STRING NOT NULL UNIQUE)`,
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
    const db = CockroachDatabase.create('crdb').sql(SQL).attach();
    expect(db).toBeInstanceOf(CockroachDatabase);
    expect(db.tech).toBe('cockroachdb');
    expect(sqls.get(CockroachDatabase, 'crdb')).toBe(db);
    expect(sqls.get(PostgresDatabase, 'crdb')).toBe(db);
  });

  it('[3.1.2] connects to port 26257 when none is given', async () => {
    const db = CockroachDatabase.create()
      .sql({ ...SQL, host: '127.0.0.1', connectTimeoutMs: 1000 })
      .attach();
    const error = await db.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SqlUnavailableError);
    expect(((error as SqlUnavailableError).$causes[0] as { port?: number }).port).toBe(26257);
  });
});

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as pg gives it. */
  const pgError = (fields: Record<string, string>): Error =>
    Object.assign(new Error('pg failed'), fields);

  it('[3.2.1] maps the codes of CockroachDB and keeps those of PostgreSQL', () => {
    const db = CockroachDatabase.create().sql(SQL).attach();
    const cases: [string, unknown][] = [
      ['40001', SqlDeadlockError],
      ['40003', SqlUnavailableError],
      ['58C01', SqlUnavailableError],
      ['23505', SqlConstraintError],
      ['42P01', SqlQueryError],
    ];
    for (const [code, cls] of cases) {
      expect(db.mapError(pgError({ code })), code).toBeInstanceOf(cls);
    }
    expect(db.mapError(pgError({ code: 'ECONNREFUSED' }))).toBeInstanceOf(SqlUnavailableError);
  });
});
