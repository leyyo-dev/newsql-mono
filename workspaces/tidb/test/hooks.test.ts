import { afterEach, describe, expect, it } from 'vitest';
import { sourceHookTool } from '@leyyo/core';
import { sqls, type SourceOpened, type SqlSettings } from '@leyyo/sql';
import {
  NewsqlTidb,
  NewsqlTidbConfig,
  NewsqlTidbSetup,
  type NewsqlTidbOptions,
} from '@leyyo/newsql-tidb';

/** The native client of the driver, as it types it. */
type Native = NewsqlTidb['native'];

/** NewsqlTidb without a server: `open` gives a stand-in client, `shut` does nothing. */
class OfflineTidb extends NewsqlTidb {
  static override create(name?: string): NewsqlTidbSetup {
    return new NewsqlTidbSetup(
      name,
      (settings, n, library) => new OfflineTidb(n, settings, library),
      NewsqlTidbConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlTidbOptions, NewsqlTidbOptions>,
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
    const db = OfflineTidb.create()
      .configure({ host: 'db.local', database: 'app', user: 'root', password: 'Fener77!!' })
      .attach();
    await db.connect();
    await settle();
    const [event] = got;
    expect(event).toMatchObject({
      area: 'sql',
      tech: 'tidb',
      name: 'main',
      given: 'options',
      fields: { host: 'db.local', database: 'app', user: 'root' },
    });
    expect(event?.fields['password']).toEqual(sourceHookTool.digest('Fener77!!', KEY));
    expect(JSON.stringify(event)).not.toContain('Fener77');
    await db.close();
  });
});
