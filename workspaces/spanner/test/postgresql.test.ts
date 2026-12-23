import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, DeveloperError, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SqlQueryError, sqls } from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql-testing';
import { NEWSQL_SPANNER_CONFIG, NewsqlSpanner, NewsqlSpannerParam } from '@leyyo/newsql-spanner';
import type { Transaction } from '@google-cloud/spanner';
import { spanner } from '@leyyo/newsql-spanner/sdk';
import { vitestKit } from '@leyyo/test/vitest';

// The PostgreSQL dialect through `emulatorHost`, with SPANNER_EMULATOR_HOST taken away: the host
// of the emulator comes from the variable when it is set, and runs this file; the connections of
// the file reach it only through their options.
const emulator = testTool.envOf('SPANNER_EMULATOR')['host'];
vi.stubEnv('SPANNER_EMULATOR_HOST', '');
if (emulator !== undefined) {
  vi.stubEnv('METADATA_SERVER_DETECTION', 'none');
  vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
}
const PROJECT = 'leyyo';
const INSTANCE = 'suite';
const DATABASE = 'suite-pg';

/** The options of a connection to the PostgreSQL-dialect database of the suite. */
const pgOptions = {
  projectId: PROJECT,
  instance: INSTANCE,
  database: DATABASE,
  dialect: 'postgresql',
  emulatorHost: emulator ?? '',
} as const;

/** Creates the instance and the PostgreSQL-dialect database of the suite when they are missing. */
async function prepare(): Promise<void> {
  const [host, port] = String(emulator).split(':');
  const grpc = await import('@grpc/grpc-js');
  const client = new spanner.Spanner({
    projectId: PROJECT,
    servicePath: String(host),
    port: Number(port),
    sslCreds: grpc.credentials.createInsecure(),
  });
  try {
    const instance = client.instance(INSTANCE);
    const [hasInstance] = await instance.exists();
    if (!hasInstance) {
      const [, operation] = await client.createInstance(INSTANCE, {
        config: 'emulator-config',
        nodes: 1,
        displayName: INSTANCE,
      });
      await operation.promise();
    }
    const [hasDatabase] = await instance.database(DATABASE).exists();
    if (!hasDatabase) {
      const [, operation] = await instance.createDatabase(DATABASE, {
        databaseDialect: spanner.protos.google.spanner.admin.database.v1.DatabaseDialect.POSTGRESQL,
      });
      await operation.promise();
    }
  } finally {
    await client.close();
  }
}

describe.skipIf(emulator === undefined)(
  'PostgreSQL dialect on the emulator, through emulatorHost',
  () => {
    vitestKit.useRealRun({
      package: '@leyyo/newsql-spanner',
      target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
      kind: 'emulator',
    });
    beforeAll(prepare, 60_000);

    sqlSuite(2, {
      attach: (name, uniques) =>
        NewsqlSpanner.create(name)
          .configure(pgOptions)
          .uniques(uniques ?? {})
          .attach(),
      insertNative: (native, t, id, name) =>
        (native as Transaction).runUpdate({
          sql: `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
          params: { p1: id, p2: name },
          types: { p1: 'int64' },
        }),
      dialect: {
        create: (t) =>
          `CREATE TABLE ${t} (id bigint NOT NULL PRIMARY KEY, name varchar(100) NOT NULL); CREATE UNIQUE INDEX ${t}_name ON ${t} (name)`,
        drop: (t) => `DROP INDEX ${t}_name; DROP TABLE ${t}`,
        insert: (t) => `INSERT INTO ${t} (id, name) VALUES ($1, $2)`,
        selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
        rename: (t) => `UPDATE ${t} SET name = $2 WHERE id = $1`,
        params: (id, name) => [id, name],
        readOnly: 'refuses-writes',
        fields: 'declared',
        namesTable: false,
        hasSavepoints: false,
      },
    });

    describe('typed parameters', () => {
      const TABLE = `leyyo_pg_${String(process.pid)}_${String(Date.now())}`;
      let db: NewsqlSpanner;

      beforeAll(async () => {
        db = NewsqlSpanner.create('pg-types').configure(pgOptions).attach();
        await db.connect();
        await db.execute(
          `CREATE TABLE ${TABLE} (id bigint NOT NULL PRIMARY KEY, n numeric, i bigint, j jsonb, s varchar)`,
        );
      }, 120_000);

      afterAll(async () => {
        await db.execute(`DROP TABLE ${TABLE}`).catch(() => undefined);
        await db.close();
        sqls.$testReset();
      }, 120_000);

      test('[newsql-t130] a PostgreSQL-dialect database takes $1 parameters as an array, typed nulls and its own types; the connection reaches the emulator through emulatorHost alone', async () => {
        assert.equal(process.env['SPANNER_EMULATOR_HOST'], '');
        await db.execute(`INSERT INTO ${TABLE} (id, n, i, j, s) VALUES ($1, $2, $3, $4, $5)`, [
          1,
          new NewsqlSpannerParam('12.50', 'pgNumeric'),
          new NewsqlSpannerParam(null, 'int64'),
          new NewsqlSpannerParam(JSON.stringify({ a: 1 }), 'pgJsonb'),
          null,
        ]);
        const { rows } = await db.execute(`SELECT id, n, i, s FROM ${TABLE} WHERE id = $1`, [1]);
        testMatch.like(rows[0], { i: null, s: null });
        // A numeric comes back as the library's PGNumeric, its digits in `value`.
        assert.equal(Number((rows[0]?.['n'] as { value?: string } | undefined)?.value), 12.5);
        // A named object stays possible: the library names the parameters p1, p2, ...
        const named = await db.execute(`SELECT id FROM ${TABLE} WHERE id = $1`, { p1: 1 });
        assert.equal(named.rows.length, 1);
        // A null of another type than STRING is refused without its type, as in GoogleSQL.
        await assert.rejects(
          db.execute(`INSERT INTO ${TABLE} (id, i) VALUES ($1, $2)`, [2, null]),
          SqlQueryError,
        );
      });
    });
  },
);

describe('dialect and emulatorHost', () => {
  afterEach(() => {
    sqls.$testReset();
    config.$testReset();
    transportPolicy.$testReset();
  });

  test('[newsql-t131] an array of parameters is $1, $2 in the PostgreSQL dialect and refused in GoogleSQL', () => {
    /** The statement of the library for `params`, built without a client. */
    const statementOf = (db: NewsqlSpanner, params: unknown): unknown =>
      (db as unknown as { _statementOf: (sql: string, params: unknown) => unknown })._statementOf(
        'SELECT $1, $2',
        params,
      );
    const pg = NewsqlSpanner.create('pg')
      .configure({ instance: 'i', database: 'd', dialect: 'postgresql' })
      .attach();
    (pg as unknown as { _dialect: string })._dialect = 'postgresql';
    testMatch.like(statementOf(pg, [7, null]), {
      params: { p1: 7, p2: null },
      types: { p2: 'string' },
    });
    const google = NewsqlSpanner.create('google')
      .configure({ instance: 'i', database: 'd' })
      .attach();
    assert.throws(
      () => statementOf(google, [7]),
      testMatch.error({ code: 'leyyo.sql.spanner.positional-params' }),
    );
  });

  test('[newsql-t132] emulatorHost must be host:port; off loopback it is refused in production without a reason; NEWSQL_SPANNER_DIALECT and _EMULATOR_HOST are read and sealed', () => {
    for (const emulatorHost of ['localhost', 'http://localhost:9010', 'localhost:0', 'h:99999']) {
      assert.throws(
        () =>
          NewsqlSpanner.create(`e${String(emulatorHost.length)}`)
            .configure({ instance: 'i', database: 'd', emulatorHost })
            .attach(),
        (e: unknown) =>
          e instanceof DeveloperError &&
          testMatch.error({ code: 'leyyo.sql.spanner.emulator-host' })(e),
        emulatorHost,
      );
    }
    NewsqlSpanner.create('loop')
      .configure({ instance: 'i', database: 'd', emulatorHost: '[::1]:9010' })
      .attach();
    config.load({ sources: [testTool.source({ DEPLOY_ENV: 'production' })] });
    assert.throws(
      () =>
        NewsqlSpanner.create('far')
          .configure({ instance: 'i', database: 'd', emulatorHost: 'emulator.internal:9010' })
          .attach(),
      testMatch.error({ code: 'leyyo.core.transport.refused' }),
    );
    config.$testReset();
    config.load({
      sources: [
        testTool.source({
          NEWSQL_SPANNER_INSTANCE: 'i',
          NEWSQL_SPANNER_DATABASE: 'd',
          NEWSQL_SPANNER_DIALECT: 'postgresql',
          NEWSQL_SPANNER_EMULATOR_HOST: 'localhost:9010',
        }),
      ],
    });
    const db = NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach();
    testMatch.like(db.$leyyo.options(), { dialect: 'postgresql', emulatorHost: 'localhost:9010' });
  });
});
