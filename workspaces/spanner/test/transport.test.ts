import { afterEach, describe, test, vi } from 'vitest';
import { strict as assert } from 'node:assert';
import { config, transportPolicy } from '@leyyo/core';
import { testMatch, testTool } from '@leyyo/core/testing';
import { sqls } from '@leyyo/sql';
import { NEWSQL_SPANNER_CONFIG, NewsqlSpanner } from '@leyyo/newsql-spanner';

afterEach(() => {
  sqls.$testReset();
  config.$testReset();
  transportPolicy.$testReset();
  vi.unstubAllEnvs();
});

/** Loads a config of `environment` with `env`. */
function load(environment: string, env: Record<string, string> = {}): void {
  config.load({ sources: [testTool.source({ DEPLOY_ENV: environment, ...env })] });
}

const DB = { instance: 'i', database: 'd' };

type SslCreds = NonNullable<
  Parameters<ReturnType<typeof NewsqlSpanner.create>['native']>[0]
>['sslCreds'];

describe('transport policy (common-1660)', () => {
  test('[newsql-t118] the emulator (plain gRPC) goes on loopback; off loopback it is refused in production unless NEWSQL_SPANNER_INSECURE_REASON or insecure gives a reason', () => {
    load('production', {
      NEWSQL_SPANNER_INSTANCE: 'i',
      NEWSQL_SPANNER_DATABASE: 'd',
      NEWSQL_SPANNER_INSECURE_REASON: 'emulator on a closed test network',
    });
    vi.stubEnv('SPANNER_EMULATOR_HOST', 'localhost:9010');
    NewsqlSpanner.create('local').configure(DB).attach();
    vi.stubEnv('SPANNER_EMULATOR_HOST', 'emulator.internal:9010');
    assert.equal(
      testTool.codeOf(() => NewsqlSpanner.create('refused').configure(DB).attach()),
      'leyyo.core.transport.refused',
    );
    NewsqlSpanner.create().configure(NEWSQL_SPANNER_CONFIG).attach().$leyyo.options();
    NewsqlSpanner.create('orders')
      .configure({ ...DB, insecure: { reason: 'emulator in the CI network' } })
      .attach();
    testMatch.like(transportPolicy.exceptions(), [
      {
        kind: 'spanner',
        name: 'main',
        address: 'emulator.internal:9010',
        tls: 'none',
        hasCredentials: false,
        reason: 'emulator on a closed test network',
      },
      { kind: 'spanner', name: 'orders', reason: 'emulator in the CI network' },
    ]);
  });

  test('[newsql-t119] off the emulator, insecure sslCreds of .native(...) are refused in production; the default TLS of the library is not reported', () => {
    load('production');
    vi.stubEnv('SPANNER_EMULATOR_HOST', undefined);
    NewsqlSpanner.create().configure(DB).attach();
    assert.equal(
      testTool.codeOf(() =>
        NewsqlSpanner.create('plain')
          .configure(DB)
          .native({
            apiEndpoint: 'spanner.internal',
            // What grpc.credentials.createInsecure() answers.
            sslCreds: { _isSecure: () => false } as unknown as NonNullable<SslCreds>,
          })
          .attach(),
      ),
      'leyyo.core.transport.refused',
    );
    testMatch.same(transportPolicy.exceptions(), []);
  });
});
