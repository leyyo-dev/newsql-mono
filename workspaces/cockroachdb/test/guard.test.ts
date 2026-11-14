import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/newsql-cockroachdb', () => import('@leyyo/newsql-cockroachdb'));
