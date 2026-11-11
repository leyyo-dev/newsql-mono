import { afterEach, describe, expect, it } from 'vitest';
import { sourceHookTool } from '@leyyo/core';
import { sqls, type SourceOpened, type SqlSettings } from '@leyyo/sql';
import {
  NewsqlYugabytedb,
  NewsqlYugabytedbConfig,
  NewsqlYugabytedbSetup,
  type NewsqlYugabytedbOptions,
} from '@leyyo/newsql-yugabytedb';

/** The native client of the driver, as it types it. */
type Native = NewsqlYugabytedb['native'];

/** NewsqlYugabytedb without a server: `open` gives a stand-in client, `shut` does nothing. */
class OfflineYugabytedb extends NewsqlYugabytedb {
  static override create(name?: string): NewsqlYugabytedbSetup {
    return new NewsqlYugabytedbSetup(
      name,
      (settings, n, library) => new OfflineYugabytedb(n, settings, library),
      NewsqlYugabytedbConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlYugabytedbOptions, NewsqlYugabytedbOptions>,
    library: object | undefined,
  ) {
    // The factory gives the library options of the driver; their type is the driver's own.
    super(name, settings, library);
  }

  protected override open(): Promise<Native> {
    return Promise.resolve({} as Native);
  }

  protected override shut(): Promise<void> {
    return Promise.resolve();
  }
}

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const KEY = { id: 'k1', secret: 'newsql-hook-key' };

afterEach(() => {
  sqls.$testReset();
});

describe('[4.1] hooks', () => {
  it('[4.1.1] the connection reports through sqls.hook with its tech; the password as a digest', async () => {
    const got: SourceOpened[] = [];
    sqls.hook({ opened: (e) => void got.push(e) }, { digestKey: KEY });
    const db = OfflineYugabytedb.create()
      .configure({ host: 'db.local', database: 'app', user: 'yugabyte', password: 'Fener77!!' })
      .attach();
    await db.connect();
    await settle();
    const [event] = got;
    expect(event).toMatchObject({
      area: 'sql',
      tech: 'yugabytedb',
      name: 'main',
      given: 'options',
      fields: { host: 'db.local', database: 'app', user: 'yugabyte' },
    });
    expect(event?.fields['password']).toEqual(sourceHookTool.digest('Fener77!!', KEY));
    expect(JSON.stringify(event)).not.toContain('Fener77');
    await db.close();
  });
});
