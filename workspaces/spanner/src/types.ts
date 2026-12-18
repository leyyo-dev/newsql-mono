import type { SqlParams, SqlResult } from '@leyyo/sql';
import type { NewsqlSpannerMutationKind } from './newsql-spanner-mutation-kind.ts';

/**
 * A mutation of `NewsqlSpanner.mutate(...)`: rows written to a table by their columns, without
 * SQL, or keys deleted from it. The rows are objects of column values (the key columns included);
 * a key is the value of a one-column key, or an array of the values of a composite one.
 */
export type NewsqlSpannerMutation =
  | {
      readonly kind: Exclude<NewsqlSpannerMutationKind, 'delete'>;
      readonly table: string;
      readonly rows: readonly Readonly<Record<string, unknown>>[];
    }
  | {
      readonly kind: 'delete';
      readonly table: string;
      readonly keys: readonly unknown[];
    };

/**
 * How old the data of a stale read may be: exactly `exactStalenessMs` old, at most
 * `maxStalenessMs` old, as of `readTimestamp`, or at least as new as `minReadTimestamp`. A stale
 * read needs no lock and no round trip to the leader, so it is cheaper and nearer than a strong
 * one. `maxStalenessMs` and `minReadTimestamp` let Spanner pick the newest timestamp a replica
 * has; they are for a single read only (`readStale`), never for a snapshot of several reads.
 */
export type NewsqlSpannerStaleness =
  | { readonly exactStalenessMs: number }
  | { readonly maxStalenessMs: number }
  | { readonly readTimestamp: Date }
  | { readonly minReadTimestamp: Date };

/** The reads of `NewsqlSpanner.readSnapshot(...)`, every one at the same timestamp. */
export interface NewsqlSpannerSnapshot {
  /** Runs a query in the snapshot. */
  execute<R = Record<string, unknown>>(sql: string, params?: SqlParams): Promise<SqlResult<R>>;
  /** The rows of a query in the snapshot, as they come. */
  stream<R = Record<string, unknown>>(sql: string, params?: SqlParams): AsyncIterable<R>;
}
