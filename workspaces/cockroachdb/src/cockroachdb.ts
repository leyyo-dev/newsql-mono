import type { NewsqlBase } from '@leyyo/newsql';
import {
  SqlDeadlockError,
  SqlUnavailableError,
  type SqlErrorClass,
  type SqlSettings,
} from '@leyyo/sql';
import { SqlPostgres, SqlPostgresSetup } from '@leyyo/sql-postgres';
import {
  NewsqlCockroachdbConfig,
  type NewsqlCockroachdbOptions,
} from './config/cockroachdb.config.ts';

/** The client of the Postgres driver's library, taken through that driver (its library is its peer). */
type Pool = SqlPostgres['native'];
/** The options of `.native(...)`, as the Postgres driver takes them. */
type PoolConfig = NonNullable<Parameters<SqlPostgresSetup['native']>[0]>;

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

/** The setup of `NewsqlCockroachdb`: `.configure(...)`, `.native(...)`, `.attach()`. */
export class NewsqlCockroachdbSetup extends SqlPostgresSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): NewsqlCockroachdb {
    return super.attach() as NewsqlCockroachdb;
  }
}

/**
 * A CockroachDB database through a pg pool:
 * `NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach()`. The port
 * is 26257 when missing; parameters are positional, `$1`, `$2`, ... (an array). A transaction
 * CockroachDB asks to retry (SQLSTATE `40001`) is `SqlDeadlockError`.
 */
export class NewsqlCockroachdb
  extends SqlPostgres
  implements NewsqlBase<Pool, NewsqlCockroachdbOptions>
{
  /** The driver. */
  override readonly tech: string = 'cockroachdb';
  /** The port of CockroachDB when the options give none. */
  readonly defaultPort: number = DEFAULT_PORT;
  /**
   * CockroachDB aborts a transaction that conflicts with another and asks the client to run it again
   * (`SqlDeadlockError`): `transaction` runs the work again up to 3 times unless its options say.
   */
  protected override readonly transactionRetries: number = 3;

  /** The setup of a CockroachDB database. */
  static override create(name?: string): NewsqlCockroachdbSetup {
    return new NewsqlCockroachdbSetup(
      name,
      (settings, n, library) => new NewsqlCockroachdb(n, settings, library),
      NewsqlCockroachdbConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlCockroachdbOptions, NewsqlCockroachdbOptions>,
    library: PoolConfig | undefined,
  ) {
    super(name, settings, library);
  }

  /** Opens with the default port when neither the options nor `.native(...)` give one. */
  protected override open(options: NewsqlCockroachdbOptions): Promise<Pool> {
    const library = this.$leyyo.library as PoolConfig | undefined;
    const hasPort = options.port !== undefined || library?.port !== undefined;
    return super.open(hasPort ? options : { ...options, port: DEFAULT_PORT });
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const code =
      typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'string'
        ? e.code
        : undefined;
    return (code === undefined ? undefined : CODES[code]) ?? super.errorClassOf(e);
  }
}
