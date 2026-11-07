import { DeveloperError } from '@leyyo/core';
import {
  SqlAuthenticationError,
  SqlConstraintError,
  SqlDatabase,
  SqlDeadlockError,
  SqlQueryError,
  SqlSetup,
  SqlUnavailableError,
  type SqlErrorClass,
  type SqlParams,
  type SqlResult,
  type SqlSetupOptions,
} from '@leyyo/sql';
import { Spanner, type Database, type SpannerOptions } from '@google-cloud/spanner';

/** The options of `.sql(...)` for Spanner: which database, instead of a host and a user. */
export interface SpannerSqlOptions {
  /** The Google Cloud project; the project of the credentials when missing. */
  readonly projectId?: string;
  /** The Spanner instance. */
  readonly instance: string;
  /** The database in the instance. */
  readonly database: string;
  /** How long a statement may run. */
  readonly statementTimeoutMs?: number;
}

/** Options a Spanner setup collects, by setup method. */
export interface SpannerSetupOptions extends SqlSetupOptions<SpannerSqlOptions> {
  readonly spanner?: SpannerOptions;
}

/** The setup of `SpannerDatabase`: `.sql(...)`, `.spanner(...)`, `.attach()`. */
export class SpannerSetup extends SqlSetup<
  SpannerDatabase,
  SpannerSqlOptions,
  SpannerSetupOptions
> {
  /**
   * The client options of `@google-cloud/spanner` (`credentials`, `keyFilename`, `apiEndpoint`,
   * ...). `projectId` of `.sql(...)` wins over the one given here.
   */
  spanner(options: SpannerOptions): this {
    return this.set('spanner', options);
  }
}

/** The first words of a schema change, run through `updateSchema`. */
const DDL = new Set(['CREATE', 'ALTER', 'DROP', 'GRANT', 'REVOKE', 'RENAME', 'ANALYZE']);

/** The first words of a DML statement, run in a read-write transaction. */
const DML = new Set(['INSERT', 'UPDATE', 'DELETE']);

/** What may stand before the first word: blanks, comments, statement hints and parentheses. */
const LEADING = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|@\{[^}]*\}|\()*/;

/** gRPC status codes. */
const GRPC_CODES: Readonly<Record<number, SqlErrorClass>> = {
  1: SqlUnavailableError, // CANCELLED
  3: SqlQueryError, // INVALID_ARGUMENT
  4: SqlUnavailableError, // DEADLINE_EXCEEDED
  6: SqlConstraintError, // ALREADY_EXISTS: a primary key or a unique index
  7: SqlAuthenticationError, // PERMISSION_DENIED
  8: SqlUnavailableError, // RESOURCE_EXHAUSTED
  10: SqlDeadlockError, // ABORTED: a transaction to retry
  14: SqlUnavailableError, // UNAVAILABLE
  16: SqlAuthenticationError, // UNAUTHENTICATED
};

/** FAILED_PRECONDITION and OUT_OF_RANGE: a constraint when the message names one. */
const CONSTRAINT_MESSAGES = [/null value/i, /foreign key/i, /check constraint/i];

/** Where Spanner names the constraint in its message. */
const CONSTRAINT_NAMES = [
  /unique index violation on index `?([\w.]+)`?/i,
  /foreign key constraint `([^`]+)`/i,
  /check constraint `([^`]+)`/i,
];

/** Messages of the auth library when it finds no credentials. */
const CREDENTIAL_MESSAGES = [/default credentials/i, /unable to detect a project id/i];

/**
 * A Google Cloud Spanner database (GoogleSQL dialect) through `@google-cloud/spanner`:
 * `SpannerDatabase.create('main').sql({ projectId, instance, database }).attach()`. Parameters
 * are named, `@id`, `@name` (an object). A query runs in a single-use read-only transaction, a
 * DML statement in a read-write transaction of its own, and a schema change (`CREATE`, `ALTER`,
 * `DROP`, ...) through `updateSchema`, awaited until it is done.
 */
export class SpannerDatabase extends SqlDatabase<Database> {
  private readonly _sql: SpannerSqlOptions;
  private readonly _client: SpannerOptions;
  private _spanner: Spanner | undefined;

  /** The setup of a Spanner database. */
  static create(name?: string): SpannerSetup {
    return new SpannerSetup(name, (o, n) => new SpannerDatabase(n, o));
  }

  protected constructor(name: string | undefined, options: Readonly<SpannerSetupOptions>) {
    super('spanner', name);
    // attach() checks that .sql(...) was called.
    this._sql = options.sql ?? { instance: '', database: '' };
    this._client = {
      ...options.spanner,
      ...(this._sql.projectId === undefined ? {} : { projectId: this._sql.projectId }),
    };
  }

  protected async open(): Promise<Database> {
    const spanner = new Spanner(this._client);
    const database = spanner.instance(this._sql.instance).database(this._sql.database);
    try {
      await database.run({ sql: 'SELECT 1', ...this._gax() });
    } catch (e) {
      await database.close().catch(() => undefined);
      await spanner.close().catch(() => undefined);
      throw e;
    }
    this._spanner = spanner;
    return database;
  }

  protected async shut(native: Database): Promise<void> {
    const spanner = this._spanner;
    this._spanner = undefined;
    try {
      await native.close();
    } finally {
      await spanner?.close();
    }
  }

  protected async run<R>(native: Database, sql: string, params?: SqlParams): Promise<SqlResult<R>> {
    if (Array.isArray(params)) {
      throw new DeveloperError(
        'leyyo.sql.spanner.positional-params',
        'Spanner takes named parameters (@id, @name) as an object',
        { database: this.name },
      );
    }
    const values = params as Readonly<Record<string, unknown>> | undefined;
    const statement = {
      sql,
      ...(values === undefined ? {} : { params: { ...values } }),
      json: true,
      ...this._gax(),
    };
    const word = this._firstWordOf(sql);
    if (DDL.has(word)) {
      const [operation] = await native.updateSchema(sql);
      await operation.promise();
      return { rows: [], affected: 0 };
    }
    if (DML.has(word)) {
      return native.runTransactionAsync(async (tx) => {
        // An explicit begin gives the transaction its id before the statement runs, so a failed
        // statement can be rolled back. With the default inline begin the server keeps the
        // transaction of a failed first statement until it expires, and its locks with it.
        await tx.begin();
        try {
          const [rows, stats] = await tx.run(statement);
          await tx.commit();
          return { rows: rows as R[], affected: Number(String(stats.rowCountExact ?? 0)) };
        } catch (e) {
          await tx.rollback().catch(() => undefined);
          throw e;
        }
      });
    }
    const [rows] = await native.run(statement);
    return { rows: rows as R[], affected: 0 };
  }

  protected errorClassOf(e: unknown): SqlErrorClass | undefined {
    const code =
      typeof e === 'object' && e !== null && 'code' in e && typeof e.code === 'number'
        ? e.code
        : undefined;
    const message = e instanceof Error ? e.message : '';
    if (code === 9 || code === 11) {
      return CONSTRAINT_MESSAGES.some((i) => i.test(message)) ? SqlConstraintError : SqlQueryError;
    }
    if (code !== undefined && GRPC_CODES[code] !== undefined) {
      return GRPC_CODES[code];
    }
    if (CREDENTIAL_MESSAGES.some((i) => i.test(message))) {
      return SqlAuthenticationError;
    }
    return undefined;
  }

  protected override constraintOf(e: unknown): string | undefined {
    if (!(e instanceof Error) || this.errorClassOf(e) !== SqlConstraintError) {
      return undefined;
    }
    for (const pattern of CONSTRAINT_NAMES) {
      const found = pattern.exec(e.message);
      if (found !== null) {
        return found[1];
      }
    }
    return undefined;
  }

  /** The call options of a statement: its timeout, when `.sql(...)` gives one. */
  private _gax(): { gaxOptions?: { timeout: number } } {
    const timeout = this._sql.statementTimeoutMs;
    return timeout === undefined ? {} : { gaxOptions: { timeout } };
  }

  /** The first word of a statement in upper case, after comments, hints and parentheses. */
  private _firstWordOf(sql: string): string {
    return (/^[A-Za-z]+/.exec(sql.replace(LEADING, ''))?.[0] ?? '').toUpperCase();
  }
}
