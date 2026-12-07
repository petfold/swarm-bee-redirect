// A minimal client for Marionette, Firefox's built-in remote-control protocol.
// Messages are JSON arrays framed as "<byte length>:<json>".

import net from 'node:net';

export class Marionette {
  #socket;
  #buffer = Buffer.alloc(0);
  #nextId = 0;
  #waiting = new Map();

  /** Waits until Firefox accepts connections on `port`, then returns a connected client. */
  static async connect(port, timeoutMs = 60_000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const socket = await new Promise((done, fail) => {
          const attempt = net.connect(port, '127.0.0.1');
          attempt.once('connect', () => done(attempt));
          attempt.once('error', fail);
        });
        return new Marionette(socket);
      } catch (error) {
        if (Date.now() > deadline) throw new Error(`Firefox did not open its Marionette port: ${error.message}`);
        await new Promise((done) => setTimeout(done, 250));
      }
    }
  }

  constructor(socket) {
    this.#socket = socket;
    socket.on('data', (chunk) => this.#receive(chunk));
    socket.on('error', () => {});
  }

  #receive(chunk) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);
    for (;;) {
      const colon = this.#buffer.indexOf(0x3a);
      if (colon < 0) return;
      const length = Number(this.#buffer.subarray(0, colon).toString());
      if (this.#buffer.length < colon + 1 + length) return;
      const message = JSON.parse(this.#buffer.subarray(colon + 1, colon + 1 + length).toString());
      this.#buffer = this.#buffer.subarray(colon + 1 + length);
      if (!Array.isArray(message)) continue; // the greeting
      const [, id, error, result] = message;
      const entry = this.#waiting.get(id);
      if (!entry) continue;
      this.#waiting.delete(id);
      if (error) entry.fail(Object.assign(new Error(`${entry.command}: ${error.message}`), { code: error.error }));
      else entry.done(result);
    }
  }

  send(command, params = {}) {
    return new Promise((done, fail) => {
      const id = ++this.#nextId;
      this.#waiting.set(id, { done, fail, command });
      const json = JSON.stringify([0, id, command, params]);
      this.#socket.write(`${Buffer.byteLength(json)}:${json}`);
    });
  }

  close() {
    this.#socket.destroy();
  }
}

/** A free TCP port on the loopback interface. */
export function freePort() {
  return new Promise((done, fail) => {
    const probe = net.createServer();
    probe.once('error', fail);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
}
