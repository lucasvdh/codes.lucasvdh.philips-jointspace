// How the API client talks HTTP(S) to a TV: parsing, status codes, transport errors, digest auth.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as path from "node:path";
import type { AddressInfo, Socket } from "node:net";

import { JointspaceApi } from "../drivers/philips-jointspace/jointspace-api";
import {
  ForbiddenError,
  InvalidResponseError,
  JointspaceError,
  NotFoundError,
  OfflineError,
  ProtocolError,
  UnauthenticatedError,
} from "../drivers/philips-jointspace/errors";

const HOST = "127.0.0.1";
const TLS_DIR = path.join(__dirname, "../../tests/fixtures/tls");

interface Seen {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
  socket: Socket;
}

type Reply = (req: Seen, res: http.ServerResponse) => void;

let replies = new Map<string, Reply>();
let seen: Seen[] = [];
let active = 0;
let maxActive = 0;
let httpServer: http.Server;
let httpsServer: https.Server;
let httpPort: number;
let httpsPort: number;

function handle(req: http.IncomingMessage, res: http.ServerResponse): void {
  active += 1;
  maxActive = Math.max(maxActive, active);
  res.on("close", () => { active -= 1; });
  let body = "";
  req.on("data", (chunk) => { body += chunk; });
  req.on("end", () => {
    const entry: Seen = { method: req.method ?? "", url: req.url ?? "", headers: req.headers, body, socket: req.socket };
    seen.push(entry);
    const reply = replies.get(`${entry.method} ${entry.url}`);
    if (reply) reply(entry, res);
    else {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
    }
  });
}

function on(method: string, url: string, reply: Reply): void {
  replies.set(`${method} ${url}`, reply);
}

function send(res: http.ServerResponse, status: number, body: string | Buffer, contentType?: string): void {
  res.writeHead(status, contentType ? { "Content-Type": contentType } : {});
  res.end(body);
}

before(async () => {
  httpServer = http.createServer(handle);
  httpsServer = https.createServer(
    { key: fs.readFileSync(path.join(TLS_DIR, "key.pem")), cert: fs.readFileSync(path.join(TLS_DIR, "cert.pem")) },
    handle,
  );
  await new Promise<void>((resolve) => httpServer.listen(0, HOST, resolve));
  await new Promise<void>((resolve) => httpsServer.listen(0, HOST, resolve));
  httpPort = (httpServer.address() as AddressInfo).port;
  httpsPort = (httpsServer.address() as AddressInfo).port;
});

after(async () => {
  httpServer.closeAllConnections();
  httpsServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
});

beforeEach(() => {
  replies = new Map();
  seen = [];
  maxActive = 0;
});

function httpApi(logs?: unknown[][]): JointspaceApi {
  return new JointspaceApi(
    { host: HOST, apiVersion: 6, secured: false, port: httpPort },
    { log: (...args) => logs?.push(args) },
  );
}

function httpsApi(credentials?: { user: string; pass: string }, logs?: unknown[][]): JointspaceApi {
  return new JointspaceApi(
    { host: HOST, apiVersion: 6, secured: true, port: httpsPort, credentials },
    { log: (...args) => logs?.push(args) },
  );
}

// The request pipeline every endpoint method goes through.
function request<T = unknown>(api: JointspaceApi, opts: Record<string, unknown>): Promise<T> {
  return (api as unknown as { request(o: Record<string, unknown>): Promise<T> }).request({ method: "GET", ...opts });
}

// --- responses ------------------------------------------------------------

test("JSON is parsed, also when the TV doesn't say it's JSON", async () => {
  on("GET", "/6/a", (_r, res) => send(res, 200, '{"a":1}', "application/json"));
  on("GET", "/6/b", (_r, res) => send(res, 200, '{"b":2}', "text/plain"));
  on("GET", "/6/c", (_r, res) => send(res, 200, '{"c":3}'));
  const api = httpApi();
  assert.deepEqual(await request(api, { path: "a" }), { a: 1 });
  assert.deepEqual(await request(api, { path: "b" }), { b: 2 });
  assert.deepEqual(await request(api, { path: "c" }), { c: 3 });
});

test("broken JSON from the TV is repaired", async () => {
  on("GET", "/6/broken", (_r, res) => send(res, 200, '{,"a":1,,"b":2,}', "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "broken" }), { a: 1, b: 2 });
});

test("JSON that can't be repaired is an InvalidResponseError", async () => {
  on("GET", "/6/bad", (_r, res) => send(res, 200, '{"a": tru', "application/json"));
  await assert.rejects(request(httpApi(), { path: "bad" }), InvalidResponseError);
});

test("empty bodies and the TV's text answers count as an empty object", async () => {
  on("GET", "/6/empty", (_r, res) => send(res, 200, "", "application/json"));
  on("GET", "/6/ok", (_r, res) => send(res, 200, "<html><head><title>Ok</title></head><body>Ok</body></html>", "text/html"));
  on("GET", "/6/ctx", (_r, res) => send(res, 200, "Context Service not started", "application/json"));
  on("GET", "/6/html", (_r, res) => send(res, 200, "<html>hello</html>", "text/html"));
  const api = httpApi();
  for (const p of ["empty", "ok", "ctx", "html"]) assert.deepEqual(await request(api, { path: p }), {}, p);
});

test("JSON arrays and numbers come back as they are", async () => {
  on("GET", "/6/list", (_r, res) => send(res, 200, "[1,2]", "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "list" }), [1, 2]);
});

test("status codes become the matching errors", async () => {
  on("GET", "/6/401", (_r, res) => send(res, 401, "no"));
  on("GET", "/6/403", (_r, res) => send(res, 403, "<html>Forbidden</html>", "text/html"));
  on("GET", "/6/500", (_r, res) => send(res, 500, '{"error":"boom"}', "application/json"));
  const api = httpApi();
  await assert.rejects(request(api, { path: "401" }), UnauthenticatedError);
  await assert.rejects(request(api, { path: "403" }), (e: Error) => e instanceof ForbiddenError && /Forbidden/.test(e.message));
  await assert.rejects(request(api, { path: "missing" }), NotFoundError);
  await assert.rejects(
    request(api, { path: "500" }),
    (e: JointspaceError) => e.statusCode === 500 && e.message.includes('{"error":"boom"}'),
  );
});

// --- requests -------------------------------------------------------------

test("POST sends JSON with the version prefix and asks for JSON", async () => {
  on("POST", "/6/input/key", (_r, res) => send(res, 200, ""));
  await httpApi().sendKey("VolumeUp");
  const [req] = seen;
  assert.equal(req.headers["content-length"], String(Buffer.byteLength('{"key":"VolumeUp"}')));
  assert.equal(req.headers["transfer-encoding"], undefined);
  assert.equal(req.method, "POST");
  assert.equal(req.url, "/6/input/key");
  assert.deepEqual(JSON.parse(req.body), { key: "VolumeUp" });
  assert.match(String(req.headers["content-type"]), /^application\/json/);
  assert.match(String(req.headers.accept), /application\/json/);
});

test("a path without the version prefix is requested as is", async () => {
  on("GET", "/system", (_r, res) => send(res, 200, '{"x":1}', "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "system", prefixApiVersion: false }), { x: 1 });
});

test("an app icon comes back as bytes with its content type, or null without one", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x10]);
  on("GET", "/6/applications/app.one/icon", (_r, res) => send(res, 200, png, "image/png"));
  const api = httpApi();
  const icon = await api.getApplicationIcon("app.one");
  assert.ok(icon);
  assert.equal(icon.contentType, "image/png");
  assert.ok(icon.body.equals(png));
  assert.match(String(seen[0].headers.accept), /image/);
  assert.equal(await api.getApplicationIcon("app.two"), null);
});

test("an app icon request that fails otherwise throws with the status", async () => {
  on("GET", "/6/applications/app.one/icon", (_r, res) => send(res, 500, "x"));
  await assert.rejects(httpApi().getApplicationIcon("app.one"), (e: JointspaceError) => e.statusCode === 500);
});

test("redirects are followed", async () => {
  on("GET", "/6/old", (_r, res) => { res.writeHead(302, { Location: "/6/new" }); res.end(); });
  on("GET", "/6/new", (_r, res) => send(res, 200, '{"moved":true}', "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "old" }), { moved: true });
});

// --- transport errors -----------------------------------------------------

test("a closed port is OfflineError", async () => {
  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, HOST, resolve));
  const port = (closed.address() as AddressInfo).port;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const api = new JointspaceApi({ host: HOST, apiVersion: 6, secured: false, port });
  await assert.rejects(request(api, { path: "x" }), (e: Error) => e instanceof OfflineError && /ECONNREFUSED/.test(e.message));
});

test("a TV that doesn't answer in time is OfflineError", async () => {
  on("GET", "/6/slow", () => undefined);
  const started = Date.now();
  await assert.rejects(request(httpApi(), { path: "slow", timeoutMs: 300 }), (e: Error) => e instanceof OfflineError && /timed out/.test(e.message));
  assert.ok(Date.now() - started < 1500, "the request's own timeout applies");
});

test("a reset connection is retried once and then succeeds", async () => {
  let calls = 0;
  on("GET", "/6/flaky", (r, res) => {
    calls += 1;
    if (calls === 1) r.socket.destroy();
    else send(res, 200, '{"ok":true}', "application/json");
  });
  const logs: unknown[][] = [];
  assert.deepEqual(await request(httpApi(logs), { path: "flaky" }), { ok: true });
  assert.equal(calls, 2);
  assert.ok(logs.some((l) => String(l[0]).startsWith("Retrying")));
});

test("a connection reset twice is ProtocolError", async () => {
  on("GET", "/6/reset", (r) => r.socket.destroy());
  await assert.rejects(request(httpApi(), { path: "reset" }), ProtocolError);
  assert.equal(seen.length, 2);
});

test("an expected idle reset isn't retried or logged", async () => {
  on("GET", "/6/idle", (r) => r.socket.destroy());
  const logs: unknown[][] = [];
  await assert.rejects(request(httpApi(logs), { path: "idle", idleResetIsExpected: true }), ProtocolError);
  assert.equal(seen.length, 1);
  assert.equal(logs.length, 0);
});

// --- HTTPS ----------------------------------------------------------------

test("HTTPS works with the TV's self-signed certificate", async () => {
  on("GET", "/6/secure", (_r, res) => send(res, 200, '{"tls":true}', "application/json"));
  assert.deepEqual(await request(httpsApi(), { path: "secure" }), { tls: true });
});

test("HTTPS requests to the TV never overlap", async () => {
  on("GET", "/6/wait", (_r, res) => setTimeout(() => send(res, 200, "{}", "application/json"), 40));
  const api = httpsApi();
  await Promise.all([1, 2, 3, 4].map(() => request(api, { path: "wait" })));
  assert.equal(seen.length, 4);
  assert.equal(maxActive, 1);
});

test("one failing HTTPS request doesn't block the next", async () => {
  on("GET", "/6/fail", (_r, res) => send(res, 500, "x"));
  on("GET", "/6/fine", (_r, res) => send(res, 200, '{"fine":1}', "application/json"));
  const api = httpsApi();
  const [a, b] = await Promise.allSettled([request(api, { path: "fail" }), request(api, { path: "fine" })]);
  assert.equal(a.status, "rejected");
  assert.deepEqual(b.status === "fulfilled" && b.value, { fine: 1 });
});

// --- digest auth ----------------------------------------------------------

const USER = "homey123";
const PASS = "secret456";
const REALM = "XTV";

function md5(s: string): string {
  return crypto.createHash("md5").update(s).digest("hex");
}

function parseDigest(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of header.slice(7).matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]+))/g)) out[m[1]] = m[2] ?? m[3];
  return out;
}

const lastNc = new Map<string, number>();

/** A Restlet-like digest server: a nonce only works on the connection it was issued on, with a rising nc. */
function digestReply(state: { nonces: Map<string, Socket>; challenges: number; stale?: Set<string> }, body: string): Reply {
  return (req, res) => {
    const auth = req.headers.authorization;
    const challenge = () => {
      state.challenges += 1;
      const nonce = crypto.randomBytes(8).toString("hex");
      state.nonces.set(nonce, req.socket);
      res.writeHead(401, { "WWW-Authenticate": `Digest realm="${REALM}", nonce="${nonce}", qop="auth", opaque="op1"` });
      res.end();
    };
    if (!auth?.startsWith("Digest ")) return challenge();
    const p = parseDigest(auth);
    if (state.stale?.has(p.nonce)) return challenge();
    const socket = state.nonces.get(p.nonce);
    if (!socket) return challenge();
    const nc = parseInt(p.nc, 16);
    if (!(nc > (lastNc.get(p.nonce) ?? 0))) return challenge();
    lastNc.set(p.nonce, nc);
    if (socket !== req.socket) return void req.socket.destroy();
    const expected = md5(`${md5(`${USER}:${REALM}:${PASS}`)}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${md5(`${req.method}:${p.uri}`)}`);
    if (p.username !== USER || p.response !== expected || p.opaque !== "op1" || p.uri !== req.url) return challenge();
    send(res, 200, body, "application/json");
  };
}

test("digest auth answers the challenge on the same connection and reuses it afterwards", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0 };
  on("GET", "/6/powerstate", digestReply(state, '{"powerstate":"On"}'));
  const api = httpsApi({ user: USER, pass: PASS });
  assert.deepEqual(await api.getPowerState(), { powerstate: "On" });
  assert.deepEqual(await api.getPowerState(), { powerstate: "On" });
  assert.equal(state.challenges, 1);
  assert.equal(seen.length, 3);
});

test("digest auth signs POST requests", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0 };
  on("POST", "/6/input/key", digestReply(state, ""));
  await httpsApi({ user: USER, pass: PASS }).sendKey("Mute");
  assert.equal(seen.at(-1)?.body, '{"key":"Mute"}');
});

test("a rotated nonce is challenged again", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0, stale: new Set<string>() };
  on("GET", "/6/powerstate", digestReply(state, '{"powerstate":"Standby"}'));
  const api = httpsApi({ user: USER, pass: PASS });
  await api.getPowerState();
  for (const nonce of state.nonces.keys()) state.stale.add(nonce);
  assert.deepEqual(await api.getPowerState(), { powerstate: "Standby" });
  // The refused nonce, then a fresh unauthenticated request for a new challenge.
  assert.equal(state.challenges, 3);
});

test("wrong credentials end as UnauthenticatedError", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0 };
  on("GET", "/6/powerstate", digestReply(state, "{}"));
  await assert.rejects(httpsApi({ user: USER, pass: "wrong" }).getPowerState(), UnauthenticatedError);
});

test("without credentials no Authorization header is sent", async () => {
  on("GET", "/6/powerstate", (_r, res) => send(res, 200, '{"powerstate":"On"}', "application/json"));
  await httpApi().getPowerState();
  assert.equal(seen[0].headers.authorization, undefined);
});

// --- behaviour carried over from axios -------------------------------------

test("a byte order mark before the JSON is ignored", async () => {
  on("GET", "/6/bom", (_r, res) => send(res, 200, "﻿{\"a\":1}", "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "bom" }), { a: 1 });
});

test("a redirect from HTTP to the TV's HTTPS port accepts its self-signed certificate", async () => {
  on("GET", "/6/upgrade", (_r, res) => { res.writeHead(301, { Location: `https://${HOST}:${httpsPort}/6/secure` }); res.end(); });
  on("GET", "/6/secure", (_r, res) => send(res, 200, '{"tls":true}', "application/json"));
  assert.deepEqual(await request(httpApi(), { path: "upgrade" }), { tls: true });
});

test("the timeout runs until the headers; a slow body that keeps coming is fine", async () => {
  on("GET", "/6/trickle", (_r, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    const parts = ['{"a":', "1", "}"];
    const next = () => (parts.length > 1 ? (res.write(parts.shift()), setTimeout(next, 200)) : res.end(parts.shift()));
    next();
  });
  assert.deepEqual(await request(httpApi(), { path: "trickle", timeoutMs: 300 }), { a: 1 });
});

test("a response that stalls after its headers is retried once", async () => {
  let calls = 0;
  on("GET", "/6/stall", (_r, res) => {
    calls += 1;
    res.writeHead(200, { "Content-Type": "application/json" });
    if (calls === 1) res.write('{"a":');
    else res.end('{"a":2}');
  });
  assert.deepEqual(await request(httpApi(), { path: "stall", timeoutMs: 300 }), { a: 2 });
  assert.equal(calls, 2);
});

test("a POST redirected with 303 continues as GET without a body; 307 repeats the POST", async () => {
  on("POST", "/6/see-other", (_r, res) => { res.writeHead(303, { Location: "/6/result" }); res.end(); });
  on("GET", "/6/result", (r, res) => send(res, 200, JSON.stringify({ method: r.method, body: r.body }), "application/json"));
  on("POST", "/6/temporary", (_r, res) => { res.writeHead(307, { Location: "/6/target" }); res.end(); });
  on("POST", "/6/target", (r, res) => send(res, 200, JSON.stringify({ method: r.method, body: r.body }), "application/json"));
  const api = httpApi();
  assert.deepEqual(await request(api, { method: "POST", path: "see-other", data: { a: 1 } }), { method: "GET", body: "" });
  assert.deepEqual(await request(api, { method: "POST", path: "temporary", data: { a: 1 } }), { method: "POST", body: '{"a":1}' });
});

test("a redirect loop ends with an error", async () => {
  on("GET", "/6/loop", (_r, res) => { res.writeHead(302, { Location: "/6/loop" }); res.end(); });
  await assert.rejects(request(httpApi(), { path: "loop" }), /Too many redirects/);
  assert.equal(seen.length, 6);
});

test("queued HTTPS requests only start their timeout when it's their turn", async () => {
  on("GET", "/6/turn", (_r, res) => setTimeout(() => send(res, 200, "{}", "application/json"), 120));
  const api = httpsApi();
  // Four requests take ~480ms in a row; each may take 300ms of its own.
  const results = await Promise.allSettled([1, 2, 3, 4].map(() => request(api, { path: "turn", timeoutMs: 300 })));
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
});

test("an app icon over HTTPS uses digest auth", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0 };
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const json = digestReply(state, "");
  on("GET", "/6/applications/app.one/icon", (r, res) => {
    // Answer like digestReply, but with image bytes once authorised.
    const end = res.end.bind(res);
    res.end = ((chunk?: unknown) => (res.statusCode === 200 ? end(png) : end(chunk as string))) as typeof res.end;
    res.setHeader("X-Icon", "1");
    json(r, res);
  });
  const icon = await httpsApi({ user: USER, pass: PASS }).getApplicationIcon("app.one");
  assert.ok(icon?.body.equals(png));
  assert.equal(state.challenges, 1);
});

test("after the TV closes an idle connection, digest auth recovers with a fresh challenge", async () => {
  const state = { nonces: new Map<string, Socket>(), challenges: 0 };
  on("GET", "/6/powerstate", digestReply(state, '{"powerstate":"On"}'));
  const api = httpsApi({ user: USER, pass: PASS });
  await api.getPowerState();
  httpsServer.closeIdleConnections();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(await api.getPowerState(), { powerstate: "On" });
  assert.deepEqual(await api.getPowerState(), { powerstate: "On" });
});
