import { describe, expect, it } from 'vitest';
import { newsqlPorts } from '@leyyo/newsql';

/** The options of a driver on a host, as far as the port goes. */
interface Options {
  readonly host: string;
  readonly port?: number;
}

const host: Options = { host: 'db' };
const withPort: Options = { host: 'db', port: 1 };

describe('[5.1] default ports', () => {
  it('[5.1.1] the default port only when neither the options nor .native(...) give one', () => {
    expect(newsqlPorts.withDefault(host, undefined, 26257)).toEqual({
      host: 'db',
      port: 26257,
    });
    expect(newsqlPorts.withDefault(withPort, undefined, 26257)).toEqual({
      host: 'db',
      port: 1,
    });
    expect(newsqlPorts.withDefault(host, { port: 2 }, 26257)).toEqual({ host: 'db' });
    expect(newsqlPorts.withDefault(host, { ssl: true }, 4000)).toEqual({
      host: 'db',
      port: 4000,
    });
  });
});
