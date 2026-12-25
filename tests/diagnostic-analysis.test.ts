import { test } from "node:test";
import assert from "node:assert/strict";

import {
  AnalysableProbe,
  analyseReport,
  uniqueByAddress,
} from "../drivers/philips-jointspace/diagnostic-analysis";
import { renderMarkdown, DiagnosticReport } from "../drivers/philips-jointspace/diagnostic";
import { osSupportsGoogleAssistant } from "../drivers/philips-jointspace/quirks";
import { pairRequestTargets } from "../drivers/philips-jointspace/diagnostic";
import { ActivityLog } from "../drivers/philips-jointspace/activity-log";

const ok = (endpoint: string): AnalysableProbe => ({ label: endpoint, endpoint, status: "ok" });
const http = (endpoint: string, statusCode: number, errorName = "JointspaceError"): AnalysableProbe => ({
  label: endpoint,
  endpoint,
  status: "fail",
  statusCode,
  errorName,
  errorMessage: `HTTP ${statusCode}: `,
});
const refused = (endpoint: string): AnalysableProbe => ({
  label: endpoint,
  endpoint,
  status: "fail",
  statusCode: 503,
  errorName: "OfflineError",
  errorMessage: "TV unreachable (ECONNREFUSED)",
});
const timeout = (endpoint: string): AnalysableProbe => ({
  label: endpoint,
  endpoint,
  status: "fail",
  errorName: "Error",
  errorMessage: "Probe timeout after 15000ms",
});

const ids = (probes: AnalysableProbe[], scope: "ip-only" | "paired-device" = "ip-only") =>
  analyseReport({ scope, probes }).map((f) => f.id);

test("HTTP 500 everywhere and 1926 refused means the API service is not running (#65, #68)", () => {
  assert.deepEqual(ids([
    http("http://<ip>:1925/system", 500),
    refused("https://<ip>:1926/system"),
    http("http://<ip>:1925/1/system", 500),
    http("http://<ip>:1925/5/system", 500),
    refused("https://<ip>:1926/6/system"),
  ]), ["api-service-not-running"]);
});

test("/1/system on HTTP works while 1926 refuses means HTTP-only (#61, #67)", () => {
  assert.deepEqual(ids([
    http("http://<ip>:1925/system", 403, "ForbiddenError"),
    refused("https://<ip>:1926/system"),
    ok("http://<ip>:1925/1/system"),
    http("http://<ip>:1925/5/system", 403, "ForbiddenError"),
    refused("https://<ip>:1926/6/system"),
  ]), ["https-closed-http-works"]);
});

test("both transports answering means the network is healthy (#62, #66)", () => {
  assert.deepEqual(ids([
    ok("http://<ip>:1925/system"),
    ok("https://<ip>:1926/system"),
    http("http://<ip>:1925/1/system", 404, "NotFoundError"),
    ok("https://<ip>:1926/6/system"),
  ]), ["network-healthy"]);
});

test("nothing answering means unreachable", () => {
  assert.deepEqual(ids([refused("http://<ip>:1925/system"), refused("https://<ip>:1926/system")]), ["unreachable"]);
});

test("paired report with every request timing out says the TV is off (#64)", () => {
  assert.deepEqual(ids([
    timeout("/system (HTTP/1925 → HTTPS/1926 fallback)"),
    timeout("powerstate"),
    timeout("sources"),
    ok("notifychange"),
  ], "paired-device"), ["tv-not-responding"]);
});

test("paired report flags 403 on sources and applications (#69)", () => {
  assert.deepEqual(ids([
    ok("/system (HTTP/1925 → HTTPS/1926 fallback)"),
    ok("powerstate"),
    http("applications", 403, "ForbiddenError"),
    http("sources", 403, "ForbiddenError"),
    ok("notifychange"),
  ], "paired-device"), ["sources-forbidden", "applications-forbidden"]);
});

test("healthy paired report has no findings", () => {
  assert.deepEqual(ids([ok("powerstate"), ok("sources"), ok("applications")], "paired-device"), []);
});

test("renderMarkdown puts the analysis section in the report", () => {
  const report: DiagnosticReport = {
    generatedAt: "2026-11-13T00:00:00.000Z",
    appVersion: "test",
    scope: "ip-only",
    scopeTarget: "192.0.2.1",
    probes: [
      { ...http("http://<ip>:1925/system", 500), method: "GET" },
      { ...refused("https://<ip>:1926/system"), method: "GET" },
    ],
    discovery: {
      ssdpResults: 0,
      mdnsResults: 511,
      mdnsUniqueAddresses: 2,
      ssdpSample: [],
      mdnsSample: [],
    },
  };
  const md = renderMarkdown(report);
  assert.match(md, /## Analysis/);
  assert.ok(md.indexOf("For AI assistants: ") < md.indexOf("## Analysis"));
  assert.match(md, /control API is not running/);
  assert.match(md, /511 result\(s\) \(2 unique address\(es\)\)/);
});

test("uniqueByAddress keeps the first result per IP", () => {
  const results = [
    { id: "6_65OLED909/12", address: "192.0.2.10" },
    { id: "6_65OLED909/12 (3)", address: "192.0.2.10" },
    { id: "6_Bedroom", address: "192.0.2.20" },
  ];
  assert.deepEqual(uniqueByAddress(results).map((r) => r.id), ["6_65OLED909/12", "6_Bedroom"]);
});

test("Google Assistant fallback is skipped only on Saphi/Linux (#69)", () => {
  assert.equal(osSupportsGoogleAssistant("Linux"), false);
  assert.equal(osSupportsGoogleAssistant("MSAF_2019_P"), true);
  assert.equal(osSupportsGoogleAssistant(null), true);
});

const pair = (endpoint: string, outcome: "ok" | number, chosen = false): AnalysableProbe => ({
  kind: "pair",
  label: `Pair request${chosen ? " (transport the app uses)" : ""}`,
  endpoint,
  status: outcome === "ok" ? "ok" : "fail",
  statusCode: outcome === "ok" ? undefined : outcome,
  errorMessage: outcome === "ok" ? undefined : `HTTP ${outcome}`,
});

const pairingIds = (probes: AnalysableProbe[], error?: string) =>
  analyseReport({ scope: "ip-only", probes, pairingPlan: { chosen: null, error } })
    .map((f) => f.id)
    .filter((id) => id.startsWith("pairing"));

test("pair/request accepted on the app's own transport", () => {
  assert.deepEqual(pairingIds([pair("http://<ip>:1925/6/pair/request", "ok", true)]), ["pairing-request-works"]);
});

test("pair/request only accepted on another transport is flagged as an app bug", () => {
  assert.deepEqual(pairingIds([
    pair("http://<ip>:1925/6/pair/request", 403, true),
    pair("https://<ip>:1926/6/pair/request", "ok"),
  ]), ["pairing-wrong-transport"]);
});

test("pair/request rejected everywhere lists every attempt", () => {
  const findings = analyseReport({
    scope: "ip-only",
    probes: [pair("http://<ip>:1925/6/pair/request", 403, true), pair("http://<ip>:1925/pair/request", 404)],
  });
  const rejected = findings.find((f) => f.id === "pairing-request-rejected");
  assert.ok(rejected);
  assert.match(rejected.detail, /1925\/6\/pair\/request.*HTTP 403.*1925\/pair\/request.*HTTP 404/);
});

test("a failed transport decision is reported", () => {
  assert.deepEqual(pairingIds([], "HttpsUnavailableError: TV requires HTTPS"), ["pairing-plan-failed"]);
});

test("pair/request probes don't count towards the transport findings", () => {
  assert.deepEqual(ids([
    refused("http://<ip>:1925/system"),
    refused("https://<ip>:1926/system"),
    { kind: "pair", label: "pair/request", endpoint: "pair/request", status: "skipped" },
  ]), ["unreachable"]);
});

test("pairRequestTargets tries the app's transport first and dedupes", () => {
  const targets = pairRequestTargets(
    { systemTransport: "http/1925", chosen: { protocol: "http", port: 1925, versionPrefix: 6 }, log: [] },
    6,
  );
  assert.deepEqual(targets, [
    { protocol: "http", port: 1925, versionPrefix: 6 },
    { protocol: "https", port: 1926, versionPrefix: 6 },
    { protocol: "http", port: 1925, versionPrefix: null },
  ]);
});

test("ActivityLog keeps only the newest entries and formats errors", () => {
  const log = new ActivityLog(2);
  log.add("pairing", "one");
  log.add("pairing", "two");
  log.add("pairing", Object.assign(new Error("nope"), { name: "ForbiddenError", statusCode: 403 }));
  assert.deepEqual(log.list("pairing").map((e) => e.message), ["two", "ForbiddenError (403): nope"]);
  assert.deepEqual(log.list("device:x"), []);
});

test("ActivityLog caps each scope on its own", () => {
  const log = new ActivityLog(2);
  log.add("pairing", "pair");
  for (const n of [1, 2, 3, 4]) log.add("commands:x", `volume ${n}`);
  assert.deepEqual(log.list("pairing").map((e) => e.message), ["pair"]);
  assert.deepEqual(log.list("commands:x").map((e) => e.message), ["volume 3", "volume 4"]);
});

test("paired report flags a TV the app cannot wake (#81)", () => {
  const ids = (device: { mac?: string | null; store: Record<string, unknown> }) =>
    analyseReport({ scope: "paired-device", probes: [ok("system")], device }).map((f) => f.id);

  assert.deepEqual(ids({ mac: null, store: {} }), ["wake-mac-unknown"]);
  assert.deepEqual(ids({ mac: null, store: { wakeMacs: [] } }), ["wake-mac-unknown"]);
  assert.deepEqual(ids({ mac: null, store: { wakeMacs: ["34:f1:50:d7:bf:6e"], wakeOnLanEnabled: false } }), [
    "wake-on-lan-disabled",
  ]);
  assert.deepEqual(ids({ mac: null, store: { wakeMacs: ["34:f1:50:d7:bf:6e"], wakeOnLanEnabled: true } }), []);
  // Devices paired before 2.0.0 still carry the MAC in data.
  assert.deepEqual(ids({ mac: "34:f1:50:d7:bf:6e", store: {} }), []);
});
