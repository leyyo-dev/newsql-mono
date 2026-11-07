import { SqlDeadlockError, SqlUnavailableError, type SqlErrorClass } from '@leyyo/sql';
import { MysqlDatabase, MysqlSetup, type MysqlSetupOptions } from '@leyyo/sql-mysql';

/** The port of TiDB's MySQL interface. */
const DEFAULT_PORT = 4000;

/** Error numbers of TiDB (`errno`) that MySQL does not have. */
const ERRNOS: Readonly<Record<number, SqlErrorClass>> = {
  // A transaction to retry: ErrWriteConflict, ErrTxnRetryable, ErrCantRetry (a SELECT ... FOR
  // UPDATE whose rows changed), ErrInfoSchemaChanged, ErrInfoSchemaExpired
  9007: SqlDeadlockError,
  8022: SqlDeadlockError,
  8002: SqlDeadlockError,
  8028: SqlDeadlockError,
  8027: SqlDeadlockError,
  // PD or TiKV cannot answer: ErrPDServerTimeout, ErrTiKVServerTimeout, ErrTiKVServerBusy,
  // ErrResolveLockTimeout, ErrRegionUnavailable
  9001: SqlUnavailableError,
  9002: SqlUnavailableError,
  9003: SqlUnavailableError,
  9004: SqlUnavailableError,
  9005: SqlUnavailableError,
};

/** The setup of `TidbDatabase`: `.sql(...)`, `.mysql(...)`, `.attach()`. */
export class TidbSetup extends MysqlSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): TidbDatabase {
    return super.attach() as TidbDatabase;
  }
}

/**
 * A TiDB database through its MySQL interface and a mysql2 pool:
 * `TidbDatabase.create('main').sql({ host, database, user, password }).attach()`. The port is
 * 4000 when missing; parameters are `?` (an array) or `:name` (an object). A transaction TiDB
 * asks to retry (a write conflict) is `SqlDeadlockError`.
 */
export class TidbDatabase extends MysqlDatabase {
  /** The driver. */
  override readonly tech: string = 'tidb';

  /** The setup of a TiDB database. */
  static override create(name?: string): TidbSetup {
    return new TidbSetup(name, (o, n) => new TidbDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<MysqlSetupOptions>) {
    super(name, TidbDatabase._withPort(options));
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const errno =
      typeof e === 'object' && e !== null && 'errno' in e && typeof e.errno === 'number'
        ? e.errno
        : undefined;
    return (errno === undefined ? undefined : ERRNOS[errno]) ?? super.errorClassOf(e);
  }

  /** The options with TiDB's port when neither `.sql(...)` nor `.mysql(...)` gives one. */
  private static _withPort(options: Readonly<MysqlSetupOptions>): MysqlSetupOptions {
    const { sql } = options;
    if (sql === undefined || sql.port !== undefined || options.mysql?.port !== undefined) {
      return options;
    }
    return { ...options, sql: { ...sql, port: DEFAULT_PORT } };
  }
}
