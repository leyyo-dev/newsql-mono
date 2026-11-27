import { NewsqlSpanner, NEWSQL_SPANNER_CONFIG } from '@leyyo/newsql-spanner';
import { serverLazySuite } from '../../base/test/server-lazy.ts';

// The lazy-open test of every NewSQL driver, with what this driver differs in.
serverLazySuite({
  driver: NewsqlSpanner,
  config: NEWSQL_SPANNER_CONFIG,
  prefix: 'NEWSQL_SPANNER',
  keys: { PROJECT_ID: 'acme', INSTANCE: 'main', DATABASE: 'orders' },
});
