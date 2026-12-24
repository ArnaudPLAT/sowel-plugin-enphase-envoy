// Runs the built plugin against a real gateway with a fake Sowel that prints
// what it would receive. Nothing is written anywhere.
// Usage: ENVOY_HOST=192.168.1.50 ENVOY_TOKEN=... node scripts/dry-run.mjs [seconds]
import { createPlugin } from "../dist/index.js";

const host = process.env.ENVOY_HOST;
const token = process.env.ENVOY_TOKEN;
if (!host || !token) {
  console.error("Set ENVOY_HOST and ENVOY_TOKEN");
  process.exit(2);
}
const seconds = Number(process.argv[2] ?? 40);

const settings = new Map([
  ["integration.enphase-envoy.envoy_host", host],
  ["integration.enphase-envoy.token", token],
  ["integration.enphase-envoy.meter_interval_s", "15"],
]);
const kept = new Map();
const print = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const log = (level) => (a, b) => print(`[${level}]`, typeof a === "string" ? a : `${b} ${JSON.stringify(a)}`);

const plugin = createPlugin({
  logger: { info: log("info"), warn: log("warn"), error: log("error"), debug: () => {} },
  eventBus: { emit: (e) => print("[event]", e.type) },
  settingsManager: { get: (k) => settings.get(k), set: (k, v) => settings.set(k, v) },
  deviceManager: {
    upsertFromDiscovery: (_i, _s, d) => print("[discover]", d.friendlyName, `(${d.data.length} keys)`),
    updateDeviceData: (_i, id, p) => {
      for (const [k, v] of Object.entries(p)) kept.set(`${id}\0${k}`, v);
      if (!id.startsWith("Enphase micro")) print("[data]", id, JSON.stringify(p));
    },
    updateDeviceStatus: () => {},
    getDeviceDataValue: (_i, id, k) => kept.get(`${id}\0${k}`) ?? null,
  },
  pluginDir: ".",
});

print("configured:", plugin.isConfigured());
await plugin.start();
await new Promise((r) => setTimeout(r, seconds * 1000));
const micros = [...kept.keys()].filter((k) => k.endsWith("\0power") && k.startsWith("Enphase micro"));
print("micro-inverters:", micros.length);
for (const k of micros.slice(0, 3)) {
  const id = k.split("\0")[0];
  print("  ", id, "power", kept.get(`${id}\0power`), "today", kept.get(`${id}\0energy_today`), "total", kept.get(`${id}\0energy_total`));
}
print("status:", plugin.getStatus(), plugin.getStatusDetail() ?? "");
await plugin.stop();
process.exit(0);
