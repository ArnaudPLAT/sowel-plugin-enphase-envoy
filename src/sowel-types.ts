/**
 * The parts of the Sowel plugin API this plugin uses. Plugins must not import
 * Sowel's source, so they declare the shapes they rely on (see the Sowel plugin
 * development guide).
 */

export interface Logger {
  info(obj: Record<string, unknown>, msg: string): void;
  info(msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  warn(msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
  debug(obj: Record<string, unknown>, msg: string): void;
  debug(msg: string): void;
}

export interface EventBus {
  emit(event: unknown): void;
}

export interface SettingsManager {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
}

export interface DataDef {
  key: string;
  type: "number" | "boolean" | "text" | "enum";
  category: string;
  unit?: string;
}

export interface DiscoveredDevice {
  friendlyName: string;
  manufacturer?: string;
  model?: string;
  powerSource?: "battery" | "mains" | "dc" | "unknown";
  data: DataDef[];
  orders: never[];
}

export type DeviceStatus = "online" | "offline";

export interface DeviceManager {
  upsertFromDiscovery(integrationId: string, source: string, discovered: DiscoveredDevice): void;
  updateDeviceData(
    integrationId: string,
    sourceDeviceId: string,
    payload: Record<string, unknown>,
  ): void;
  updateDeviceStatus(integrationId: string, sourceDeviceId: string, status: DeviceStatus): void;
  getDeviceDataValue?(
    integrationId: string,
    sourceDeviceId: string,
    key: string,
  ): string | number | boolean | null;
}

export interface PluginDeps {
  logger: Logger;
  eventBus: EventBus;
  settingsManager: SettingsManager;
  deviceManager: DeviceManager;
  pluginDir: string;
}

export type IntegrationStatus = "connected" | "disconnected" | "not_configured" | "error";

export interface IntegrationSettingDef {
  key: string;
  label: string;
  type: "text" | "password" | "number" | "boolean";
  required: boolean;
  placeholder?: string;
  defaultValue?: string;
}

export interface Device {
  id: string;
  integrationId: string;
  sourceDeviceId: string;
  name: string;
}

export interface IntegrationPlugin {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly icon: string;
  readonly apiVersion?: number;
  getStatus(): IntegrationStatus;
  getStatusDetail?(): string | null;
  getPollingInfo?(): { lastPollAt: string; intervalMs: number } | null;
  isConfigured(): boolean;
  getSettingsSchema(): IntegrationSettingDef[];
  start(options?: { pollOffset?: number }): Promise<void>;
  stop(): Promise<void>;
  executeOrder(device: Device, orderKey: string | Record<string, unknown>, value: unknown): Promise<void>;
}
