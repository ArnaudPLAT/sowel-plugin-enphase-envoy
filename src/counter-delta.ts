/**
 * Lifetime counter -> energy delta.
 *
 * Sowel's `energy` data category is additive: each report carries the Wh
 * produced (or consumed) since the previous report, and Sowel sums them. The
 * gateway gives lifetime counters instead. This class turns each counter into
 * the delta since the last call, and stays safe across restarts and glitches:
 *
 * - first sight of a counter: the baseline is read back from the value Sowel
 *   kept (the `<key>_total` data point), so what was produced while Sowel was
 *   down is counted once; with nothing kept, the counter is only anchored (0);
 * - a counter that goes backwards (reset, failed read) re-anchors and gives 0;
 * - a jump larger than `maxDeltaWh` re-anchors and gives 0, so a bad read can
 *   never add a whole lifetime counter to the history.
 */

/** A step back smaller than this is a rounding of the kept value, not a reset. */
export const ROUNDING_TOLERANCE_WH = 1;

export type BaselineReader = (deviceId: string, totalKey: string) => number | undefined;

export interface CounterWarning {
  deviceId: string;
  key: string;
  previous: number;
  current: number;
  reason: "backwards" | "jump";
}

export class CounterDelta {
  private readonly baselines = new Map<string, number | undefined>();

  constructor(
    private readonly readBaseline: BaselineReader,
    private readonly maxDeltaWh: number,
    private readonly onWarning: (w: CounterWarning) => void = () => {},
  ) {}

  /** Wh since the previous call for this counter (0 when only anchored). */
  delta(deviceId: string, totalKey: string, counterWh: number): number {
    if (!Number.isFinite(counterWh)) return 0;
    const id = `${deviceId}\0${totalKey}`;
    if (!this.baselines.has(id)) this.baselines.set(id, this.readBaseline(deviceId, totalKey));
    const previous = this.baselines.get(id);
    this.baselines.set(id, counterWh);

    if (previous === undefined) return 0;
    const d = counterWh - previous;
    if (d < 0 && d > -ROUNDING_TOLERANCE_WH) {
      // The kept value was rounded up: not a real step back. Keep the higher
      // baseline so nothing is counted twice when the counter moves on.
      this.baselines.set(id, previous);
      return 0;
    }
    if (d < 0) {
      this.onWarning({ deviceId, key: totalKey, previous, current: counterWh, reason: "backwards" });
      return 0;
    }
    if (d > this.maxDeltaWh) {
      this.onWarning({ deviceId, key: totalKey, previous, current: counterWh, reason: "jump" });
      return 0;
    }
    return Math.round(d * 1000) / 1000;
  }
}
