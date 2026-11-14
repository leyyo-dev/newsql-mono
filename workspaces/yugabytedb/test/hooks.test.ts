import { NewsqlYugabytedb } from '@leyyo/newsql-yugabytedb';
import { serverHooksSuite } from '../../base/test/server-hooks.ts';

// The hooks test of every NewSQL driver on a host, with what this driver differs in.
serverHooksSuite({ driver: NewsqlYugabytedb, tech: 'yugabytedb', user: 'yugabyte' });
