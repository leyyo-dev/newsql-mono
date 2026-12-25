import { BaseError, connections, DeveloperError, logger, transportPolicy } from '@leyyo/core';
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
import type {
  Database,
  Snapshot,
  Spanner,
  SpannerOptions,
  Transaction,
} from '@google-cloud/spanner';
import { gcpCredentials } from '@leyyo/cloud-gcp';
import { NewsqlSpannerConfig, type NewsqlSpannerOptions } from './config/spanner.config.ts';
import type { NewsqlSpannerDialect } from './newsql-spanner-dialect.ts';
import { NewsqlSpannerMutationKindItems } from './newsql-spanner-mutation-kind.ts';
import { NewsqlSpannerParam, type NewsqlSpannerType } from './param.ts';
import type {
  NewsqlSpannerMutation,
  NewsqlSpannerSnapshot,
  NewsqlSpannerStaleness,
} from './types.ts';

const log = logger.named('leyyo.newsql.NewsqlSpanner');

/** The keys of the client's options that log in; one of them wins over the credential options. */
const LOGIN_KEYS = ['authClient', 'credentials', 'keyFilename'] as const;

/**
 * The setup of `NewsqlSpanner`: `.configure(...)`, `.native(...)` with the client options of
 * `@google-cloud/spanner` (`authClient`, `credentials`, `keyFilename`, `apiEndpoint`, ...; a login
 * here wins over the credential options, `projectId` of the options wins), `.attach()`.
 */
export class NewsqlSpannerSetup extends SqlSetup<
  NewsqlSpanner,
  NewsqlSpannerOptions,
  NewsqlSpannerOptions,
  SpannerOptions
> {}

/**
 * How long the wait for a schema change may take by default: a change and its backfill can run far
 * longer than a statement, so it has a ceiling of its own.
 */
const SCHEMA_TIMEOUT_MS = 30 * 60_000;

/** How long cancelling a schema change that ran past its timeout may take by default. */
const CANCEL_TIMEOUT_MS = 5_000;

/**
 * gRPC codes of a cancel whose operation is gone or already done (NOT_FOUND, FAILED_PRECONDITION):
 * nothing is left to stop, so they are not logged.
 */
const CANCEL_GONE = new Set([5, 9]);

/** The long-running operation of a schema change: the wait for its end, and its cancel. */
interface SchemaChange {
  promise(): Promise<unknown>;
  cancel(): Promise<unknown>;
}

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
  // Spanner: "Unique index violation on index x"; its emulator: "UNIQUE violation on index x".
  /unique (?:index )?violation on index `?([\w.]+)`?/i,
  /foreign key constraint `([^`]+)`/i,
  /check constraint `([^`]+)`/i,
];

/** The read bounds of the library, as `getSnapshot` and a single-use `run` take them. */
interface TimestampBounds {
  exactStaleness?: number;
  maxStaleness?: number;
  readTimestamp?: { seconds: number; nanos: number };
  minReadTimestamp?: { seconds: number; nanos: number };
}

/** The statement of the library: SQL, values, types, JSON rows and the call options. */
interface SpannerStatement {
  sql: string;
  params?: Record<string, unknown>;
  types?: Record<string, NewsqlSpannerType>;
  json: true;
  gaxOptions?: { timeout: number };
}

/** Messages of the auth library when it finds no credentials. */
const CREDENTIAL_MESSAGES = [/default credentials/i, /unable to detect a project id/i];

/**
 * A Google Cloud Spanner database (GoogleSQL or PostgreSQL dialect) through `@google-cloud/spanner`:
 * `NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach()` reads `NEWSQL_SPANNER_*`,
 * `.configure({ projectId, instance, database })` takes the options. Parameters
 * are named, `@id`, `@name` (an object), in the GoogleSQL dialect, numbered, `$1` (an array), in
 * the PostgreSQL one (`dialect: 'postgresql'`), and sent with their types: the library's inference for a
 * value, STRING for a null, the given type for a `NewsqlSpannerParam`. A query runs in a single-use read-only transaction, a
 * DML statement in a read-write transaction of its own, and a schema change (`CREATE`, `ALTER`,
 * `DROP`, ...) through `updateSchema`, awaited until it is done; its statements separated by `;`
 * go as one batch. `transaction` is a read-write
 * transaction (a read-only one a strong snapshot), serializable whatever the options ask; Spanner
 * aborts one that conflicts (`SqlDeadlockError`), which runs again only when the `retries` of its
 * options say so, for work that is safe to run twice (idempotent). A batch is `batchUpdate`, a
 * stream `runStream`. The statement timeout (`SQL_TIMEOUT_DEFAULTS.statementMs`, 5 minutes, by
 * default; `0` turns it off) bounds a statement, the begin and commit of a transaction and the
 * retries of a DML statement's own transaction, and goes to the server as the call's deadline,
 * so Spanner stops a statement that runs past it; the schema timeout (30 minutes by default; `0`
 * turns it off) bounds the wait for a schema change and its backfill, which is cancelled on the
 * server when it runs past it. The wait for a session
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
  private _schemaTimeoutMs: number | undefined;
  private _cancelTimeoutMs: number | undefined = CANCEL_TIMEOUT_MS;
  private _spanner: Spanner | undefined;
  private _dialect: NewsqlSpannerDialect = 'google-sql';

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
    // Options given in code are checked at attach; a config section when it is read.
    if ('options' in settings) {
      this._checkTransport(settings.options);
    }
  }

  /**
   * The options of the config, checked by the transport policy when they are read (at start).
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`.
   */
  protected override toOptions(values: NewsqlSpannerOptions): NewsqlSpannerOptions {
    this._checkTransport(values);
    return values;
  }

  /**
   * Reports the connection to the transport policy of `@leyyo/core` (common-1660). The emulator
   * (`SPANNER_EMULATOR_HOST`, read by the library, or `emulatorHost`) speaks plain gRPC: on loopback it goes as it is,
   * elsewhere only with an exception (`insecure`). `sslCreds` of `.native(...)` that are not secure
   * (`grpc.credentials.createInsecure()`) are plain too. Otherwise the library speaks TLS to
   * Google, verified, and nothing is reported.
   * @throws {DeveloperError} `leyyo.core.transport.refused`, `leyyo.core.transport.no-reason`,
   * `leyyo.sql.spanner.emulator-host` for an `emulatorHost` that is not `host:port`.
   */
  private _checkTransport(options: NewsqlSpannerOptions): void {
    const emulator = this._emulatorOf(options);
    if (emulator !== undefined && emulator === options.emulatorHost) {
      this._addressOf(emulator);
    }
    const creds = this._library.sslCreds as { _isSecure?: () => boolean } | undefined;
    const isPlainCreds = typeof creds?._isSecure === 'function' && !creds._isSecure();
    if ((emulator === undefined || emulator === '') && !isPlainCreds) {
      return;
    }
    transportPolicy.check({
      kind: 'spanner',
      name: this.name,
      address:
        emulator === undefined || emulator === ''
          ? (this._library.apiEndpoint ?? this._library.servicePath ?? 'spanner.googleapis.com')
          : emulator,
      tls: 'none',
      // The emulator takes no login; plain sslCreds still send the login of the library.
      hasCredentials: emulator === undefined || emulator === '',
      insecure: options.insecure,
      setting:
        'SPANNER_EMULATOR_HOST or emulatorHost (loopback only), the sslCreds of .native(...), or NEWSQL_SPANNER_INSECURE_REASON',
    });
  }

  /** `open` follows the signal, so `close` need not wait for a server that never answers. */
  protected override readonly canAbortOpen = true;

  /**
   * Loads `@google-cloud/spanner`, makes the client and runs `SELECT 1`; called at start for an
   * eager connection, else by its first statement, so an application whose connection never opens
   * never loads the library. The login is the one of `.native(...)` (`authClient`,
   * `credentials`, `keyFilename`) when it gives one, else the credentials of `@leyyo/cloud-gcp`
   * when the options name a source, else Application Default Credentials; never one on the
   * emulator (`SPANNER_EMULATOR_HOST`, `emulatorHost`).
   * @throws {DeveloperError} `leyyo.cloud.gcp.invalid-credentials` when `credentialsJson` is not a
   * JSON object.
   */
  protected async open(options: NewsqlSpannerOptions, signal?: AbortSignal): Promise<Database> {
    signal?.throwIfAborted();
    const timeout = this._statementTimeoutOf(options);
    this._timeoutMs = timeout > 0 ? timeout : undefined;
    const schemaTimeout = this._schemaTimeoutOf(options);
    this._schemaTimeoutMs = schemaTimeout > 0 ? schemaTimeout : undefined;
    const cancelTimeout = this._cancelTimeoutOf(options);
    this._cancelTimeoutMs = cancelTimeout > 0 ? cancelTimeout : undefined;
    // Read by name: the library marks `credentials` and `keyFilename` deprecated, yet they still log in.
    const hasOwnLogin = LOGIN_KEYS.some(
      (i) => (this._library as Record<string, unknown>)[i] !== undefined,
    );
    this._dialect = options.dialect ?? 'google-sql';
    const emulatorHost = this._emulatorOf(options);
    const isEmulator = emulatorHost !== undefined;
    const login =
      hasOwnLogin || isEmulator || !gcpCredentials.hasSource(options)
        ? {}
        : {
            // The client takes an AuthClient, and its google-auth-library may be another copy; it is duck typed.
            authClient: (await (
              await gcpCredentials.authOf(options)
            ).getClient()) as unknown as NonNullable<SpannerOptions['authClient']>,
          };
    // Loaded on the first open: the main entry of the driver loads no library (it is re-exported
    // only from `@leyyo/newsql-spanner/sdk`).
    const { Spanner } = await import('@google-cloud/spanner');
    const spanner = new Spanner({
      ...this._library,
      ...login,
      // The library reads SPANNER_EMULATOR_HOST itself; `emulatorHost` is set the way it sets it.
      ...(isEmulator && emulatorHost === options.emulatorHost
        ? await this._emulatorOptionsOf(emulatorHost)
        : {}),
      ...(options.projectId === undefined ? {} : { projectId: options.projectId }),
    });
    const database = spanner
      .instance(options.instance)
      .database(options.database, { acquireTimeout: this._sessionTimeoutOf(options) });
    const canceled = Promise.withResolvers<never>();
    const onAbort = (): void => {
      canceled.reject(
        new SqlUnavailableError({ connection: this.name, driver: this.tech, op: 'connect' }),
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted === true) {
      onAbort();
    }
    try {
      await Promise.race([database.run({ sql: 'SELECT 1', ...this._gax() }), canceled.promise]);
    } catch (e) {
      const closing = (async () => {
        await database.close().catch(() => undefined);
        await spanner.close().catch(() => undefined);
      })();
      if (signal?.aborted !== true) {
        await closing;
      }
      throw e;
    } finally {
      signal?.removeEventListener('abort', onAbort);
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
      // Several statements separated by `;` go as one batch, as Spanner applies schema changes.
      const [operation] = await native.updateSchema(this._ddlStatementsOf(sql));
      await this._bounded(operation);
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
          this._rows<never>(() => snapshot.runStream(this._statementOf(sql, params))),
        native: snapshot,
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
      stream: (sql, params) =>
        this._rows<never>(() => tx.runStream(this._statementOf(sql, params))),
      batch: async (sql, paramSets) => {
        // The statements' own call options are not read by a batch; its deadline is given here,
        // so the server stops a batch that runs past the statement timeout.
        const [counts] = await tx.batchUpdate(
          paramSets.map((p) => this._statementOf(sql, p)),
          this._gax(),
        );
        return counts.reduce((sum, count) => sum + count, 0);
      },
      native: tx,
      commit: async () => {
        await tx.commit(this._gax());
      },
      rollback: async () => {
        await tx.rollback();
      },
    };
  }

  /**
   * The `Transaction` of `@google-cloud/spanner` that holds the open transaction of the running
   * call (the strong `Snapshot` of a read-only one), `undefined` outside one:
   * `db.activeNative()?.runUpdate(...)`. Its statements are committed or rolled back with the rest
   * (the rules of `SqlBase.activeNative`). Never call its `begin`, `commit`, `rollback` or `end`;
   * a statement Spanner aborts on it (a conflict) fails the transaction, which runs again only
   * with the `retries` of its options. Its statements take the library's own form
   * (`{ sql, params, types }`), without the statement timeout of the connection.
   */
  override activeNative(candidate?: object): Transaction | Snapshot | undefined {
    return super.activeNative(candidate) as Transaction | Snapshot | undefined;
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
    yield* this._rows<R>(() => native.runStream(this._statementOf(sql, params)));
  }

  /**
   * The rows of a stream of the library, opened only when the reader reads: a stream opened
   * earlier (when `tx.stream(...)` is called) would start its request at once, and an error of it
   * before the reader iterates would find no listener and end the process. Ended (`destroy`) when
   * the reader stops or the stream fails.
   * @yields {R} Each row as it comes.
   */
  private async *_rows<R>(
    open: () => AsyncIterable<unknown> & { destroy(): unknown },
  ): AsyncGenerator<R> {
    const stream = open();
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
   * the value is a `NewsqlSpannerParam`, whose type is sent as it is. In the PostgreSQL dialect an
   * array of parameters is `$1`, `$2`, ..., which the library names `p1`, `p2`, ...
   * @throws {DeveloperError} `leyyo.sql.spanner.positional-params` for an array of parameters in
   * the GoogleSQL dialect.
   */
  private _statementOf(sql: string, params?: SqlParams): SpannerStatement {
    if (Array.isArray(params) && this._dialect === 'postgresql') {
      return this._statementOf(
        sql,
        Object.fromEntries(
          (params as readonly unknown[]).map((v, index) => [`p${String(index + 1)}`, v]),
        ),
      );
    }
    if (Array.isArray(params)) {
      throw new DeveloperError(
        'leyyo.sql.spanner.positional-params',
        'Spanner takes named parameters (@id, @name) as an object',
        {
          connection: this.name,
          driver: this.tech,
          hint: 'A GoogleSQL database of Spanner binds parameters by name (@id in the SQL, id in the object); it has no positional ? or $1 parameters. Only a PostgreSQL-dialect database takes $1.',
          fix: "Name the parameters in the SQL and pass an object: execute('UPDATE users SET name = @name WHERE id = @id', { id: 7, name: 'Ada' }); for a PostgreSQL-dialect database set dialect: 'postgresql'.",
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
   * Runs a DML statement as partitioned DML (`runPartitionedUpdate`): Spanner splits it over the
   * partitions of the table and runs each part in a transaction of its own, so it may change more
   * rows than one transaction can, and never holds the whole table locked. It is not atomic: a
   * failure leaves the parts that ran done, and a part may run more than once, so the statement
   * must be idempotent (`UPDATE ... SET status = 'archived' WHERE ...`, `DELETE ... WHERE ...`) and
   * may not read another table. The answer is the lower bound of the rows it changed. The statement
   * timeout bounds it as a whole.
   * @throws {DeveloperError} `leyyo.sql.unsupported-transaction` inside a transaction of this
   * connection: partitioned DML runs outside every transaction.
   * @throws {SqlUnavailableError} when the connection is not open, and the other error classes,
   * mapped from the library's error.
   */
  async updatePartitioned(sql: string, params?: SqlParams): Promise<number> {
    this._refuseInTransaction(
      'partitioned DML in a transaction',
      'run updatePartitioned outside the transaction, or execute the statement in it',
    );
    return this._withNative('update-partitioned', async (native) => {
      const [count] = await native.runPartitionedUpdate(this._statementOf(sql, params));
      return count;
    });
  }

  /**
   * Applies mutations (`insert`, `update`, `upsert`, `replace`, `delete` of rows by their columns,
   * without SQL) in one read-write transaction of their own: all of them or none. Mutations are
   * Spanner's cheapest writes, sent with the commit, with no statement to parse; their rows are
   * written as given (a column left out of an `update` or `upsert` keeps its value). Spanner
   * aborting the transaction for a conflict is retried by the library within the statement timeout,
   * which is safe: nothing of it is applied before the commit.
   * @throws {DeveloperError} `leyyo.sql.unsupported-transaction` inside a transaction of this
   * connection, `leyyo.sql.spanner.mutation-kind` for a kind that is not a
   * `NewsqlSpannerMutationKind`.
   * @throws {SqlUnavailableError} when the connection is not open, and the other error classes
   * (`SqlDuplicateError` for an `insert` of a taken key, `SqlQueryError` for an `update` of a missing
   * row), mapped from the library's error.
   */
  async mutate(mutations: readonly NewsqlSpannerMutation[]): Promise<void> {
    this._refuseInTransaction(
      'mutations in a transaction',
      'apply the mutations outside the transaction, or write them with INSERT, UPDATE or DELETE in it',
    );
    for (const mutation of mutations) {
      if (!(NewsqlSpannerMutationKindItems as readonly unknown[]).includes(mutation.kind)) {
        throw new DeveloperError(
          'leyyo.sql.spanner.mutation-kind',
          'The kind of a Spanner mutation is not one of NewsqlSpannerMutationKind',
          {
            connection: this.name,
            kind: mutation.kind,
            hint: `A mutation is one of ${NewsqlSpannerMutationKindItems.join(', ')}.`,
            fix: "Give a known kind: { kind: 'upsert', table: 'users', rows: [{ id: 7, name: 'Ada' }] } or { kind: 'delete', table: 'users', keys: [7] }.",
          },
        );
      }
    }
    if (mutations.length === 0) {
      return;
    }
    const timeout = this._timeoutMs;
    await this._withNative('mutate', (native) =>
      native.runTransactionAsync(timeout === undefined ? {} : { timeout }, async (tx) => {
        for (const mutation of mutations) {
          if (mutation.kind === 'delete') {
            tx.deleteRows(mutation.table, [...mutation.keys] as Parameters<
              typeof tx.deleteRows
            >[1]);
          } else {
            tx[mutation.kind](mutation.table, [...mutation.rows]);
          }
        }
        await tx.commit(this._gax());
      }),
    );
  }

  /**
   * Runs a query as a stale read: a single-use read-only transaction at the timestamp the
   * staleness gives, served by the nearest replica without a lock. `maxStalenessMs` and
   * `minReadTimestamp` let Spanner pick the newest data the replica has. Inside a transaction of
   * this connection it still reads outside it, at its own timestamp.
   * @throws {SqlUnavailableError} when the connection is not open, and the other error classes,
   * mapped from the library's error.
   */
  async readStale<R = Record<string, unknown>>(
    sql: string,
    params: SqlParams | undefined,
    staleness: NewsqlSpannerStaleness,
  ): Promise<SqlResult<R>> {
    const bounds = this._boundsOf(staleness);
    return this._withNative('read-stale', async (native) => {
      const [rows] = await native.run(this._statementOf(sql, params), bounds);
      return { rows: rows as R[], affected: 0 };
    });
  }

  /**
   * Runs `work` in a read-only snapshot: every read of it sees the database at one timestamp, the
   * newest one (strong) without `staleness`, else exactly `exactStalenessMs` old or as of
   * `readTimestamp`. The snapshot ends when the work ends.
   * @throws {DeveloperError} `leyyo.sql.spanner.snapshot-staleness` for `maxStalenessMs` or
   * `minReadTimestamp`, which Spanner takes for a single read only (`readStale`).
   * @throws {SqlUnavailableError} when the connection is not open, and the other error classes,
   * mapped from the library's error; an error of the work itself is thrown as it is.
   */
  async readSnapshot<T>(
    work: (snapshot: NewsqlSpannerSnapshot) => Promise<T>,
    staleness?: NewsqlSpannerStaleness,
  ): Promise<T> {
    if (
      staleness !== undefined &&
      ('maxStalenessMs' in staleness || 'minReadTimestamp' in staleness)
    ) {
      throw new DeveloperError(
        'leyyo.sql.spanner.snapshot-staleness',
        'A Spanner snapshot of several reads takes no maxStalenessMs or minReadTimestamp',
        {
          connection: this.name,
          hint: 'Spanner picks the timestamp of a bounded staleness for one read only; a snapshot of several reads needs a fixed one.',
          fix: 'Give the snapshot exactStalenessMs or readTimestamp, or read once with readStale(sql, params, { maxStalenessMs }).',
        },
      );
    }
    const bounds = staleness === undefined ? { strong: true } : this._boundsOf(staleness);
    const snapshot = await this._withNative('read-snapshot', async (native) => {
      const [opened] = await native.getSnapshot(bounds);
      return opened;
    });
    try {
      return await work(this._snapshotReader(snapshot));
    } finally {
      snapshot.end();
    }
  }

  /** The reads of a snapshot of the library, with the errors mapped. */
  private _snapshotReader(snapshot: Snapshot): NewsqlSpannerSnapshot {
    return {
      execute: async <R>(sql: string, params?: SqlParams): Promise<SqlResult<R>> => {
        try {
          const [rows] = await snapshot.run(this._statementOf(sql, params));
          return { rows: rows as R[], affected: 0 };
        } catch (e) {
          throw this.mapError(e, 'read-snapshot');
        }
      },
      stream: <R>(sql: string, params?: SqlParams): AsyncIterable<R> =>
        this._mappedRows(this._rows<R>(() => snapshot.runStream(this._statementOf(sql, params)))),
    };
  }

  /**
   * The rows of a stream, its error mapped.
   * @yields {R} Each row as it comes.
   */
  private async *_mappedRows<R>(rows: AsyncGenerator<R>): AsyncGenerator<R> {
    try {
      yield* rows;
    } catch (e) {
      throw this.mapError(e, 'read-snapshot');
    }
  }

  /**
   * Refuses work that Spanner runs outside every transaction when a transaction of this connection
   * is open in the current scope: it would not be part of it.
   * @throws {DeveloperError} `leyyo.sql.unsupported-transaction`.
   */
  private _refuseInTransaction(what: string, advice: string): void {
    if (this.activeTransaction(this) !== undefined) {
      throw this.unsupported(what, advice);
    }
  }

  /**
   * Runs `work` on the client: a connection left for its first use opens here, an optional one
   * known to be down fails at once; the outcome is reported to the connection, and an error of the
   * library is mapped.
   * @throws {SqlUnavailableError} when the connection is not open.
   */
  private async _withNative<T>(op: string, work: (native: Database) => Promise<T>): Promise<T> {
    const connection = connections.find('sql', this.name);
    connection?.assertUp();
    if (connection !== undefined && !this.isConnected) {
      await connection.ensureOpen();
    }
    if (!this.isConnected) {
      throw new SqlUnavailableError({ connection: this.name, driver: this.tech, op });
    }
    try {
      const result = await work(this.native);
      connection?.report();
      return result;
    } catch (e) {
      const error = this.mapError(e, op);
      connection?.report(error);
      throw error;
    }
  }

  /** The read bounds of the library for a staleness. */
  private _boundsOf(staleness: NewsqlSpannerStaleness): TimestampBounds {
    if ('exactStalenessMs' in staleness) {
      return { exactStaleness: staleness.exactStalenessMs };
    }
    if ('maxStalenessMs' in staleness) {
      return { maxStaleness: staleness.maxStalenessMs };
    }
    if ('readTimestamp' in staleness) {
      return { readTimestamp: this._timestampOf(staleness.readTimestamp) };
    }
    return { minReadTimestamp: this._timestampOf(staleness.minReadTimestamp) };
  }

  /**
   * A time as a protobuf timestamp, which the library takes as it is.
   * @see RFC 3339
   */
  private _timestampOf(time: Date): { seconds: number; nanos: number } {
    const ms = time.getTime();
    const seconds = Math.floor(ms / 1000);
    return { seconds, nanos: (ms - seconds * 1000) * 1_000_000 };
  }

  /**
   * The emulator of the connection: `SPANNER_EMULATOR_HOST`, which the library reads for every
   * client of the process, else `emulatorHost` of the options; `undefined` for none.
   */
  private _emulatorOf(options: NewsqlSpannerOptions): string | undefined {
    const env = process.env['SPANNER_EMULATOR_HOST'];
    if (env !== undefined && env !== '') {
      return env;
    }
    return options.emulatorHost === undefined || options.emulatorHost === ''
      ? undefined
      : options.emulatorHost;
  }

  /**
   * The host and the port of `emulatorHost`.
   * @throws {DeveloperError} `leyyo.sql.spanner.emulator-host` when it is not `host:port`.
   */
  private _addressOf(emulatorHost: string): { servicePath: string; port: number } {
    const found = /^([^:/\s]+|\[[0-9a-fA-F:]+\]):(\d{1,5})$/.exec(emulatorHost);
    const port = Number(found?.[2]);
    if (found === null || port < 1 || port > 65535) {
      throw new DeveloperError(
        'leyyo.sql.spanner.emulator-host',
        'The emulatorHost of a Spanner connection is not host:port',
        {
          connection: this.name,
          emulatorHost,
          hint: 'The emulator is reached by plain gRPC at a host and a port, without a scheme.',
          fix: "Give it as host:port: emulatorHost: 'localhost:9010' (NEWSQL_SPANNER_EMULATOR_HOST=localhost:9010).",
        },
      );
    }
    return { servicePath: String(found[1]).replace(/^\[|\]$/g, ''), port };
  }

  /**
   * The client options of an emulator given in `emulatorHost`, as the library sets them for
   * `SPANNER_EMULATOR_HOST`: its host and port, and plain gRPC (`@grpc/grpc-js`, loaded only here).
   */
  private async _emulatorOptionsOf(emulatorHost: string): Promise<SpannerOptions> {
    const { credentials } = await import('@grpc/grpc-js');
    return { ...this._addressOf(emulatorHost), sslCreds: credentials.createInsecure() };
  }

  /**
   * Maps like `SqlBase.mapError`, and RESOURCE_EXHAUSTED to `NewsqlQuotaError` (429), which
   * `errorClassOf` cannot give: it is not a class of `@leyyo/sql`.
   */
  override mapError(e: unknown, op = 'execute'): BaseError {
    if (!(e instanceof BaseError) && this._grpcCodeOf(e) === RESOURCE_EXHAUSTED) {
      return NewsqlQuotaError.from(e, { connection: this.name, driver: this.tech, op });
    }
    return super.mapError(e, op);
  }

  /**
   * Spanner has no savepoints: `savepoint(...)` and `@Transactional({ propagation: 'nested' })`
   * inside a transaction are refused.
   * @throws {DeveloperError} `leyyo.sql.unsupported-transaction`.
   */
  protected override savepointSql(): never {
    throw this.unsupported(
      'savepoints',
      "run the part that may fail in a transaction of its own (propagation 'requires-new'), or check before writing",
    );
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
   * Waits for a schema change within the schema timeout, unless it is turned off. A change that
   * runs past it is cancelled on the server (`_cancel`) without the caller waiting for it: waiting
   * only gave up on the change, whose backfill would go on.
   * @throws {SqlTimeoutError} when it takes longer; the connection stays up.
   */
  private async _bounded(operation: SchemaChange): Promise<void> {
    const done = operation.promise();
    const timeout = this._schemaTimeoutMs;
    if (timeout === undefined) {
      await done;
      return;
    }
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new SqlTimeoutError({ connection: this.name, driver: this.tech, op: 'schema-change' }),
        );
        void this._cancel(operation);
      }, timeout);
    });
    try {
      await Promise.race([done, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Cancels a schema change that ran past the schema timeout (`CancelOperation`), so Spanner stops
   * it and its backfill (one statement per change, so nothing of it stays half done), within
   * `cancelTimeoutMs` (5 s by default, `0` for no limit). It never rejects: a failure is logged as
   * a warning; an operation that is gone or already done is no failure.
   */
  private async _cancel(operation: SchemaChange): Promise<void> {
    const limit = this._cancelTimeoutMs;
    let timer: NodeJS.Timeout | undefined;
    try {
      const cancelled = operation.cancel();
      await (limit === undefined
        ? cancelled
        : Promise.race([
            cancelled,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                reject(
                  new SqlTimeoutError({
                    connection: this.name,
                    driver: this.tech,
                    op: 'cancel-schema-change',
                  }),
                );
              }, limit);
            }),
          ]));
    } catch (e) {
      const code = this._grpcCodeOf(e);
      if (code === undefined || !CANCEL_GONE.has(code)) {
        log.warn('A timed-out schema change could not be stopped on the server', e, {
          connection: this.name,
          driver: this.tech,
        });
      }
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
   * How long the wait for a schema change may take: `schemaTimeoutMs` of the options, 30 minutes
   * without it; `0` turns it off.
   */
  private _schemaTimeoutOf(options: NewsqlSpannerOptions): number {
    return options.schemaTimeoutMs ?? SCHEMA_TIMEOUT_MS;
  }

  /**
   * How long cancelling a schema change that ran past its timeout may take: `cancelTimeoutMs` of
   * the options, 5 seconds without it; `0` turns the limit off.
   */
  private _cancelTimeoutOf(options: NewsqlSpannerOptions): number {
    return options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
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
  /**
   * The statements of a schema change, split at the `;` outside quotes and comments; empty ones
   * left out. Spanner takes a batch of DDL statements in one `updateSchema`, never a `;` in one.
   */
  private _ddlStatementsOf(sql: string): string[] {
    const statements: string[] = [];
    let start = 0;
    let quote: string | undefined;
    for (let at = 0; at < sql.length; at++) {
      const char = sql[at];
      if (quote !== undefined) {
        if (char === '\\') {
          at++;
        } else if (char === quote) {
          quote = undefined;
        }
      } else if (char === "'" || char === '"' || char === '`') {
        quote = char;
      } else if (char === '-' && sql[at + 1] === '-') {
        const end = sql.indexOf('\n', at);
        at = end < 0 ? sql.length : end;
      } else if (char === ';') {
        statements.push(sql.slice(start, at));
        start = at + 1;
      }
    }
    statements.push(sql.slice(start));
    return statements.map((i) => i.trim()).filter((i) => i.length > 0);
  }

  /**
   * The table of a taken key: Spanner names it at the end of its message ("it conflicts with row
   * [...] in table orders").
   */
  protected override tableOf(e: unknown): string | undefined {
    if (!(e instanceof Error)) {
      return undefined;
    }
    return /\bin table `?(\w+(?:\.\w+)*)`?/i.exec(e.message)?.[1];
  }

  private _firstWordOf(sql: string): string {
    return (/^[A-Za-z]+/.exec(sql.replace(LEADING, ''))?.[0] ?? '').toUpperCase();
  }
}
