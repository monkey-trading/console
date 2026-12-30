/** A man in the middle for the dev scenario: forwards to a node and, when told to, alters, replays or drops what it carries, its ML-DSA signatures included. */

import { request as httpsRequest } from "node:https";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface Tamper {
  /** Flips one byte of every response body. */
  flipBodyByte: boolean;
  /** Answers every read with the last response recorded for its path. */
  replay: boolean;
  /** Drops the text frame with this index (from 0) from every stream connection. */
  dropFrame: number | null;
  /** Removes, or alters one character of, every answer's `X-Engine-Signature-PQ`. */
  pqHeader: "strip" | "alter" | null;
  /** Removes every frame's and bare point's `pq`, dropping a bare point whole, or alters one character of each. */
  pqFrames: "strip" | "alter" | null;
  /** Removes `X-Engine-Version` from every request, as a relay might, so the node answers in version 1. */
  stripVersion: boolean;
}

/** `pq` with its first character changed, which keeps it base64 of the same length. */
const altered = (pq: string): string => (pq.startsWith("A") ? "B" : "A") + pq.slice(1);

/** A server's unmasked text frame holding `text`, final and unfragmented. */
function textFrame(text: string): Buffer {
  const payload = Buffer.from(text);
  const size = payload.length;
  if (size < 126) return Buffer.concat([Buffer.from([0x81, size]), payload]);
  const header = Buffer.alloc(size <= 0xffff ? 4 : 10);
  header[0] = 0x81;
  if (size <= 0xffff) {
    header[1] = 126;
    header.writeUInt16BE(size, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(size), 2);
  }
  return Buffer.concat([header, payload]);
}

/** A signed stream message's text with its chain point stripped or altered as `mode` says; null to drop it. */
function tamperPq(text: string, mode: "strip" | "alter"): string | null {
  const value = JSON.parse(text) as { type?: string; pq?: string };
  if (value.pq === undefined) return text;
  if (mode === "alter") return JSON.stringify({ ...value, pq: altered(value.pq) });
  if (value.type === "point") return null;
  const stripped = { ...value };
  delete stripped.pq;
  return JSON.stringify(stripped);
}

interface Recorded {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
}

export interface Proxy {
  url: string;
  tamper: Tamper;
  close(): Promise<void>;
}

/** The length of the first complete WebSocket frame in `buffer`, its payload's and its opcode, or null when it is incomplete. Server frames are unmasked. */
function frameAt(buffer: Buffer): { length: number; payload: number; opcode: number } | null {
  if (buffer.length < 2) return null;
  const small = (buffer[1] ?? 0) & 0x7f;
  const header = small === 126 ? 4 : small === 127 ? 10 : 2;
  if (buffer.length < header) return null;
  const payload = small === 126 ? buffer.readUInt16BE(2) : small === 127 ? Number(buffer.readBigUInt64BE(2)) : small;
  const length = header + payload;
  return buffer.length < length ? null : { length, payload, opcode: (buffer[0] ?? 0) & 0x0f };
}

/** The request headers the proxy forwards: the client's, less `X-Engine-Version` while `strip` holds. */
function forwarded(headers: IncomingHttpHeaders, strip: boolean): IncomingHttpHeaders {
  if (!strip) return headers;
  const rest = { ...headers };
  delete rest["x-engine-version"];
  return rest;
}

/** Starts a plain-HTTP proxy to the TLS node at `target`, which uses a self-signed certificate. */
export async function startProxy(target: string): Promise<Proxy> {
  const tamper: Tamper = { flipBodyByte: false, replay: false, dropFrame: null, pqHeader: null, pqFrames: null, stripVersion: false };
  const recorded = new Map<string, Recorded>();
  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    const send = (r: Recorded) => {
      res.writeHead(r.status, r.headers);
      res.end(r.body);
    };
    const earlier = recorded.get(path);
    if (tamper.replay && earlier) return send(earlier);
    const upstream = httpsRequest(target + path, { method: req.method, headers: { ...forwarded(req.headers, tamper.stripVersion), host: new URL(target).host }, rejectUnauthorized: false }, (answer) => {
      const chunks: Buffer[] = [];
      answer.on("data", (chunk: Buffer) => chunks.push(chunk));
      answer.on("end", () => {
        const body = Buffer.concat(chunks);
        const answered = { status: answer.statusCode ?? 502, headers: answer.headers, body: Buffer.from(body) };
        recorded.set(path, answered);
        if (tamper.flipBodyByte && body.length > 0) body[Math.floor(body.length / 2)] = (body[Math.floor(body.length / 2)] ?? 0) ^ 0x01;
        const headers = { ...answer.headers };
        const pq = headers["x-engine-signature-pq"];
        if (tamper.pqHeader === "strip") delete headers["x-engine-signature-pq"];
        if (tamper.pqHeader === "alter" && typeof pq === "string") headers["x-engine-signature-pq"] = altered(pq);
        send({ ...answered, headers, body });
      });
    });
    upstream.on("error", () => res.writeHead(502).end());
    req.pipe(upstream);
  });
  server.on("upgrade", (req, client) => {
    const upstream = httpsRequest(target + (req.url ?? "/"), { headers: { ...req.headers, host: new URL(target).host }, rejectUnauthorized: false });
    upstream.on("upgrade", (answer, node, head) => {
      client.write(`HTTP/1.1 101 Switching Protocols\r\n${answer.rawHeaders.reduce((text, item, i) => text + (i % 2 === 0 ? `${item}: ` : `${item}\r\n`), "")}\r\n`);
      let pending = Buffer.from(head);
      let text = 0;
      const forward = (chunk: Buffer) => {
        pending = Buffer.concat([pending, chunk]);
        for (let frame = frameAt(pending); frame !== null; frame = frameAt(pending)) {
          const bytes = pending.subarray(0, frame.length);
          pending = pending.subarray(frame.length);
          const index = frame.opcode === 1 ? text++ : -1;
          if (index === tamper.dropFrame && index !== -1) continue;
          const mode = tamper.pqFrames;
          // Final text frames only: the node sends each message in one.
          if (mode === null || frame.opcode !== 1 || ((bytes[0] ?? 0) & 0x80) === 0) client.write(bytes);
          else {
            const tampered = tamperPq(bytes.subarray(frame.length - frame.payload).toString(), mode);
            if (tampered !== null) client.write(textFrame(tampered));
          }
        }
      };
      forward(Buffer.alloc(0));
      node.on("data", forward);
      client.on("data", (chunk) => node.write(chunk));
      for (const socket of [node, client]) socket.on("close", () => { node.destroy(); client.destroy(); }).on("error", () => {});
    });
    upstream.on("error", () => client.destroy());
    upstream.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, tamper, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }) };
}
