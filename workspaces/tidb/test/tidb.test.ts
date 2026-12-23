import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, ConfigLoadError, envSource, packageGuard, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { ServiceUnavailableError } from '@leyyo/core';
import { NewsqlQuotaError } from '@leyyo/newsql';
import {
  SqlDuplicateError,
  SqlDeadlockError,
  SqlTimeoutError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql-testing';
import { SqlMysql } from '@leyyo/sql-mysql';
import { NewsqlTidb, NewsqlTidbConfig } from '@leyyo/newsql-tidb';
import '@leyyo/newsql-tidb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { vitestKit } from '@leyyo/test/vitest';
import { attachHere, createHere } from './fixtures/attacher.ts';
import { migrateCheck } from '../../base/test/migrate-check.ts';

// Runs against a real server when NEWSQL_TIDB_HOST is set, with the other NEWSQL_TIDB_* keys of its
// config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_TIDB')['host'] !== undefined;

/** What the suite needs of the library's client: its `query`. */
interface Querier {
  query(sql: string, params: readonly unknown[]): Promise<unknown>;
}

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('TiDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-tidb',
    target: 'TiDB (pingcap/tidb:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name, uniques) =>
      NewsqlTidb.create(name)
        .configure(config.get(NewsqlTidbConfig))
        .uniques(uniques ?? {})
        .attach(),
    insertNative: (native, t, id, name) =>
      (native as Querier).query(`INSERT INTO ${t} (id, name) VALUES (?, ?)`, [id, name]),
    dialect: {
      create: (t) =>
        `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL, UNIQUE KEY uq_name (name))`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (:id, :name)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = :name WHERE id = :id`,
      params: (id, name) => ({ id, name }),
      readOnly: 'refuses-writes',
      fields: 'declared',
    },
  });
});

describe('setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t75] is a MySQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlTidb.create('ti').configure(SQL).attach();
    assert.ok(db instanceof NewsqlTidb);
    assert.equal(db.tech, 'tidb');
    assert.equal(sqls.get(NewsqlTidb, 'ti'), db);
    assert.equal(sqls.get(SqlMysql, 'ti'), db);
  });

  test('[newsql-t76] connects to port 4000 when none is given', async () => {
    const open = vi
      .spyOn(SqlMysql.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlTidb.create().configure(SQL).attach();
      await db.connect().catch(() => undefined);
      assert.equal(open.mock.calls[0]?.[0].port, 4000);
    } finally {
      open.mockRestore();
    }
  });
});

describe('error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as mysql2 gives it. */
  const mysqlError = (errno: number): Error =>
    Object.assign(new Error('tidb failed'), { errno, code: 'ER_UNKNOWN' });

  test('[newsql-t77] maps the error numbers of TiDB and keeps those of MySQL', () => {
    const db = NewsqlTidb.create().configure(SQL).attach();
    const cases: [number, abstract new (...args: never[]) => object][] = [
      [9007, SqlDeadlockError],
      [8022, SqlDeadlockError],
      [8028, SqlDeadlockError],
      [9001, SqlUnavailableError],
      [9005, SqlUnavailableError],
      [1213, SqlDeadlockError],
      [1062, SqlDuplicateError],
    ];
    for (const [errno, cls] of cases) {
      assert.ok(db.mapError(mysqlError(errno)) instanceof cls, String(errno));
    }
  });

  test('[newsql-t78] a busy or slow TiKV is a quota or a timeout and leaves the connection up', () => {
    const db = NewsqlTidb.create().configure(SQL).attach();
    const cases: [number, abstract new (...args: never[]) => object][] = [
      [9002, SqlTimeoutError],
      [9003, NewsqlQuotaError],
      [9004, SqlTimeoutError],
    ];
    for (const [errno, cls] of cases) {
      const mapped = db.mapError(mysqlError(errno));
      assert.ok(mapped instanceof cls, String(errno));
      assert.ok(!(mapped instanceof ServiceUnavailableError), String(errno));
    }
  });
});

describe('knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  test('[newsql-t79] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('tidb');
    assert.equal(entry?.packageName, '@leyyo/newsql-tidb');
    assert.equal(await entry.load(), NewsqlTidb);
    const kx = SqlKnex.create('tidb').configure('tidb', SQL).attach();
    assert.equal(kx.type, 'tidb');
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-tidb',
      target: 'TiDB (pingcap/tidb:latest)',
      kind: 'container',
    });
    test('[newsql-t80] runs on a connection of its own, read from the config', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('tidb').attach();
      await new SqlKnexHost().resolve();
      assert.equal(kx.isOwned, true);
      const rows: unknown = await kx.native.raw('SELECT 1 AS one');
      assert.notEqual(rows, undefined);
    });

    test('[newsql-t147] a transaction of the connection covers the statements of the knex, and a knex transaction inside it is a savepoint', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('tidb').attach();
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

describe.skipIf(!isSet)('transactions', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-tidb',
    target: 'TiDB (pingcap/tidb:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t81] serializable is refused; a conflict runs the work once by default, retries again', async () => {
    const db = NewsqlTidb.create('tx-check').configure(config.get(NewsqlTidbConfig)).attach();
    await db.connect();
    try {
      assert.equal(
        await testTool.rejectionCodeOf(
          db.transaction(() => Promise.resolve(), { isolation: 'serializable' }),
        ),
        'leyyo.sql.unsupported-transaction',
      );
      let runs = 0;
      const work = (): Promise<never> => {
        runs++;
        return Promise.reject(new SqlDeadlockError({ connection: db.name, op: 'test' }));
      };
      const failed = await testTool.rejectionOf(db.transaction(work));
      assert.ok(failed instanceof SqlDeadlockError);
      assert.equal(runs, 1);
      runs = 0;
      await testTool.rejectionOf(db.transaction(work, { retries: 3 }));
      assert.equal(runs, 4);
    } finally {
      await db.close();
    }
  });
});

describe('config', () => {
  afterEach(() => {
    config.$testReset();
  });

  test('[newsql-t124] the config has no aliases and never falls back to SQL_MYSQL_*, which name another server', () => {
    // A run against a real server loaded NEWSQL_TIDB_* before; only the given source counts here.
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          SQL_MYSQL_HOST: 'other.local',
          SQL_MYSQL_DATABASE: 'x',
          SQL_MYSQL_USER: 'x',
        }),
      ],
    });
    assert.throws(() => config.get(NewsqlTidbConfig), ConfigLoadError);
  });
});

describe('sealed fields', () => {
  test('[newsql-t82] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlTidbConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, ['database', 'host', 'insecure', 'password', 'port', 'ssl', 'user']);
  });
});

describe('only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t83] a connection created or attached by the code of another package is refused; the application may', () => {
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
          attachHere(NewsqlTidb.create('lent').configure({ host: 'db', database: 'd', user: 'u' })),
        testMatch.error({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      assert.equal(
        NewsqlTidb.create('own').configure({ host: 'db', database: 'd', user: 'u' }).attach().name,
        'own',
      );
    } finally {
      packageGuard.$testReset('@test/newsql-attacher');
    }
  });
});

describe('a timed-out statement is stopped on the server', () => {
  afterEach(() => {
    config.$testReset();
    sqls.$testReset();
  });

  test('[newsql-t84] the config reads the kill timeout; a missing one stays to the default of @leyyo/sql-mysql', () => {
    const keys = { NEWSQL_TIDB_HOST: 'db', NEWSQL_TIDB_DATABASE: 'd', NEWSQL_TIDB_USER: 'u' };
    config.load({ sources: [testTool.source({ ...keys, NEWSQL_TIDB_KILL_TIMEOUT_MS: '0' })] });
    assert.equal(config.get(NewsqlTidbConfig).killTimeoutMs, 0);
    config.$testReset();
    config.load({ sources: [testTool.source(keys)] });
    assert.equal(config.get(NewsqlTidbConfig).killTimeoutMs, undefined);
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-tidb',
      target: 'TiDB (pingcap/tidb:latest)',
      kind: 'container',
    });
    // TiDB answers KILL QUERY on any of its servers (global kill, on by default since 6.1); the kill
    // is `killQuery` of @leyyo/sql-mysql.
    test('[newsql-t85] a statement past statementTimeoutMs no longer runs on TiDB', async () => {
      config.load({ sources: [envSource()] });
      const { host, port, database, user, password } = config.get(NewsqlTidbConfig);
      const db = NewsqlTidb.create('kill')
        .configure({ host, port, database, user, password, statementTimeoutMs: 300 })
        .attach();
      await db.connect();
      const marker = `leyyo_kill_${String(process.pid)}`;
      try {
        await assert.rejects(db.execute(`SELECT SLEEP(10) AS ${marker}`), SqlTimeoutError);
        let running = 1;
        for (let attempt = 0; attempt < 30 && running > 0; attempt++) {
          await testTool.settle(100);
          const { rows } = await db.execute<{ Info: string | null }>('SHOW PROCESSLIST');
          running = rows.filter((r) => r.Info?.includes(marker) === true).length;
        }
        assert.equal(running, 0);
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

  test('[newsql-t86] a time outside 0..2147483647 ms, a fraction or a negative count is refused in the options and at the config load', () => {
    for (const options of [
      { statementTimeoutMs: -1 },
      { statementTimeoutMs: 2_147_483_648 },
      { connectTimeoutMs: 1.5 },
      { pool: { acquireTimeoutMs: Number.NaN } },
      { pool: { min: 5, max: 2 } },
    ]) {
      assert.throws(
        () =>
          NewsqlTidb.create('bad')
            .configure({ ...SQL, ...options })
            .attach(),
        testMatch.error({ code: 'leyyo.sql.invalid-options' }),
        JSON.stringify(options),
      );
      sqls.$testReset();
    }
    assert.ok(
      NewsqlTidb.create('edge')
        .configure({ ...SQL, ...{ statementTimeoutMs: 0, connectTimeoutMs: 2_147_483_647 } })
        .attach(),
    );
    config.load({
      sources: [
        testTool.source(
          {
            ...{ NEWSQL_TIDB_HOST: 'db', NEWSQL_TIDB_DATABASE: 'x', NEWSQL_TIDB_USER: 'x' },
            NEWSQL_TIDB_STATEMENT_TIMEOUT_MS: '2147483648',
          },
          'env',
        ),
      ],
    });
    assert.throws(() => config.get(NewsqlTidbConfig));
  });
});

describe.skipIf(!isSet)('migrations', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-tidb',
    target: 'TiDB (pingcap/tidb:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t87] TiDB: GET_LOCK, the steps beside it: files and steps in code run once, though two runs start at once', async () => {
    const db = NewsqlTidb.create(`migrate-${String(Date.now())}`)
      .configure(config.get(NewsqlTidbConfig))
      .attach();
    await db.connect();
    try {
      await migrateCheck(db, {
        create: (t) => `CREATE TABLE ${t} (id bigint PRIMARY KEY, name varchar(100) NOT NULL)`,
        insert: (t, id, name) => `INSERT INTO ${t} (id, name) VALUES (${String(id)}, '${name}')`,
        drop: (t) => `DROP TABLE IF EXISTS ${t}`,
        dropHistory: ['DROP TABLE IF EXISTS leyyo_migrations'],
      });
    } finally {
      await db.close();
    }
  }, 120_000);
});
