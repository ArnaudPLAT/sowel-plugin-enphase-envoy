import { describe, expect, it } from "vitest";
import {
  DEV_CONSUMPTION,
  DEV_GRID,
  DEV_PRODUCTION,
  INVERTER_STALE_S,
  inverterDevice,
  meterPayloads,
  readInverters,
  readMeters,
  type MeterInfo,
  type MeterReading,
} from "./parsers.js";

const meters: MeterInfo[] = [
  { eid: 1, state: "enabled", measurementType: "production" },
  { eid: 2, state: "enabled", measurementType: "net-consumption" },
  { eid: 3, state: "disabled", measurementType: "storage" },
];

const phase = (activePower: number, voltage = 230) => ({ activePower, voltage });

const readings: MeterReading[] = [
  {
    eid: 1,
    activePower: 3000.04,
    actEnergyDlvd: 1_000_000,
    actEnergyRcvd: 500,
    channels: [phase(1000), phase(1000), phase(1000.04)],
  },
  {
    eid: 2,
    activePower: -1200,
    actEnergyDlvd: 400_000,
    actEnergyRcvd: 100_000,
    freq: 50.004,
    channels: [phase(-400, 229), phase(-400, 231), phase(-400, 230)],
  },
  { eid: 3, activePower: 0, actEnergyDlvd: 0, actEnergyRcvd: 0, channels: [] },
];

describe("readMeters", () => {
  it("maps readings to the enabled meters only", () => {
    const snap = readMeters(meters, readings);
    expect(snap.phaseCount).toBe(3);
    expect(snap.production).toEqual({ powerW: 3000, counterWh: 1_000_000, phasesW: [1000, 1000, 1000] });
    expect(snap.grid).toMatchObject({ powerW: -1200, importWh: 400_000, exportWh: 100_000, voltageV: 230, frequencyHz: 50 });
  });

  it("gives production alone when there are no consumption clamps", () => {
    const snap = readMeters([meters[0]], readings);
    expect(snap.production).toBeDefined();
    expect(snap.grid).toBeUndefined();
  });

  it("skips a reading without power", () => {
    const snap = readMeters(meters, [{ eid: 1, actEnergyDlvd: 5 }]);
    expect(snap.production).toBeUndefined();
  });
});

describe("meterPayloads", () => {
  const zeroDelta = () => 0;

  it("builds the three meter devices, consumption = production + grid", () => {
    const out = meterPayloads(readMeters(meters, readings), zeroDelta);
    expect([...out.keys()].sort()).toEqual([DEV_CONSUMPTION, DEV_GRID, DEV_PRODUCTION].sort());
    expect(out.get(DEV_PRODUCTION)).toMatchObject({ power: 3000, energy_total: 1_000_000, power_l1: 1000 });
    expect(out.get(DEV_GRID)).toMatchObject({ power: -1200, energy_import_total: 400_000, energy_export_total: 100_000 });
    // 3000 W produced, 1200 W sold: the house uses 1800 W.
    // 1 000 000 produced + 400 000 bought - 100 000 sold = 1 300 000 Wh used.
    expect(out.get(DEV_CONSUMPTION)).toMatchObject({ power: 1800, energy_total: 1_300_000 });
  });

  it("makes the grid energy a signed delta: bought minus sold", () => {
    const deltas: Record<string, number> = { energy_import_total: 10, energy_export_total: 250 };
    const out = meterPayloads(readMeters(meters, readings), (_id, key) => deltas[key] ?? 0);
    expect(out.get(DEV_GRID)?.energy).toBe(-240);
  });

  it("never reports a negative production or consumption power", () => {
    const night = readings.map((r) => (r.eid === 1 ? { ...r, activePower: -3.5 } : { ...r, activePower: 0 }));
    const out = meterPayloads(readMeters(meters, night), zeroDelta);
    expect(out.get(DEV_PRODUCTION)?.power).toBe(0);
    expect(out.get(DEV_CONSUMPTION)?.power).toBe(0);
  });
});

describe("readInverters", () => {
  const now = 1_800_000_000;
  const pcu = (sn: string, endDate: number, extra: object = {}) => ({
    devName: "pcu",
    sn,
    active: true,
    modGone: false,
    channels: [
      {
        wattHours: { today: 467 },
        watts: { now: 120, max: 296 },
        lastReading: { endDate, dcVoltageINmV: 31038, dcCurrentINmA: 296, acVoltageINmV: 235328, channelTemp: 14 },
        lifetime: { joulesProduced: 36_000_000 },
      },
    ],
    ...extra,
  });

  const pdm = {
    deviceCount: 4,
    "10": pcu("000000000002", now - 60),
    "11": pcu("000000000001", now - INVERTER_STALE_S - 1),
    "12": { devName: "eim", sn: "GATEWAYEIM1", channels: [] },
    "13": pcu("000000000003", now - 60, { modGone: true }),
  };

  it("keeps only present micro-inverters, sorted by serial", () => {
    expect(readInverters(pdm, now).map((s) => s.serial)).toEqual(["000000000001", "000000000002"]);
  });

  it("converts units: joules to Wh, mV to V, mA to A", () => {
    const s = readInverters(pdm, now).find((x) => x.serial === "000000000002")!;
    expect(s.online).toBe(true);
    expect(s.counterWh).toBe(10_000);
    expect(s.payload).toMatchObject({
      power: 120,
      energy_total: 10_000,
      energy_today: 467,
      max_power: 296,
      dc_voltage: 31.04,
      dc_current: 0.296,
      ac_voltage: 235.3,
      temperature: 14,
      serial: "000000000002",
    });
  });

  it("marks a silent inverter offline with zero power", () => {
    const s = readInverters(pdm, now).find((x) => x.serial === "000000000001")!;
    expect(s.online).toBe(false);
    expect(s.payload.power).toBe(0);
  });

  it("declares every payload key in the discovery", () => {
    const keys = new Set(inverterDevice("x").data.map((d) => d.key));
    for (const s of readInverters(pdm, now)) {
      for (const k of Object.keys(s.payload)) expect(keys.has(k)).toBe(true);
    }
    expect(keys.has("energy")).toBe(true);
  });
});
