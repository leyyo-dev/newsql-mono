import './guard.ts';

export {
  SpannerDatabase,
  SpannerSetup,
  type SpannerSetupOptions,
  type SpannerSqlOptions,
} from './spanner.ts';
// The only @google-cloud/spanner of the process; applications import it from here.
export * as spanner from '@google-cloud/spanner';
