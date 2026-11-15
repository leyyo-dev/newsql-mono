import { ErrorDef, TooManyRequestsError } from '@leyyo/core';

/**
 * A quota or a limit of the database stopped the statement: too many requests, no session or
 * resource left for now (`RESOURCE_EXHAUSTED` of Spanner). Retrying later may help (429); the
 * connection stays up. The published `@leyyo/sql` has no class of its own for it yet;
 * once it has (`SqlQuotaError`), this class extends it.
 */
@ErrorDef({
  message: 'NewSQL database {{database}} refused the statement: a limit was reached ({{op}})',
  fqn: 'leyyo.newsql.NewsqlQuotaError',
})
export class NewsqlQuotaError extends TooManyRequestsError {}
