// Registers the `tidb` type of `@leyyo/sql-knex` when the application imports
// `@leyyo/newsql-tidb/knex`. A registration creates nothing, so it is not an attach.
import { sqlKnexTypes } from '@leyyo/sql-knex';
import { NEWSQL_TIDB_CONFIG, NewsqlTidb, type NewsqlTidbOptions } from './index.ts';

declare module '@leyyo/sql-knex' {
  /** The TiDB type of the knexes. */
  interface SqlKnexTypes {
    tidb: NewsqlTidbOptions;
  }
}

sqlKnexTypes.register('tidb', {
  client: 'mysql2',
  isPooled: true,
  config: NEWSQL_TIDB_CONFIG,
  packageName: '@leyyo/newsql-tidb',
  load: () => Promise.resolve(NewsqlTidb),
});
