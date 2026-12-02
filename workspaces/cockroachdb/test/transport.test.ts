import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sqls } from '@leyyo/sql';
import { NEWSQL_COCKROACHDB_CONFIG, NewsqlCockroachdb } from '@leyyo/newsql-cockroachdb';

afterEach(() => {
  sqls.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const OFF = { host: 'db.internal', database: 'app', user: 'app', password: 'p' };

describe('transport policy (common-1660)', () => {
  test('[newsql-t115] CockroachDB follows sql-postgres: off loopback ssl: false or unverified TLS is refused in production, the default and loopback go', () => {
    load('production');
    for (const [options, native] of [
      [{ ...OFF, ssl: false }, {}],
      [OFF, { ssl: { rejectUnauthorized: false } }],
    ] as const) {
      assert.equal(
        testTool.codeOf(() =>
          NewsqlCockroachdb.create().configure(options).native(native).attach(),
        ),
        'leyyo.core.transport.refused',
      );
      sqls.$testReset();
    }
    NewsqlCockroachdb.create().configure(OFF).attach();
    sqls.$testReset();
    NewsqlCockroachdb.create()
      .configure({ ...OFF, host: '127.0.0.1', ssl: false })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
  });

  test('[newsql-t116] an exception with a reason is accepted in production, from NEWSQL_COCKROACHDB_INSECURE_REASON or the options', () => {
    load('production', {
      NEWSQL_COCKROACHDB_HOST: 'crdb.internal',
      NEWSQL_COCKROACHDB_DATABASE: 'app',
      NEWSQL_COCKROACHDB_USER: 'app',
      NEWSQL_COCKROACHDB_SSL: 'false',
      NEWSQL_COCKROACHDB_INSECURE_REASON: 'mTLS by the mesh',
    });
    NewsqlCockroachdb.create().configure(NEWSQL_COCKROACHDB_CONFIG).attach().$leyyo.options();
    NewsqlCockroachdb.create('orders')
      .configure({ ...OFF, ssl: false, insecure: { reason: 'legacy server' } })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { name: 'main', address: 'crdb.internal', tls: 'none', reason: 'mTLS by the mesh' },
      { name: 'orders', reason: 'legacy server', hasCredentials: true },
    ]);
    assert.equal(transportPolicy.exceptions().length, 2);
  });
});
