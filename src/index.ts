/**
 * Sowel plugin: Enphase Envoy (IQ Gateway / Envoy-S).
 *
 * Reads the gateway over the local network, read-only:
 * - production, grid and whole-house consumption, every `meter_interval_s`;
 * - every micro-inverter, every `inverter_interval_s`.
 *
 * If the gateway's IP address changes, the plugin finds it again on the same
 * network by its serial number (see rediscover.ts) and keeps the new address.
 *
 * Firmware 7+ needs an access token. Given the owner's Enphase account, the
 * plugin renews the token by itself before it expires and keeps it in its
 * settings; otherwise a token pasted by hand is used until it expires.
 */

import { CounterDelta } from "./counter-delta.js";
import { EnvoyClient, HttpError } from "./envoy-client.js";
import { findGateway } from "./rediscover.js";
import {
  DEV_CONSUMPTION,
  DEV_GRID,
  DEV_PRODUCTION,
  consumptionDevice,
  gridDevice,
  inverterDevice,
  meterPayloads,
  productionDevice,
  readInverters,
  readMeters,
  type MeterInfo,
  type MeterReading,
} from "./parsers.js";
import type {
  DeviceManager,
  EventBus,
  IntegrationPlugin,
  IntegrationSettingDef,
  IntegrationStatus,
  Logger,
  PluginDeps,
  SettingsManager,
} from "./sowel-types.js";
import { RenewalGate, needsRenewal, requestToken, tokenExpiry } from "./token.js";

const INTEGRATION_ID = "enphase-envoy";
const PREFIX = `integration.${INTEGRATION_ID}.`;

const DEFAULT_METER_S = 15;
/** Sowel flags a solar panel whose power is older than 2 min as stale, so the
 * micro-inverters are read every minute. The gateway refreshes them every 5 to 15
 * minutes: a re-read without a new report adds 0 Wh, never the same energy twice. */
const DEFAULT_INVERTER_S = 60;
/** Meter list (which eid measures what) is read again this often. */
const METER_LIST_REFRESH_MS = 3600_000;
/** Ask Enphase for a token at most this often, after a failure as after a refused new token. */
const RENEW_SPACING_MS = 15 * 60_000;
/** The gateway unreachable this long: look for it on the other addresses of the network. */
const LOST_BEFORE_SCAN_MS = 2 * 60_000;
/** While it stays lost, scan again this often. */
const SCAN_EVERY_MS = 10 * 60_000;
/** Largest energy credited from one reading: a few hours of catch-up, never a lifetime counter. */
const MAX_METER_DELTA_WH = 50_000;
const MAX_INVERTER_DELTA_WH = 5_000;

const nowS = (): number => Math.floor(Date.now() / 1000);

function intSetting(raw: string | undefined, fallback: number, min: number): number {
  const v = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(v) ? Math.max(min, v) : fallback;
}

class EnphaseEnvoyPlugin implements IntegrationPlugin {
  readonly id = INTEGRATION_ID;
  readonly name = "Enphase Envoy";
  readonly description = "Enphase IQ Gateway / Envoy-S: production, consumption, grid and micro-inverters";
  readonly icon = "Sun";
  readonly apiVersion = 2;

  private readonly logger: Logger;
  private readonly eventBus: EventBus;
  private readonly settings: SettingsManager;
  private readonly devices: DeviceManager;

  private status: IntegrationStatus = "disconnected";
  private detail: string | null = null;
  private running = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private client: EnvoyClient | null = null;
  private serial: string | null = null;
  /** The serial number kept in the settings was checked since the last start. */
  private serialKept = false;
  private meters: MeterInfo[] = [];
  private metersReadAt = 0;
  private inverterDueAt = 0;
  private lastPollAt: string | null = null;
  private readonly renewalGate = new RenewalGate(RENEW_SPACING_MS);
  private readonly discovered = new Set<string>();
  private readonly onlineInverters = new Set<string>();
  private meterDelta: CounterDelta;
  private inverterDelta: CounterDelta;
  /** When the gateway stopped answering; null while it answers. */
  private lostSince: number | null = null;
  private lastScanAt = 0;
  private scanning = false;

  constructor(deps: PluginDeps) {
    this.logger = deps.logger;
    this.eventBus = deps.eventBus;
    this.settings = deps.settingsManager;
    this.devices = deps.deviceManager;
    this.meterDelta = this.newDelta(MAX_METER_DELTA_WH);
    this.inverterDelta = this.newDelta(MAX_INVERTER_DELTA_WH);
  }

  // ---------- Sowel contract ----------

  getStatus(): IntegrationStatus {
    return this.isConfigured() ? this.status : "not_configured";
  }

  getStatusDetail(): string | null {
    return this.getStatus() === "connected" ? null : this.detail;
  }

  getPollingInfo(): { lastPollAt: string; intervalMs: number } | null {
    return this.lastPollAt ? { lastPollAt: this.lastPollAt, intervalMs: this.meterIntervalMs() } : null;
  }

  isConfigured(): boolean {
    const hasAccount = !!this.setting("enlighten_email") && !!this.setting("enlighten_password");
    return !!this.setting("envoy_host") && (hasAccount || !!this.setting("token"));
  }

  getSettingsSchema(): IntegrationSettingDef[] {
    return [
      { key: "envoy_host", label: "Gateway address (IP)", type: "text", required: true, placeholder: "192.168.1.50" },
      { key: "enlighten_email", label: "Enphase account email (to renew the token)", type: "text", required: false },
      { key: "enlighten_password", label: "Enphase account password", type: "password", required: false },
      { key: "token", label: "Access token (filled in automatically)", type: "password", required: false },
      {
        key: "meter_interval_s",
        label: "Meter reading every (seconds)",
        type: "number",
        required: false,
        defaultValue: String(DEFAULT_METER_S),
        placeholder: "Min 5, default 15",
      },
      {
        key: "inverter_interval_s",
        label: "Micro-inverter reading every (seconds)",
        type: "number",
        required: false,
        defaultValue: String(DEFAULT_INVERTER_S),
        placeholder: "Min 30, default 60",
      },
    ];
  }

  async start(options?: { pollOffset?: number }): Promise<void> {
    await this.stop();
    if (!this.isConfigured()) {
      this.status = "not_configured";
      return;
    }
    const host = this.setting("envoy_host")!.trim();
    this.client = new EnvoyClient(host, () => this.setting("token"));
    this.meterDelta = this.newDelta(MAX_METER_DELTA_WH);
    this.inverterDelta = this.newDelta(MAX_INVERTER_DELTA_WH);
    this.metersReadAt = 0;
    this.inverterDueAt = 0;
    this.renewalGate.reset();
    // The address may now lead to another gateway: read its serial number again.
    this.serial = null;
    this.serialKept = false;
    this.lostSince = null;
    this.running = true;
    this.status = "disconnected";
    this.detail = "Connecting to the gateway";
    this.logger.info({ host }, "Enphase plugin starting");
    this.schedule(Math.max(0, options?.pollOffset ?? 0));
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    if (this.client) {
      this.client = null;
      this.status = "disconnected";
      this.eventBus.emit({ type: "system.integration.disconnected", integrationId: this.id });
      this.logger.info("Enphase plugin stopped");
    }
  }

  async executeOrder(): Promise<void> {
    throw new Error("The Enphase plugin is read-only: it never changes anything on the gateway");
  }

  // ---------- Polling ----------

  private schedule(delayMs: number): void {
    if (!this.running) return;
    const client = this.client;
    this.timer = setTimeout(() => {
      void this.poll().finally(() => {
        // Restarted during this reading: the new start has its own loop.
        if (this.client === client) this.schedule(this.meterIntervalMs());
      });
    }, delayMs);
  }

  private async poll(): Promise<void> {
    const client = this.client;
    if (!client) return;
    try {
      await this.ensureToken(client);
      await this.withAuthRetry(client, () => this.pollMeters(client));
      if (Date.now() >= this.inverterDueAt) {
        await this.withAuthRetry(client, () => this.pollInverters(client));
        this.inverterDueAt = Date.now() + this.inverterIntervalMs();
      }
      if (this.client !== client) return; // stopped or restarted during the reading
      this.lastPollAt = new Date().toISOString();
      this.setConnected();
      this.lostSince = null;
      await this.rememberSerial(client);
    } catch (err) {
      if (this.client !== client) return;
      this.setFailed(err);
      // An HTTP answer means the gateway was reached: it has not moved.
      if (!(err instanceof HttpError)) this.maybeRescan();
    }
  }

  private async pollMeters(client: EnvoyClient): Promise<void> {
    if (Date.now() - this.metersReadAt > METER_LIST_REFRESH_MS || this.meters.length === 0) {
      this.meters = await client.getJson<MeterInfo[]>("/ivp/meters");
      this.metersReadAt = Date.now();
    }
    const readings = await client.getJson<MeterReading[]>("/ivp/meters/readings");
    const snap = readMeters(this.meters, readings);
    if (!snap.production && !snap.grid) throw new Error("No enabled meter on the gateway");

    if (snap.production) this.discover(DEV_PRODUCTION, () => productionDevice(snap.phaseCount));
    if (snap.grid) this.discover(DEV_GRID, () => gridDevice(snap.phaseCount));
    if (snap.production && snap.grid) this.discover(DEV_CONSUMPTION, consumptionDevice);

    const payloads = meterPayloads(snap, (id, key, wh) => this.meterDelta.delta(id, key, wh));
    for (const [id, payload] of payloads) {
      this.devices.updateDeviceData(this.id, id, payload);
      this.devices.updateDeviceStatus(this.id, id, "online");
    }
  }

  private async pollInverters(client: EnvoyClient): Promise<void> {
    const pdm = await client.getJson<Record<string, unknown>>("/ivp/pdm/device_data");
    const samples = readInverters(pdm, nowS());
    for (const s of samples) {
      this.discover(s.id, () => inverterDevice(s.serial));
      const payload = { ...s.payload };
      if (s.counterWh !== undefined) payload.energy = this.inverterDelta.delta(s.id, "energy_total", s.counterWh);
      this.devices.updateDeviceData(this.id, s.id, payload);
      this.devices.updateDeviceStatus(this.id, s.id, s.online ? "online" : "offline");
      if (s.online) this.onlineInverters.add(s.id);
      else this.onlineInverters.delete(s.id);
    }
    this.logger.debug({ inverters: samples.length, online: this.onlineInverters.size }, "Micro-inverters read");
  }

  /** Discovery is idempotent, but done once per device per process to keep the logs quiet. */
  private discover(id: string, build: () => ReturnType<typeof productionDevice>): void {
    if (this.discovered.has(id)) return;
    this.devices.upsertFromDiscovery(this.id, this.id, build());
    this.discovered.add(id);
  }

  // ---------- Token ----------

  /** A 401 means the gateway no longer accepts the token: renew once and retry. */
  private async withAuthRetry(client: EnvoyClient, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (!(err instanceof HttpError) || err.status !== 401) throw err;
      this.logger.warn("Gateway refused the token, renewing it");
      await this.ensureToken(client, true);
      await fn();
    }
  }

  private async ensureToken(client: EnvoyClient, force = false): Promise<void> {
    const current = this.setting("token");
    if (!force && !needsRenewal(current, nowS())) return;

    const email = this.setting("enlighten_email");
    const password = this.setting("enlighten_password");
    if (!email || !password) {
      if (current && !needsRenewal(current, nowS(), 0) && !force) return; // still valid, just close to expiry
      throw new Error(
        force
          ? "The gateway refused the access token: give the Enphase account so the plugin can renew it"
          : "The access token has expired: give the Enphase account so the plugin can renew it",
      );
    }
    if (!this.renewalGate.canTry(Date.now())) {
      if (current && !needsRenewal(current, nowS(), 0) && !force) return;
      throw new Error(
        force
          ? "The gateway refused the access token, a new one was asked recently: next try within 15 minutes"
          : "Token renewal failed recently: next try within 15 minutes",
      );
    }

    this.renewalGate.recordAttempt(Date.now());
    this.serial ??= await client.readSerial();
    const token = await requestToken(email, password, this.serial);
    this.settings.set(`${PREFIX}token`, token);
    const exp = tokenExpiry(token);
    this.logger.info({ expires: exp ? new Date(exp * 1000).toISOString() : null }, "Gateway token renewed");
  }

  // ---------- Finding the gateway at another address ----------

  /**
   * Keeps the gateway's serial number, to recognise it at another address.
   * Checked once per start, so that a replaced gateway is the one looked for.
   */
  private async rememberSerial(client: EnvoyClient): Promise<void> {
    if (this.serialKept) return;
    try {
      const serial = this.serial ?? (await client.readSerial());
      if (this.client !== client) return;
      this.serial = serial;
      if (this.setting("envoy_serial") !== serial) this.settings.set(`${PREFIX}envoy_serial`, serial);
      this.serialKept = true;
    } catch {
      // Not essential: tried again at the next reading.
    }
  }

  private maybeRescan(): void {
    const now = Date.now();
    this.lostSince ??= now;
    if (this.scanning || now - this.lostSince < LOST_BEFORE_SCAN_MS || now - this.lastScanAt < SCAN_EVERY_MS) return;
    void this.rescan();
  }

  private async rescan(): Promise<void> {
    const host = this.setting("envoy_host");
    const serial = this.setting("envoy_serial") ?? this.serial ?? undefined;
    if (!host || !serial) return;
    const client = this.client;
    this.scanning = true;
    this.lastScanAt = Date.now();
    this.logger.info({ host }, "Gateway unreachable: looking for it on the network");
    try {
      const found = await findGateway(host, serial);
      // Stopped or restarted during the search: leave the plugin as it is.
      if (this.client !== client) return;
      if (!found) {
        this.logger.warn({ host }, "Gateway not found on the network; next search in 10 minutes");
        return;
      }
      if (found === host || this.setting("envoy_host") !== host) return;
      this.logger.warn({ from: host, to: found }, "Gateway found at a new address: settings updated");
      this.settings.set(`${PREFIX}envoy_host`, found);
      await this.start();
    } catch (err) {
      this.logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Gateway search failed");
    } finally {
      this.scanning = false;
    }
  }

  // ---------- Status ----------

  private setConnected(): void {
    if (this.status !== "connected") {
      this.status = "connected";
      this.detail = null;
      this.eventBus.emit({ type: "system.integration.connected", integrationId: this.id });
      this.logger.info("Gateway connected");
    }
  }

  private setFailed(err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    const wasConnected = this.status === "connected";
    this.status = err instanceof HttpError && err.status === 401 ? "error" : "disconnected";
    this.detail = message;
    if (wasConnected) {
      for (const id of [DEV_PRODUCTION, DEV_GRID, DEV_CONSUMPTION, ...this.onlineInverters]) {
        if (this.discovered.has(id)) this.devices.updateDeviceStatus(this.id, id, "offline");
      }
      this.onlineInverters.clear();
      this.eventBus.emit({ type: "system.integration.disconnected", integrationId: this.id });
    }
    this.logger.warn({ err: message }, "Gateway poll failed");
  }

  // ---------- Helpers ----------

  private newDelta(maxWh: number): CounterDelta {
    return new CounterDelta(
      (deviceId, key) => {
        const v = this.devices.getDeviceDataValue?.(this.id, deviceId, key);
        return typeof v === "number" && Number.isFinite(v) ? v : undefined;
      },
      maxWh,
      (w) => this.logger.warn({ ...w }, "Energy counter not credited"),
    );
  }

  private meterIntervalMs(): number {
    return intSetting(this.setting("meter_interval_s"), DEFAULT_METER_S, 5) * 1000;
  }

  private inverterIntervalMs(): number {
    return intSetting(this.setting("inverter_interval_s"), DEFAULT_INVERTER_S, 30) * 1000;
  }

  private setting(key: string): string | undefined {
    const v = this.settings.get(`${PREFIX}${key}`);
    return v === undefined || v.trim() === "" ? undefined : v.trim();
  }
}

export function createPlugin(deps: PluginDeps): IntegrationPlugin {
  return new EnphaseEnvoyPlugin(deps);
}
