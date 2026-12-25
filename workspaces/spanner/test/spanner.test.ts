import { afterAll, afterEach, beforeAll, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { PassThrough } from 'node:stream';
import {
  config,
  DeveloperError,
  envSource,
  packageGuard,
  registry,
  Sealed,
  ServiceUnavailableError,
  Logger,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import {
  SqlAuthenticationError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlDuplicateError,
  SqlIntegrityError,
  SqlQueryError,
  SqlTimeoutError,
  SqlUnavailableError,
  sqls,
} from '@leyyo/sql';
import { NewsqlQuotaError } from '@leyyo/newsql';
import { sqlSuite } from '@leyyo/sql-testing';
import { gcpCredentials } from '@leyyo/cloud-gcp';
import { locks } from '@leyyo/lock';
import {
  NEWSQL_SPANNER_CONFIG,
  NewsqlSpanner,
  NewsqlSpannerConfig,
  NewsqlSpannerParam,
  type NewsqlSpannerType,
} from '@leyyo/newsql-spanner';
import type { Transaction } from '@google-cloud/spanner';
import { spanner } from '@leyyo/newsql-spanner/sdk';
import { vitestKit } from '@leyyo/test/vitest';
import { attachHere, createHere } from './fixtures/attacher.ts';
import { migrateCheck } from '../../base/test/migrate-check.ts';

// Runs against the emulator when SPANNER_EMULATOR_HOST is set (host:port, read by the library
// itself); the suite creates the instance and the database it needs. Skipped otherwise.
const emulator = testTool.envOf('SPANNER_EMULATOR')['host'];
if (emulator !== undefined) {
  // Off Google Cloud the auth library looks for its metadata server on every call and waits for
  // it to time out; the emulator needs no credentials.
  vi.stubEnv('METADATA_SERVER_DETECTION', 'none');
  // The emulator answers a failing statement after seconds, and the client tries some again.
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

describe.skipIf(emulator === undefined)('Spanner emulator', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-spanner',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  beforeAll(prepare, 60_000);

  sqlSuite(2, {
    attach: (name, uniques) =>
      NewsqlSpanner.create(name)
        .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
        .uniques(uniques ?? {})
        .attach(),
    // A number goes as FLOAT64 unless its type is given.
    insertNative: (native, t, id, name) =>
      (native as Transaction).runUpdate({
        sql: `INSERT INTO ${t} (id, name) VALUES (@id, @name)`,
        params: { id, name },
        types: { id: 'int64' },
      }),
    dialect: {
      // Spanner has no inline UNIQUE: the unique index goes in the same batch of schema changes.
      create: (t) =>
        `CREATE TABLE ${t} (id INT64 NOT NULL, name STRING(100) NOT NULL) PRIMARY KEY (id); CREATE UNIQUE INDEX ${t}_name ON ${t} (name)`,
      drop: (t) => `DROP INDEX ${t}_name; DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (@id, @name)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = @name WHERE id = @id`,
      // sql-t31 passes a null name: the driver sends it as a STRING NULL.
      params: (id, name) => ({ id, name }),
      readOnly: 'refuses-writes',
      // The error names the index, never the columns; the emulator names no table either (Spanner
      // itself does, "in table x", which newsql-t127 reads offline).
      fields: 'declared',
      namesTable: false,
      hasSavepoints: false,
    },
  });
});

describe('setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t39] is a connection of @leyyo/sql', () => {
    const db = NewsqlSpanner.create('sp').configure({ instance: 'i', database: 'd' }).attach();
    assert.equal(db.tech, 'spanner');
    assert.equal(sqls.get(NewsqlSpanner, 'sp'), db);
  });

  test('[newsql-t40] refuses positional parameters', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const run = (
      db as unknown as {
        run: (native: unknown, sql: string, params: unknown) => Promise<unknown>;
      }
    ).run.bind(db);
    await assert.rejects(run({}, 'SELECT @p', [1]), DeveloperError);
  });
});

describe('error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as gRPC gives it. */
  const grpcError = (code: number, message = 'spanner failed'): Error =>
    Object.assign(new Error(message), { code });

  test('[newsql-t41] maps gRPC status codes', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const cases: [number, abstract new (...args: never[]) => object][] = [
      [6, SqlDuplicateError],
      [10, SqlDeadlockError],
      [3, SqlQueryError],
      [14, SqlUnavailableError],
      [4, SqlTimeoutError],
      [16, SqlAuthenticationError],
      [7, SqlAuthenticationError],
      [5, SqlDatabaseError],
    ];
    for (const [code, cls] of cases) {
      assert.ok(db.mapError(grpcError(code)) instanceof cls, String(code));
    }
  });

  test('[newsql-t42] a failed precondition is a constraint only when the message names one', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const fk = db.mapError(grpcError(9, 'Foreign key constraint `fk_order` is violated'));
    assert.ok(fk instanceof SqlIntegrityError);
    testMatch.like(fk.params, { constraint: 'fk_order' });
    assert.ok(
      db.mapError(grpcError(9, 'Cannot specify a null value for column: name')) instanceof
        SqlIntegrityError,
    );
    assert.ok(db.mapError(grpcError(9, 'Schema change failed')) instanceof SqlQueryError);
    const unique = db.mapError(
      grpcError(6, 'Unique index violation on index uq_name at index key'),
    );
    testMatch.like(unique.params, { constraint: 'uq_name' });
  });

  test('[newsql-t127] a taken unique value names its index and, on Spanner, its table; never the value', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const spanner = db.mapError(
      grpcError(
        6,
        'Unique index violation on index orders_code at index key [taken,2]; it conflicts with row [1] in table orders.',
      ),
    );
    assert.ok(spanner instanceof SqlDuplicateError);
    testMatch.like(spanner.params, { constraint: 'orders_code' });
    assert.equal(spanner.table, 'orders');
    // The emulator words it otherwise and names no table.
    const emulator = db.mapError(
      grpcError(
        6,
        'UNIQUE violation on index orders_code,  duplicate key: {String("taken")} in this transaction.',
      ),
    );
    assert.ok(emulator instanceof SqlDuplicateError);
    testMatch.like(emulator.params, { constraint: 'orders_code' });
    assert.equal(emulator.table, undefined);
    assert.ok(!JSON.stringify([spanner.params, emulator.params]).includes('taken'));
  });

  test('[newsql-t43] missing credentials are SqlAuthenticationError', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    assert.ok(
      db.mapError(new Error('Could not load the default credentials.')) instanceof
        SqlAuthenticationError,
    );
  });

  test('[newsql-t44] a taken key is SqlDuplicateError, a failed null, foreign key or check rule SqlIntegrityError, both with the constraint', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const unique = db.mapError(
      grpcError(6, 'Unique index violation on index uq_name at index key'),
    );
    assert.ok(unique instanceof SqlDuplicateError);
    testMatch.like(unique.params, { constraint: 'uq_name' });
    const check = db.mapError(grpcError(11, 'Check constraint `ck_qty` is violated for key'));
    assert.ok(check instanceof SqlIntegrityError);
    testMatch.like(check.params, { constraint: 'ck_qty' });
    const missing = db.mapError(grpcError(9, 'Cannot specify a null value for column: name'));
    assert.ok(missing instanceof SqlIntegrityError);
    assert.ok(!('constraint' in missing.params));
    // A query error names no constraint, even when its message looks like one.
    assert.ok(
      !('constraint' in db.mapError(grpcError(3, 'check constraint `ck_qty` is malformed')).params),
    );
  });

  test('[newsql-t45] a slow, cancelled or busy statement leaves the connection up: timeout and quota, never unavailable', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const cases: [number, abstract new (...args: never[]) => object][] = [
      [4, SqlTimeoutError], // DEADLINE_EXCEEDED
      [1, SqlTimeoutError], // CANCELLED
      [8, NewsqlQuotaError], // RESOURCE_EXHAUSTED
    ];
    for (const [code, cls] of cases) {
      const error = db.mapError(grpcError(code), 'execute');
      assert.ok(error instanceof cls, String(code));
      assert.ok(!(error instanceof ServiceUnavailableError), String(code));
      assert.equal(error.params['op'], 'execute', String(code));
    }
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

/** The protected methods of the driver the tests call with a native client of their own. */
interface Internals {
  _timeoutMs: number | undefined;
  _schemaTimeoutMs: number | undefined;
  _cancelTimeoutMs: number | undefined;
  run(native: unknown, sql: string, params?: unknown): Promise<unknown>;
  begin(native: unknown, options: object): Promise<unknown>;
  _statementTimeoutOf(options: object): number;
  _schemaTimeoutOf(options: object): number;
  _sessionTimeoutOf(options: object): number;
  _cancelTimeoutOf(options: object): number;
}

describe('transactions', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t46] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach());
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

  test('[newsql-t47] an ABORTED the work throws itself is no conflict and never runs it again', async () => {
    const db = offline(NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach());
    let runs = 0;
    const failed = await testTool.rejectionOf(
      db.transaction(
        () => {
          runs++;
          // ABORTED of another Google client inside the work.
          return Promise.reject(Object.assign(new Error('other client aborted'), { code: 10 }));
        },
        { retries: 3 },
      ),
    );
    assert.equal(runs, 1);
    assert.ok(!(failed instanceof SqlDeadlockError));
  });

  test('[newsql-t48] a transaction whose begin fails is ended, so its session goes back', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const tx = {
      begin: vi.fn(() => Promise.reject(new Error('begin failed'))),
      end: vi.fn(),
    };
    const native = { getTransaction: () => Promise.resolve([tx]) };
    const internals = db as unknown as Internals;
    await assert.rejects(internals.begin.call(db, native, {}), { message: /begin failed/ });
    assert.equal(tx.end.mock.calls.length, 1);
  });

  test('[newsql-t49] the statement timeout bounds the retries of a DML; the schema timeout the wait for a schema change', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._timeoutMs = 50;
    internals._schemaTimeoutMs = 50;
    const runTransactionAsync = vi.fn<(options: object, work: unknown) => Promise<unknown>>(() =>
      Promise.resolve({ rows: [], affected: 1 }),
    );
    const native = {
      runTransactionAsync,
      // A schema change that never ends.
      updateSchema: () => Promise.resolve([{ promise: () => new Promise(() => undefined) }]),
    };
    await internals.run.call(db, native, 'UPDATE t SET a = 1 WHERE id = 1');
    testMatch.same(runTransactionAsync.mock.calls[0]?.[0], { timeout: 50 });
    await assert.rejects(
      internals.run.call(db, native, 'CREATE TABLE t (id INT64) PRIMARY KEY (id)'),
      SqlTimeoutError,
    );
  });

  test('[newsql-t128] a schema change of several statements goes as one batch, split at the ; outside quotes and comments', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    const updateSchema = vi.fn<(statements: string[]) => Promise<unknown[]>>(() =>
      Promise.resolve([{ promise: () => Promise.resolve() }]),
    );
    await internals.run.call(
      db,
      { updateSchema },
      `CREATE TABLE t (id INT64, note STRING(10) DEFAULT ('a;b')) PRIMARY KEY (id);
       -- the index of the notes; unique
       CREATE UNIQUE INDEX t_note ON t (note);`,
    );
    testMatch.same(updateSchema.mock.calls[0]?.[0], [
      "CREATE TABLE t (id INT64, note STRING(10) DEFAULT ('a;b')) PRIMARY KEY (id)",
      '-- the index of the notes; unique\n       CREATE UNIQUE INDEX t_note ON t (note)',
    ]);
  });

  test('[newsql-t50] the begin and the commit of a transaction get the statement timeout', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._timeoutMs = 50;
    const tx = {
      begin: vi.fn(() => Promise.resolve([])),
      commit: vi.fn(() => Promise.resolve([])),
    };
    const native = { getTransaction: () => Promise.resolve([tx]) };
    const opened = (await internals.begin.call(db, native, {})) as { commit(): Promise<void> };
    await opened.commit();
    testMatch.same(tx.begin.mock.calls, [[{ timeout: 50 }]]);
    testMatch.same(tx.commit.mock.calls, [[{ gaxOptions: { timeout: 50 } }]]);
  });

  test('[newsql-t51] statements wait 5 minutes and sessions 15 seconds by default; 0 turns them off', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    const options = { instance: 'i', database: 'd' };
    assert.equal(internals._statementTimeoutOf.call(db, options), 300_000);
    assert.equal(internals._statementTimeoutOf.call(db, { ...options, statementTimeoutMs: 0 }), 0);
    assert.equal(internals._sessionTimeoutOf.call(db, options), 15_000);
    assert.equal(
      internals._sessionTimeoutOf.call(db, { ...options, acquireTimeoutMs: 0 }),
      Infinity,
    );
  });

  test('[newsql-t52] a schema change waits for the schema timeout, 30 minutes by default, never the statement timeout; 0 turns it off', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    const options = { instance: 'i', database: 'd' };
    assert.equal(internals._schemaTimeoutOf.call(db, options), 1_800_000);
    assert.equal(internals._schemaTimeoutOf.call(db, { ...options, schemaTimeoutMs: 0 }), 0);
    internals._timeoutMs = 20;
    internals._schemaTimeoutMs = 200;
    let finish: (() => void) | undefined;
    const native = {
      updateSchema: () =>
        Promise.resolve([
          {
            promise: () =>
              new Promise<void>((resolve) => {
                finish = resolve;
              }),
          },
        ]),
    };
    const ddl = 'CREATE INDEX ix_t_a ON t (a)';
    // Past the statement timeout, the change still runs and is waited for.
    const slow = internals.run.call(db, native, ddl);
    await testTool.settle(60);
    finish?.();
    testMatch.same(await slow, { rows: [], affected: 0 });
    // Past the schema timeout, the wait ends.
    const started = Date.now();
    await assert.rejects(internals.run.call(db, native, ddl), SqlTimeoutError);
    assert.ok(Date.now() - started >= 150);
  });

  test('[newsql-t53] a schema change past the schema timeout is cancelled on the server, without the caller waiting for the cancel', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._schemaTimeoutMs = 20;
    // A change that never ends, and a cancel that never answers.
    const cancel = vi.fn(() => new Promise(() => undefined));
    const native = {
      updateSchema: () =>
        Promise.resolve([{ promise: () => new Promise(() => undefined), cancel }]),
    };
    const started = Date.now();
    await assert.rejects(
      internals.run.call(db, native, 'CREATE INDEX ix_t_a ON t (a)'),
      SqlTimeoutError,
    );
    assert.ok(Date.now() - started < 1_000);
    assert.equal(cancel.mock.calls.length, 1);
  });

  test('[newsql-t54] a cancel that fails or runs past cancelTimeoutMs is logged as a warning and never reaches the caller; an operation gone or done is no failure', async () => {
    const db = NewsqlSpanner.create('cancels').configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._schemaTimeoutMs = 10;
    internals._cancelTimeoutMs = 20;
    const warn = vi.fn();
    vi.spyOn(Logger.prototype as unknown as Record<'warn', unknown>, 'warn', 'get').mockReturnValue(
      warn,
    );
    try {
      const runWith = (cancel: () => Promise<unknown>): Promise<unknown> =>
        internals.run.call(
          db,
          {
            updateSchema: () =>
              Promise.resolve([{ promise: () => new Promise(() => undefined), cancel }]),
          },
          'CREATE INDEX ix_t_a ON t (a)',
        );
      const refused = Object.assign(new Error('permission denied'), { code: 7 });
      await assert.rejects(
        runWith(() => Promise.reject(refused)),
        SqlTimeoutError,
      );
      await testTool.settle(20);
      testMatch.same(warn.mock.calls, [
        [
          'A timed-out schema change could not be stopped on the server',
          refused,
          { connection: 'cancels', driver: 'spanner' },
        ],
      ]);
      warn.mockClear();
      // A cancel that never answers is given up after cancelTimeoutMs.
      await assert.rejects(
        runWith(() => new Promise(() => undefined)),
        SqlTimeoutError,
      );
      await testTool.settle(60);
      assert.equal(warn.mock.calls.length, 1);
      assert.ok(warn.mock.calls[0]?.[1] instanceof SqlTimeoutError);
      warn.mockClear();
      // NOT_FOUND and FAILED_PRECONDITION: nothing left to stop.
      for (const code of [5, 9]) {
        const gone = Object.assign(new Error('operation done'), { code });
        await assert.rejects(
          runWith(() => Promise.reject(gone)),
          SqlTimeoutError,
        );
      }
      await testTool.settle(20);
      assert.equal(warn.mock.calls.length, 0);
    } finally {
      vi.restoreAllMocks();
    }
  });

  test('[newsql-t55] cancelling waits 5 seconds by default; 0 turns the limit off', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    const options = { instance: 'i', database: 'd' };
    assert.equal(internals._cancelTimeoutOf.call(db, options), 5_000);
    assert.equal(internals._cancelTimeoutOf.call(db, { ...options, cancelTimeoutMs: 0 }), 0);
    assert.equal(internals._cancelTimeoutMs, 5_000);
  });

  test('[newsql-t56] a batch sends the statement timeout to the server as its deadline', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._timeoutMs = 50;
    const tx = {
      begin: vi.fn(() => Promise.resolve([])),
      batchUpdate: vi.fn<(queries: unknown, options: unknown) => Promise<number[][]>>(() =>
        Promise.resolve([[1, 2]]),
      ),
    };
    const native = { getTransaction: () => Promise.resolve([tx]) };
    const opened = (await internals.begin.call(db, native, {})) as {
      batch(sql: string, paramSets: object[]): Promise<number>;
    };
    assert.equal(await opened.batch('UPDATE t SET a = @a', [{ a: 1 }, { a: 2 }]), 3);
    testMatch.like(tx.batchUpdate.mock.calls[0]?.[1], { gaxOptions: { timeout: 50 } });
  });

  test('[newsql-t57] a stream of a transaction or a snapshot starts when it is read, so its early error reaches the reader and never ends the process', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    const unavailable = Object.assign(new Error('14 UNAVAILABLE: connection reset'), { code: 14 });
    /** A stream of the library that fails at once, before anyone reads it. */
    const failing = (): PassThrough => {
      const stream = new PassThrough({ objectMode: true });
      process.nextTick(() => stream.destroy(unavailable));
      return stream;
    };
    const tx = { begin: vi.fn(() => Promise.resolve([])), runStream: vi.fn(failing) };
    const snapshot = { runStream: vi.fn(failing), end: vi.fn() };
    const native = {
      getTransaction: () => Promise.resolve([tx]),
      getSnapshot: () => Promise.resolve([snapshot]),
    };
    for (const [options, opener] of [
      [{}, tx.runStream],
      [{ isReadOnly: true }, snapshot.runStream],
    ] as const) {
      const opened = (await internals.begin.call(db, native, options)) as {
        stream(sql: string): AsyncIterable<unknown>;
      };
      const rows = opened.stream('SELECT 1');
      await testTool.settle(20);
      assert.equal(opener.mock.calls.length, 0);
      await assert.rejects(
        async () => {
          for await (const row of rows) {
            assert.ok(row);
          }
        },
        (e: unknown) => {
          assert.equal(e, unavailable);
          return true;
        },
      );
      assert.equal(opener.mock.calls.length, 1);
    }
  });
});

describe('sealed fields', () => {
  test('[newsql-t58] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlSpannerConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, [
      'credentialsJson',
      'database',
      'dialect',
      'emulatorHost',
      'impersonateServiceAccount',
      'insecure',
      'instance',
      'projectId',
    ]);
  });
});

describe('only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  test('[newsql-t59] a connection created or attached by the code of another package is refused; the application may', () => {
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
        () => attachHere(NewsqlSpanner.create('lent').configure({ instance: 'i', database: 'd' })),
        testMatch.error({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      assert.equal(
        NewsqlSpanner.create('own').configure({ instance: 'i', database: 'd' }).attach().name,
        'own',
      );
    } finally {
      packageGuard.$testReset('@test/newsql-attacher');
    }
  });
});

describe('parameter types', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** The statement the driver gives the library for these parameters. */
  const statementOf = (params?: object): Record<string, unknown> => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as {
      _statementOf(sql: string, params?: object): Record<string, unknown>;
    };
    return internals._statementOf('SELECT 1', params);
  };

  test('[newsql-t60] a null or undefined value is a STRING NULL; the library infers the other types', () => {
    const statement = statementOf({ id: 7, name: 'Ada', age: null, note: undefined });
    testMatch.same(statement['params'], { id: 7, name: 'Ada', age: null, note: null });
    testMatch.same(statement['types'], { age: 'string', note: 'string' });
  });

  test('[newsql-t61] a NewsqlSpannerParam sends its value with its type', () => {
    const statement = statementOf({
      age: new NewsqlSpannerParam(null, 'int64'),
      day: new NewsqlSpannerParam('2026-11-14', 'date'),
      tags: new NewsqlSpannerParam(undefined, { type: 'array', child: 'int64' }),
    });
    testMatch.same(statement['params'], { age: null, day: '2026-11-14', tags: null });
    testMatch.same(statement['types'], {
      age: 'int64',
      day: 'date',
      tags: { type: 'array', child: 'int64' },
    });
  });

  test('[newsql-t62] an empty array or one of nulls is an ARRAY<STRING>', () => {
    const statement = statementOf({ none: [], nulls: [null, undefined], ids: [1, null] });
    testMatch.same(statement['params'], { none: [], nulls: [null, null], ids: [1, null] });
    testMatch.same(statement['types'], {
      none: { type: 'array', child: 'string' },
      nulls: { type: 'array', child: 'string' },
    });
  });

  test('[newsql-t63] a statement without parameters has no types', () => {
    const statement = statementOf();
    assert.ok(!('params' in statement));
    assert.ok(!('types' in statement));
  });

  test('[newsql-t64] an unknown type name, or an array of arrays, is a DeveloperError', () => {
    const typeOf = (type: unknown): NewsqlSpannerType => type as NewsqlSpannerType;
    for (const type of [
      'integer',
      'INT64',
      { type: 'array', child: 'varchar' },
      { type: 'array', child: { type: 'array', child: 'int64' } },
      { type: 'struct' },
    ]) {
      assert.throws(
        () => new NewsqlSpannerParam(null, typeOf(type)),
        testMatch.error({ code: 'leyyo.sql.spanner.unknown-type' }),
        JSON.stringify(type),
      );
    }
    testMatch.same(new NewsqlSpannerParam(null, { type: 'array', child: 'timestamp' }).type, {
      type: 'array',
      child: 'timestamp',
    });
  });
});

describe.skipIf(emulator === undefined)('null parameters on the emulator', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-spanner',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  const TABLE = `leyyo_null_params_${String(process.pid)}_${String(Date.now())}`;
  let db: NewsqlSpanner;

  beforeAll(async () => {
    await prepare();
    db = NewsqlSpanner.create('nulls')
      .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
      .attach();
    await db.connect();
    await db.execute(`DROP TABLE ${TABLE}`).catch(() => undefined);
    await db.execute(
      `CREATE TABLE ${TABLE} (id INT64 NOT NULL, i INT64, s STRING(100), ts TIMESTAMP, d DATE, ` +
        `b BOOL, f FLOAT64, j JSON, a ARRAY<INT64>) PRIMARY KEY (id)`,
    );
  }, 120_000);

  afterAll(async () => {
    await db.execute(`DROP TABLE ${TABLE}`).catch(() => undefined);
    await db.close();
    sqls.$testReset();
  }, 120_000);

  /** The row of an id. */
  const rowOf = async (id: number): Promise<Record<string, unknown> | undefined> =>
    (await db.execute(`SELECT * FROM ${TABLE} WHERE id = @id`, { id })).rows[0];

  test('[newsql-t65] a null goes into nullable STRING, TIMESTAMP and DATE columns as it is', async () => {
    await db.execute(`INSERT INTO ${TABLE} (id, s, ts, d) VALUES (@id, @s, @ts, @d)`, {
      id: 1,
      s: null,
      ts: null,
      d: undefined,
    });
    testMatch.like(await rowOf(1), { s: null, ts: null, d: null });
  });

  test('[newsql-t66] a null of another type is refused as a STRING; the given type lets it in', async () => {
    await assert.rejects(
      db.execute(`INSERT INTO ${TABLE} (id, i) VALUES (@id, @i)`, { id: 2, i: null }),
      SqlQueryError,
    );
    await db.execute(`INSERT INTO ${TABLE} (id, i, b, f, j, a) VALUES (@id, @i, @b, @f, @j, @a)`, {
      id: 2,
      i: new NewsqlSpannerParam(null, 'int64'),
      b: new NewsqlSpannerParam(null, 'bool'),
      f: new NewsqlSpannerParam(null, 'float64'),
      j: new NewsqlSpannerParam(null, 'json'),
      a: new NewsqlSpannerParam(null, { type: 'array', child: 'int64' }),
    });
    testMatch.like(await rowOf(2), { i: null, b: null, f: null, j: null, a: null });
  });

  test('[newsql-t67] typed nulls set columns back to NULL in an update, a transaction and a batch', async () => {
    await db.execute(`INSERT INTO ${TABLE} (id, i, s) VALUES (@id, @i, @s)`, {
      id: 3,
      i: 30,
      s: 'x',
    });
    await db.execute(`UPDATE ${TABLE} SET i = @i, s = @s WHERE id = @id`, {
      id: 3,
      i: new NewsqlSpannerParam(null, 'int64'),
      s: null,
    });
    testMatch.like(await rowOf(3), { i: null, s: null });
    await db.transaction(async (tx) => {
      await tx.execute(`INSERT INTO ${TABLE} (id, i) VALUES (@id, @i)`, {
        id: 4,
        i: new NewsqlSpannerParam(undefined, 'int64'),
      });
    });
    testMatch.like(await rowOf(4), { i: null });
    await db.batch(`INSERT INTO ${TABLE} (id, s) VALUES (@id, @s)`, [
      { id: 5, s: null },
      { id: 6, s: 'y' },
    ]);
    testMatch.like(await rowOf(5), { s: null });
  });

  test('[newsql-t68] a typed value and a STRING NULL in a condition', async () => {
    const { rows } = await db.execute(
      `SELECT id FROM ${TABLE} WHERE d = @d OR i IS NOT DISTINCT FROM @i ORDER BY id`,
      { d: new NewsqlSpannerParam('2026-11-14', 'date'), i: new NewsqlSpannerParam(null, 'int64') },
    );
    assert.ok(rows.map((r) => Number(r['id'])).includes(2));
  });
});

describe.skipIf(emulator === undefined)('the client of a read-only transaction', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-spanner',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  let db: NewsqlSpanner;

  beforeAll(async () => {
    await prepare();
    db = NewsqlSpanner.create('snapshot-native')
      .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
      .attach();
    await db.connect();
  }, 120_000);

  afterAll(async () => {
    await db.close();
    sqls.$testReset();
  }, 120_000);

  test('[newsql-t143] activeNative of a read-only transaction is its snapshot, which reads', async () => {
    const rows = await db.transaction(
      async () => {
        const snapshot = db.activeNative();
        assert.ok(snapshot !== undefined);
        // A snapshot has no DML; a read-write transaction gives a Transaction, which has.
        assert.ok(!('runUpdate' in snapshot));
        const [found] = await snapshot.run({ sql: 'SELECT 1 AS one', json: true });
        return found;
      },
      { isReadOnly: true },
    );
    testMatch.same(rows, [{ one: 1 }]);
    assert.equal(db.activeNative(), undefined);
  });
});

describe('settings out of range', () => {
  afterEach(() => {
    sqls.$testReset();
    config.$testReset();
  });

  test('[newsql-t69] a time outside 0..2147483647 ms, a fraction or a negative count is refused in the options and at the config load', () => {
    for (const options of [
      { statementTimeoutMs: -1 },
      { schemaTimeoutMs: 2_147_483_648 },
      { acquireTimeoutMs: 1.5 },
      { cancelTimeoutMs: Number.POSITIVE_INFINITY },
    ]) {
      assert.throws(
        () =>
          NewsqlSpanner.create('bad')
            .configure({ ...{ instance: 'i', database: 'd' }, ...options })
            .attach(),
        testMatch.error({ code: 'leyyo.sql.invalid-options' }),
        JSON.stringify(options),
      );
      sqls.$testReset();
    }
    assert.ok(
      NewsqlSpanner.create('edge')
        .configure({
          ...{ instance: 'i', database: 'd' },
          ...{ statementTimeoutMs: 0, schemaTimeoutMs: 2_147_483_647 },
        })
        .attach(),
    );
    config.load({
      sources: [
        testTool.source(
          {
            ...{ NEWSQL_SPANNER_INSTANCE: 'i', NEWSQL_SPANNER_DATABASE: 'd' },
            NEWSQL_SPANNER_STATEMENT_TIMEOUT_MS: '2147483648',
          },
          'env',
        ),
      ],
    });
    assert.throws(() => config.get(NewsqlSpannerConfig));
  });
});

describe.skipIf(emulator === undefined)('migrations', () => {
  vitestKit.useRealRun({
    package: '@leyyo/newsql-spanner',
    target: 'Cloud Spanner emulator (gcr.io/cloud-spanner-emulator/emulator:latest)',
    kind: 'emulator',
  });
  beforeAll(prepare, 60_000);

  afterEach(() => {
    sqls.$testReset();
    locks.$testReset();
  });

  test('[newsql-t70] Spanner: the lock of @leyyo/lock, schema changes outside transactions; files and steps in code run once (one run on the emulator)', async () => {
    // Spanner has no lock of its own: its migrations hold migrateLock of @leyyo/migrate, in the
    // lock store the application attaches.
    locks.attachMemory();
    const db = NewsqlSpanner.create(`migrate-${String(Date.now())}`)
      .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
      .attach();
    await db.connect();
    try {
      await migrateCheck(db, {
        create: (t) =>
          `CREATE TABLE ${t} (id INT64 NOT NULL, name STRING(100) NOT NULL) PRIMARY KEY (id)`,
        insert: (t, id, name) => `INSERT INTO ${t} (id, name) VALUES (${String(id)}, '${name}')`,
        drop: (t) => `DROP TABLE ${t}`,
        dropHistory: ['DROP TABLE leyyo_migrations'],
        oneRun: 'the emulator runs one schema change or read-write transaction at a time',
      });
    } finally {
      await db.close();
    }
  }, 180_000);
});

describe('credentials', () => {
  afterEach(() => {
    sqls.$testReset();
    config.$testReset();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** Connects without a server and tells whether the credentials of @leyyo/cloud-gcp were asked. */
  const askedOf = async (
    options: Record<string, unknown>,
    native: Record<string, unknown> = {},
  ): Promise<boolean> => {
    // No server: the statement and the closes (which end the sessions) are left out.
    vi.spyOn(spanner.Database.prototype, 'run').mockResolvedValue([[]] as never);
    vi.spyOn(spanner.Database.prototype, 'close').mockResolvedValue(undefined as never);
    vi.spyOn(spanner.Spanner.prototype, 'close').mockReturnValue(undefined);
    // A new database opens a multiplexed session in the background; without a server its gRPC
    // stub would ask Google for default credentials and reject outside the test. It never starts.
    vi.spyOn(
      spanner.Spanner.prototype as unknown as { prepareGapicRequest_: () => void },
      'prepareGapicRequest_',
    ).mockReturnValue(undefined);
    const authOf = vi.spyOn(gcpCredentials, 'authOf').mockResolvedValue({
      getClient: () => Promise.resolve({ getRequestHeaders: () => Promise.resolve(new Headers()) }),
    } as unknown as Awaited<ReturnType<typeof gcpCredentials.authOf>>);
    authOf.mockClear();
    const db = NewsqlSpanner.create(`c${String(Math.random()).slice(2)}`)
      .configure({ projectId: 'velo', instance: 'i', database: 'd', ...options })
      .native(native)
      .attach();
    await db.connect();
    await db.close();
    return authOf.mock.calls.length > 0;
  };

  test('[newsql-t71] the credential fields of @leyyo/cloud-gcp are read under NEWSQL_SPANNER_*', () => {
    vi.stubEnv('NEWSQL_SPANNER_INSTANCE', 'i');
    vi.stubEnv('NEWSQL_SPANNER_DATABASE', 'd');
    vi.stubEnv('NEWSQL_SPANNER_CREDENTIALS_JSON', '{"type":"service_account"}');
    vi.stubEnv('NEWSQL_SPANNER_IMPERSONATE_SERVICE_ACCOUNT', 'sql@velo.iam.gserviceaccount.com');
    const db = NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach();
    config.load({ sources: [envSource()] });
    testMatch.like(db.$leyyo.options(), {
      credentialsJson: '{"type":"service_account"}',
      impersonateServiceAccount: 'sql@velo.iam.gserviceaccount.com',
    });
  });

  test('[newsql-t72] asks @leyyo/cloud-gcp only with a source, never with a login of .native(...) or on the emulator', async () => {
    vi.stubEnv('SPANNER_EMULATOR_HOST', undefined);
    const source = { impersonateServiceAccount: 'sql@velo.iam.gserviceaccount.com' };
    assert.equal(await askedOf({}), false);
    assert.equal(await askedOf(source), true);
    const own = { getRequestHeaders: () => Promise.resolve(new Headers()) };
    assert.equal(await askedOf(source, { authClient: own }), false);
    vi.stubEnv('SPANNER_EMULATOR_HOST', 'localhost:9010');
    assert.equal(await askedOf(source), false);
  });

  test('[newsql-t73] credentials that are not a JSON object fail at connect', async () => {
    vi.stubEnv('SPANNER_EMULATOR_HOST', undefined);
    const db = NewsqlSpanner.create('bad-json')
      .configure({ instance: 'i', database: 'd', credentialsJson: 'not json' })
      .attach();
    const error = await testTool.rejectionOf(db.connect());
    assert.match(JSON.stringify(error), /leyyo\.cloud\.gcp\.invalid-credentials/);
  });
});
