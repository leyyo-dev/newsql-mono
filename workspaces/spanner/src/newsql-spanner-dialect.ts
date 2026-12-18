// leyyo-define:literal
const ITEMS = ['google-sql', 'postgresql'] as const;
/**
 * The SQL dialect of a Spanner database, fixed when the database is created: GoogleSQL, with named
 * parameters (`@id`), or PostgreSQL, with numbered ones (`$1`).
 */
export type NewsqlSpannerDialect = (typeof ITEMS)[number];
/** Every `NewsqlSpannerDialect`. */
export const NewsqlSpannerDialectItems: readonly [NewsqlSpannerDialect, ...NewsqlSpannerDialect[]] =
  ITEMS;
