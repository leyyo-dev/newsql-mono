import { SqlDeadlockError, SqlUnavailableError, type SqlErrorClass } from '@leyyo/sql';
import { PostgresDatabase, PostgresSetup, type PostgresSetupOptions } from '@leyyo/sql-postgres';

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

/** The setup of `YugabyteDatabase`: `.sql(...)`, `.pg(...)`, `.attach()`. */
export class YugabyteSetup extends PostgresSetup {
  /**
   * Creates the connection and adds it to the pool; it opens at bootstrap.
   * @throws {DeveloperError} the checks of `SqlSetup.attach`.
   */
  override attach(): YugabyteDatabase {
    return super.attach() as YugabyteDatabase;
  }
}

/**
 * A YugabyteDB database through its PostgreSQL interface (YSQL) and a pg pool:
 * `YugabyteDatabase.create('main').sql({ host, database, user, password }).attach()`. The port is
 * 5433 when missing; parameters are positional, `$1`, `$2`, ... (an array). A transaction
 * YugabyteDB asks to retry is `SqlDeadlockError`.
 */
export class YugabyteDatabase extends PostgresDatabase {
  /** The driver. */
  override readonly tech: string = 'yugabytedb';

  /** The setup of a YugabyteDB database. */
  static override create(name?: string): YugabyteSetup {
    return new YugabyteSetup(name, (o, n) => new YugabyteDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<PostgresSetupOptions>) {
    super(name, YugabyteDatabase._withPort(options));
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

  /** The options with YugabyteDB's port when neither `.sql(...)` nor `.pg(...)` gives one. */
  private static _withPort(options: Readonly<PostgresSetupOptions>): PostgresSetupOptions {
    const { sql } = options;
    if (sql === undefined || sql.port !== undefined || options.pg?.port !== undefined) {
      return options;
    }
    return { ...options, sql: { ...sql, port: DEFAULT_PORT } };
  }
}
