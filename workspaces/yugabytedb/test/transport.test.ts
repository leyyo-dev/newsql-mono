import { afterEach, describe, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sqls } from '@leyyo/sql';
import { NEWSQL_YUGABYTEDB_CONFIG, NewsqlYugabytedb } from '@leyyo/newsql-yugabytedb';

afterEach(() => {
  sqls.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
});

const OFF = { host: 'yb.internal', database: 'app', user: 'app', password: 'p' };

describe('transport policy (common-1660)', () => {
  test('[newsql-t120] YugabyteDB follows sql-postgres: off loopback plain TCP is refused in production unless NEWSQL_YUGABYTEDB_INSECURE_REASON or insecure gives a reason; the default and loopback go', () => {
    config.load({
      sources: [
        testTool.source({
          DEPLOY_ENV: 'production',
          NEWSQL_YUGABYTEDB_HOST: 'yb.internal',
          NEWSQL_YUGABYTEDB_DATABASE: 'app',
          NEWSQL_YUGABYTEDB_USER: 'app',
          NEWSQL_YUGABYTEDB_SSL: 'false',
          NEWSQL_YUGABYTEDB_INSECURE_REASON: 'closed network',
        }),
      ],
    });
    assert.equal(
      testTool.codeOf(() =>
        NewsqlYugabytedb.create('refused')
          .configure({ ...OFF, ssl: false })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    sqls.$testReset();
    NewsqlYugabytedb.create('verified').configure(OFF).attach();
    NewsqlYugabytedb.create('local')
      .configure({ ...OFF, host: 'localhost', ssl: false })
      .attach();
    testMatch.same(transportPolicy.exceptions(), []);
    NewsqlYugabytedb.create().configure(NEWSQL_YUGABYTEDB_CONFIG).attach().$leyyo.options();
    NewsqlYugabytedb.create('orders')
      .configure({ ...OFF, ssl: false, insecure: { reason: 'legacy server' } })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      { name: 'main', address: 'yb.internal', tls: 'none', reason: 'closed network' },
      { name: 'orders', reason: 'legacy server' },
    ]);
  });
});
