// Registers the `yugabytedb` type of `@leyyo/sql-knex` when the application imports
// `@leyyo/newsql-yugabytedb/knex`. A registration creates nothing, so it is not an attach.
import { sqlKnexTypes } from '@leyyo/sql-knex';
import {
  NEWSQL_YUGABYTEDB_CONFIG,
  NewsqlYugabytedb,
  type NewsqlYugabytedbOptions,
} from './index.ts';

declare module '@leyyo/sql-knex' {
  /** The YugabyteDB type of the knexes. */
  interface SqlKnexTypes {
    yugabytedb: NewsqlYugabytedbOptions;
  }
}

sqlKnexTypes.register('yugabytedb', {
  client: 'pg',
  isPooled: true,
  // pg's `PoolClient` that holds the open transaction: the knex joins it.
  heldOf: (database) => database.activeNative() as object | undefined,
  config: NEWSQL_YUGABYTEDB_CONFIG,
  packageName: '@leyyo/newsql-yugabytedb',
  load: () => Promise.resolve(NewsqlYugabytedb),
});
