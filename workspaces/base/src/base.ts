import type { SqlBase } from '@leyyo/sql';

/**
 * What every NewSQL connection is: a SQL connection of `@leyyo/sql` (in `sqls`, `@InjectSql`)
 * with the type of its library's client (`N`), its options (`O`) and its config (`C`, the options
 * by default). A driver that speaks another database's protocol extends that driver's class
 * (`NewsqlCockroachdb extends SqlPostgres`), so this is an interface its class implements.
 */
export interface NewsqlBase<
  N = unknown,
  O extends object = object,
  C extends object = O,
> extends SqlBase<N, O, C> {
  /** The port of the database when its options give none; `undefined` without a host. */
  readonly defaultPort: number | undefined;
}
