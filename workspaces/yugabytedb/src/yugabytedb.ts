import { newsqlPorts, type NewsqlBase } from '@leyyo/newsql';
import {
  SqlDeadlockError,
  SqlTimeoutError,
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
 * the same conditions are `40001` in newer ones. Each says that nothing was written, so the work
 * may run again.
 */
const RETRY_MESSAGES = [
  /restart read required/i,
  /try again/i,
  /conflicts with (higher priority|committed) transaction/i,
  /transaction\b.*\baborted\b/i,
];

/**
 * Messages of an outcome that is not known: the transaction expired, or its commit may have been
 * applied. Running the work again could write it twice, so they are never retried, whatever else
 * the message says.
 */
const AMBIGUOUS_MESSAGES = [/expired/i, /ambiguous/i, /unknown\b.*\bstatus/i, /timed out/i];

/** Messages of DocDB errors for a tablet server or leader that cannot answer. */
const UNAVAILABLE_MESSAGES = [/leader not ready/i, /not the leader/i, /network error/i];

/**
 * Messages of a DocDB call that ran out of time: a timeout (504), which leaves the connection up;
 * the database answers, slowly.
 */
const TIMEOUT_MESSAGES = [/timed out/i];

/**
 * Where YSQL names the constraint of a failed integrity rule in its message: YugabyteDB sends no
 * `constraint`, `table` or `detail` field with it, unlike PostgreSQL.
 */
const CONSTRAINT_MESSAGE = /violates (?:unique|foreign key|check|exclusion) constraint "([^"]+)"/i;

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
  protected override open(options: NewsqlYugabytedbOptions, signal?: AbortSignal): Promise<Pool> {
    return super.open(newsqlPorts.withDefault(options, this.$leyyo.library, DEFAULT_PORT), signal);
  }

  /** A DocDB error whose result is unknown (an expired or timed-out write) may have been done. */
  protected override isAmbiguous(e: unknown): boolean {
    const isInternal = typeof e === 'object' && e !== null && 'code' in e && e.code === 'XX000';
    return (
      (isInternal && e instanceof Error && AMBIGUOUS_MESSAGES.some((i) => i.test(e.message))) ||
      super.isAmbiguous(e)
    );
  }

  /**
   * The constraint of a failed integrity rule: the `constraint` field of the error when it is
   * there, else the name in its message, as YugabyteDB sends no field for it. Its table and the
   * columns stay unknown (the error names neither); `.uniques(...)` declares the columns.
   */
  protected override constraintOf(e: unknown): string | undefined {
    const given = super.constraintOf(e);
    if (given !== undefined || !(e instanceof Error) || !this.isConstraintFailure(e)) {
      return given;
    }
    return CONSTRAINT_MESSAGE.exec(e.message)?.[1];
  }

  protected override errorClassOf(e: unknown): SqlErrorClass | undefined {
    const isInternal = typeof e === 'object' && e !== null && 'code' in e && e.code === 'XX000';
    if (isInternal && e instanceof Error) {
      const isAmbiguous = AMBIGUOUS_MESSAGES.some((i) => i.test(e.message));
      if (!isAmbiguous && RETRY_MESSAGES.some((i) => i.test(e.message))) {
        return SqlDeadlockError;
      }
      if (UNAVAILABLE_MESSAGES.some((i) => i.test(e.message))) {
        return SqlUnavailableError;
      }
      if (TIMEOUT_MESSAGES.some((i) => i.test(e.message))) {
        return SqlTimeoutError;
      }
    }
    return super.errorClassOf(e);
  }
}
