import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeveloperError, packageGuard, registry, Sealed } from '@leyyo/core';
import {
  SqlAuthenticationError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlDuplicateError,
  SqlIntegrityError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { NewsqlSpanner, NewsqlSpannerConfig, spanner } from '@leyyo/newsql-spanner';
import { attachHere, createHere } from './fixtures/attacher.ts';

// Runs against the emulator when SPANNER_EMULATOR_HOST is set (host:port, read by the library
// itself); the suite creates the instance and the database it needs. Skipped otherwise.
const emulator = process.env['SPANNER_EMULATOR_HOST'];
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

/** The marker of a null name in the statements of the suite; see its `insert`. */
const NULL_NAME = '<null>';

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
      // Spanner refuses an untyped NULL parameter (INVALID_ARGUMENT: "Type code must be
      // specified") and the driver passes no parameter types, so a null name travels as a marker
      // that NULLIF turns into a STRING NULL; the NOT NULL column then refuses it as a database
      // would ([2.2.4]).
      insert: (t) => `INSERT INTO ${t} (id, name) VALUES (@id, NULLIF(@name, '${NULL_NAME}'))`,
      selectAll: (t) => `SELECT id, name FROM ${t} ORDER BY id`,
      rename: (t) => `UPDATE ${t} SET name = @name WHERE id = @id`,
      // The suite passes null for [2.2.4], though the type says string.
      params: (id, name: string | null) => ({ id, name: name ?? NULL_NAME }),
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
      [4, SqlUnavailableError],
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
    const failed = await db
      .transaction(
        () => {
          runs++;
          // ABORTED of another Google client inside the work.
          return Promise.reject(Object.assign(new Error('other client aborted'), { code: 10 }));
        },
        { retries: 3 },
      )
      .catch((e: unknown) => e);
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
    ).rejects.toThrow(SqlUnavailableError);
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
