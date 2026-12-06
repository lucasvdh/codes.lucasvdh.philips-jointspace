import { randomUUID } from "crypto";
import type {
  DiagnosticReport,
  DiscoverySnapshot,
  NetworkSnapshot,
  ProgressCallback,
} from "./drivers/philips-jointspace/diagnostic";
import { JointspaceApi } from "./drivers/philips-jointspace/jointspace-api";
import type { ScanStage } from "./drivers/philips-jointspace/input-scan";
import type { AdbSnapshot } from "./drivers/philips-jointspace/adb-report";
import { ADB_KEY_NAME, ADB_KEY_PATH } from "./drivers/philips-jointspace/adb-switch";
import { InputList, InputMethod, isInputMethod, sanitizeInputs, TvInput } from "./drivers/philips-jointspace/tv-inputs";

// Loaded on first use: only the settings page needs them, and every module loaded stays in memory.
const diagnostic = () => require("./drivers/philips-jointspace/diagnostic") as typeof import("./drivers/philips-jointspace/diagnostic");
const diagnosticAnalysis = () =>
  require("./drivers/philips-jointspace/diagnostic-analysis") as typeof import("./drivers/philips-jointspace/diagnostic-analysis");
const adbClient = () => require("./drivers/philips-jointspace/adb-client") as typeof import("./drivers/philips-jointspace/adb-client");
const inputScan = () => require("./drivers/philips-jointspace/input-scan") as typeof import("./drivers/philips-jointspace/input-scan");
const adbReport = () => require("./drivers/philips-jointspace/adb-report") as typeof import("./drivers/philips-jointspace/adb-report");

const DRIVER_ID = "philips-jointspace";

/**
 * Event names used to push report progress/completion back to the settings
 * page. The settings page subscribes via `Homey.on(name, handler)` and filters
 * payloads by `runId`. Using one fixed event name per kind (rather than
 * embedding the runId in the name) means the page can subscribe once at page
 * load and stays resilient against the small race between starting a run and
 * registering its listeners.
 */
const EVENT_PROGRESS = "philips-tv:report:progress";
const EVENT_COMPLETE = "philips-tv:report:complete";
const EVENT_ERROR = "philips-tv:report:error";

// Shared by connecting over ADB and reading the inputs.
const EVENT_ADB_PROGRESS = "philips-tv:adb:progress";
const EVENT_ADB_COMPLETE = "philips-tv:adb:complete";
const EVENT_ADB_ERROR = "philips-tv:adb:error";

// /userdata survives app updates and isn't readable through the settings API.

const SCAN_MESSAGES: Record<ScanStage, string> = {
  connecting: "Connecting to the TV's debugging port…",
  authenticating: "Logging in…",
  "confirm-on-tv": "Confirm on the TV: tick 'Always allow from this computer' and choose OK.",
  running: "Reading from the TV…",
  retrying: "No confirmation seen yet; trying once more…",
};

interface ApiArgs {
  homey: any;
}

interface ReportArgs extends ApiArgs {
  body: { deviceId: string };
}

interface ProbeIpArgs extends ApiArgs {
  body: { ip: string };
}

interface DeviceLite {
  getName(): string;
  getData(): { id?: string } & Record<string, unknown>;
  getJointspaceClient?: () => JointspaceApi;
}

interface InputDevice extends DeviceLite {
  getSettings(): { ipAddress?: string };
  getAvailable?(): boolean;
  isAndroidTv(): boolean;
  getSoftwareVersion(): string | null;
  getInputList(): InputList;
  setInputList(list: InputList | null): Promise<void>;
  selectInput(input: Pick<TvInput, "id" | "label">, method?: InputMethod): Promise<void>;
  getInputMethod(): InputMethod;
  setInputMethod(method: InputMethod): Promise<void>;
}

function findDevice<T extends DeviceLite = DeviceLite>(homey: any, deviceId: unknown): T {
  const device = homey.drivers
    .getDriver(DRIVER_ID)
    .getDevices()
    .find((d: DeviceLite) => String(d.getData().id ?? "") === String(deviceId ?? ""));
  if (!device) throw new Error(`No paired TV found with id ${deviceId}`);
  return device as T;
}

function adbKey() {
  return adbClient().loadOrCreateAdbKey(ADB_KEY_PATH, ADB_KEY_NAME);
}

/** The TV to talk ADB to: a paired TV's IP address, or an IP address typed on the settings page. */
function adbHost(homey: any, target: { deviceId?: unknown; ip?: unknown }): string {
  if (target?.deviceId) {
    const host = findDevice<InputDevice>(homey, target.deviceId).getSettings().ipAddress;
    if (!host) throw new Error("This TV has no IP address in its settings.");
    return host;
  }
  const ip = String(target?.ip ?? "").trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(`"${ip}" doesn't look like an IPv4 address`);
  return ip;
}

/** Reads the TV over ADB for a report; a failure is part of the report, never an error. */
async function adbForReport(host: string | undefined, onProgress: ProgressCallback): Promise<AdbSnapshot | undefined> {
  if (!host) return undefined;
  onProgress("Reading the TV over ADB…");
  try {
    return await adbReport().readAdbSnapshot({ host, key: adbKey() });
  } catch (err) {
    return { status: "error", message: (err as Error).message };
  }
}

/** Runs an ADB task in the background; the TV may wait minutes for someone to confirm. */
function runAdbInBackground(
  homey: any,
  host: string,
  label: string,
  work: (onStage: (stage: ScanStage) => void) => Promise<Record<string, unknown>>,
): { runId: string } {
  const runId = randomUUID();
  const emit = (event: string, payload: Record<string, unknown>) => {
    Promise.resolve()
      .then(() => homey.api.realtime(event, { runId, ...payload }))
      .catch((err: unknown) => homey.app?.error?.(`realtime emit ${event} failed: ${(err as Error).message}`));
  };
  void (async () => {
    try {
      const result = await work((stage) => emit(EVENT_ADB_PROGRESS, { stage, message: SCAN_MESSAGES[stage] }));
      emit(EVENT_ADB_COMPLETE, result);
    } catch (err) {
      // By name: requiring adb-client here could throw again if loading it is what failed.
      const code = (err as Error)?.name === "AdbError" ? (err as { code: string }).code : "error";
      homey.app?.log?.(`${label} of ${host} failed (${code}): ${(err as Error).message}`);
      emit(EVENT_ADB_ERROR, { code, message: (err as Error).message ?? String(err) });
    }
  })();
  return { runId };
}

function describeInputs(device: InputDevice) {
  return {
    name: device.getName(),
    ip: device.getSettings().ipAddress ?? null,
    android: device.isAndroidTv(),
    softwareVersion: device.getSoftwareVersion(),
    ...device.getInputList(),
    method: device.getInputMethod(),
  };
}

module.exports = {
  async getInputs({ homey, query }: ApiArgs & { query: { deviceId?: string } }) {
    return describeInputs(findDevice<InputDevice>(homey, query?.deviceId));
  },

  /** Saves an edited or scanned list; inputs null goes back to the derived HDMI 1-4. */
  async saveInputs({ homey, body }: ApiArgs & { body: { deviceId: string; origin?: string; inputs?: unknown; method?: unknown } }) {
    const device = findDevice<InputDevice>(homey, body?.deviceId);
    if (body.method !== undefined) {
      if (!isInputMethod(body.method)) throw new Error("Unknown switching method.");
      await device.setInputMethod(body.method);
    }
    if (body.inputs === undefined) {
      // Only the method changed.
    } else if (body.inputs === null) {
      await device.setInputList(null);
    } else {
      const inputs = sanitizeInputs(body.inputs);
      if (inputs.length === 0) throw new Error("Keep at least one input, or reset to the defaults.");
      await device.setInputList({ origin: body.origin === "scan" ? "scan" : "manual", inputs });
    }
    return describeInputs(device);
  },

  async testInput({ homey, body }: ApiArgs & { body: { deviceId: string; id: string; label?: string; method?: unknown } }) {
    const device = findDevice<InputDevice>(homey, body?.deviceId);
    const [input] = sanitizeInputs([{ id: body.id, label: body.label || body.id }]);
    await device.selectInput(input, isInputMethod(body.method) ? body.method : undefined);
    return { ok: true };
  },

  async scanInputs({ homey, body }: ApiArgs & { body: { deviceId: string } }): Promise<{ runId: string }> {
    const host = adbHost(homey, { deviceId: body?.deviceId });
    return runAdbInBackground(homey, host, "Input scan", async (onStage) => {
      const inputs = await inputScan().scanTvInputs({ host, key: adbKey(), onStage });
      homey.app?.log?.(`Input scan of ${host}: ${inputs.map((i) => `${i.label}=${i.id}`).join(", ")}`);
      return { inputs };
    });
  },

  /** Whether the TV trusts Homey over ADB; never shows a question on the TV. */
  async adbStatus({ homey, query }: ApiArgs & { query: { deviceId?: string; ip?: string } }) {
    return adbReport().checkAdb({ host: adbHost(homey, query), key: adbKey() });
  },

  /** Asks the TV to trust Homey over ADB, so reports can include what only ADB can read. */
  async adbConnect({ homey, body }: ApiArgs & { body: { deviceId?: string; ip?: string } }): Promise<{ runId: string }> {
    const host = adbHost(homey, body);
    return runAdbInBackground(homey, host, "ADB connection", async (onStage) => {
      await inputScan().runAdbCommand({ host, key: adbKey(), command: "echo ok", onStage });
      homey.app?.log?.(`ADB connection to ${host} works`);
      return {};
    });
  },

  async listDevices({ homey }: ApiArgs): Promise<Array<{ id: string; name: string }>> {
    const driver = homey.drivers.getDriver(DRIVER_ID);
    return driver.getDevices().map((d: DeviceLite) => ({
      id: String(d.getData().id ?? d.getName()),
      name: d.getName(),
    }));
  },

  /**
   * Kick off a report for a paired device. Returns immediately with a runId
   * so the settings page isn't held hostage by Homey's settings-API timeout
   * (undocumented, observed to abort long-running probes around 10s). The
   * markdown is delivered via the `philips-tv:report:complete` realtime
   * event; progress messages stream over `:progress`; failure surfaces over
   * `:error`. The runId is the correlation token for all three.
   */
  async generateReport({ homey, body }: ReportArgs): Promise<{ runId: string }> {
    const driver = homey.drivers.getDriver(DRIVER_ID);
    const device = driver
      .getDevices()
      .find((d: DeviceLite) => String(d.getData().id ?? "") === body.deviceId);
    if (!device) {
      throw new Error(`No paired device found with id ${body.deviceId}`);
    }
    if (typeof device.getJointspaceClient !== "function") {
      throw new Error(`Device ${body.deviceId} does not expose getJointspaceClient`);
    }

    const runId = randomUUID();
    runInBackground(homey, runId, async (onProgress) => {
      onProgress("Looking up MAC via ARP…");
      const network = await collectNetwork(homey, device);
      onProgress("Collecting discovery cache…");
      const discovery = collectDiscovery(homey);
      const adb = device.isAndroidTv?.() ? await adbForReport(device.getSettings?.().ipAddress, onProgress) : undefined;
      return diagnostic().generateDeviceReport({
        device,
        adb,
        api: device.getJointspaceClient!(),
        appVersion: String(homey.manifest?.version ?? "unknown"),
        homeyFirmwareVersion: typeof homey.version === "string" ? homey.version : undefined,
        homeyPlatform: typeof homey.platform === "string" ? homey.platform : undefined,
        discovery,
        network,
        onProgress,
      });
    });

    return { runId };
  },

  async probeByIp({ homey, body }: ProbeIpArgs): Promise<{ runId: string }> {
    const ip = String(body?.ip ?? "").trim();
    if (!ip) throw new Error("ip is required");
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new Error(`"${ip}" doesn't look like an IPv4 address`);

    const runId = randomUUID();
    runInBackground(homey, runId, async (onProgress) => {
      onProgress(`Looking up MAC for ${ip} via ARP…`);
      const network = await collectNetworkForIp(homey, ip);
      onProgress("Collecting discovery cache…");
      const discovery = collectDiscovery(homey);
      const adb = await adbForReport(ip, onProgress);
      const api = new JointspaceApi({ host: ip, apiVersion: 1, secured: false, port: 1925 });
      return diagnostic().generateIpReport({
        ip,
        adb,
        api,
        appVersion: String(homey.manifest?.version ?? "unknown"),
        homeyFirmwareVersion: typeof homey.version === "string" ? homey.version : undefined,
        homeyPlatform: typeof homey.platform === "string" ? homey.platform : undefined,
        network,
        discovery,
        onProgress,
      });
    });

    return { runId };
  },
};

function runInBackground(
  homey: any,
  runId: string,
  work: (onProgress: ProgressCallback) => Promise<DiagnosticReport>,
): void {
  const emit = (event: string, payload: Record<string, unknown>) => {
    Promise.resolve()
      .then(() => homey.api.realtime(event, { runId, ...payload }))
      .catch((err: unknown) => {
        // Realtime emit is best-effort; if it fails the settings page hits its
        // watchdog and surfaces an error. Log so we can correlate.
        try {
          homey.app?.error?.(`realtime emit ${event} failed: ${(err as Error).message}`);
        } catch {
          // ignore
        }
      });
  };

  const onProgress: ProgressCallback = (message) => emit(EVENT_PROGRESS, { message });

  void (async () => {
    try {
      const report = await work(onProgress);
      emit(EVENT_COMPLETE, { markdown: diagnostic().renderMarkdown(report) });
    } catch (err) {
      emit(EVENT_ERROR, { message: (err as Error).message ?? String(err) });
    }
  })();
}

async function collectNetworkForIp(homey: any, ip: string): Promise<NetworkSnapshot> {
  try {
    const mac = await Promise.race([
      homey.arp.getMAC(ip),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("ARP lookup timed out after 8s")), 8000),
      ),
    ]);
    return { ip, arpMac: typeof mac === "string" && mac.length > 0 ? mac : undefined };
  } catch (err) {
    return { ip, arpError: humaniseArpError((err as Error).message) };
  }
}

async function collectNetwork(homey: any, device: any): Promise<NetworkSnapshot | undefined> {
  const settings = device.getSettings?.() ?? {};
  const ip: string | undefined = settings.ipAddress;
  if (!ip) return undefined;
  return collectNetworkForIp(homey, ip);
}

function humaniseArpError(message: string): string {
  if (message.includes("ping")) return "TV did not respond to ARP probe (likely powered off)";
  if (message.includes("timed out")) return "ARP lookup timed out";
  return message;
}

function collectDiscovery(homey: any): DiscoverySnapshot | undefined {
  try {
    const ssdp = homey.discovery.getStrategy("philips-tv-discovery").getDiscoveryResults();
    const mdns = homey.discovery.getStrategy("philips-tv-mdns").getDiscoveryResults();
    const ssdpArr = Object.values(ssdp) as Array<{ id: string; address: string }>;
    const mdnsArr = Object.values(mdns) as Array<{ id: string; address: string; name?: string }>;
    const mdnsUnique = diagnosticAnalysis().uniqueByAddress(mdnsArr);
    return {
      ssdpResults: ssdpArr.length,
      mdnsResults: mdnsArr.length,
      ssdpSample: diagnosticAnalysis().uniqueByAddress(ssdpArr).slice(0, 5).map((r) => ({ id: r.id, address: r.address })),
      mdnsSample: mdnsUnique.slice(0, 5).map((r) => ({ id: r.id, address: r.address, name: r.name })),
      mdnsUniqueAddresses: mdnsUnique.length,
    };
  } catch {
    return undefined;
  }
}
