import { NewsqlYugabytedb, NEWSQL_YUGABYTEDB_CONFIG } from '@leyyo/newsql-yugabytedb';
import { serverLazySuite } from '../../base/test/server-lazy.ts';

// The lazy-open test of every NewSQL driver, with what this driver differs in.
serverLazySuite({
  driver: NewsqlYugabytedb,
  config: NEWSQL_YUGABYTEDB_CONFIG,
  prefix: 'NEWSQL_YUGABYTEDB',
  keys: { HOST: 'db.local', DATABASE: 'app', USER: 'yugabyte' },
});
