/**
 * The `@google-cloud/spanner` library the driver uses, the only one of the process, for
 * applications that need it: `import { spanner } from '@leyyo/newsql-spanner/sdk'`. Kept out of the
 * main entry, so importing the driver loads no library; the driver loads it when the connection
 * opens.
 */
export * as spanner from '@google-cloud/spanner';
