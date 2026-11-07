import { afterEach, describe, expect, it } from 'vitest';
import { Config, config, ConfigLoadError, type ConfigSource } from '@leyyo/core';
import { NewsqlServerConfig } from '@leyyo/newsql';

/** A driver's config, as each NewSQL driver declares its own. */
@Config('newsql.test.TestConfig', { prefix: 'NSQLT', onDemand: true })
class TestConfig extends NewsqlServerConfig {}

/** A config source of fixed values. */
const env = (values: Record<string, string>): ConfigSource => ({
  name: 'env',
  keys: () => Object.keys(values),
  get: (key) => values[key],
});

afterEach(() => {
  config.$testReset();
});

describe('[2.1] server config', () => {
  it('[2.1.1] reads the fields under the prefix of the class that extends it', () => {
    config.load({
      sources: [
        env({
          NSQLT_HOST: 'db.local',
          NSQLT_DATABASE: 'app',
          NSQLT_USER: 'root',
          NSQLT_POOL_MAX: '20',
          PGHOST: 'other.local',
        }),
      ],
    });
    expect(config.get(TestConfig)).toMatchObject({
      host: 'db.local',
      database: 'app',
      user: 'root',
      password: undefined,
      pool: { max: 20 },
    });
  });

  it("[2.1.2] has no aliases: the protocol library's variables name another server", () => {
    config.load({ sources: [env({ PGHOST: 'other.local', PGDATABASE: 'x', PGUSER: 'x' })] });
    expect(() => config.get(TestConfig)).toThrow(ConfigLoadError);
  });
});
