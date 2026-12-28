import { ErrorDef } from '@leyyo/core';
import { SqlQuotaError } from '@leyyo/sql';
import { FQN } from '../leyyo/namespace.ts';

/**
 * A quota or a limit of the database stopped the statement: too many requests, no session or
 * resource left for now (`RESOURCE_EXHAUSTED` of Spanner, a busy TiKV of TiDB). Retrying later may
 * help (429); the connection stays up. It is a `SqlQuotaError` of `@leyyo/sql`, which the drivers
 * on the PostgreSQL and MySQL protocols give for the limits those servers share (SQLSTATE class
 * `53`, MySQL `1040`), so a caller that catches `SqlQuotaError` gets every NewSQL quota too. It
 * keeps the internal params of `SqlQuotaError` (connection, driver, database, constraint, table,
 * fields): the service reads them, a caller gets none of them.
 */
@ErrorDef(FQN, {
  message: 'NewSQL database {{connection}} refused the statement: a limit was reached ({{op}})',
})
export class NewsqlQuotaError extends SqlQuotaError {}
