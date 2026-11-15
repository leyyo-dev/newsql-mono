import { BaseError, DeveloperError } from '@leyyo/core';
import { NewsqlQuotaError, type NewsqlBase } from '@leyyo/newsql';
import {
  SqlAuthenticationError,
  SqlBase,
  SqlDeadlockError,
  SqlDuplicateError,
  SqlIntegrityError,
  SqlQueryError,
  SqlSetup,
  SqlTimeoutError,
  SqlUnavailableError,
  SQL_TIMEOUT_DEFAULTS,
  type SqlErrorClass,
  type SqlNativeTransaction,
  type SqlParams,
  type SqlResult,
  type SqlSettings,
  type SqlTransaction,
  type SqlTransactionOptions,
} from '@leyyo/sql';
import { Spanner, type Database, type SpannerOptions } from '@google-cloud/spanner';
import { NewsqlSpannerConfig, type NewsqlSpannerOptions } from './config/spanner.config.ts';
import { NewsqlSpannerParam, type NewsqlSpannerType } from './param.ts';

/**
 * The setup of `NewsqlSpanner`: `.configure(...)`, `.native(...)` with the client options of
 * `@google-cloud/spanner` (`credentials`, `keyFilename`, `apiEndpoint`, ...; `projectId` of the
 * options wins), `.attach()`.
 */
export class NewsqlSpannerSetup extends SqlSetup<
  NewsqlSpanner,
  NewsqlSpannerOptions,
  NewsqlSpannerOptions,
  SpannerOptions
> {}

/** The first words of a schema change, run through `updateSchema`. */
const DDL = new Set(['CREATE', 'ALTER', 'DROP', 'GRANT', 'REVOKE', 'RENAME', 'ANALYZE']);

/** The first words of a DML statement, run in a read-write transaction. */
const DML = new Set(['INSERT', 'UPDATE', 'DELETE']);

/** What may stand before the first word: blanks, comments, statement hints and parentheses. */
const LEADING = /^(?:\s+|--[^\n]*(?:\n|$)|#[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/|@\{[^}]*\}|\()*/;

/**
 * gRPC status codes. Only UNAVAILABLE marks an optional connection down: a statement that ran out
 * of time or was cancelled is a timeout (504), RESOURCE_EXHAUSTED a quota (`NewsqlQuotaError`,
 * 429, see `mapError`); both leave it up.
 */
const GRPC_CODES: Readonly<Record<number, SqlErrorClass>> = {
  1: SqlTimeoutError, // CANCELLED
  3: SqlQueryError, // INVALID_ARGUMENT
  4: SqlTimeoutError, // DEADLINE_EXCEEDED
  6: SqlDuplicateError, // ALREADY_EXISTS: a primary key or a unique index
  7: SqlAuthenticationError, // PERMISSION_DENIED
  10: SqlDeadlockError, // ABORTED: a transaction to retry
  14: SqlUnavailableError, // UNAVAILABLE
  16: SqlAuthenticationError, // UNAUTHENTICATED
};

/** RESOURCE_EXHAUSTED: a quota or a limit; `@leyyo/sql` has no class for it. */
const RESOURCE_EXHAUSTED = 8;

/**
 * FAILED_PRECONDITION and OUT_OF_RANGE: a failed integrity rule (not null, foreign key, check) when
 * the message names one.
 */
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
 * `NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach()` reads `NEWSQL_SPANNER_*`,
 * `.configure({ projectId, instance, database })` takes the options. Parameters
 * are named, `@id`, `@name` (an object), and sent with their types: the library's inference for a
 * value, STRING for a null, the given type for a `NewsqlSpannerParam`. A query runs in a single-use read-only transaction, a
 * DML statement in a read-write transaction of its own, and a schema change (`CREATE`, `ALTER`,
 * `DROP`, ...) through `updateSchema`, awaited until it is done. `transaction` is a read-write
 * transaction (a read-only one a strong snapshot), serializable whatever the options ask; Spanner
 * aborts one that conflicts (`SqlDeadlockError`), which runs again only when the `retries` of its
 * options say so, for work that is safe to run twice (idempotent). A batch is `batchUpdate`, a
 * stream `runStream`. The statement timeout (`SQL_TIMEOUT_DEFAULTS.statementMs`, 5 minutes, by
 * default; `0` turns it off) bounds a statement, the begin and commit of a transaction, the retries
 * of a DML statement's own transaction and the wait for a schema change. The wait for a session
 * of the library's pool is bounded by `acquireTimeoutMs` (`SQL_TIMEOUT_DEFAULTS.acquireMs`, 10
 * seconds, by default; `0` turns it off).
 */
export class NewsqlSpanner
  extends SqlBase<Database, NewsqlSpannerOptions>
  implements NewsqlBase<Database, NewsqlSpannerOptions>
{
  /** Spanner has no host and no port. */
  readonly defaultPort: undefined = undefined;
  private readonly _library: SpannerOptions;
  /** The errors the work of a transaction threw itself; never mapped by their gRPC code. */
  private readonly _workErrors = new WeakSet<object>();
  private _timeoutMs: number | undefined;
  private _spanner: Spanner | undefined;

  /** The setup of a Spanner database. */
  static create(name?: string): NewsqlSpannerSetup {
    return new NewsqlSpannerSetup(
      name,
      (settings, n, library) => new NewsqlSpanner(n, settings, library),
      NewsqlSpannerConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlSpannerOptions, NewsqlSpannerOptions>,
    library: SpannerOptions | undefined,
  ) {
    super('spanner', name, settings, library);
    this._library = library ?? {};
  }

  protected async open(options: NewsqlSpannerOptions): Promise<Database> {
    const timeout = this._statementTimeoutOf(options);
    this._timeoutMs = timeout > 0 ? timeout : undefined;
    const spanner = new Spanner({
      ...this._library,
      ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    });
    const database = spanner
      .instance(options.instance)
      .database(options.database, { acquireTimeout: this._sessionTimeoutOf(options) });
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
    const statement = this._statementOf(sql, params);
    const word = this._firstWordOf(sql);
    if (DDL.has(word)) {
      const [operation] = await native.updateSchema(sql);
      await this._bounded(operation.promise());
      return { rows: [], affected: 0 };
    }
    if (DML.has(word)) {
      // The library runs an aborted transaction again until its timeout, an hour by default.
      const timeout = this._timeoutMs;
      return native.runTransactionAsync(timeout === undefined ? {} : { timeout }, async (tx) => {
        // An explicit begin gives the transaction its id before the statement runs, so a failed
        // statement can be rolled back. With the default inline begin the server keeps the
        // transaction of a failed first statement until it expires, and its locks with it.
        await tx.begin(this._gax().gaxOptions);
        try {
          const [rows, stats] = await tx.run(statement);
          await tx.commit(this._gax());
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

  protected override async begin(
    native: Database,
    options: SqlTransactionOptions,
  ): Promise<SqlNativeTransaction> {
    if (options.isReadOnly === true) {
      const [snapshot] = await native.getSnapshot({ strong: true });
      const end = (): Promise<void> => {
        snapshot.end();
        return Promise.resolve();
      };
      return {
        run: async (sql, params) => {
          const [rows] = await snapshot.run(this._statementOf(sql, params));
          // Rows of any shape: the caller names it.
          return { rows: rows as never[], affected: 0 };
        },
        stream: (sql, params) =>
          snapshot.runStream(this._statementOf(sql, params)) as AsyncIterable<never>,
        commit: end,
        rollback: end,
      };
    }
    const [tx] = await native.getTransaction();
    try {
      await tx.begin(this._gax().gaxOptions);
    } catch (e) {
      // A transaction that never began still holds its session; ending it gives it back.
      tx.end();
      throw e;
    }
    return {
      run: async (sql, params) => {
        const [rows, stats] = await tx.run(this._statementOf(sql, params));
        const isWrite = DML.has(this._firstWordOf(sql));
        return {
          rows: rows as never[],
          affected: isWrite ? Number(String(stats.rowCountExact ?? 0)) : 0,
        };
      },
      stream: (sql, params) => tx.runStream(this._statementOf(sql, params)) as AsyncIterable<never>,
      batch: async (sql, paramSets) => {
        const [counts] = await tx.batchUpdate(paramSets.map((p) => this._statementOf(sql, p)));
        return counts.reduce((sum, count) => sum + count, 0);
      },
      commit: async () => {
        await tx.commit(this._gax());
      },
      rollback: async () => {
        await tx.rollback();
      },
    };
  }

  /**
   * The rows as they come (`runStream`).
   * @yields {R} Each row.
   */
  protected override async *streamRows<R>(
    native: Database,
    sql: string,
    params?: SqlParams,
  ): AsyncGenerator<R> {
    const stream = native.runStream(this._statementOf(sql, params));
    try {
      for await (const row of stream) {
        yield row as R;
      }
    } finally {
      stream.destroy();
    }
  }

  /**
   * A statement of Spanner: the SQL, its named parameters with their types, JSON rows and the
   * timeout. The library infers the type of a value; a null or undefined value (sent as NULL) and
   * an array of nothing but nulls have none, so they are sent as STRING (an ARRAY<STRING>) unless
   * the value is a `NewsqlSpannerParam`, whose type is sent as it is.
   * @throws {DeveloperError} `leyyo.sql.spanner.positional-params` for an array of parameters.
   */
  private _statementOf(
    sql: string,
    params?: SqlParams,
  ): {
    sql: string;
    params?: Record<string, unknown>;
    types?: Record<string, NewsqlSpannerType>;
    json: true;
    gaxOptions?: { timeout: number };
  } {
    if (Array.isArray(params)) {
      throw new DeveloperError(
        'leyyo.sql.spanner.positional-params',
        'Spanner takes named parameters (@id, @name) as an object',
        {
          database: this.name,
          hint: 'Spanner binds parameters by name (@id in the SQL, id in the object); it has no positional ? or $1 parameters.',
          fix: "Name the parameters in the SQL and pass an object: execute('UPDATE users SET name = @name WHERE id = @id', { id: 7, name: 'Ada' }).",
        },
      );
    }
    if (params === undefined) {
      return { sql, json: true, ...this._gax() };
    }
    const values: Record<string, unknown> = {};
    const types: Record<string, NewsqlSpannerType> = {};
    for (const [key, value] of Object.entries(params)) {
      if (value instanceof NewsqlSpannerParam) {
        values[key] = value.value ?? null;
        types[key] = value.type;
      } else if (value === null || value === undefined) {
        // A null says nothing of its type, and Spanner refuses a parameter without one.
        values[key] = null;
        types[key] = 'string';
      } else if (Array.isArray(value) && value.every((i) => i === null || i === undefined)) {
        // Nor does an empty array or one of nulls say the type of its items.
        values[key] = value.map(() => null);
        types[key] = { type: 'array', child: 'string' };
      } else {
        // The library infers the type of every other value.
        values[key] = value;
      }
    }
    return { sql, params: values, types, json: true, ...this._gax() };
  }

  /**
   * Runs `work` in a transaction; see `SqlBase.transaction`. An error the work throws itself (not
   * one of `tx`, which is mapped already) is never taken for Spanner's by its gRPC code: an
   * ABORTED of another Google client is not a conflict of this transaction.
   */
  override transaction<T>(
    work: (tx: SqlTransaction) => Promise<T>,
    options?: SqlTransactionOptions,
  ): Promise<T> {
    return super.transaction(async (tx) => {
      try {
        return await work(tx);
      } catch (e) {
        if (typeof e === 'object' && e !== null && !(e instanceof BaseError)) {
          this._workErrors.add(e);
        }
        throw e;
      }
    }, options);
  }

  /**
   * Maps like `SqlBase.mapError`, and RESOURCE_EXHAUSTED to `NewsqlQuotaError` (429), which
   * `errorClassOf` cannot give: it is not a class of `@leyyo/sql`.
   */
  override mapError(e: unknown, op = 'execute'): BaseError {
    if (!(e instanceof BaseError) && this._grpcCodeOf(e) === RESOURCE_EXHAUSTED) {
      return NewsqlQuotaError.from(e, { database: this.name, op });
    }
    return super.mapError(e, op);
  }

  protected errorClassOf(e: unknown): SqlErrorClass | undefined {
    if (typeof e === 'object' && e !== null && this._workErrors.has(e)) {
      return undefined;
    }
    const code = this._grpcCodeOf(e);
    const message = e instanceof Error ? e.message : '';
    if (code === 9 || code === 11) {
      return CONSTRAINT_MESSAGES.some((i) => i.test(message)) ? SqlIntegrityError : SqlQueryError;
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
    if (!(e instanceof Error) || !this.isConstraintFailure(e)) {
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

  /**
   * The gRPC status code of an error of the library; `undefined` for any other error, and for an
   * error the work of a transaction threw itself.
   */
  private _grpcCodeOf(e: unknown): number | undefined {
    if (typeof e !== 'object' || e === null || this._workErrors.has(e)) {
      return undefined;
    }
    return 'code' in e && typeof e.code === 'number' ? e.code : undefined;
  }

  /**
   * Waits for a long-running operation within the statement timeout, unless it is turned off.
   * @throws {SqlTimeoutError} when it takes longer; the operation itself goes on, and the
   * connection stays up.
   */
  private async _bounded<T>(done: Promise<T>): Promise<T> {
    const timeout = this._timeoutMs;
    if (timeout === undefined) {
      return done;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new SqlTimeoutError({ database: this.name, op: 'schema-change' }));
      }, timeout);
    });
    try {
      return await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * How long a statement may run: `statementTimeoutMs` of the options,
   * `SQL_TIMEOUT_DEFAULTS.statementMs` without it; `0` turns it off.
   */
  private _statementTimeoutOf(options: NewsqlSpannerOptions): number {
    return options.statementTimeoutMs ?? SQL_TIMEOUT_DEFAULTS.statementMs;
  }

  /**
   * How long a caller waits for a session of the library's pool: `acquireTimeoutMs` of the options,
   * `SQL_TIMEOUT_DEFAULTS.acquireMs` without it; `0` waits as long as it takes.
   */
  private _sessionTimeoutOf(options: NewsqlSpannerOptions): number {
    const given = options.acquireTimeoutMs ?? SQL_TIMEOUT_DEFAULTS.acquireMs;
    return given > 0 ? given : Infinity;
  }

  /** The call options of a statement: its timeout, unless it is turned off. */
  private _gax(): { gaxOptions?: { timeout: number } } {
    const timeout = this._timeoutMs;
    return timeout === undefined ? {} : { gaxOptions: { timeout } };
  }

  /** The first word of a statement in upper case, after comments, hints and parentheses. */
  private _firstWordOf(sql: string): string {
    return (/^[A-Za-z]+/.exec(sql.replace(LEADING, ''))?.[0] ?? '').toUpperCase();
  }
}
