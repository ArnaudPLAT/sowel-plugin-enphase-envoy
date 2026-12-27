/**
 * Finding the gateway again when its IP address changes.
 *
 * Sowel's container usually cannot resolve `envoy.local`, so the plugin is given
 * an IP address; if the router hands the gateway another one, the plugin would
 * lose it. When the gateway has been unreachable for a while, the plugin scans
 * the other addresses of the same /24 network for an open HTTPS port and reads
 * each one's public `/info` page. The new address is kept only when it gives
 * the same serial number as the gateway the plugin knew.
 */

import net from "node:net";
import { EnvoyClient } from "./envoy-client.js";

/** The other addresses of the /24 network of an IPv4 address, closest first; empty for a name. */
export function neighbours(host: string): string[] {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  if (!m) return [];
  const parts = m.slice(1, 5).map(Number);
  if (parts.some((p) => p > 255)) return [];
  const prefix = parts.slice(0, 3).join(".");
  const own = parts[3];
  const out: string[] = [];
  for (let d = 1; d < 255; d++) {
    for (const last of [own + d, own - d]) {
      if (last >= 1 && last <= 254) out.push(`${prefix}.${last}`);
    }
  }
  return out;
}

export function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs, () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Serial number of the gateway at `host`, or undefined if what answers is not a gateway. */
export async function serialAt(host: string, timeoutMs = 5000): Promise<string | undefined> {
  try {
    return await new EnvoyClient(host, () => undefined, timeoutMs).readSerial();
  } catch {
    return undefined;
  }
}

/** Address of the gateway with `serial` among the neighbours of `lastHost`, or undefined. */
export async function findGateway(
  lastHost: string,
  serial: string,
  opts: { port?: number; parallel?: number; connectTimeoutMs?: number } = {},
): Promise<string | undefined> {
  const candidates = neighbours(lastHost);
  const parallel = opts.parallel ?? 32;
  const port = opts.port ?? 443;
  const open: string[] = [];
  for (let i = 0; i < candidates.length; i += parallel) {
    const batch = candidates.slice(i, i + parallel);
    const res = await Promise.all(batch.map((h) => portOpen(h, port, opts.connectTimeoutMs ?? 500)));
    batch.forEach((h, j) => {
      if (res[j]) open.push(h);
    });
  }
  for (const host of open) {
    if ((await serialAt(host)) === serial) return host;
  }
  return undefined;
}
