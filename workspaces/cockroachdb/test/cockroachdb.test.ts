import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, packageGuard, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SqlDuplicateError,
  SqlDeadlockError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { NewsqlCockroachdb, NewsqlCockroachdbConfig } from '@leyyo/newsql-cockroachdb';
import '@leyyo/newsql-cockroachdb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { attachHere, createHere } from './fixtures/attacher.ts';

// Runs against a real server when NEWSQL_COCKROACHDB_HOST is set, with the other NEWSQL_COCKROACHDB_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_COCKROACHDB')['host'] !== undefined;

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('[2] CockroachDB server', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name) =>
      NewsqlCockroachdb.create(name).configure(config.get(NewsqlCockroachdbConfig)).attach(),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INT8 PRIMARY KEY, name STRING NOT NULL UNIQUE)`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = $2 WHERE id = $1`,
      params: (id, name) => [id, name],
      readOnly: 'refuses-writes',
    },
  });
});

describe('[3.1] setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[3.1.1] is a PostgreSQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlCockroachdb.create('crdb').configure(SQL).attach();
    assert.ok(db instanceof NewsqlCockroachdb);
    assert.equal(db.tech, 'cockroachdb');
    assert.equal(sqls.get(NewsqlCockroachdb, 'crdb'), db);
    assert.equal(sqls.get(SqlPostgres, 'crdb'), db);
  });

  test('[3.1.2] connects to port 26257 when none is given', async () => {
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

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as pg gives it. */
  const pgError = (fields: Record<string, string>): Error =>
    Object.assign(new Error('pg failed'), fields);

  test('[3.2.1] maps the codes of CockroachDB and keeps those of PostgreSQL', () => {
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
});

describe('[3.3] knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  test('[3.3.1] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('cockroachdb');
    assert.equal(entry?.packageName, '@leyyo/newsql-cockroachdb');
    assert.equal(await entry.load(), NewsqlCockroachdb);
    const kx = SqlKnex.create('cockroachdb').configure('cockroachdb', SQL).attach();
    assert.equal(kx.type, 'cockroachdb');
  });

  test.skipIf(!isSet)('[3.3.2] runs on a connection of its own, read from the config', async () => {
    config.load({ sources: [envSource()] });
    const kx = SqlKnex.create().configure('cockroachdb').attach();
    await new SqlKnexHost().resolve();
    assert.equal(kx.isOwned, true);
    const rows: unknown = await kx.native.raw('SELECT 1 AS one');
    assert.notEqual(rows, undefined);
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

describe('[3.4] transaction retries', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[3.4.1] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlCockroachdb.create().configure(SQL).attach());
    let runs = 0;
    const work = (): Promise<never> => {
      runs++;
      return Promise.reject(new SqlDeadlockError({ database: db.name, op: 'test' }));
    };
    await assert.rejects(db.transaction(work), SqlDeadlockError);
    assert.equal(runs, 1);
    runs = 0;
    await assert.rejects(db.transaction(work, { retries: 1 }), SqlDeadlockError);
    assert.equal(runs, 2);
  });
});

describe('[3.5] sealed fields', () => {
  test('[3.5.1] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlCockroachdbConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, ['database', 'host', 'password', 'port', 'ssl', 'user']);
  });
});

describe('[3.6] only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[3.6.1] a connection created or attached by the code of another package is refused; the application may', () => {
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
