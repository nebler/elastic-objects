// Minimal HTTP/1.1 keep-alive client over Bun.connect.
//
// Why: Bun's fetch (and node:http under Bun) keeps only a small idle pool, so at
// hundreds of concurrent requests it opens and closes a socket per request and
// exhausts ephemeral ports within seconds (TIME_WAIT). This pool keeps up to
// `maxConns` persistent sockets per origin, one request in flight per socket.
// It handles Content-Length and chunked responses, and is enough for JSON APIs.

import type { Socket } from "bun";

export interface PoolResponse {
  status: number;
  body: string;
}

interface Pending {
  head: string;
  body: string;
  resolve: (r: PoolResponse) => void;
  reject: (e: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  conn?: Conn;
}

interface Conn {
  sock: Socket<undefined> | null;
  ready: Promise<void>;
  buf: Uint8Array;
  cur: Pending | null;
  dead: boolean;
  out: string; // unwritten request bytes (backpressure)
}

const enc = new TextEncoder();
const dec = new TextDecoder();
const CRLFCRLF = enc.encode("\r\n\r\n");

function indexOf(hay: Uint8Array, needle: Uint8Array, from = 0): number {
  outer: for (let i = from; i <= hay.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (hay[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}
function concat(a: Uint8Array, b: Uint8Array) {
  if (a.length === 0) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Try to parse one full response from buf. Returns [response, bytesConsumed, keepAlive] or null. */
function parse(buf: Uint8Array): [PoolResponse, number, boolean] | null {
  const he = indexOf(buf, CRLFCRLF);
  if (he < 0) return null;
  const headText = dec.decode(buf.subarray(0, he));
  const lines = headText.split("\r\n");
  const status = Number(lines[0].split(" ")[1]);
  let len = -1;
  let chunked = false;
  let close = false;
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].indexOf(":");
    const k = lines[i].slice(0, c).trim().toLowerCase();
    const v = lines[i].slice(c + 1).trim().toLowerCase();
    if (k === "content-length") len = Number(v);
    else if (k === "transfer-encoding" && v.includes("chunked")) chunked = true;
    else if (k === "connection" && v === "close") close = true;
  }
  let p = he + 4;
  if (chunked) {
    const parts: Uint8Array[] = [];
    for (;;) {
      const le = indexOf(buf, enc.encode("\r\n"), p);
      if (le < 0) return null;
      const size = parseInt(dec.decode(buf.subarray(p, le)), 16);
      p = le + 2;
      if (size === 0) {
        // skip optional trailers
        const end = indexOf(buf, enc.encode("\r\n"), p);
        if (end < 0) return null;
        p = end + 2;
        break;
      }
      if (buf.length < p + size + 2) return null;
      parts.push(buf.subarray(p, p + size));
      p += size + 2;
    }
    let body = "";
    for (const x of parts) body += dec.decode(x, { stream: true });
    body += dec.decode();
    return [{ status, body }, p, !close];
  }
  if (len < 0) len = 0; // no body framing: assume empty (we always get CL from Workers/Bun)
  if (buf.length < p + len) return null;
  return [{ status, body: dec.decode(buf.subarray(p, p + len)) }, p + len, !close];
}

export class HttpPool {
  private host: string;
  private port: number;
  private hostHeader: string;
  private idle: Conn[] = [];
  private all = new Set<Conn>();
  private waiting: Pending[] = [];
  private connecting = 0;
  /** Cap on simultaneous TCP handshakes: a burst of thousands of SYNs overflows the
   * server's listen backlog, and dropped SYNs stall for a 1 s retransmit. */
  private maxConnecting = 64;
  constructor(origin: string, private maxConns = 1024) {
    const u = new URL(origin);
    if (u.protocol !== "http:") throw new Error("HttpPool supports http:// only");
    this.host = u.hostname === "localhost" ? "127.0.0.1" : u.hostname;
    this.port = Number(u.port || 80);
    this.hostHeader = u.host;
  }

  get open() {
    return this.all.size;
  }

  request(method: string, path: string, body?: string, timeoutMs = 5000): Promise<PoolResponse> {
    const payload = body ?? "";
    const head =
      `${method} ${path} HTTP/1.1\r\nHost: ${this.hostHeader}\r\nConnection: keep-alive\r\nAccept: application/json\r\n` +
      (method === "GET" ? "" : `Content-Type: application/json\r\nContent-Length: ${enc.encode(payload).length}\r\n`) +
      "\r\n";
    return new Promise((resolve, reject) => {
      const p: Pending = { head, body: payload, resolve, reject };
      p.timer = setTimeout(() => {
        const e = new Error("timeout");
        e.name = "TimeoutError";
        const wi = this.waiting.indexOf(p);
        if (wi >= 0) this.waiting.splice(wi, 1);
        if (p.conn && p.conn.cur === p) this.kill(p.conn, e); // socket is wedged: drop it
        else p.reject(e);
      }, timeoutMs);
      this.dispatch(p);
    });
  }

  private dispatch(p: Pending) {
    if (this.waiting.includes(p)) return;
    const c = this.idle.pop();
    if (c) return this.run(c, p);
    if (this.all.size < this.maxConns && this.connecting < this.maxConnecting) return this.run(this.connect(), p);
    this.waiting.push(p);
  }

  /** Hand queued requests to idle sockets, or open new ones within the limits. */
  private pump() {
    // take the request *before* connect(): a failed connect can re-enter pump() synchronously
    while (this.waiting.length && this.idle.length) {
      const p = this.waiting.shift()!;
      this.run(this.idle.pop()!, p);
    }
    while (this.waiting.length && this.all.size < this.maxConns && this.connecting < this.maxConnecting) {
      const p = this.waiting.shift()!;
      this.run(this.connect(), p);
    }
  }

  private connect(): Conn {
    const c: Conn = { sock: null, ready: Promise.resolve(), buf: new Uint8Array(0), cur: null, dead: false, out: "" };
    this.all.add(c);
    this.connecting++;
    const self = this;
    c.ready = Bun.connect({
      hostname: this.host,
      port: this.port,
      socket: {
        data(_s, chunk) {
          c.buf = concat(c.buf, chunk);
          const r = parse(c.buf);
          if (!r || !c.cur) return;
          const [resp, used, keep] = r;
          c.buf = c.buf.slice(used);
          const p = c.cur;
          c.cur = null;
          clearTimeout(p.timer);
          p.resolve(resp);
          if (!keep) self.kill(c);
          else self.release(c);
        },
        close() {
          self.kill(c, new Error("connection closed"));
        },
        error(_s, e) {
          self.kill(c, e);
        },
        connectError(_s, e) {
          self.kill(c, e);
        },
        drain(s) {
          if (!c.out) return;
          const n = s.write(c.out);
          c.out = c.out.slice(n);
        },
      },
    }).then(
      (s) => {
        this.connecting--;
        c.sock = s;
        queueMicrotask(() => this.pump());
      },
      (e) => {
        this.connecting--;
        this.kill(c, e);
      },
    );
    return c;
  }

  private run(c: Conn, p: Pending) {
    c.cur = p;
    p.conn = c;
    c.ready.then(() => {
      if (c.dead || !c.sock) {
        if (c.cur === p) {
          c.cur = null;
          clearTimeout(p.timer);
          p.reject(new Error("connect failed"));
        }
        return;
      }
      const msg = p.head + p.body;
      const n = c.sock.write(msg);
      if (n < msg.length) c.out = msg.slice(n); // rest goes out on drain
    });
  }

  private release(c: Conn) {
    const next = this.waiting.shift();
    if (next) return this.run(c, next);
    this.idle.push(c);
  }

  private kill(c: Conn, err?: Error) {
    if (c.dead) return;
    c.dead = true;
    this.all.delete(c);
    const i = this.idle.indexOf(c);
    if (i >= 0) this.idle.splice(i, 1);
    try {
      c.sock?.end();
    } catch {}
    if (c.cur) {
      const p = c.cur;
      c.cur = null;
      clearTimeout(p.timer);
      p.reject(err ?? new Error("connection closed"));
    }
    // let a waiter take the freed slot
    this.pump();
  }

  close() {
    for (const c of [...this.all]) this.kill(c);
  }
}
