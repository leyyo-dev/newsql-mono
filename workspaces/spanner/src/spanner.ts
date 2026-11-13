import { DeveloperError } from '@leyyo/core';
import type { NewsqlBase } from '@leyyo/newsql';
import {
  SqlAuthenticationError,
  SqlBase,
  SqlConstraintError,
  SqlDeadlockError,
  SqlQueryError,
  SqlSetup,
  SqlUnavailableError,
  type SqlErrorClass,
  type SqlNativeTransaction,
  type SqlParams,
  type SqlResult,
  type SqlSettings,
  type SqlTransactionOptions,
} from '@leyyo/sql';
import { Spanner, type Database, type SpannerOptions } from '@google-cloud/spanner';
import { NewsqlSpannerConfig, type NewsqlSpannerOptions } from './config/spanner.config.ts';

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
 * `NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach()` reads `NEWSQL_SPANNER_*`,
 * `.configure({ projectId, instance, database })` takes the options. Parameters
 * are named, `@id`, `@name` (an object). A query runs in a single-use read-only transaction, a
 * DML statement in a read-write transaction of its own, and a schema change (`CREATE`, `ALTER`,
 * `DROP`, ...) through `updateSchema`, awaited until it is done. `transaction` is a read-write
 * transaction (a read-only one a strong snapshot), serializable whatever the options ask; Spanner
 * aborts one that conflicts (`SqlDeadlockError`), and it runs again up to 3 times. A batch is
 * `batchUpdate`, a stream `runStream`.
 */
export class NewsqlSpanner
  extends SqlBase<Database, NewsqlSpannerOptions>
  implements NewsqlBase<Database, NewsqlSpannerOptions>
{
  /** Spanner has no host and no port. */
  readonly defaultPort: undefined = undefined;
  /** Spanner aborts a conflicting transaction for the client to run it again. */
  protected override readonly transactionRetries: number = 3;
  private readonly _library: SpannerOptions;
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
    this._timeoutMs = options.statementTimeoutMs;
    const spanner = new Spanner({
      ...this._library,
      ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    });
    const database = spanner.instance(options.instance).database(options.database);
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
    await tx.begin();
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
        await tx.commit();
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
   * A statement of Spanner: the SQL, its named parameters, JSON rows and the timeout.
   * @throws {DeveloperError} `leyyo.sql.spanner.positional-params` for an array of parameters.
   */
  private _statementOf(
    sql: string,
    params?: SqlParams,
  ): {
    sql: string;
    params?: Record<string, unknown>;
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
    const values = params as Readonly<Record<string, unknown>> | undefined;
    return {
      sql,
      ...(values === undefined ? {} : { params: { ...values } }),
      json: true,
      ...this._gax(),
    };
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

  /** The call options of a statement: its timeout, when the options give one. */
  private _gax(): { gaxOptions?: { timeout: number } } {
    const timeout = this._timeoutMs;
    return timeout === undefined ? {} : { gaxOptions: { timeout } };
  }

  /** The first word of a statement in upper case, after comments, hints and parentheses. */
  private _firstWordOf(sql: string): string {
    return (/^[A-Za-z]+/.exec(sql.replace(LEADING, ''))?.[0] ?? '').toUpperCase();
  }
}
