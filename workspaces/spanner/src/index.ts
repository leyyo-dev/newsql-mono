import './guard.ts';

export {
  NEWSQL_SPANNER_CONFIG,
  NewsqlSpannerConfig,
  type NewsqlSpannerOptions,
} from './config/spanner.config.ts';
export { NewsqlSpanner, NewsqlSpannerSetup } from './spanner.ts';
// The only @google-cloud/spanner of the process; applications import it from here.
export * as spanner from '@google-cloud/spanner';
