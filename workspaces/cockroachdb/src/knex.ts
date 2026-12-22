// Registers the `cockroachdb` type of `@leyyo/sql-knex` when the application imports
// `@leyyo/newsql-cockroachdb/knex`. A registration creates nothing, so it is not an attach.
import { sqlKnexTypes } from '@leyyo/sql-knex';
import {
  NEWSQL_COCKROACHDB_CONFIG,
  NewsqlCockroachdb,
  type NewsqlCockroachdbOptions,
} from './index.ts';

declare module '@leyyo/sql-knex' {
  /** The CockroachDB type of the knexes. */
  interface SqlKnexTypes {
    cockroachdb: NewsqlCockroachdbOptions;
  }
}

sqlKnexTypes.register('cockroachdb', {
  client: 'cockroachdb',
  isPooled: true,
  // pg's `PoolClient` that holds the open transaction: the knex joins it.
  heldOf: (database) => database.activeNative() as object | undefined,
  config: NEWSQL_COCKROACHDB_CONFIG,
  packageName: '@leyyo/newsql-cockroachdb',
  load: () => Promise.resolve(NewsqlCockroachdb),
});
