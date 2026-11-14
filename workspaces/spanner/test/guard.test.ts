import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/newsql-spanner', () => import('@leyyo/newsql-spanner'));
