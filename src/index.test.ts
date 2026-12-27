import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PluginDeps } from "./sowel-types.js";

const net = vi.hoisted(() => ({
  serial: "111",
  /** Answers a page, or fails as an unreachable gateway does. */
  getJson: (_path: string): Promise<unknown> => Promise.reject(new Error("unreachable")),
  found: (_host: string | undefined): void => undefined,
}));

vi.mock("./rediscover.js", () => ({
  findGateway: vi.fn(() => new Promise<string | undefined>((r) => (net.found = r))),
}));
vi.mock("./envoy-client.js", async (orig) => ({
  ...(await orig<typeof import("./envoy-client.js")>()),
  EnvoyClient: class {
    getJson = (path: string) => net.getJson(path);
    readSerial = async () => net.serial;
  },
}));

const { createPlugin } = await import("./index.js");
const { findGateway } = await import("./rediscover.js");

const P = "integration.enphase-envoy.";
const TOKEN = `x.${Buffer.from(JSON.stringify({ exp: 4e9 })).toString("base64url")}.y`;

function setup(extra: Record<string, string> = {}) {
  const settings = new Map(
    Object.entries({ envoy_host: "10.0.0.5", envoy_serial: "111", token: TOKEN, ...extra }).map(
      ([k, v]) => [P + k, v] as const,
    ),
  );
  const logger = { info() {}, warn() {}, error() {}, debug() {}, trace() {}, child: () => logger };
  const plugin = createPlugin({
    logger,
    eventBus: { emit() {} },
    settingsManager: { get: (k: string) => settings.get(k), set: (k: string, v: string) => settings.set(k, v) },
    deviceManager: { upsertFromDiscovery() {}, updateDeviceData() {}, updateDeviceStatus() {} },
  } as unknown as PluginDeps);
  return { plugin, settings };
}

/** Lets the gateway stay unreachable until the plugin starts looking for it. */
async function untilSearch() {
  await vi.advanceTimersByTimeAsync(3 * 60_000);
  expect(findGateway).toHaveBeenCalledTimes(1);
}

function gatewayAnswers() {
  net.getJson = async (path) =>
    path === "/ivp/meters"
      ? [{ eid: 1, state: "enabled", measurementType: "production", phaseCount: 1 }]
      : path === "/ivp/meters/readings"
        ? [{ eid: 1, activePower: 100, actEnergyDlvd: 1000, actEnergyRcvd: 0, channels: [] }]
        : {};
}

describe("gateway search and restarts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(findGateway).mockClear();
    net.serial = "111";
    net.getJson = () => Promise.reject(new Error("unreachable"));
  });
  afterEach(() => vi.useRealTimers());

  it("keeps the new address and reads it", async () => {
    const { plugin, settings } = setup();
    await plugin.start();
    await untilSearch();
    gatewayAnswers();
    net.found("10.0.0.9");
    await vi.advanceTimersByTimeAsync(100);
    expect(settings.get(`${P}envoy_host`)).toBe("10.0.0.9");
    expect(plugin.getStatus()).toBe("connected");
    await plugin.stop();
  });

  it("stays stopped when it was stopped during the search", async () => {
    const { plugin, settings } = setup();
    await plugin.start();
    await untilSearch();
    await plugin.stop();
    const read = vi.fn(() => Promise.reject(new Error("unreachable")));
    net.getJson = read;
    net.found("10.0.0.9");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).not.toHaveBeenCalled();
    expect(settings.get(`${P}envoy_host`)).toBe("10.0.0.5");
  });

  it("keeps one reading loop when a reading is in flight as the gateway is found", async () => {
    const { plugin } = setup();
    await plugin.start();
    await untilSearch();
    let fail: (e: Error) => void = () => undefined;
    net.getJson = () => new Promise((_, reject) => (fail = reject));
    await vi.advanceTimersByTimeAsync(15_000); // the next reading hangs
    const read = vi.fn(() => Promise.reject(new Error("unreachable")));
    net.getJson = read;
    net.found("10.0.0.9");
    await vi.advanceTimersByTimeAsync(10);
    fail(new Error("timeout"));
    await vi.advanceTimersByTimeAsync(10);
    read.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(read).toHaveBeenCalledTimes(4);
    await plugin.stop();
  });

  it("keeps the serial number of a replaced gateway", async () => {
    const { plugin, settings } = setup();
    net.serial = "222";
    gatewayAnswers();
    await plugin.start();
    await vi.advanceTimersByTimeAsync(100);
    expect(plugin.getStatus()).toBe("connected");
    expect(settings.get(`${P}envoy_serial`)).toBe("222");
    await plugin.stop();
  });
});
