import { afterEach, describe, onTestFinished, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { sourceHookTool } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sqls, type SourceOpened, type SqlBase, type SqlServerOptions } from '@leyyo/sql';

/** A NewSQL driver on a host, as the hooks test uses it. */
interface ServerDriver {
  readonly prototype: object;
  create(): { configure(options: SqlServerOptions): { attach(): SqlBase } };
}

/** What the hooks tests of the server drivers (CockroachDB, TiDB, YugabyteDB) differ in. */
export interface ServerHooksTarget {
  /** The driver's class. */
  readonly driver: ServerDriver;
  /** The tech it reports. */
  readonly tech: string;
  /** The user its tests connect as. */
  readonly user: string;
}

const KEY = { id: 'k1', secret: 'newsql-hook-key' };

/**
 * The hooks test every NewSQL driver on a host shares, without a server: `open` gives a stand-in
 * client and `shut` does nothing.
 */
export function serverHooksSuite(target: ServerHooksTarget): void {
  afterEach(() => {
    sqls.$testReset();
  });

  describe('hooks', () => {
    test('[newsql-t24] the connection reports through sqls.hook with its tech; the password as a digest', async () => {
      const proto = target.driver.prototype as {
        open(): Promise<unknown>;
        shut(): Promise<void>;
      };
      vi.spyOn(proto, 'open').mockResolvedValue({});
      vi.spyOn(proto, 'shut').mockResolvedValue(undefined);
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      const got: SourceOpened[] = [];
      sqls.hook({ opened: (e) => void got.push(e) }, { digestKey: KEY });
      const db = target.driver
        .create()
        .configure({
          host: 'db.local',
          database: 'app',
          user: target.user,
          password: 'Foobar123!!',
        })
        .attach();
      await db.connect();
      onTestFinished(() => db.close());
      await testTool.settle();
      const [event] = got;
      testMatch.like(event, {
        area: 'sql',
        tech: target.tech,
        name: 'main',
        given: 'options',
        fields: { host: 'db.local', database: 'app', user: target.user },
      });
      testMatch.same(event?.fields['password'], sourceHookTool.digest('Foobar123!!', KEY));
      assert.ok(!JSON.stringify(event).includes('Foobar123'));
    });
  });

  describe('the open', () => {
    test('[newsql-t157] an abort of the open reaches the driver below', async () => {
      const below = Object.getPrototypeOf(target.driver.prototype) as {
        open(options: unknown, signal?: AbortSignal): Promise<unknown>;
      };
      const open = vi.spyOn(below, 'open').mockImplementation(
        (_options, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(signal.reason as Error);
            });
          }),
      );
      onTestFinished(() => {
        vi.restoreAllMocks();
      });
      const db = target.driver
        .create()
        .configure({ host: 'db.local', database: 'app', user: target.user, password: 'p' })
        .attach();
      const stop = new AbortController();
      const connecting = db.connect(stop.signal);
      await testTool.settle();
      stop.abort();
      await assert.rejects(connecting);
      assert.equal(open.mock.calls.length, 1);
      assert.equal(open.mock.calls[0]?.[1]?.aborted, true);
    });
  });
}
