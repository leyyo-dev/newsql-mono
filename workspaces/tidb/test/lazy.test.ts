import { NewsqlTidb, NEWSQL_TIDB_CONFIG } from '@leyyo/newsql-tidb';
import { serverLazySuite } from '../../base/test/server-lazy.ts';

// The lazy-open test of every NewSQL driver, with what this driver differs in.
serverLazySuite({
  driver: NewsqlTidb,
  config: NEWSQL_TIDB_CONFIG,
  prefix: 'NEWSQL_TIDB',
  keys: { HOST: 'db.local', DATABASE: 'app', USER: 'root' },
});
