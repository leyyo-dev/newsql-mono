import { NewsqlCockroachdb, NEWSQL_COCKROACHDB_CONFIG } from '@leyyo/newsql-cockroachdb';
import { serverLazySuite } from '../../base/test/server-lazy.ts';

// The lazy-open test of every NewSQL driver, with what this driver differs in.
serverLazySuite({
  driver: NewsqlCockroachdb,
  config: NEWSQL_COCKROACHDB_CONFIG,
  prefix: 'NEWSQL_COCKROACHDB',
  keys: { HOST: 'db.local', DATABASE: 'app', USER: 'root' },
});
