import { afterEach, describe, expect, it } from 'vitest';
import { sqls, type SourceOpened, type SqlSettings } from '@leyyo/sql';
import {
  NewsqlSpanner,
  NewsqlSpannerConfig,
  NewsqlSpannerSetup,
  type NewsqlSpannerOptions,
} from '@leyyo/newsql-spanner';

/** The database of the Spanner client, as the driver types it. */
type Native = NewsqlSpanner['native'];

/** NewsqlSpanner without a server: `open` gives a stand-in database, `shut` does nothing. */
class OfflineSpanner extends NewsqlSpanner {
  static override create(name?: string): NewsqlSpannerSetup {
    return new NewsqlSpannerSetup(
      name,
      (settings, n, library) => new OfflineSpanner(n, settings, library),
      NewsqlSpannerConfig,
    );
  }

  protected constructor(
    name: string,
    settings: SqlSettings<NewsqlSpannerOptions, NewsqlSpannerOptions>,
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

afterEach(() => {
  sqls.$testReset();
});

describe('[4.1] hooks', () => {
  it('[4.1.1] the connection reports through sqls.hook with its tech and its database', async () => {
    const got: SourceOpened[] = [];
    sqls.hook({ opened: (e) => void got.push(e), closed: () => undefined });
    const db = OfflineSpanner.create()
      .configure({ projectId: 'acme', instance: 'main', database: 'orders' })
      .attach();
    await db.connect();
    await settle();
    expect(got[0]).toMatchObject({
      area: 'sql',
      tech: 'spanner',
      name: 'main',
      given: 'options',
      fields: { projectId: 'acme', instance: 'main', database: 'orders' },
    });
    await db.close();
  });
});
