import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  config,
  ConfigLoadError,
  envSource,
  packageGuard,
  registry,
  Sealed,
  ServiceUnavailableError,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SqlDuplicateError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlQuotaError,
  SqlTimeoutError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql-testing';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { NewsqlYugabytedb, NewsqlYugabytedbConfig } from '@leyyo/newsql-yugabytedb';
import '@leyyo/newsql-yugabytedb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { vitestKit } from '@leyyo/test/vitest';
import { attachHere, createHere } from './fixtures/attacher.ts';
import { migrateCheck } from '../../base/test/migrate-check.ts';

// Runs against a real server when NEWSQL_YUGABYTEDB_HOST is set, with the other NEWSQL_YUGABYTEDB_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_YUGABYTEDB')['host'] !== undefined;

/** What the suite needs of the library's client: its `query`. */
interface Querier {
  query(sql: string, params: readonly unknown[]): Promise<unknown>;
}

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('YugabyteDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-yugabytedb',
    target: 'YugabyteDB (yugabytedb/yugabyte:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name, uniques) =>
      NewsqlYugabytedb.create(name)
        .configure(config.get(NewsqlYugabytedbConfig))
        .uniques(uniques ?? {})
        .attach(),
    insertNative: (native, t, id, name) =>
      (native as Querier).query(`INSERT INTO ${t} (id, name) VALUES ($1, $2)`, [id, name]),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = $2 WHERE id = $1`,
      params: (id, name) => [id, name],
      readOnly: 'refuses-writes',
      // YugabyteDB names only the constraint of a taken value, in its message: no table, no
      // columns (no detail), so they are declared with .uniques(...).
      fields: 'declared',
      namesTable: false,
    },
  });
});

describe('setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t88] is a PostgreSQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlYugabytedb.create('yb').configure(SQL).attach();
    assert.ok(db instanceof NewsqlYugabytedb);
    assert.equal(db.tech, 'yugabytedb');
    assert.equal(sqls.get(NewsqlYugabytedb, 'yb'), db);
    assert.equal(sqls.get(SqlPostgres, 'yb'), db);
  });

  test('[newsql-t89] connects to port 5433 when none is given', async () => {
    const open = vi
      .spyOn(SqlPostgres.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlYugabytedb.create().configure(SQL).attach();
      await db.connect().catch(() => undefined);
      assert.equal(open.mock.calls[0]?.[0].port, 5433);
    } finally {
      open.mockRestore();
    }
  });

  test('[newsql-t90] a port of .native(...) is kept', async () => {
    const open = vi
      .spyOn(SqlPostgres.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlYugabytedb.create().configure(SQL).native({ port: 1 }).attach();
      await db.connect().catch(() => undefined);
      assert.equal(open.mock.calls[0]?.[0].port, undefined);
    } finally {
      open.mockRestore();
    }
  });
});

describe('error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as pg gives it. */
  const pgError = (message: string, code: string): Error =>
    Object.assign(new Error(message), { code });

  test('[newsql-t91] internal errors of DocDB to retry are SqlDeadlockError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Restart read required at: { read: ... }',
      'Operation failed. Try again',
      'Transaction 1234 conflicts with higher priority transaction: 5678',
      'Transaction aborted: kAborted',
    ]) {
      assert.ok(db.mapError(pgError(message, 'XX000')) instanceof SqlDeadlockError, message);
    }
  });

  test('[newsql-t92] internal errors of an unreachable tablet are SqlUnavailableError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    assert.ok(
      db.mapError(pgError('Leader not ready to serve requests', 'XX000')) instanceof
        SqlUnavailableError,
    );
    assert.ok(db.mapError(pgError('something else', 'XX000')) instanceof SqlDatabaseError);
  });

  test('[newsql-t93] keeps the codes of PostgreSQL', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    assert.ok(db.mapError(pgError('serialize', '40001')) instanceof SqlDeadlockError);
    assert.ok(db.mapError(pgError('duplicate', '23505')) instanceof SqlDuplicateError);
  });
  test('[newsql-t94] an outcome that is not known (expired, ambiguous) is never SqlDeadlockError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Transaction 1234 expired or aborted by a conflict',
      'Transaction expired: 1234',
      'Operation expired: Try again',
      'Commit outcome is ambiguous',
    ]) {
      assert.ok(!(db.mapError(pgError(message, 'XX000')) instanceof SqlDeadlockError), message);
    }
  });

  test('[newsql-t126] an outcome that is not known is marked ambiguous; a plain retry is not', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of ['Commit outcome is ambiguous', 'Transaction expired: 1234']) {
      assert.equal(db.mapError(pgError(message, 'XX000')).params['isAmbiguous'], true, message);
    }
    assert.equal(
      'isAmbiguous' in db.mapError(pgError('Leader not ready to serve requests', 'XX000')).params,
      false,
    );
  });

  test('[newsql-t95] a DocDB call that timed out is SqlTimeoutError, which leaves the connection up', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Timed out: Read RPC timed out after 60.000s',
      'Perform RPC timed out',
    ]) {
      const error = db.mapError(pgError(message, 'XX000'));
      assert.ok(error instanceof SqlTimeoutError, message);
      assert.ok(!(error instanceof ServiceUnavailableError), message);
    }
    // A network error of a tablet server stays unavailable.
    assert.ok(
      db.mapError(pgError('Network error: connection refused', 'XX000')) instanceof
        SqlUnavailableError,
    );
  });

  test('[newsql-t96] a limit of the server (SQLSTATE class 53) is SqlQuotaError (429), which leaves the connection up', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    // too_many_connections (ysql_max_connections), out_of_memory, disk_full
    for (const code of ['53300', '53200', '53100']) {
      const error = db.mapError(pgError('limit', code));
      assert.ok(error instanceof SqlQuotaError, code);
      assert.ok(!(error instanceof ServiceUnavailableError), code);
    }
  });
});

describe('constraints', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t142] a taken value names its constraint from the message, as YugabyteDB sends no constraint, table or detail; a field wins', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    const taken = Object.assign(
      new Error('duplicate key value violates unique constraint "users_email_key"'),
      { code: '23505' },
    );
    const error = db.mapError(taken);
    assert.ok(error instanceof SqlDuplicateError);
    testMatch.like(error.params, { constraint: 'users_email_key' });
    assert.equal(error.table, undefined);
    const foreign = db.mapError(
      Object.assign(
        new Error('insert or update on table "o" violates foreign key constraint "o_user_fkey"'),
        { code: '23503' },
      ),
    );
    testMatch.like(foreign.params, { constraint: 'o_user_fkey' });
    const given = db.mapError(
      Object.assign(new Error('violates unique constraint "a"'), {
        code: '23505',
        constraint: 'b',
      }),
    );
    testMatch.like(given.params, { constraint: 'b' });
    const other = db.mapError(
      Object.assign(new Error('violates unique constraint "a"'), { code: '42601' }),
    );
    assert.equal(other.params['constraint'], undefined);
  });
});

describe('knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  test('[newsql-t97] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('yugabytedb');
    assert.equal(entry?.packageName, '@leyyo/newsql-yugabytedb');
    assert.equal(await entry.load(), NewsqlYugabytedb);
    const kx = SqlKnex.create('yugabytedb').configure('yugabytedb', SQL).attach();
    assert.equal(kx.type, 'yugabytedb');
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-yugabytedb',
      target: 'YugabyteDB (yugabytedb/yugabyte:latest)',
      kind: 'container',
    });
    test('[newsql-t98] runs on a connection of its own, read from the config', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('yugabytedb').attach();
      await new SqlKnexHost().resolve();
      assert.equal(kx.isOwned, true);
      const rows: unknown = await kx.native.raw('SELECT 1 AS one');
      assert.notEqual(rows, undefined);
    });

    test('[newsql-t146] a transaction of the connection covers the statements of the knex, and a knex transaction inside it is a savepoint', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('yugabytedb').attach();
      await new SqlKnexHost().resolve();
      const database = kx.database;
      await database.execute('CREATE TABLE IF NOT EXISTS newsql_knex_tx_note (id INT PRIMARY KEY)');
      await database.execute('DELETE FROM newsql_knex_tx_note');
      const idsOf = async (): Promise<number[]> =>
        (
          await database.execute<{ id: number }>('SELECT id FROM newsql_knex_tx_note ORDER BY id')
        ).rows.map((r) => r.id);
      await assert.rejects(
        database.transaction(async () => {
          await kx.native('newsql_knex_tx_note').insert({ id: 1 });
          throw new Error('roll back');
        }),
        { message: /roll back/ },
      );
      testMatch.same(await idsOf(), []);
      await database.transaction(async () => {
        await kx.native('newsql_knex_tx_note').insert({ id: 1 });
        await assert.rejects(
          kx.native.transaction(async (trx) => {
            await trx('newsql_knex_tx_note').insert({ id: 2 });
            throw new Error('inner');
          }),
          { message: /inner/ },
        );
      });
      testMatch.same(await idsOf(), [1]);
      await database.execute('DROP TABLE newsql_knex_tx_note');
    });
  });
});

/**
 * A connection that runs transactions without a server: its native client and begin are stubs.
 */
const offline = <T extends object>(db: T): T =>
  Object.assign(db, {
    _native: {},
    begin: () =>
      Promise.resolve({
        run: () => Promise.resolve({ rows: [], affected: 0 }),
        commit: () => Promise.resolve(),
        rollback: () => Promise.resolve(),
      }),
  });

describe('transaction retries', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t99] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlYugabytedb.create().configure(SQL).attach());
    let runs = 0;
    const work = (): Promise<never> => {
      runs++;
      return Promise.reject(new SqlDeadlockError({ connection: db.name, op: 'test' }));
    };
    await assert.rejects(db.transaction(work), SqlDeadlockError);
    assert.equal(runs, 1);
    runs = 0;
    await assert.rejects(db.transaction(work, { retries: 1 }), SqlDeadlockError);
    assert.equal(runs, 2);
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
  });

  test('[newsql-t123] the config has no aliases and never falls back to SQL_POSTGRES_*, which name another server', () => {
    // A run against a real server loaded its keys before; only the given source counts here.
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          SQL_POSTGRES_HOST: 'other.local',
          SQL_POSTGRES_DATABASE: 'x',
          SQL_POSTGRES_USER: 'x',
          PGHOST: 'other.local',
          PGDATABASE: 'x',
          PGUSER: 'x',
        }),
      ],
    });
    assert.throws(() => config.get(NewsqlYugabytedbConfig), ConfigLoadError);
  });
});

describe('sealed fields', () => {
  test('[newsql-t100] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlYugabytedbConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, ['database', 'host', 'insecure', 'password', 'port', 'ssl', 'user']);
  });
});

describe('only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t101] a connection created or attached by the code of another package is refused; the application may', () => {
    packageGuard.register(
      '@test/newsql-attacher',
      new URL('./fixtures/attacher.ts', import.meta.url).href,
    );
    try {
      assert.throws(
        () => createHere('from-lib'),
        testMatch.error({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      assert.throws(
        () =>
          attachHere(
            NewsqlYugabytedb.create('lent').configure({ host: 'db', database: 'd', user: 'u' }),
          ),
        testMatch.error({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      assert.equal(
        NewsqlYugabytedb.create('own').configure({ host: 'db', database: 'd', user: 'u' }).attach()
          .name,
        'own',
      );
    } finally {
      packageGuard.$testReset('@test/newsql-attacher');
    }
  });
});

/** The pool config of `@leyyo/sql-postgres`, which the statement timeout tests read. */
interface PoolConfigOf {
  _configOf(options: SqlServerOptions): { readonly statement_timeout?: number };
}

describe('a timed-out statement is stopped on the server', () => {
  afterEach(() => {
    config.$testReset();
    sqls.$testReset();
  });

  test('[newsql-t102] the statement timeout goes to the server as statement_timeout, which cancels the statement itself', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach() as unknown as PoolConfigOf;
    assert.equal(db._configOf(SQL).statement_timeout, 300_000);
    assert.equal(db._configOf({ ...SQL, statementTimeoutMs: 1_234 }).statement_timeout, 1_234);
    assert.equal(db._configOf({ ...SQL, statementTimeoutMs: 0 }).statement_timeout, 0);
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-yugabytedb',
      target: 'YugabyteDB (yugabytedb/yugabyte:latest)',
      kind: 'container',
    });
    test('[newsql-t103] a statement past statementTimeoutMs is cancelled by YugabyteDB itself', async () => {
      config.load({ sources: [envSource()] });
      const { host, port, database, user, password } = config.get(NewsqlYugabytedbConfig);
      const db = NewsqlYugabytedb.create('timeout')
        .configure({ host, port, database, user, password, statementTimeoutMs: 500 })
        .attach();
      await db.connect();
      try {
        const { rows } = await db.execute<{ statement_timeout: string }>('SHOW statement_timeout');
        assert.equal(rows[0]?.statement_timeout, '500ms');
        const started = Date.now();
        await assert.rejects(db.execute('SELECT pg_sleep(5)'), SqlTimeoutError);
        // The server answered with its own cancel (57014), long before the sleep would end.
        assert.ok(Date.now() - started < 3_000);
      } finally {
        await db.close();
      }
    });
  });
});

describe('settings out of range', () => {
  afterEach(() => {
    sqls.$testReset();
    config.$testReset();
  });

  test('[newsql-t104] a time outside 0..2147483647 ms, a fraction or a negative count is refused in the options and at the config load', () => {
    for (const options of [
      { statementTimeoutMs: -1 },
      { statementTimeoutMs: 2_147_483_648 },
      { connectTimeoutMs: 1.5 },
      { pool: { acquireTimeoutMs: Number.NaN } },
      { pool: { min: 5, max: 2 } },
    ]) {
      assert.throws(
        () =>
          NewsqlYugabytedb.create('bad')
            .configure({ ...SQL, ...options })
            .attach(),
        testMatch.error({ code: 'leyyo.sql.invalid-options' }),
        JSON.stringify(options),
      );
      sqls.$testReset();
    }
    assert.ok(
      NewsqlYugabytedb.create('edge')
        .configure({ ...SQL, ...{ statementTimeoutMs: 0, connectTimeoutMs: 2_147_483_647 } })
        .attach(),
    );
    config.load({
      sources: [
        testTool.source(
          {
            ...{
              NEWSQL_YUGABYTEDB_HOST: 'db',
              NEWSQL_YUGABYTEDB_DATABASE: 'x',
              NEWSQL_YUGABYTEDB_USER: 'x',
            },
            NEWSQL_YUGABYTEDB_STATEMENT_TIMEOUT_MS: '2147483648',
          },
          'env',
        ),
      ],
    });
    assert.throws(() => config.get(NewsqlYugabytedbConfig));
  });
});

describe.skipIf(!isSet)('migrations', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-yugabytedb',
    target: 'YugabyteDB (yugabytedb/yugabyte:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t105] YugabyteDB: an advisory lock, the steps beside it: files and steps in code run once, though two runs start at once', async () => {
    const db = NewsqlYugabytedb.create(`migrate-${String(Date.now())}`)
      .configure(config.get(NewsqlYugabytedbConfig))
      .attach();
    await db.connect();
    try {
      await migrateCheck(db, {
        create: (t) => `CREATE TABLE ${t} (id bigint PRIMARY KEY, name text NOT NULL)`,
        insert: (t, id, name) => `INSERT INTO ${t} (id, name) VALUES (${String(id)}, '${name}')`,
        drop: (t) => `DROP TABLE IF EXISTS ${t}`,
        dropHistory: ['DROP TABLE IF EXISTS leyyo_migrations'],
      });
    } finally {
      await db.close();
    }
  }, 120_000);
});
