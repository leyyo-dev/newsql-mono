import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { Config, config, ConfigLoadError, registry, Sealed } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { NewsqlServerConfig } from '@leyyo/newsql';

/** A driver's config, as each NewSQL driver declares its own. */
@Config('newsql.test.TestConfig', { prefix: 'NSQLT', onDemand: true })
class TestConfig extends NewsqlServerConfig {}

afterEach(() => {
  config.$testReset();
});

describe('server config', () => {
  test('[newsql-t20] reads the fields under the prefix of the class that extends it', () => {
    config.load({
      sources: [
        testTool.source({
          NSQLT_HOST: 'db.local',
          NSQLT_DATABASE: 'app',
          NSQLT_USER: 'root',
          NSQLT_POOL_MAX: '20',
          PGHOST: 'other.local',
        }),
      ],
    });
    testMatch.like(config.get(TestConfig), {
      host: 'db.local',
      database: 'app',
      user: 'root',
      password: undefined,
      pool: { max: 20 },
    });
  });

  test("[newsql-t21] has no aliases: the protocol library's variables name another server", () => {
    config.load({
      sources: [testTool.source({ PGHOST: 'other.local', PGDATABASE: 'x', PGUSER: 'x' })],
    });
    assert.throws(() => config.get(TestConfig), ConfigLoadError);
  });

  test('[newsql-t22] reads the timeouts, the stream idle timeout too; missing ones stay to the driver defaults', () => {
    config.load({
      sources: [
        testTool.source({
          NSQLT_HOST: 'db.local',
          NSQLT_DATABASE: 'app',
          NSQLT_USER: 'root',
          NSQLT_STREAM_IDLE_TIMEOUT_MS: '0',
          NSQLT_STATEMENT_TIMEOUT_MS: '120000',
        }),
      ],
    });
    testMatch.like(config.get(TestConfig), {
      connectTimeoutMs: undefined,
      statementTimeoutMs: 120_000,
      streamIdleTimeoutMs: 0,
    });
  });
});

describe('sealed fields', () => {
  test('[newsql-t23] the connection fields are sealed, so a change while running never touches them; tuning fields stay open', () => {
    const sealed = registry
      .decoratorsOf(NewsqlServerConfig, { def: registry.get(Sealed) })
      .map((e) => e.member)
      .sort();
    testMatch.same(sealed, ['database', 'host', 'insecure', 'password', 'port', 'ssl', 'user']);
  });
});
