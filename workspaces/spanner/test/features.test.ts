import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SqlDuplicateError, SqlUnavailableError, sqls } from '@leyyo/sql';
import { NewsqlSpanner, type NewsqlSpannerMutation } from '@leyyo/newsql-spanner';
import { spanner } from '@leyyo/newsql-spanner/sdk';
import { vitestKit } from '@leyyo/test/vitest';

// Partitioned DML, mutations and stale reads on the emulator (SPANNER_EMULATOR_HOST); the offline
// checks run without it.
const emulator = testTool.envOf('SPANNER_EMULATOR')['host'];
if (emulator !== undefined) {
  vi.stubEnv('METADATA_SERVER_DETECTION', 'none');
  vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });
}
const PROJECT = 'leyyo';
const INSTANCE = 'suite';
const DATABASE = 'suite';

/** Creates the instance and the database of the suite on the emulator when they are missing. */
async function prepare(): Promise<void> {
  const client = new spanner.Spanner({ projectId: PROJECT });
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
      const [, operation] = await instance.createDatabase(DATABASE);
      await operation.promise();
    }
  } finally {
    await client.close();
  }
}

/** Waits `ms` milliseconds. */
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe('offline', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t133] an unknown mutation kind and a bounded staleness of a snapshot are DeveloperErrors; a connection that is not open is SqlUnavailableError', async () => {
    const db = NewsqlSpanner.create('offline').configure({ instance: 'i', database: 'd' }).attach();
    await assert.rejects(
      db.mutate([{ kind: 'merge', table: 't', rows: [] } as unknown as NewsqlSpannerMutation]),
      testMatch.error({ code: 'leyyo.sql.spanner.mutation-kind' }),
    );
    for (const staleness of [{ maxStalenessMs: 10 }, { minReadTimestamp: new Date() }]) {
      await assert.rejects(
        db.readSnapshot(() => Promise.resolve(1), staleness),
        testMatch.error({ code: 'leyyo.sql.spanner.snapshot-staleness' }),
      );
    }
    await assert.rejects(db.updatePartitioned('DELETE FROM t WHERE true'), SqlUnavailableError);
    await assert.rejects(
      db.readStale('SELECT 1', undefined, { exactStalenessMs: 1 }),
      SqlUnavailableError,
    );
    // Nothing to write opens nothing.
    await db.mutate([]);
  });
});

describe.skipIf(emulator === undefined)('Spanner features on the emulator', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-spanner',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  const TABLE = `leyyo_features_${String(process.pid)}_${String(Date.now())}`;
  let db: NewsqlSpanner;

  beforeAll(async () => {
    await prepare();
    db = NewsqlSpanner.create('features')
      .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
      .attach();
    await db.connect();
    await db.execute(
      `CREATE TABLE ${TABLE} (id INT64 NOT NULL, name STRING(100), status STRING(20)) PRIMARY KEY (id)`,
    );
  }, 120_000);

  afterAll(async () => {
    await db.execute(`DROP TABLE ${TABLE}`).catch(() => undefined);
    await db.close();
    sqls.$testReset();
  }, 120_000);

  /** The rows of the table, ordered by id. */
  const rowsOf = async (): Promise<Record<string, unknown>[]> =>
    (await db.execute(`SELECT id, name, status FROM ${TABLE} ORDER BY id`)).rows;

  test('[newsql-t134] mutations insert, update, upsert, replace and delete rows in one transaction; a taken key fails them all', async () => {
    await db.mutate([
      {
        kind: 'insert',
        table: TABLE,
        rows: [
          { id: 1, name: 'a', status: 'new' },
          { id: 2, name: 'b', status: 'new' },
          { id: 3, name: 'c', status: 'new' },
        ],
      },
      { kind: 'update', table: TABLE, rows: [{ id: 1, name: 'a2' }] },
      { kind: 'upsert', table: TABLE, rows: [{ id: 4, name: 'd' }] },
      { kind: 'replace', table: TABLE, rows: [{ id: 2, name: 'b2' }] },
      { kind: 'delete', table: TABLE, keys: [3] },
    ]);
    testMatch.same(
      (await rowsOf()).map((r) => [Number(r['id']), r['name'], r['status']]),
      [
        [1, 'a2', 'new'],
        [2, 'b2', null],
        [4, 'd', null],
      ],
    );
    await assert.rejects(
      db.mutate([
        { kind: 'upsert', table: TABLE, rows: [{ id: 5, name: 'e' }] },
        { kind: 'insert', table: TABLE, rows: [{ id: 1, name: 'again' }] },
      ]),
      SqlDuplicateError,
    );
    assert.equal((await rowsOf()).length, 3);
  });

  test('[newsql-t135] partitioned DML changes every matching row and gives the count; inside a transaction it is refused', async () => {
    const count = await db.updatePartitioned(
      `UPDATE ${TABLE} SET status = @status WHERE status IS NULL`,
      { status: 'archived' },
    );
    assert.equal(count, 2);
    testMatch.same(
      (await rowsOf()).map((r) => r['status']),
      ['new', 'archived', 'archived'],
    );
    await assert.rejects(
      db.transaction(async () => {
        await db.updatePartitioned(`DELETE FROM ${TABLE} WHERE true`);
      }),
      testMatch.error({ code: 'leyyo.sql.unsupported-transaction' }),
    );
    await assert.rejects(
      db.transaction(async () => {
        await db.mutate([{ kind: 'delete', table: TABLE, keys: [1] }]);
      }),
      testMatch.error({ code: 'leyyo.sql.unsupported-transaction' }),
    );
    assert.equal((await rowsOf()).length, 3);
  });

  test('[newsql-t136] a stale read as of a past timestamp misses a later write; an exact or bounded staleness reads too', async () => {
    const before = new Date();
    await sleep(50);
    await db.mutate([{ kind: 'insert', table: TABLE, rows: [{ id: 10, name: 'late' }] }]);
    const sql = `SELECT id FROM ${TABLE} WHERE id = @id`;
    const past = await db.readStale(sql, { id: 10 }, { readTimestamp: before });
    assert.equal(past.rows.length, 0);
    const bounded = await db.readStale(sql, { id: 10 }, { maxStalenessMs: 0 });
    assert.equal(bounded.rows.length, 1);
    const newer = await db.readStale(sql, { id: 10 }, { minReadTimestamp: new Date() });
    assert.equal(newer.rows.length, 1);
    const exact = await db.readStale(sql, { id: 1 }, { exactStalenessMs: 1 });
    assert.equal(exact.rows.length, 1);
  });

  test('[newsql-t137] a snapshot reads every statement at one timestamp, strong by default, and maps its errors', async () => {
    const before = new Date();
    await sleep(50);
    await db.mutate([{ kind: 'insert', table: TABLE, rows: [{ id: 11, name: 'later' }] }]);
    const counts = await db.readSnapshot(
      async (snapshot) => {
        const first = await snapshot.execute(`SELECT id FROM ${TABLE} WHERE id = 11`);
        const streamed: unknown[] = [];
        for await (const row of snapshot.stream(`SELECT id FROM ${TABLE} WHERE id = @id`, {
          id: 11,
        })) {
          streamed.push(row);
        }
        return [first.rows.length, streamed.length];
      },
      { readTimestamp: before },
    );
    testMatch.same(counts, [0, 0]);
    const strong = await db.readSnapshot(
      async (snapshot) => (await snapshot.execute(`SELECT id FROM ${TABLE} WHERE id = 11`)).rows,
    );
    assert.equal(strong.length, 1);
    await assert.rejects(
      db.readSnapshot((snapshot) => snapshot.execute('SELECT * FROM leyyo_no_such_table')),
      (e: unknown) => e instanceof Error && e.name === 'SqlQueryError',
    );
  });
});
