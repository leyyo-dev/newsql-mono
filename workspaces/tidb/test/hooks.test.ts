import { NewsqlTidb } from '@leyyo/newsql-tidb';
import { serverHooksSuite } from '../../base/test/server-hooks.ts';

// The hooks test of every NewSQL driver on a host, with what this driver differs in.
serverHooksSuite({ driver: NewsqlTidb, tech: 'tidb', user: 'root' });
