import { describe, expect, it } from 'vitest';
import {
  Config,
  HookSet,
  sourceHookTool,
  sourceSettings,
  type SourceHook,
  type SourceOpened,
} from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';

/** A driver's config, as each NewSQL driver declares its own. */
@Config('newsql.test.HookConfig', { prefix: 'NSQLH', onDemand: true })
class HookConfig extends NewsqlServerConfig {}

/** A NewSQL connection, for its class name. */
class FakeNewsql {
  readonly tech = 'cockroachdb';
}

/** Waits until the hooks' calls, which are not awaited, ran. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const KEY = { id: 'k1', secret: 'newsql-hook-key' };

describe('[3.1] hooks', () => {
  // The drivers report through `sqls.hook(...)` of `@leyyo/sql`; this checks what their configs
  // give the event: the password of a config extending NewsqlServerConfig is a secret.
  it('[3.1.1] the password of a driver config arrives as a digest, never in clear', async () => {
    const hooks = new HookSet<SourceHook>('sql', '@leyyo/sql');
    const got: SourceOpened[] = [];
    hooks.add({ opened: (e) => void got.push(e) }, { digestKey: KEY });
    const options = { host: 'db.local', database: 'app', user: 'root', password: 'Fener77!!' };
    const settings = sourceSettings.of(options, HookConfig, { area: 'sql', name: 'main' }, 'main');
    sourceHookTool.opened(hooks, {
      area: 'sql',
      tech: 'cockroachdb',
      name: 'main',
      driver: new FakeNewsql(),
      settings,
      options,
      library: undefined,
    });
    await settle();
    expect(got[0]?.fields).toEqual({
      host: 'db.local',
      database: 'app',
      user: 'root',
      password: sourceHookTool.digest('Fener77!!', KEY),
    });
    expect(JSON.stringify(got[0])).not.toContain('Fener77');
  });
});
