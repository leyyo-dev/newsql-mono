import { SqlDeadlockError, SqlUnavailableError, type SqlErrorClass } from '@leyyo/sql';
import { PostgresDatabase, PostgresSetup, type PostgresSetupOptions } from '@leyyo/sql-postgres';

/** The port of CockroachDB's SQL interface. */
const DEFAULT_PORT = 26257;

/** SQLSTATE codes of CockroachDB that PostgreSQL does not have, or maps otherwise. */
const CODES: Readonly<Record<string, SqlErrorClass>> = {
  // A transaction to retry: a serialization failure, `RETRY_WRITE_TOO_OLD`, ... ("restart
  // transaction"); the same class as in PostgreSQL, kept here to name it.
  '40001': SqlDeadlockError,
  // StatementCompletionUnknown: the connection broke while the statement ran, so it may or may
  // not have been committed (an ambiguous result).
  '40003': SqlUnavailableError,
  // A node is draining or a range has no lease yet.
  '57P01': SqlUnavailableError,
  '58C01': SqlUnavailableError,
};

/** The setup of `CockroachDatabase`: `.sql(...)`, `.pg(...)`, `.attach()`. */
export class CockroachSetup extends PostgresSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): CockroachDatabase {
    return super.attach() as CockroachDatabase;
  }
}

/**
 * A CockroachDB database through a pg pool:
 * `CockroachDatabase.create('main').sql({ host, database, user, password }).attach()`. The port
 * is 26257 when missing; parameters are positional, `$1`, `$2`, ... (an array). A transaction
 * CockroachDB asks to retry (SQLSTATE `40001`) is `SqlDeadlockError`.
 */
export class CockroachDatabase extends PostgresDatabase {
  /** The driver. */
  override readonly tech: string = 'cockroachdb';

  /** The setup of a CockroachDB database. */
  static override create(name?: string): CockroachSetup {
    return new CockroachSetup(name, (o, n) => new CockroachDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<PostgresSetupOptions>) {
    super(name, CockroachDatabase._withPort(options));
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const code =
      typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string'
        ? e.code
        : undefined;
    return (code === undefined ? undefined : CODES[code]) ?? super.errorClassOf(e);
  }

  /** The options with CockroachDB's port when neither `.sql(...)` nor `.pg(...)` gives one. */
  private static _withPort(options: Readonly<PostgresSetupOptions>): PostgresSetupOptions {
    const { sql } = options;
    if (sql === undefined || sql.port !== undefined || options.pg?.port !== undefined) {
      return options;
    }
    return { ...options, sql: { ...sql, port: DEFAULT_PORT } };
  }
}
