import net from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { neighbours, portOpen } from "./rediscover.js";

describe("neighbours", () => {
  it("lists the other addresses of the /24, closest first", () => {
    const n = neighbours("10.228.173.101");
    expect(n.slice(0, 4)).toEqual(["10.228.173.102", "10.228.173.100", "10.228.173.103", "10.228.173.99"]);
    expect(n).toHaveLength(253);
    expect(n).not.toContain("10.228.173.101");
    expect(n).not.toContain("10.228.173.0");
    expect(n).not.toContain("10.228.173.255");
  });

  it("gives nothing for a name or a malformed address", () => {
    expect(neighbours("envoy.local")).toEqual([]);
    expect(neighbours("10.0.0.256")).toEqual([]);
  });
});

describe("portOpen", () => {
  let server: net.Server;
  let port = 0;
  beforeAll(async () => {
    server = net.createServer((s) => s.end());
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    port = (server.address() as net.AddressInfo).port;
  });
  afterAll(() => server.close());

  it("sees an open port and a closed one", async () => {
    expect(await portOpen("127.0.0.1", port, 500)).toBe(true);
    server.close();
    expect(await portOpen("127.0.0.1", port, 500)).toBe(false);
  });
});
