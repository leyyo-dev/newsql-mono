// leyyo-define:value-form -- the type names of `@google-cloud/spanner`
// leyyo-define:literal
const ITEMS = [
  'bool',
  'int64',
  'float32',
  'float64',
  'numeric',
  'string',
  'bytes',
  'json',
  'date',
  'timestamp',
  'uuid',
  'interval',
  'pgNumeric',
  'pgJsonb',
  'pgOid',
] as const;
/**
 * The name of a scalar Spanner type, as `@google-cloud/spanner` names it in the `types` of a
 * statement; `pgNumeric`, `pgJsonb` and `pgOid` are the PostgreSQL dialect's `numeric`, `jsonb` and
 * `oid`.
 */
export type NewsqlSpannerTypeName = (typeof ITEMS)[number];
/** Every `NewsqlSpannerTypeName`. */
export const NewsqlSpannerTypeNameItems: readonly [
  NewsqlSpannerTypeName,
  ...NewsqlSpannerTypeName[],
] = ITEMS;
