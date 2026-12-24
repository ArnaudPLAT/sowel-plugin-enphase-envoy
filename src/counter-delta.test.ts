import { describe, expect, it } from "vitest";
import { CounterDelta, type CounterWarning } from "./counter-delta.js";

describe("CounterDelta", () => {
  it("anchors on first sight when nothing was kept, then gives deltas", () => {
    const c = new CounterDelta(() => undefined, 1000);
    expect(c.delta("d", "energy_total", 5000)).toBe(0);
    expect(c.delta("d", "energy_total", 5012.5)).toBe(12.5);
    expect(c.delta("d", "energy_total", 5012.5)).toBe(0);
  });

  it("credits what was produced while Sowel was down, from the kept counter", () => {
    const c = new CounterDelta(() => 4900, 1000);
    expect(c.delta("d", "energy_total", 5000)).toBe(100);
  });

  it("keeps counters of different devices and keys apart", () => {
    const c = new CounterDelta(() => undefined, 1000);
    c.delta("a", "k", 10);
    c.delta("b", "k", 500);
    c.delta("a", "j", 900);
    expect(c.delta("a", "k", 11)).toBe(1);
    expect(c.delta("b", "k", 505)).toBe(5);
    expect(c.delta("a", "j", 903)).toBe(3);
  });

  it("gives 0 and re-anchors when a counter goes backwards", () => {
    const warnings: CounterWarning[] = [];
    const c = new CounterDelta(() => undefined, 1000, (w) => warnings.push(w));
    c.delta("d", "k", 5000);
    expect(c.delta("d", "k", 10)).toBe(0);
    expect(c.delta("d", "k", 20)).toBe(10);
    expect(warnings.map((w) => w.reason)).toEqual(["backwards"]);
  });

  it("treats a tiny step back as rounding: no warning, nothing counted twice", () => {
    const warnings: CounterWarning[] = [];
    const c = new CounterDelta(() => 3699.8, 1000, (w) => warnings.push(w));
    expect(c.delta("d", "k", 3699.75)).toBe(0);
    expect(c.delta("d", "k", 3700.8)).toBe(1);
    expect(warnings).toEqual([]);
  });

  it("refuses an implausible jump", () => {
    const warnings: CounterWarning[] = [];
    const c = new CounterDelta(() => 0, 1000, (w) => warnings.push(w));
    expect(c.delta("d", "k", 50_000)).toBe(0);
    expect(c.delta("d", "k", 50_010)).toBe(10);
    expect(warnings.map((w) => w.reason)).toEqual(["jump"]);
  });

  it("ignores a value that is not a number", () => {
    const c = new CounterDelta(() => 0, 1000);
    expect(c.delta("d", "k", Number.NaN)).toBe(0);
    expect(c.delta("d", "k", 5)).toBe(5);
  });
});
