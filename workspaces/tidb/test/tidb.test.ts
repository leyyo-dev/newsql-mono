import { afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, envSource, packageGuard, registry, Sealed } from '@leyyo/core';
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
import { sqlSuite } from '@leyyo/sql/testing';
import { SqlMysql } from '@leyyo/sql-mysql';
import { NewsqlTidb, NewsqlTidbConfig } from '@leyyo/newsql-tidb';
import '@leyyo/newsql-tidb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { attachHere, createHere } from './fixtures/attacher.ts';

// Runs against a real server when NEWSQL_TIDB_HOST is set, with the other NEWSQL_TIDB_* keys of its
// config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_TIDB')['host'] !== undefined;

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('[2] TiDB server', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name) => NewsqlTidb.create(name).configure(config.get(NewsqlTidbConfig)).attach(),
    dialect: {
      create: (t) =>
        `CREATE TABLE ${t} (id INT PRIMARY KEY, name VARCHAR(100) NOT NULL, UNIQUE KEY uq_name (name))`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (:id, :name)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = :name WHERE id = :id`,
      params: (id, name) => ({ id, name }),
      readOnly: 'refuses-writes',
    },
  });
});

describe('[3.1] setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[3.1.1] is a MySQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlTidb.create('ti').configure(SQL).attach();
    assert.ok(db instanceof NewsqlTidb);
    assert.equal(db.tech, 'tidb');
    assert.equal(sqls.get(NewsqlTidb, 'ti'), db);
    assert.equal(sqls.get(SqlMysql, 'ti'), db);
  });

  test('[3.1.2] connects to port 4000 when none is given', async () => {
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

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as mysql2 gives it. */
  const mysqlError = (errno: number): Error =>
    Object.assign(new Error('tidb failed'), { errno, code: 'ER_UNKNOWN' });

  test('[3.2.1] maps the error numbers of TiDB and keeps those of MySQL', () => {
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

  test('[3.2.2] a busy or slow TiKV is a quota or a timeout and leaves the connection up', () => {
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

describe('[3.3] knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  test('[3.3.1] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('tidb');
    assert.equal(entry?.packageName, '@leyyo/newsql-tidb');
    assert.equal(await entry.load(), NewsqlTidb);
    const kx = SqlKnex.create('tidb').configure('tidb', SQL).attach();
    assert.equal(kx.type, 'tidb');
  });

  test.skipIf(!isSet)('[3.3.2] runs on a connection of its own, read from the config', async () => {
    config.load({ sources: [envSource()] });
    const kx = SqlKnex.create().configure('tidb').attach();
    await new SqlKnexHost().resolve();
    assert.equal(kx.isOwned, true);
    const rows: unknown = await kx.native.raw('SELECT 1 AS one');
    assert.notEqual(rows, undefined);
  });
});

describe.skipIf(!isSet)('[3.4] transactions', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  afterEach(() => {
    sqls.$testReset();
  });

  test('[3.4.1] serializable is refused; a conflict runs the work once by default, retries again', async () => {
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
        return Promise.reject(new SqlDeadlockError({ database: db.name, op: 'test' }));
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

describe('[3.5] sealed fields', () => {
  test('[3.5.1] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlTidbConfig, { def: registry.get(Sealed) })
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
