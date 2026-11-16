import { BaseError } from '@leyyo/core';
import { NewsqlQuotaError, newsqlPorts, type NewsqlBase, newsqlLimits } from '@leyyo/newsql';
import {
  SqlDeadlockError,
  SqlTimeoutError,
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
  // PD or a region cannot answer: ErrPDServerTimeout, ErrRegionUnavailable
  9001: SqlUnavailableError,
  9005: SqlUnavailableError,
  // A statement that ran out of time on TiKV: ErrTiKVServerTimeout, ErrResolveLockTimeout. A
  // timeout leaves the connection up (the user, 2026-11-15); ErrTiKVServerBusy (9003) is a
  // quota, mapped in `mapError`.
  9002: SqlTimeoutError,
  9004: SqlTimeoutError,
};

/** ErrTiKVServerBusy: TiKV refuses work for now, a quota (429) that leaves the connection up. */
const TIKV_BUSY = 9003;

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
    // Options given in code are checked at attach; a config section checks itself at its load.
    if ('options' in settings) {
      newsqlLimits.check(settings.options);
    }
  }

  /** Opens with the default port when neither the options nor `.native(...)` give one. */
  protected override open(options: NewsqlTidbOptions): Promise<Pool> {
    return super.open(newsqlPorts.withDefault(options, this.$leyyo.library, DEFAULT_PORT));
  }

  /**
   * Maps like `SqlBase.mapError`, and ErrTiKVServerBusy to `NewsqlQuotaError` (429), which
   * `errorClassOf` cannot give: it is not a class of `@leyyo/sql`.
   */
  override mapError(e: unknown, op = 'execute'): BaseError {
    if (!(e instanceof BaseError) && this._errnoOf(e) === TIKV_BUSY) {
      return NewsqlQuotaError.from(e, { database: this.name, op });
    }
    return super.mapError(e, op);
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const errno = this._errnoOf(e);
    return (errno === undefined ? undefined : ERRNOS[errno]) ?? super.errorClassOf(e);
  }

  private _errnoOf(e: unknown): number | undefined {
    return typeof e === 'object' && e !== null && 'errno' in e && typeof e.errno === 'number'
      ? e.errno
      : undefined;
  }
}
