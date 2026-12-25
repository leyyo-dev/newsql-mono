import { afterEach, describe, onTestFinished, test } from 'vitest';
import { strict as assert } from 'node:assert';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { SqlUnavailableError, sqls } from '@leyyo/sql';
import { NewsqlSpanner } from '@leyyo/newsql-spanner';

afterEach(() => {
  sqls.$testReset();
});

/** A connection to a server that takes connections and never answers. */
async function silent(): Promise<NewsqlSpanner> {
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('error', () => undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => {
    sockets.forEach((s) => s.destroy());
    server.close();
  });
  return NewsqlSpanner.create('silent')
    .configure({
      projectId: 'acme',
      instance: 'main',
      database: 'orders',
      emulatorHost: `127.0.0.1:${String((server.address() as AddressInfo).port)}`,
    })
    .attach();
}

describe('the open', () => {
  test('[newsql-t158] an abort ends the open of a server that never answers at once', async () => {
    const db = await silent();
    const stop = new AbortController();
    const connecting = db.connect(stop.signal);
    setTimeout(() => {
      stop.abort();
    }, 500);
    const startedAt = Date.now();
    await assert.rejects(connecting, SqlUnavailableError);
    assert.ok(Date.now() - startedAt < 3000);
  });

  test('[newsql-t159] a close ends an open the server never answers', async () => {
    const db = await silent();
    const connecting = db.connect().catch((e: unknown) => e);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const startedAt = Date.now();
    await db.close();
    assert.ok(Date.now() - startedAt < 3000);
    assert.ok((await connecting) instanceof SqlUnavailableError);
  });
});
