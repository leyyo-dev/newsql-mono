import { describe, test } from 'vitest';
import { testMatch } from '@leyyo/core/testing';
import { newsqlPorts } from '@leyyo/newsql';

/** The options of a driver on a host, as far as the port goes. */
interface Options {
  readonly host: string;
  readonly port?: number;
}

const host: Options = { host: 'db' };
const withPort: Options = { host: 'db', port: 1 };

describe('[5.1] default ports', () => {
  test('[5.1.1] the default port only when neither the options nor .native(...) give one', () => {
    testMatch.same(newsqlPorts.withDefault(host, undefined, 26257), {
      host: 'db',
      port: 26257,
    });
    testMatch.same(newsqlPorts.withDefault(withPort, undefined, 26257), {
      host: 'db',
      port: 1,
    });
    testMatch.same(newsqlPorts.withDefault(host, { port: 2 }, 26257), { host: 'db' });
    testMatch.same(newsqlPorts.withDefault(host, { ssl: true }, 4000), {
      host: 'db',
      port: 4000,
    });
  });
});
