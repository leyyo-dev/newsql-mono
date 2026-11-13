import type { NewsqlBase } from '@leyyo/newsql';
import {
  SqlDeadlockError,
  SqlUnavailableError,
  type SqlErrorClass,
  type SqlNativeTransaction,
  type SqlSettings,
  type SqlTransactionOptions,
} from '@leyyo/sql';
import { SqlMysql, SqlMysqlSetup } from '@leyyo/sql-mysql';
import { NewsqlTidbConfig, type NewsqlTidbOptions } from './config/tidb.config.ts';

/** The client of the Mysql driver's library, taken through that driver (its library is its peer). */
type Pool = SqlMysql['native'];
/** The options of `.native(...)`, as the Mysql driver takes them. */
type PoolOptions = NonNullable<Parameters<SqlMysqlSetup['native']>[0]>;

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

/** The setup of `NewsqlTidb`: `.configure(...)`, `.native(...)`, `.attach()`. */
export class NewsqlTidbSetup extends SqlMysqlSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): NewsqlTidb {
    return super.attach() as NewsqlTidb;
  }
}

/**
 * A TiDB database through its MySQL interface and a mysql2 pool:
 * `NewsqlTidb.create().configure(NEWSQL_TIDB_CONFIG).attach()`. The port is
 * 4000 when missing; parameters are `?` (an array) or `:name` (an object). A transaction TiDB
 * asks to retry (a write conflict) is `SqlDeadlockError`.
 */
export class NewsqlTidb extends SqlMysql implements NewsqlBase<Pool, NewsqlTidbOptions> {
  /** The driver. */
  override readonly tech: string = 'tidb';
  /** The port of TiDB when the options give none. */
  readonly defaultPort: number = DEFAULT_PORT;
  /**
   * TiDB aborts a transaction that conflicts with another and asks the client to run it again
   * (`SqlDeadlockError`): `transaction` runs the work again up to 3 times unless its options say.
   */
  protected override readonly transactionRetries: number = 3;

  /**
   * TiDB has read committed and repeatable read (snapshot isolation): read uncommitted runs as read
   * committed, the next stronger one; serializable it has not.
   * @throws {DeveloperError} `leyyo.sql.unsupported-transaction` for `serializable`.
   */
  protected override begin(
    native: Pool,
    options: SqlTransactionOptions,
  ): Promise<SqlNativeTransaction> {
    if (options.isolation === 'serializable') {
      throw this.unsupported(
        'serializable isolation',
        "Ask for 'repeatable-read' (TiDB's snapshot isolation), or lock the rows the work reads with SELECT ... FOR UPDATE.",
      );
    }
    return super.begin(
      native,
      options.isolation === 'read-uncommitted'
        ? { ...options, isolation: 'read-committed' }
        : options,
    );
  }

  /** The setup of a TiDB database. */
  static override create(name?: string): NewsqlTidbSetup {
    return new NewsqlTidbSetup(
      name,
      (settings, n, library) => new NewsqlTidb(n, settings, library),
      NewsqlTidbConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlTidbOptions, NewsqlTidbOptions>,
    library: PoolOptions | undefined,
  ) {
    super(name, settings, library);
  }

  /** Opens with the default port when neither the options nor `.native(...)` give one. */
  protected override open(options: NewsqlTidbOptions): Promise<Pool> {
    const library = this.$leyyo.library as PoolOptions | undefined;
    const hasPort = options.port !== undefined || library?.port !== undefined;
    return super.open(hasPort ? options : { ...options, port: DEFAULT_PORT });
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const errno =
      typeof e === 'object' && e !== null && 'errno' in e && typeof e.errno === 'number'
        ? e.errno
        : undefined;
    return (errno === undefined ? undefined : ERRNOS[errno]) ?? super.errorClassOf(e);
  }
}
