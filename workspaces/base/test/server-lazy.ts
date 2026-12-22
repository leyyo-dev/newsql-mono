import { afterEach, describe, onTestFinished, test, vi, type MockInstance } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, connections, testResets } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { SqlHost, sqls, type SqlBase } from '@leyyo/sql';

/** A NewSQL driver, as the lazy-open test uses it. */
interface LazyDriver {
  readonly prototype: object;
  create(name?: string): { configure(value: string): { attach(): SqlBase } };
}

/** What the lazy-open tests of the NewSQL drivers differ in. */
export interface LazyTarget {
  /** The driver's class. */
  readonly driver: LazyDriver;
  /** The FQN of its config, its token in `.configure(...)`. */
  readonly config: string;
  /** The prefix of its config's keys (`NEWSQL_COCKROACHDB`). */
  readonly prefix: string;
  /** The required keys of its config without the prefix (`HOST`, `DATABASE`, ...), with values. */
  readonly keys: Readonly<Record<string, string>>;
}

/** The driver's `open`, `run` and `shut`, replaced so that no server and no library is needed. */
interface Replaced {
  open(): Promise<unknown>;
  run(): Promise<unknown>;
  shut(): Promise<void>;
}

/**
 * The lazy-open test every NewSQL driver shares, without a server: `open` gives a stand-in client,
 * `run` answers no rows and `shut` does nothing. A connection opens at start only when it is eager
 * (`.configure({ eager: true })`, `<PREFIX>_EAGER`, `SQL_EAGER` winning), else on its first
 * statement (dsr.3.8).
 */
export function serverLazySuite(target: LazyTarget): void {
  afterEach(async () => {
    connections.$testReset();
    sqls.$testReset();
    config.$testReset();
    await testResets.$testRun();
  });

  /** Replaces the driver's library calls; the spy of `open` counts the opens. */
  function offline(): MockInstance<Replaced['open']> {
    const proto = target.driver.prototype as Replaced;
    const open = vi.spyOn(proto, 'open').mockResolvedValue({});
    vi.spyOn(proto, 'run').mockResolvedValue({ rows: [], count: 0 });
    vi.spyOn(proto, 'shut').mockResolvedValue(undefined);
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    return open;
  }

  /** The keys of the driver's config under `prefix`, with `extra` on top. */
  function envOf(prefix: string, extra: Record<string, string> = {}): Record<string, string> {
    const keys = Object.entries(target.keys).map(([k, v]): [string, string] => [
      `${prefix}_${k}`,
      v,
    ]);
    return { ...Object.fromEntries(keys), ...extra };
  }

  /** Attaches `name` from the driver's config, loads `env` and runs the start of `SqlHost`. */
  async function start(name: string, env: Record<string, string>): Promise<SqlBase> {
    const db = target.driver.create(name).configure(target.config).attach();
    await bootstrap(env);
    return db;
  }

  /** Loads `env` and runs the start of `SqlHost`, which attaches the setups left without `.attach()`. */
  async function bootstrap(env: Record<string, string>): Promise<void> {
    config.load({ sources: [testTool.source(env, 'env')] });
    const host = new SqlHost();
    await host.connect();
    onTestFinished(() => host.close());
  }

  /**
   * `main` attached on its line and `reports` left without `.attach()` (dsr.4.5), both from the
   * driver's config, then the start of `SqlHost` with the keys of both and `extra`.
   */
  async function startBothForms(extra: Record<string, string> = {}): Promise<[SqlBase, SqlBase]> {
    const attached = target.driver.create('main').configure(target.config).attach();
    target.driver.create('reports').configure(target.config);
    await bootstrap({
      ...envOf(target.prefix),
      ...envOf(`${target.prefix}_REPORTS`),
      ...extra,
    });
    return [attached, sqls.get('reports')];
  }

  describe('when the connection opens', () => {
    test('[newsql-t108] a connection stays closed at start, idle and healthy, and opens on its first statement, once for concurrent ones', async () => {
      const open = offline();
      const db = await start('main', envOf(target.prefix));
      assert.equal(db.isConnected, false);
      assert.equal(open.mock.calls.length, 0);
      assert.equal(connections.find('sql', 'main')?.isIdle, true);
      assert.equal(
        testTool.codeOf(() => db.native),
        'leyyo.sql.not-open',
      );
      await Promise.all([db.execute('SELECT 1'), db.execute('SELECT 2')]);
      assert.equal(db.isConnected, true);
      assert.equal(open.mock.calls.length, 1);
      assert.equal(connections.find('sql', 'main')?.isIdle, false);
    });

    test('[newsql-t109] <PREFIX>_EAGER opens the connection at start; SQL_EAGER wins over it, both ways', async () => {
      offline();
      const eager = await start(
        'main',
        envOf(target.prefix, { [`${target.prefix}_EAGER`]: 'true' }),
      );
      assert.equal(eager.isConnected, true);
      connections.$testReset();
      sqls.$testReset();
      config.$testReset();
      const off = await start(
        'main',
        envOf(target.prefix, { [`${target.prefix}_EAGER`]: 'true', SQL_EAGER: 'false' }),
      );
      assert.equal(off.isConnected, false);
      connections.$testReset();
      sqls.$testReset();
      config.$testReset();
      const on = await start('main', envOf(target.prefix, { SQL_EAGER: 'true' }));
      assert.equal(on.isConnected, true);
    });

    test('[newsql-t111] a named connection reads its own <PREFIX>_<NAME>_EAGER, never the key of main', async () => {
      offline();
      const reportsPrefix = `${target.prefix}_REPORTS`;
      const reports = await start(
        'reports',
        envOf(reportsPrefix, { [`${reportsPrefix}_EAGER`]: 'true' }),
      );
      testMatch.same([reports.name, reports.isConnected], ['reports', true]);
      connections.$testReset();
      sqls.$testReset();
      config.$testReset();
      const lazy = await start(
        'reports',
        envOf(reportsPrefix, { [`${target.prefix}_EAGER`]: 'true' }),
      );
      assert.equal(lazy.isConnected, false);
    });

    test('[newsql-t113] a setup left without .attach() is attached at start and stays closed like an attached one: no library and no credentials are touched before its first statement', async () => {
      const open = offline();
      const [attached, left] = await startBothForms();
      testMatch.same(
        [attached, left].map((d) => [
          d.name,
          d.isConnected,
          connections.find('sql', d.name)?.isIdle,
        ]),
        [
          ['main', false, true],
          ['reports', false, true],
        ],
      );
      assert.equal(open.mock.calls.length, 0);
      await left.execute('SELECT 1');
      testMatch.same(
        [attached.isConnected, left.isConnected, open.mock.calls.length],
        [false, true, 1],
      );
    });

    test('[newsql-t121] without SqlHost a setup left without .attach() is built at the first read of the pool, and stays closed: nothing is registered before it and nothing opens', async () => {
      const open = offline();
      target.driver.create('reports').configure(target.config);
      config.load({ sources: [testTool.source(envOf(`${target.prefix}_REPORTS`), 'env')] });
      await testTool.settle();
      testMatch.same([connections.find('sql', 'reports'), open.mock.calls.length], [undefined, 0]);
      const left = sqls.find('reports');
      testMatch.same([left?.name, left?.isConnected], ['reports', false]);
      assert.equal(open.mock.calls.length, 0);
    });

    test('[newsql-t114] eager or not, both forms open alike: SQL_EAGER opens both at start, <PREFIX>_REPORTS_EAGER only the one left without .attach()', async () => {
      const open = offline();
      const both = await startBothForms({ SQL_EAGER: 'true' });
      testMatch.same(
        both.map((d) => d.isConnected),
        [true, true],
      );
      assert.equal(open.mock.calls.length, 2);
      connections.$testReset();
      sqls.$testReset();
      config.$testReset();
      const one = await startBothForms({ [`${target.prefix}_REPORTS_EAGER`]: 'true' });
      testMatch.same(
        one.map((d) => d.isConnected),
        [false, true],
      );
    });
  });
}
