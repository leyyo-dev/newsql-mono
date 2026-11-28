import { describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import {
  Config,
  HookSet,
  sourceHookTool,
  sourceSettings,
  type SourceHook,
  type SourceOpened,
} from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { NewsqlServerConfig } from '@leyyo/newsql';

/** A driver's config, as each NewSQL driver declares its own. */
@Config('newsql.test.HookConfig', { prefix: 'NSQLH', onDemand: true })
class HookConfig extends NewsqlServerConfig {}

/** A NewSQL connection, for its class name. */
class FakeNewsql {
  readonly tech = 'cockroachdb';
}

const KEY = { id: 'k1', secret: 'newsql-hook-key' };

describe('hooks', () => {
  // The drivers report through `sqls.hook(...)` of `@leyyo/sql`; this checks what their configs
  // give the event: the password of a config extending NewsqlServerConfig is a secret.
  test('[newsql-t18] the password of a driver config arrives as a digest, never in clear', async () => {
    const hooks = new HookSet<SourceHook>('sql', '@leyyo/sql');
    const got: SourceOpened[] = [];
    hooks.add({ opened: (e) => void got.push(e) }, { digestKey: KEY });
    const options = { host: 'db.local', database: 'app', user: 'root', password: 'Foobar123!!' };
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
    await testTool.settle();
    testMatch.same(got[0]?.fields, {
      host: 'db.local',
      database: 'app',
      user: 'root',
      password: sourceHookTool.digest('Foobar123!!', KEY),
    });
    assert.ok(!JSON.stringify(got[0]).includes('Foobar123'));
  });
});
