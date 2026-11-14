import { guardSuite } from '@leyyo/test/vitest';

guardSuite(1, '@leyyo/newsql-yugabytedb', () => import('@leyyo/newsql-yugabytedb'));
