import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { DeveloperError } from '@leyyo/core';
import {
  SqlAuthenticationError,
  SqlConstraintError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlQueryError,
  SqlUnavailableError,
  sqls,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { NewsqlSpanner, spanner } from '@leyyo/newsql-spanner';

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
      [6, SqlConstraintError],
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
    expect(fk).toBeInstanceOf(SqlConstraintError);
    expect(fk.params).toMatchObject({ constraint: 'fk_order' });
    expect(
      db.mapError(grpcError(9, 'Cannot specify a null value for column: name')),
    ).toBeInstanceOf(SqlConstraintError);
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
});
