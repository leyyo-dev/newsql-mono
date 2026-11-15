import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  DeveloperError,
  packageGuard,
  registry,
  Sealed,
  ServiceUnavailableError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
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
import { sqlSuite } from '@leyyo/sql/testing';
import {
  NewsqlSpanner,
  NewsqlSpannerConfig,
  NewsqlSpannerParam,
  spanner,
  type NewsqlSpannerType,
} from '@leyyo/newsql-spanner';
import { attachHere, createHere } from './fixtures/attacher.ts';

// Runs against the emulator when SPANNER_EMULATOR_HOST is set (host:port, read by the library
// itself); the suite creates the instance and the database it needs. Skipped otherwise.
const emulator = testTool.envOf('SPANNER_EMULATOR')['host'];
if (emulator !== undefined) {
  // Off Google Cloud the auth library looks for its metadata server on every call and waits for
  // it to time out; the emulator needs no credentials.
  process.env['METADATA_SERVER_DETECTION'] = 'none';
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

describe.skipIf(emulator === undefined)('[2] Spanner emulator', () => {
  beforeAll(prepare, 60_000);

  sqlSuite(2, {
    attach: (name) =>
      NewsqlSpanner.create(name)
        .configure({ projectId: PROJECT, instance: INSTANCE, database: DATABASE })
        .attach(),
    dialect: {
      create: (t) =>
        `CREATE TABLE ${t} (id INT64 NOT NULL, name STRING(100) NOT NULL) PRIMARY KEY (id)`,
      drop: (t) => `DROP TABLE ${t}`,
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (@id, @name)`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = @name WHERE id = @id`,
      // [2.2.4] passes a null name: the driver sends it as a STRING NULL.
      params: (id, name) => ({ id, name }),
      readOnly: 'refuses-writes',
    },
  });
});

describe('[3.1] setup', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.1.1] is a connection of @leyyo/sql', () => {
    const db = NewsqlSpanner.create('sp').configure({ instance: 'i', database: 'd' }).attach();
    expect(db.tech).toBe('spanner');
    expect(sqls.get(NewsqlSpanner, 'sp')).toBe(db);
  });

  it('[3.1.2] refuses positional parameters', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const run = (
      db as unknown as {
        run: (native: unknown, sql: string, params: unknown) => Promise<unknown>;
      }
    ).run.bind(db);
    await expect(run({}, 'SELECT @p', [1])).rejects.toThrow(DeveloperError);
  });
});

describe('[3.2] error mapping', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  /** An error as gRPC gives it. */
  const grpcError = (code: number, message = 'spanner failed'): Error =>
    Object.assign(new Error(message), { code });

  it('[3.2.1] maps gRPC status codes', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const cases: [number, unknown][] = [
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
      expect(db.mapError(grpcError(code)), String(code)).toBeInstanceOf(cls);
    }
  });

  it('[3.2.2] a failed precondition is a constraint only when the message names one', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const fk = db.mapError(grpcError(9, 'Foreign key constraint `fk_order` is violated'));
    expect(fk).toBeInstanceOf(SqlIntegrityError);
    expect(fk.params).toMatchObject({ constraint: 'fk_order' });
    expect(
      db.mapError(grpcError(9, 'Cannot specify a null value for column: name')),
    ).toBeInstanceOf(SqlIntegrityError);
    expect(db.mapError(grpcError(9, 'Schema change failed'))).toBeInstanceOf(SqlQueryError);
    const unique = db.mapError(
      grpcError(6, 'Unique index violation on index uq_name at index key'),
    );
    expect(unique.params).toMatchObject({ constraint: 'uq_name' });
  });

  it('[3.2.3] missing credentials are SqlAuthenticationError', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    expect(db.mapError(new Error('Could not load the default credentials.'))).toBeInstanceOf(
      SqlAuthenticationError,
    );
  });

  it('[3.2.4] a taken key is SqlDuplicateError, a failed null, foreign key or check rule SqlIntegrityError, both with the constraint', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const unique = db.mapError(
      grpcError(6, 'Unique index violation on index uq_name at index key'),
    );
    expect(unique).toBeInstanceOf(SqlDuplicateError);
    expect(unique.params).toMatchObject({ constraint: 'uq_name' });
    const check = db.mapError(grpcError(11, 'Check constraint `ck_qty` is violated for key'));
    expect(check).toBeInstanceOf(SqlIntegrityError);
    expect(check.params).toMatchObject({ constraint: 'ck_qty' });
    const missing = db.mapError(grpcError(9, 'Cannot specify a null value for column: name'));
    expect(missing).toBeInstanceOf(SqlIntegrityError);
    expect(missing.params).not.toHaveProperty('constraint');
    // A query error names no constraint, even when its message looks like one.
    expect(
      db.mapError(grpcError(3, 'check constraint `ck_qty` is malformed')).params,
    ).not.toHaveProperty('constraint');
  });

  it('[3.2.5] a slow, cancelled or busy statement leaves the connection up: timeout and quota, never unavailable', () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const cases: [number, unknown][] = [
      [4, SqlTimeoutError], // DEADLINE_EXCEEDED
      [1, SqlTimeoutError], // CANCELLED
      [8, NewsqlQuotaError], // RESOURCE_EXHAUSTED
    ];
    for (const [code, cls] of cases) {
      const error = db.mapError(grpcError(code), 'execute');
      expect(error, String(code)).toBeInstanceOf(cls);
      expect(error, String(code)).not.toBeInstanceOf(ServiceUnavailableError);
      expect(error.params['op'], String(code)).toBe('execute');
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
  run(native: unknown, sql: string, params?: unknown): Promise<unknown>;
  begin(native: unknown, options: object): Promise<unknown>;
}

describe('[3.3] transactions', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.3.1] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach());
    let runs = 0;
    const work = (): Promise<never> => {
      runs++;
      return Promise.reject(new SqlDeadlockError({ database: db.name, op: 'test' }));
    };
    await expect(db.transaction(work)).rejects.toThrow(SqlDeadlockError);
    expect(runs).toBe(1);
    runs = 0;
    await expect(db.transaction(work, { retries: 1 })).rejects.toThrow(SqlDeadlockError);
    expect(runs).toBe(2);
  });

  it('[3.3.2] an ABORTED the work throws itself is no conflict and never runs it again', async () => {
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
    expect(runs).toBe(1);
    expect(failed).not.toBeInstanceOf(SqlDeadlockError);
  });

  it('[3.3.3] a transaction whose begin fails is ended, so its session goes back', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const tx = {
      begin: vi.fn(() => Promise.reject(new Error('begin failed'))),
      end: vi.fn(),
    };
    const native = { getTransaction: () => Promise.resolve([tx]) };
    const internals = db as unknown as Internals;
    await expect(internals.begin.call(db, native, {})).rejects.toThrow('begin failed');
    expect(tx.end).toHaveBeenCalledTimes(1);
  });

  it('[3.3.4] the statement timeout bounds the retries of a DML and the wait for a schema change', async () => {
    const db = NewsqlSpanner.create().configure({ instance: 'i', database: 'd' }).attach();
    const internals = db as unknown as Internals;
    internals._timeoutMs = 50;
    const runTransactionAsync = vi.fn<(options: object, work: unknown) => Promise<unknown>>(() =>
      Promise.resolve({ rows: [], affected: 1 }),
    );
    const native = {
      runTransactionAsync,
      // A schema change that never ends.
      updateSchema: () => Promise.resolve([{ promise: () => new Promise(() => undefined) }]),
    };
    await internals.run.call(db, native, 'UPDATE t SET a = 1 WHERE id = 1');
    expect(runTransactionAsync.mock.calls[0]?.[0]).toEqual({ timeout: 50 });
    await expect(
      internals.run.call(db, native, 'CREATE TABLE t (id INT64) PRIMARY KEY (id)'),
    ).rejects.toThrow(SqlTimeoutError);
  });
});

describe('[3.4] sealed fields', () => {
  it('[3.4.1] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlSpannerConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    expect(sealed).toEqual(['database', 'instance', 'projectId']);
  });
});

describe('[3.5] only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.5.1] a connection created or attached by the code of another package is refused; the application may', () => {
    packageGuard.register(
      '@test/newsql-attacher',
      new URL('./fixtures/attacher.ts', import.meta.url).href,
    );
    try {
      expect(() => createHere('from-lib')).toThrow(
        expect.objectContaining({ code: 'leyyo.core.pool.attach-from-package' }),
      );
      sqls.$testReset();
      expect(() =>
        attachHere(NewsqlSpanner.create('lent').configure({ instance: 'i', database: 'd' })),
      ).toThrow(expect.objectContaining({ code: 'leyyo.core.pool.attach-from-package' }));
      sqls.$testReset();
      expect(
        NewsqlSpanner.create('own').configure({ instance: 'i', database: 'd' }).attach().name,
      ).toBe('own');
    } finally {
      packageGuard.$testReset('@test/newsql-attacher');
    }
  });
});

describe('[3.6] parameter types', () => {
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

  it('[3.6.1] a null or undefined value is a STRING NULL; the library infers the other types', () => {
    const statement = statementOf({ id: 7, name: 'Ada', age: null, note: undefined });
    expect(statement['params']).toEqual({ id: 7, name: 'Ada', age: null, note: null });
    expect(statement['types']).toEqual({ age: 'string', note: 'string' });
  });

  it('[3.6.2] a NewsqlSpannerParam sends its value with its type', () => {
    const statement = statementOf({
      age: new NewsqlSpannerParam(null, 'int64'),
      day: new NewsqlSpannerParam('2026-11-14', 'date'),
      tags: new NewsqlSpannerParam(undefined, { type: 'array', child: 'int64' }),
    });
    expect(statement['params']).toEqual({ age: null, day: '2026-11-14', tags: null });
    expect(statement['types']).toEqual({
      age: 'int64',
      day: 'date',
      tags: { type: 'array', child: 'int64' },
    });
  });

  it('[3.6.3] an empty array or one of nulls is an ARRAY<STRING>', () => {
    const statement = statementOf({ none: [], nulls: [null, undefined], ids: [1, null] });
    expect(statement['params']).toEqual({ none: [], nulls: [null, null], ids: [1, null] });
    expect(statement['types']).toEqual({
      none: { type: 'array', child: 'string' },
      nulls: { type: 'array', child: 'string' },
    });
  });

  it('[3.6.4] a statement without parameters has no types', () => {
    const statement = statementOf();
    expect(statement).not.toHaveProperty('params');
    expect(statement).not.toHaveProperty('types');
  });

  it('[3.6.5] an unknown type name, or an array of arrays, is a DeveloperError', () => {
    const typeOf = (type: unknown): NewsqlSpannerType => type as NewsqlSpannerType;
    for (const type of [
      'integer',
      'INT64',
      { type: 'array', child: 'varchar' },
      { type: 'array', child: { type: 'array', child: 'int64' } },
      { type: 'struct' },
    ]) {
      expect(() => new NewsqlSpannerParam(null, typeOf(type)), JSON.stringify(type)).toThrow(
        expect.objectContaining({ code: 'leyyo.sql.spanner.unknown-type' }),
      );
    }
    expect(new NewsqlSpannerParam(null, { type: 'array', child: 'timestamp' }).type).toEqual({
      type: 'array',
      child: 'timestamp',
    });
  });
});

describe.skipIf(emulator === undefined)('[3.7] null parameters on the emulator', () => {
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

  it('[3.7.1] a null goes into nullable STRING, TIMESTAMP and DATE columns as it is', async () => {
    await db.execute(`INSERT INTO ${TABLE} (id, s, ts, d) VALUES (@id, @s, @ts, @d)`, {
      id: 1,
      s: null,
      ts: null,
      d: undefined,
    });
    expect(await rowOf(1)).toMatchObject({ s: null, ts: null, d: null });
  });

  it('[3.7.2] a null of another type is refused as a STRING; the given type lets it in', async () => {
    await expect(
      db.execute(`INSERT INTO ${TABLE} (id, i) VALUES (@id, @i)`, { id: 2, i: null }),
    ).rejects.toThrow(SqlQueryError);
    await db.execute(`INSERT INTO ${TABLE} (id, i, b, f, j, a) VALUES (@id, @i, @b, @f, @j, @a)`, {
      id: 2,
      i: new NewsqlSpannerParam(null, 'int64'),
      b: new NewsqlSpannerParam(null, 'bool'),
      f: new NewsqlSpannerParam(null, 'float64'),
      j: new NewsqlSpannerParam(null, 'json'),
      a: new NewsqlSpannerParam(null, { type: 'array', child: 'int64' }),
    });
    expect(await rowOf(2)).toMatchObject({ i: null, b: null, f: null, j: null, a: null });
  });

  it('[3.7.3] typed nulls set columns back to NULL in an update, a transaction and a batch', async () => {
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
    expect(await rowOf(3)).toMatchObject({ i: null, s: null });
    await db.transaction(async (tx) => {
      await tx.execute(`INSERT INTO ${TABLE} (id, i) VALUES (@id, @i)`, {
        id: 4,
        i: new NewsqlSpannerParam(undefined, 'int64'),
      });
    });
    expect(await rowOf(4)).toMatchObject({ i: null });
    await db.batch(`INSERT INTO ${TABLE} (id, s) VALUES (@id, @s)`, [
      { id: 5, s: null },
      { id: 6, s: 'y' },
    ]);
    expect(await rowOf(5)).toMatchObject({ s: null });
  });

  it('[3.7.4] a typed value and a STRING NULL in a condition', async () => {
    const { rows } = await db.execute(
      `SELECT id FROM ${TABLE} WHERE d = @d OR i IS NOT DISTINCT FROM @i ORDER BY id`,
      { d: new NewsqlSpannerParam('2026-11-14', 'date'), i: new NewsqlSpannerParam(null, 'int64') },
    );
    expect(rows.map((r) => Number(r['id']))).toContain(2);
  });
});
