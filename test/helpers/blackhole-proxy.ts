/**
 * TCP relay that can black-hole traffic like a network drop (Wi-Fi lost, cable pulled): open
 * connections stay open but nothing goes through, and new connections are either refused (no
 * route) or accepted and never answered (packets lost). {@link BlackholeProxy.restore} brings the
 * network back; connections frozen during the drop are reset, as the broker dropped them meanwhile.
 */
import { createServer, connect, type Server, type Socket } from 'node:net';

type Mode = 'pass' | 'refuse' | 'hang';

export class BlackholeProxy {
  readonly #targetPort: number;
  readonly #pairs = new Set<{ client: Socket; upstream: Socket }>();
  readonly #hanging = new Set<Socket>();
  #server: Server | undefined;
  #mode: Mode = 'pass';
  port = 0;

  constructor(targetPort: number) {
    this.#targetPort = targetPort;
  }

  async listen(): Promise<void> {
    const server = createServer((client) => {
      this.#accept(client);
    });
    this.#server = server;
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    this.port = typeof address === 'object' && address !== null ? address.port : 0;
  }

  /** Starts a network drop. */
  drop(mode: 'refuse' | 'hang'): void {
    this.#mode = mode;
  }

  /** Ends the drop. */
  restore(): void {
    this.#mode = 'pass';
    for (const { client, upstream } of this.#pairs) {
      client.resetAndDestroy();
      upstream.destroy();
    }
    this.#pairs.clear();
    for (const socket of this.#hanging) socket.destroy();
    this.#hanging.clear();
  }

  async close(): Promise<void> {
    this.restore();
    await new Promise<void>((resolve) => {
      if (this.#server === undefined) resolve();
      else
        this.#server.close(() => {
          resolve();
        });
    });
  }

  #accept(client: Socket): void {
    client.on('error', () => undefined);
    if (this.#mode === 'refuse') {
      client.resetAndDestroy();
      return;
    }
    if (this.#mode === 'hang') {
      this.#hanging.add(client);
      return;
    }
    const upstream = connect(this.#targetPort, '127.0.0.1');
    upstream.on('error', () => undefined);
    const pair = { client, upstream };
    this.#pairs.add(pair);
    client.on('data', (data) => {
      if (this.#mode === 'pass') upstream.write(data);
    });
    upstream.on('data', (data) => {
      if (this.#mode === 'pass') client.write(data);
    });
    const end = (): void => {
      this.#pairs.delete(pair);
      client.destroy();
      upstream.destroy();
    };
    client.on('close', end);
    upstream.on('close', end);
  }
}
