import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { sourceHookTool } from '@leyyo/core';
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

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const KEY = { id: 'k1', secret: 'newsql-hook-key' };

/**
 * The hooks test every NewSQL driver on a host shares, without a server: `open` gives a stand-in
 * client and `shut` does nothing.
 */
export function serverHooksSuite(target: ServerHooksTarget): void {
  afterEach(() => {
    sqls.$testReset();
  });

  describe('[4.1] hooks', () => {
    it('[4.1.1] the connection reports through sqls.hook with its tech; the password as a digest', async () => {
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
        .configure({ host: 'db.local', database: 'app', user: target.user, password: 'Fener77!!' })
        .attach();
      await db.connect();
      onTestFinished(() => db.close());
      await settle();
      const [event] = got;
      expect(event).toMatchObject({
        area: 'sql',
        tech: target.tech,
        name: 'main',
        given: 'options',
        fields: { host: 'db.local', database: 'app', user: target.user },
      });
      expect(event?.fields['password']).toEqual(sourceHookTool.digest('Fener77!!', KEY));
      expect(JSON.stringify(event)).not.toContain('Fener77');
    });
  });
}
