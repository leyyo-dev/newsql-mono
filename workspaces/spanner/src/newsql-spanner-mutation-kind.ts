// leyyo-define:literal
const ITEMS = ['insert', 'update', 'upsert', 'replace', 'delete'] as const;
/**
 * What a Spanner mutation does to its rows: `insert` (the key must be new), `update` (the row must
 * exist), `upsert` (inserts or updates the given columns), `replace` (inserts, or deletes and
 * inserts, so the columns not given become NULL), `delete` (by key; a missing key is no error).
 */
export type NewsqlSpannerMutationKind = (typeof ITEMS)[number];
/** Every `NewsqlSpannerMutationKind`. */
export const NewsqlSpannerMutationKindItems: readonly [
  NewsqlSpannerMutationKind,
  ...NewsqlSpannerMutationKind[],
] = ITEMS;
