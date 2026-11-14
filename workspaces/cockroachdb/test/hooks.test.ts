import { NewsqlCockroachdb } from '@leyyo/newsql-cockroachdb';
import { serverHooksSuite } from '../../base/test/server-hooks.ts';

// The hooks test of every NewSQL driver on a host, with what this driver differs in.
serverHooksSuite({ driver: NewsqlCockroachdb, tech: 'cockroachdb', user: 'root' });
