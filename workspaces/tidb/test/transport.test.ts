import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sqls } from '@leyyo/sql';
import { NEWSQL_TIDB_CONFIG, NewsqlTidb } from '@leyyo/newsql-tidb';

afterEach(() => {
  sqls.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const OFF = { host: 'tidb.internal', database: 'app', user: 'app', password: 'p' };

describe('transport policy (common-1660)', () => {
  test('[newsql-t117] TiDB follows sql-mysql: off loopback plain or unverified TLS is refused in production unless NEWSQL_TIDB_INSECURE_REASON or insecure gives a reason; the default and loopback go', () => {
    load('production', {
      NEWSQL_TIDB_HOST: 'tidb.internal',
      NEWSQL_TIDB_DATABASE: 'app',
      NEWSQL_TIDB_USER: 'app',
      NEWSQL_TIDB_SSL: 'false',
      NEWSQL_TIDB_INSECURE_REASON: 'mTLS by the mesh',
    });
    for (const [options, native] of [
      [{ ...OFF, ssl: false }, {}],
      [OFF, { ssl: { rejectUnauthorized: false } }],
    ] as const) {
      assert.equal(
        testTool.codeOf(() =>
          NewsqlTidb.create('refused').configure(options).native(native).attach(),
        ),
        'leyyo.core.transport.refused',
      );
      sqls.$testReset();
    }
    NewsqlTidb.create('verified').configure(OFF).attach();
    NewsqlTidb.create('local')
      .configure({ ...OFF, host: '127.0.0.1', ssl: false })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
    NewsqlTidb.create().configure(NEWSQL_TIDB_CONFIG).attach().$leyyo.options();
    NewsqlTidb.create('orders')
      .configure({ ...OFF, ssl: false, insecure: { reason: 'legacy server' } })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'mysql',
        name: 'main',
        address: 'tidb.internal',
        tls: 'none',
        reason: 'mTLS by the mesh',
      },
      { kind: 'mysql', name: 'orders', reason: 'legacy server' },
    ]);
  });
});
