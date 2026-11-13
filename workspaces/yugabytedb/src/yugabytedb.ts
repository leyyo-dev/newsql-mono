import type { NewsqlBase } from '@leyyo/newsql';
import {
  SqlDeadlockError,
  SqlUnavailableError,
  type SqlErrorClass,
  type SqlSettings,
} from '@leyyo/sql';
import { SqlPostgres, SqlPostgresSetup } from '@leyyo/sql-postgres';
import {
  NewsqlYugabytedbConfig,
  type NewsqlYugabytedbOptions,
} from './config/yugabytedb.config.ts';

/** The client of the Postgres driver's library, taken through that driver (its library is its peer). */
type Pool = SqlPostgres['native'];
/** The options of `.native(...)`, as the Postgres driver takes them. */
type PoolConfig = NonNullable<Parameters<SqlPostgresSetup['native']>[0]>;

/** The port of YugabyteDB's YSQL interface. */
const DEFAULT_PORT = 5433;

/**
 * Messages of DocDB errors that YSQL reports as an internal error (`XX000`) in some versions;
 * the same conditions are `40001` in newer ones.
 */
const RETRY_MESSAGES = [
  /restart read required/i,
  /try again/i,
  /conflicts with (higher priority|committed) transaction/i,
  /transaction\b.*\b(aborted|expired)\b/i,
];

/** Messages of DocDB errors for a tablet server or leader that cannot answer. */
const UNAVAILABLE_MESSAGES = [
  /leader not ready/i,
  /not the leader/i,
  /timed out/i,
  /network error/i,
];

/** The setup of `NewsqlYugabytedb`: `.configure(...)`, `.native(...)`, `.attach()`. */
export class NewsqlYugabytedbSetup extends SqlPostgresSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): NewsqlYugabytedb {
    return super.attach() as NewsqlYugabytedb;
  }
}

/**
 * A YugabyteDB database through its PostgreSQL interface (YSQL) and a pg pool:
 * `NewsqlYugabytedb.create().configure(NEWSQL_YUGABYTEDB_CONFIG).attach()`. The port is
 * 5433 when missing; parameters are positional, `$1`, `$2`, ... (an array). A transaction
 * YugabyteDB asks to retry is `SqlDeadlockError`.
 */
export class NewsqlYugabytedb
  extends SqlPostgres
  implements NewsqlBase<Pool, NewsqlYugabytedbOptions>
{
  /** The driver. */
  override readonly tech: string = 'yugabytedb';
  /** The port of YugabyteDB when the options give none. */
  readonly defaultPort: number = DEFAULT_PORT;
  /**
   * YugabyteDB aborts a transaction that conflicts with another and asks the client to run it again
   * (`SqlDeadlockError`): `transaction` runs the work again up to 3 times unless its options say.
   */
  protected override readonly transactionRetries: number = 3;

  /** The setup of a YugabyteDB database. */
  static override create(name?: string): NewsqlYugabytedbSetup {
    return new NewsqlYugabytedbSetup(
      name,
      (settings, n, library) => new NewsqlYugabytedb(n, settings, library),
      NewsqlYugabytedbConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlYugabytedbOptions, NewsqlYugabytedbOptions>,
    library: PoolConfig | undefined,
  ) {
    super(name, settings, library);
  }

  /** Opens with the default port when neither the options nor `.native(...)` give one. */
  protected override open(options: NewsqlYugabytedbOptions): Promise<Pool> {
    const library = this.$leyyo.library as PoolConfig | undefined;
    const hasPort = options.port !== undefined || library?.port !== undefined;
    return super.open(hasPort ? options : { ...options, port: DEFAULT_PORT });
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const isInternal = typeof e === 'object' && e !== null && 'code' in e && e.code === 'XX000';
    if (isInternal && e instanceof Error) {
      if (RETRY_MESSAGES.some((i) => i.test(e.message))) {
        return SqlDeadlockError;
      }
      if (UNAVAILABLE_MESSAGES.some((i) => i.test(e.message))) {
        return SqlUnavailableError;
      }
    }
    return super.errorClassOf(e);
  }
}
