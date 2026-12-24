/**
 * Pure conversion of the gateway's pages into Sowel devices and data.
 * No network, no Sowel: everything here is unit-tested.
 *
 * Pages used:
 * - /ivp/meters            which meter (eid) measures what: production, net-consumption...
 * - /ivp/meters/readings   power and lifetime counters of each meter, per phase
 * - /ivp/pdm/device_data   every micro-inverter: power, lifetime energy, DC side, temperature
 */

import type { DataDef, DiscoveredDevice } from "./sowel-types.js";

// ---------- Gateway page shapes (only the fields used) ----------

export interface MeterInfo {
  eid: number;
  state?: string;
  measurementType?: string;
}

export interface MeterChannel {
  activePower?: number;
  voltage?: number;
  current?: number;
}

export interface MeterReading extends MeterChannel {
  eid: number;
  timestamp?: number;
  actEnergyDlvd?: number;
  actEnergyRcvd?: number;
  freq?: number;
  channels?: MeterChannel[];
}

export interface PdmChannel {
  wattHours?: { today?: number };
  watts?: { now?: number; max?: number };
  lastReading?: {
    endDate?: number;
    dcVoltageINmV?: number;
    dcCurrentINmA?: number;
    acVoltageINmV?: number;
    channelTemp?: number;
  };
  lifetime?: { joulesProduced?: number };
}

export interface PdmDevice {
  devName?: string;
  sn?: string;
  active?: boolean;
  modGone?: boolean;
  channels?: PdmChannel[];
}

// ---------- Device ids ----------

export const DEV_PRODUCTION = "Enphase production";
export const DEV_CONSUMPTION = "Enphase consommation";
export const DEV_GRID = "Enphase reseau";
export const inverterId = (serial: string): string => `Enphase micro ${serial}`;

// ---------- Discovery ----------

const num = (key: string, category: string, unit?: string): DataDef => ({
  key,
  type: "number",
  category,
  ...(unit ? { unit } : {}),
});

const phases = (count: number): DataDef[] =>
  Array.from({ length: count }, (_, i) => num(`power_l${i + 1}`, "generic", "W"));

/** Production meter: what the panels deliver. */
export function productionDevice(phaseCount: number): DiscoveredDevice {
  return {
    friendlyName: DEV_PRODUCTION,
    manufacturer: "Enphase",
    model: "Envoy production meter",
    powerSource: "mains",
    data: [
      num("power", "power", "W"),
      num("energy", "energy", "Wh"),
      num("energy_total", "generic", "Wh"),
      ...phases(phaseCount),
    ],
    orders: [],
  };
}

/** Grid connection: positive power = bought from the grid, negative = sold. */
export function gridDevice(phaseCount: number): DiscoveredDevice {
  return {
    friendlyName: DEV_GRID,
    manufacturer: "Enphase",
    model: "Envoy net-consumption meter",
    powerSource: "mains",
    data: [
      num("power", "power", "W"),
      num("energy", "energy", "Wh"),
      num("energy_import_total", "generic", "Wh"),
      num("energy_export_total", "generic", "Wh"),
      num("voltage", "voltage", "V"),
      num("frequency", "generic", "Hz"),
      ...phases(phaseCount),
    ],
    orders: [],
  };
}

/** Whole-house consumption = production + grid. */
export function consumptionDevice(): DiscoveredDevice {
  return {
    friendlyName: DEV_CONSUMPTION,
    manufacturer: "Enphase",
    model: "Envoy total consumption (computed)",
    powerSource: "mains",
    data: [num("power", "power", "W"), num("energy", "energy", "Wh"), num("energy_total", "generic", "Wh")],
    orders: [],
  };
}

export function inverterDevice(serial: string): DiscoveredDevice {
  return {
    friendlyName: inverterId(serial),
    manufacturer: "Enphase",
    model: "Micro-inverter",
    powerSource: "mains",
    data: [
      num("power", "power", "W"),
      num("energy", "energy", "Wh"),
      num("energy_total", "generic", "Wh"),
      num("energy_today", "generic", "Wh"),
      num("max_power", "generic", "W"),
      num("dc_voltage", "voltage", "V"),
      num("dc_current", "current", "A"),
      num("ac_voltage", "voltage", "V"),
      num("temperature", "temperature_device", "C"),
      { key: "serial", type: "text", category: "generic" },
      { key: "last_report", type: "text", category: "generic" },
    ],
    orders: [],
  };
}

// ---------- Meters ----------

/** Lifetime counters and live values of the three meter devices. */
export interface MeterSnapshot {
  phaseCount: number;
  production?: {
    powerW: number;
    counterWh: number;
    phasesW: number[];
  };
  grid?: {
    powerW: number;
    importWh: number;
    exportWh: number;
    voltageV?: number;
    frequencyHz?: number;
    phasesW: number[];
  };
}

const round = (v: number, digits = 1): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Match readings to the enabled meters. Disabled meters (storage, backfeed...)
 * report zeros and are ignored. Returns undefined parts when a meter is absent,
 * so a gateway without consumption clamps still gives production.
 */
export function readMeters(meters: MeterInfo[], readings: MeterReading[]): MeterSnapshot {
  const typeOf = new Map<number, string>();
  for (const m of meters) {
    if (m.state === "enabled" && m.measurementType) typeOf.set(m.eid, m.measurementType);
  }
  const snap: MeterSnapshot = { phaseCount: 0 };
  for (const r of readings) {
    const type = typeOf.get(r.eid);
    if (!type || !finite(r.activePower)) continue;
    const phasesW = (r.channels ?? []).map((c) => round(finite(c.activePower) ? c.activePower : 0));
    snap.phaseCount = Math.max(snap.phaseCount, phasesW.length);
    if (type === "production" && finite(r.actEnergyDlvd)) {
      snap.production = { powerW: round(r.activePower), counterWh: r.actEnergyDlvd, phasesW };
    } else if (type === "net-consumption" && finite(r.actEnergyDlvd) && finite(r.actEnergyRcvd)) {
      const ch = (r.channels ?? []).map((c) => c.voltage).filter(finite);
      snap.grid = {
        powerW: round(r.activePower),
        importWh: r.actEnergyDlvd,
        exportWh: r.actEnergyRcvd,
        voltageV: ch.length > 0 ? round(ch.reduce((a, b) => a + b, 0) / ch.length) : undefined,
        frequencyHz: finite(r.freq) ? round(r.freq, 2) : undefined,
        phasesW,
      };
    }
  }
  return snap;
}

const phasePayload = (phasesW: number[]): Record<string, number> =>
  Object.fromEntries(phasesW.map((w, i) => [`power_l${i + 1}`, w]));

export type DeltaFn = (deviceId: string, totalKey: string, counterWh: number) => number;

/** Payloads for the meter devices, energy deltas computed through `delta`. */
export function meterPayloads(snap: MeterSnapshot, delta: DeltaFn): Map<string, Record<string, unknown>> {
  const out = new Map<string, Record<string, unknown>>();
  const p = snap.production;
  const g = snap.grid;
  if (p) {
    out.set(DEV_PRODUCTION, {
      power: Math.max(0, p.powerW),
      energy: delta(DEV_PRODUCTION, "energy_total", p.counterWh),
      energy_total: round(p.counterWh, 3),
      ...phasePayload(p.phasesW),
    });
  }
  if (g) {
    const imported = delta(DEV_GRID, "energy_import_total", g.importWh);
    const exported = delta(DEV_GRID, "energy_export_total", g.exportWh);
    out.set(DEV_GRID, {
      power: g.powerW,
      energy: round(imported - exported, 3),
      energy_import_total: round(g.importWh, 3),
      energy_export_total: round(g.exportWh, 3),
      ...(g.voltageV !== undefined ? { voltage: g.voltageV } : {}),
      ...(g.frequencyHz !== undefined ? { frequency: g.frequencyHz } : {}),
      ...phasePayload(g.phasesW),
    });
  }
  if (p && g) {
    // Everything the house used = what the panels gave + what the grid gave.
    const totalWh = p.counterWh + g.importWh - g.exportWh;
    out.set(DEV_CONSUMPTION, {
      power: Math.max(0, round(p.powerW + g.powerW)),
      energy: delta(DEV_CONSUMPTION, "energy_total", totalWh),
      energy_total: round(totalWh, 3),
    });
  }
  return out;
}

// ---------- Micro-inverters ----------

export interface InverterSample {
  serial: string;
  id: string;
  online: boolean;
  counterWh?: number;
  payload: Record<string, unknown>;
}

/** An inverter that has not reported for this long is offline (night, fault). */
export const INVERTER_STALE_S = 30 * 60;

export function readInverters(pdm: Record<string, unknown>, nowS: number): InverterSample[] {
  const out: InverterSample[] = [];
  for (const value of Object.values(pdm)) {
    if (!value || typeof value !== "object") continue;
    const dev = value as PdmDevice;
    if (dev.devName !== "pcu" || !dev.sn || dev.modGone) continue;
    const ch = dev.channels?.[0];
    if (!ch) continue;
    const last = ch.lastReading ?? {};
    const joules = ch.lifetime?.joulesProduced;
    const counterWh = finite(joules) ? joules / 3600 : undefined;
    const end = finite(last.endDate) ? last.endDate : undefined;
    const online = dev.active !== false && end !== undefined && nowS - end <= INVERTER_STALE_S;

    const payload: Record<string, unknown> = { serial: dev.sn };
    if (finite(ch.watts?.now)) payload.power = online ? ch.watts.now : 0;
    if (counterWh !== undefined) payload.energy_total = round(counterWh, 3);
    if (finite(ch.wattHours?.today)) payload.energy_today = ch.wattHours.today;
    if (finite(ch.watts?.max)) payload.max_power = ch.watts.max;
    if (finite(last.dcVoltageINmV)) payload.dc_voltage = round(last.dcVoltageINmV / 1000, 2);
    if (finite(last.dcCurrentINmA)) payload.dc_current = round(last.dcCurrentINmA / 1000, 3);
    if (finite(last.acVoltageINmV)) payload.ac_voltage = round(last.acVoltageINmV / 1000, 1);
    if (finite(last.channelTemp)) payload.temperature = last.channelTemp;
    if (end !== undefined) payload.last_report = new Date(end * 1000).toISOString();

    out.push({ serial: dev.sn, id: inverterId(dev.sn), online, counterWh, payload });
  }
  return out.sort((a, b) => a.serial.localeCompare(b.serial));
}
