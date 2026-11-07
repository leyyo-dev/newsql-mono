import { afterEach, describe, expect, it } from 'vitest';
import {
  SqlConstraintError,
  SqlDeadlockError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { MysqlDatabase } from '@leyyo/sql-mysql';
import { TidbDatabase } from '@leyyo/newsql-tidb';

// Runs against a real server when TIDB_URL is set (mysql://user:password@host:port/database);
// skipped otherwise.
const url = process.env['TIDB_URL'];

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

describe.skipIf(url === undefined)('[2] TiDB server', () => {
  sqlSuite(2, {
    attach: (name) =>
      TidbDatabase.create(name)
        .sql(optionsOf(url ?? ''))
        .attach(),
    dialect: {
      create: (t) =>
        `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL, UNIQUE KEY uq_name (name))`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (:id, :name)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = :name WHERE id = :id`,
      params: (id, name) => ({ id, name }),
    },
  });
});

describe('[3.1] setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.1.1] is a MySQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = TidbDatabase.create('ti').sql(SQL).attach();
    expect(db).toBeInstanceOf(TidbDatabase);
    expect(db.tech).toBe('tidb');
    expect(sqls.get(TidbDatabase, 'ti')).toBe(db);
    expect(sqls.get(MysqlDatabase, 'ti')).toBe(db);
  });

  it('[3.1.2] connects to port 4000 when none is given', async () => {
    const db = TidbDatabase.create()
      .sql({ ...SQL, host: '127.0.0.1', connectTimeoutMs: 1000 })
      .attach();
    const error = await db.connect().then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(SqlUnavailableError);
    expect(((error as SqlUnavailableError).$causes[0] as { port?: number }).port).toBe(4000);
  });
});

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as mysql2 gives it. */
  const mysqlError = (errno: number): Error =>
    Object.assign(new Error('tidb failed'), { errno, code: 'ER_UNKNOWN' });

  it('[3.2.1] maps the error numbers of TiDB and keeps those of MySQL', () => {
    const db = TidbDatabase.create().sql(SQL).attach();
    const cases: [number, unknown][] = [
      [9007, SqlDeadlockError],
      [8022, SqlDeadlockError],
      [8028, SqlDeadlockError],
      [9001, SqlUnavailableError],
      [9005, SqlUnavailableError],
      [1213, SqlDeadlockError],
      [1062, SqlConstraintError],
    ];
    for (const [errno, cls] of cases) {
      expect(db.mapError(mysqlError(errno)), String(errno)).toBeInstanceOf(cls);
    }
  });
});
