import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  config,
  envSource,
  packageGuard,
  registry,
  Sealed,
  ServiceUnavailableError,
} from '@leyyo/core';
import { testTool } from '@leyyo/core/testing';
import {
  SqlDuplicateError,
  SqlDatabaseError,
  SqlDeadlockError,
  SqlTimeoutError,
  SqlUnavailableError,
  sqls,
  type SqlServerOptions,
} from '@leyyo/sql';
import { sqlSuite } from '@leyyo/sql/testing';
import { SqlPostgres } from '@leyyo/sql-postgres';
import { NewsqlYugabytedb, NewsqlYugabytedbConfig } from '@leyyo/newsql-yugabytedb';
import '@leyyo/newsql-yugabytedb/knex';
import { knexes, SqlKnex, SqlKnexHost, sqlKnexTypes } from '@leyyo/sql-knex';
import { attachHere, createHere } from './fixtures/attacher.ts';

// Runs against a real server when NEWSQL_YUGABYTEDB_HOST is set, with the other NEWSQL_YUGABYTEDB_* keys of
// its config; skipped otherwise.
const isSet = testTool.envOf('NEWSQL_YUGABYTEDB')['host'] !== undefined;

/** The parent's `open`, which the port tests watch instead of connecting. */
interface Opener {
  open(options: { readonly port?: number | undefined }): Promise<unknown>;
}

const SQL: SqlServerOptions = { host: 'localhost', database: 'x', user: 'x', password: 'x' };

describe.skipIf(!isSet)('[2] YugabyteDB server', () => {
  beforeAll(() => {
    config.load({ sources: [envSource()] });
  });

  sqlSuite(2, {
    // The suite names its connections; the values come from the loaded config.
    attach: (name) =>
      NewsqlYugabytedb.create(name).configure(config.get(NewsqlYugabytedbConfig)).attach(),
    dialect: {
      create: (t) => `CREATE TABLE ${t} (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE)`,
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

  it('[3.1.1] is a PostgreSQL connection of its own tech, in the pool of @leyyo/sql', () => {
    const db = NewsqlYugabytedb.create('yb').configure(SQL).attach();
    expect(db).toBeInstanceOf(NewsqlYugabytedb);
    expect(db.tech).toBe('yugabytedb');
    expect(sqls.get(NewsqlYugabytedb, 'yb')).toBe(db);
    expect(sqls.get(SqlPostgres, 'yb')).toBe(db);
  });

  it('[3.1.2] connects to port 5433 when none is given', async () => {
    const open = vi
      .spyOn(SqlPostgres.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlYugabytedb.create().configure(SQL).attach();
      await db.connect().catch(() => undefined);
      expect(open.mock.calls[0]?.[0].port).toBe(5433);
    } finally {
      open.mockRestore();
    }
  });

  it('[3.1.3] a port of .native(...) is kept', async () => {
    const open = vi
      .spyOn(SqlPostgres.prototype as unknown as Opener, 'open')
      .mockRejectedValue(new Error('stop'));
    try {
      const db = NewsqlYugabytedb.create().configure(SQL).native({ port: 1 }).attach();
      await db.connect().catch(() => undefined);
      expect(open.mock.calls[0]?.[0].port).toBeUndefined();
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
  const pgError = (message: string, code: string): Error =>
    Object.assign(new Error(message), { code });

  it('[3.2.1] internal errors of DocDB to retry are SqlDeadlockError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Restart read required at: { read: ... }',
      'Operation failed. Try again',
      'Transaction 1234 conflicts with higher priority transaction: 5678',
      'Transaction aborted: kAborted',
    ]) {
      expect(db.mapError(pgError(message, 'XX000')), message).toBeInstanceOf(SqlDeadlockError);
    }
  });

  it('[3.2.2] internal errors of an unreachable tablet are SqlUnavailableError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    expect(db.mapError(pgError('Leader not ready to serve requests', 'XX000'))).toBeInstanceOf(
      SqlUnavailableError,
    );
    expect(db.mapError(pgError('something else', 'XX000'))).toBeInstanceOf(SqlDatabaseError);
  });

  it('[3.2.3] keeps the codes of PostgreSQL', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    expect(db.mapError(pgError('serialize', '40001'))).toBeInstanceOf(SqlDeadlockError);
    expect(db.mapError(pgError('duplicate', '23505'))).toBeInstanceOf(SqlDuplicateError);
  });
  it('[3.2.4] an outcome that is not known (expired, ambiguous) is never SqlDeadlockError', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Transaction 1234 expired or aborted by a conflict',
      'Transaction expired: 1234',
      'Operation expired: Try again',
      'Commit outcome is ambiguous',
    ]) {
      expect(db.mapError(pgError(message, 'XX000')), message).not.toBeInstanceOf(SqlDeadlockError);
    }
  });

  it('[3.2.5] a DocDB call that timed out is SqlTimeoutError, which leaves the connection up', () => {
    const db = NewsqlYugabytedb.create().configure(SQL).attach();
    for (const message of [
      'Timed out: Read RPC timed out after 60.000s',
      'Perform RPC timed out',
    ]) {
      const error = db.mapError(pgError(message, 'XX000'));
      expect(error, message).toBeInstanceOf(SqlTimeoutError);
      expect(error, message).not.toBeInstanceOf(ServiceUnavailableError);
    }
    // A network error of a tablet server stays unavailable.
    expect(db.mapError(pgError('Network error: connection refused', 'XX000'))).toBeInstanceOf(
      SqlUnavailableError,
    );
  });
});

describe('[3.3] knex', () => {
  afterEach(async () => {
    await new SqlKnexHost().close();
    knexes.$testReset();
    sqls.$testReset();
  });

  it('[3.3.1] importing /knex registers the type of the knexes', async () => {
    const entry = sqlKnexTypes.find('yugabytedb');
    expect(entry?.packageName).toBe('@leyyo/newsql-yugabytedb');
    expect(await entry?.load()).toBe(NewsqlYugabytedb);
    const kx = SqlKnex.create('yugabytedb').configure('yugabytedb', SQL).attach();
    expect(kx.type).toBe('yugabytedb');
  });

  it.skipIf(!isSet)('[3.3.2] runs on a connection of its own, read from the config', async () => {
    config.load({ sources: [envSource()] });
    const kx = SqlKnex.create().configure('yugabytedb').attach();
    await new SqlKnexHost().resolve();
    expect(kx.isOwned).toBe(true);
    const rows: unknown = await kx.native.raw('SELECT 1 AS one');
    expect(rows).toBeDefined();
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

  it('[3.4.1] a conflict runs the work once by default; retries runs it again', async () => {
    const db = offline(NewsqlYugabytedb.create().configure(SQL).attach());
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
});

describe('[3.5] sealed fields', () => {
  it('[3.5.1] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlYugabytedbConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    expect(sealed).toEqual(['database', 'host', 'password', 'port', 'ssl', 'user']);
  });
});

describe('[3.6] only the application attaches', () => {
  afterEach(() => {
    sqls.$testReset();
  });

  it('[3.6.1] a connection created or attached by the code of another package is refused; the application may', () => {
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
        attachHere(
          NewsqlYugabytedb.create('lent').configure({ host: 'db', database: 'd', user: 'u' }),
        ),
      ).toThrow(expect.objectContaining({ code: 'leyyo.core.pool.attach-from-package' }));
      sqls.$testReset();
      expect(
        NewsqlYugabytedb.create('own').configure({ host: 'db', database: 'd', user: 'u' }).attach()
          .name,
      ).toBe('own');
    } finally {
      packageGuard.$testReset('@test/newsql-attacher');
    }
  });
});
