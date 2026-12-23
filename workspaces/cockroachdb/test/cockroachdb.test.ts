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
  SqlDeadlockError,
  SqlQueryError,
  SqlQuotaError,
  SqlTimeoutError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql-testing';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { NewsqlCockroachdb, NewsqlCockroachdbConfig } from '@leyyo/newsql-cockroachdb';
import '@leyyo/newsql-cockroachdb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { vitestKit } from '@leyyo/test/vitest';
import { attachHere, createHere } from './fixtures/attacher.ts';
import { migrateCheck } from '../../base/test/migrate-check.ts';

// Runs against a real server when NEWSQL_COCKROACHDB_HOST is set, with the other NEWSQL_COCKROACHDB_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_COCKROACHDB')['host'] !== undefined;

/** What the suite needs of the library's client: its `query`. */
interface Querier {
  query(sql: string, params: readonly unknown[]): Promise<unknown>;
}

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('CockroachDB server', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-cockroachdb',
    target: 'CockroachDB (cockroachdb/cockroach:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name, uniques) =>
      NewsqlCockroachdb.create(name)
        .configure(config.get(NewsqlCockroachdbConfig))
        .uniques(uniques ?? {})
        .attach(),
    insertNative: (native, t, id, name) =>
      (native as Querier).query(`INSERT INTO ${t} (id, name) VALUES ($1, $2)`, [id, name]),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INT8 PRIMARY KEY, name STRING NOT NULL UNIQUE)`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = $2 WHERE id = $1`,
      params: (id, name) => [id, name],
      readOnly: 'refuses-writes',
      fields: 'reported',
      // CockroachDB names only the constraint of a taken value, never its table.
      namesTable: false,
    },
  });

  test('[newsql-t149] INT is 64-bit on CockroachDB, so it comes as a string, as pg gives an INT8; INT4 and INT2 come as numbers', async () => {
    const db = NewsqlCockroachdb.create('integers')
      .configure(config.get(NewsqlCockroachdbConfig))
      .attach();
    await db.connect();
    try {
      await db.execute('DROP TABLE IF EXISTS newsql_integers');
      await db.execute(
        'CREATE TABLE newsql_integers (id INT PRIMARY KEY, wide INT8, narrow INT4, small INT2)',
      );
      const { rows: columns } = await db.execute<{ column_name: string; data_type: string }>(
        "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'newsql_integers' ORDER BY ordinal_position",
      );
      testMatch.same(
        columns.map((c) => [c.column_name, c.data_type]),
        [
          ['id', 'bigint'],
          ['wide', 'bigint'],
          ['narrow', 'integer'],
          ['small', 'smallint'],
        ],
      );
      await db.execute('INSERT INTO newsql_integers VALUES ($1, $2, $3, $4)', [
        1,
        '9007199254740993',
        3,
        4,
      ]);
      const { rows } = await db.execute('SELECT id, wide, narrow, small FROM newsql_integers');
      // No digit is lost: 9007199254740993 is beyond what a number holds exactly.
      testMatch.same(rows, [{ id: '1', wide: '9007199254740993', narrow: 3, small: 4 }]);
    } finally {
      await db.execute('DROP TABLE IF EXISTS newsql_integers');
      await db.close();
      sqls.$testReset();
    }
  });
});

describe('setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t25] is a PostgreSQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlCockroachdb.create('crdb').configure(SQL).attach();
    assert.ok(db instanceof NewsqlCockroachdb);
    assert.equal(db.tech, 'cockroachdb');
    assert.equal(sqls.get(NewsqlCockroachdb, 'crdb'), db);
    assert.equal(sqls.get(SqlPostgres, 'crdb'), db);
  });

  test('[newsql-t26] connects to port 26257 when none is given', async () => {
    const open = vi
      .spyOn(SqlPostgres.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlCockroachdb.create().configure(SQL).attach();
      await db.connect().catch(() => undefined);
      assert.equal(open.mock.calls[0]?.[0].port, 26257);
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
  const pgError = (fields: Record<string, string>): Error =>
    Object.assign(new Error('pg failed'), fields);

  test('[newsql-t27] maps the codes of CockroachDB and keeps those of PostgreSQL', () => {
    const db = NewsqlCockroachdb.create().configure(SQL).attach();
    const cases: [string, abstract new (...args: never[]) => object][] = [
      ['40001', SqlDeadlockError],
      ['40003', SqlUnavailableError],
      ['58C01', SqlUnavailableError],
      ['23505', SqlDuplicateError],
      ['42P01', SqlQueryError],
    ];
    for (const [code, cls] of cases) {
      assert.ok(db.mapError(pgError({ code })) instanceof cls, code);
    }
    assert.ok(db.mapError(pgError({ code: 'ECONNREFUSED' })) instanceof SqlUnavailableError);
  });

  test('[newsql-t125] 40003 (completion unknown) is marked ambiguous; another unavailable code is not', () => {
    const db = NewsqlCockroachdb.create().configure(SQL).attach();
    assert.equal(db.mapError(pgError({ code: '40003' })).params['isAmbiguous'], true);
    assert.equal('isAmbiguous' in db.mapError(pgError({ code: '58C01' })).params, false);
  });

  test('[newsql-t28] a limit of the server (SQLSTATE class 53) is SqlQuotaError (429), which leaves the connection up', () => {
    const db = NewsqlCockroachdb.create().configure(SQL).attach();
    // too_many_connections (server.max_connections_per_gateway), out_of_memory, disk_full
    for (const code of ['53300', '53200', '53100']) {
      const error = db.mapError(pgError({ code }));
      assert.ok(error instanceof SqlQuotaError, code);
      assert.ok(!(error instanceof ServiceUnavailableError), code);
    }
  });
});

describe('knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  test('[newsql-t29] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('cockroachdb');
    assert.equal(entry?.packageName, '@leyyo/newsql-cockroachdb');
    assert.equal(await entry.load(), NewsqlCockroachdb);
    const kx = SqlKnex.create('cockroachdb').configure('cockroachdb', SQL).attach();
    assert.equal(kx.type, 'cockroachdb');
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-cockroachdb',
      target: 'CockroachDB (cockroachdb/cockroach:latest)',
      kind: 'container',
    });
    test('[newsql-t30] runs on a connection of its own, read from the config', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('cockroachdb').attach();
      await new SqlKnexHost().resolve();
      assert.equal(kx.isOwned, true);
      const rows: unknown = await kx.native.raw('SELECT 1 AS one');
      assert.notEqual(rows, undefined);
    });

    test('[newsql-t145] a transaction of the connection covers the statements of the knex, and a knex transaction inside it is a savepoint', async () => {
      config.load({ sources: [envSource()] });
      const kx = SqlKnex.create().configure('cockroachdb').attach();
      await new SqlKnexHost().resolve();
      const database = kx.database;
      // A table left by a run that failed may have another column type.
      await database.execute('DROP TABLE IF EXISTS newsql_knex_tx_note');
      await database.execute(
        // INT4, as on PostgreSQL: CockroachDB's INT is INT8, which pg gives as a string (newsql-t149).
        'CREATE TABLE newsql_knex_tx_note (id INT4 PRIMARY KEY)',
      );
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

  test('[newsql-t31] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlCockroachdb.create().configure(SQL).attach());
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

  test('[newsql-t122] the config has no aliases and never falls back to SQL_POSTGRES_*, which name another server', () => {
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
    assert.throws(() => config.get(NewsqlCockroachdbConfig), ConfigLoadError);
  });
});

describe('sealed fields', () => {
  test('[newsql-t32] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlCockroachdbConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, ['database', 'host', 'insecure', 'password', 'port', 'ssl', 'user']);
  });
});

describe('only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t33] a connection created or attached by the code of another package is refused; the application may', () => {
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
            NewsqlCockroachdb.create('lent').configure({ host: 'db', database: 'd', user: 'u' }),
          ),
        testMatch.error({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      assert.equal(
        NewsqlCockroachdb.create('own').configure({ host: 'db', database: 'd', user: 'u' }).attach()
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

  test('[newsql-t34] the statement timeout goes to the server as statement_timeout, which cancels the statement itself', () => {
    const db = NewsqlCockroachdb.create().configure(SQL).attach() as unknown as PoolConfigOf;
    assert.equal(db._configOf(SQL).statement_timeout, 300_000);
    assert.equal(db._configOf({ ...SQL, statementTimeoutMs: 1_234 }).statement_timeout, 1_234);
    assert.equal(db._configOf({ ...SQL, statementTimeoutMs: 0 }).statement_timeout, 0);
  });

  describe.skipIf(!isSet)('on the server', () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-cockroachdb',
      target: 'CockroachDB (cockroachdb/cockroach:latest)',
      kind: 'container',
    });
    test('[newsql-t35] a statement past statementTimeoutMs is cancelled by CockroachDB itself', async () => {
      config.load({ sources: [envSource()] });
      const { host, port, database, user, password } = config.get(NewsqlCockroachdbConfig);
      const db = NewsqlCockroachdb.create('timeout')
        .configure({ host, port, database, user, password, statementTimeoutMs: 500 })
        .attach();
      await db.connect();
      try {
        const { rows } = await db.execute<{ statement_timeout: string }>('SHOW statement_timeout');
        assert.equal(rows[0]?.statement_timeout, '500');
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

  test('[newsql-t36] a time outside 0..2147483647 ms, a fraction or a negative count is refused in the options and at the config load', () => {
    for (const options of [
      { statementTimeoutMs: -1 },
      { statementTimeoutMs: 2_147_483_648 },
      { connectTimeoutMs: 1.5 },
      { pool: { acquireTimeoutMs: Number.NaN } },
      { pool: { min: 5, max: 2 } },
    ]) {
      assert.throws(
        () =>
          NewsqlCockroachdb.create('bad')
            .configure({ ...SQL, ...options })
            .attach(),
        testMatch.error({ code: 'leyyo.sql.invalid-options' }),
        JSON.stringify(options),
      );
      sqls.$testReset();
    }
    assert.ok(
      NewsqlCockroachdb.create('edge')
        .configure({ ...SQL, ...{ statementTimeoutMs: 0, connectTimeoutMs: 2_147_483_647 } })
        .attach(),
    );
    config.load({
      sources: [
        testTool.source(
          {
            ...{
              NEWSQL_COCKROACHDB_HOST: 'db',
              NEWSQL_COCKROACHDB_DATABASE: 'x',
              NEWSQL_COCKROACHDB_USER: 'x',
            },
            NEWSQL_COCKROACHDB_STATEMENT_TIMEOUT_MS: '2147483648',
          },
          'env',
        ),
      ],
    });
    assert.throws(() => config.get(NewsqlCockroachdbConfig));
  });
});

describe.skipIf(!isSet)('migrations', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-cockroachdb',
    target: 'CockroachDB (cockroachdb/cockroach:latest)',
    kind: 'container',
  });
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t37] CockroachDB: an advisory lock of the cluster, the steps beside it: files and steps in code run once, though two runs start at once', async () => {
    const db = NewsqlCockroachdb.create(`migrate-${String(Date.now())}`)
      .configure(config.get(NewsqlCockroachdbConfig))
      .attach();
    await db.connect();
    try {
      await migrateCheck(db, {
        create: (t) => `CREATE TABLE ${t} (id INT8 PRIMARY KEY, name STRING NOT NULL)`,
        insert: (t, id, name) => `INSERT INTO ${t} (id, name) VALUES (${String(id)}, '${name}')`,
        drop: (t) => `DROP TABLE IF EXISTS ${t}`,
        dropHistory: ['DROP TABLE IF EXISTS leyyo_migrations'],
      });
    } finally {
      await db.close();
    }
  }, 120_000);
});
