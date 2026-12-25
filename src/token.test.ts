import { describe, expect, it } from "vitest";
import { ENLIGHTEN_LOGIN_URL, ENTREZ_TOKEN_URL, RenewalGate, needsRenewal, requestToken, tokenExpiry, type FetchFn } from "./token.js";

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (payload: object) => `${b64({ alg: "ES256" })}.${b64(payload)}.signature`;

describe("tokenExpiry / needsRenewal", () => {
  it("reads the expiry of a JWT", () => {
    expect(tokenExpiry(jwt({ exp: 1_800_000_000 }))).toBe(1_800_000_000);
  });

  it("returns undefined for something that is not a JWT", () => {
    expect(tokenExpiry("hello")).toBeUndefined();
    expect(tokenExpiry("a.!!!.c")).toBeUndefined();
    expect(tokenExpiry(jwt({ sub: "x" }))).toBeUndefined();
  });

  it("asks for renewal when missing, unreadable or close to expiry", () => {
    const now = 1_000_000;
    expect(needsRenewal(undefined, now)).toBe(true);
    expect(needsRenewal("garbage", now)).toBe(true);
    expect(needsRenewal(jwt({ exp: now + 60 }), now)).toBe(true);
    expect(needsRenewal(jwt({ exp: now + 86_400 }), now)).toBe(false);
    expect(needsRenewal(jwt({ exp: now + 60 }), now, 0)).toBe(false);
  });
});

describe("requestToken", () => {
  const token = jwt({ exp: 2_000_000_000 });

  it("logs in, then asks a token for the gateway serial", async () => {
    const calls: { url: string; body: string }[] = [];
    const fake: FetchFn = async (url, init) => {
      calls.push({ url, body: String(init.body) });
      if (url === ENLIGHTEN_LOGIN_URL) return new Response(JSON.stringify({ session_id: "S1" }), { status: 200 });
      return new Response(token, { status: 200 });
    };
    await expect(requestToken("me@example.com", "pw", "123", fake)).resolves.toBe(token);
    expect(calls[0].url).toBe(ENLIGHTEN_LOGIN_URL);
    expect(calls[0].body).toContain("user%5Bemail%5D=me%40example.com");
    expect(calls[1].url).toBe(ENTREZ_TOKEN_URL);
    expect(JSON.parse(calls[1].body)).toEqual({ session_id: "S1", serial_num: "123", username: "me@example.com" });
  });

  it("explains a refused login", async () => {
    const fake: FetchFn = async () => new Response(JSON.stringify({ message: "nope" }), { status: 200 });
    await expect(requestToken("a", "b", "1", fake)).rejects.toThrow(/email and password/);
  });

  it("rejects an answer that is not a token", async () => {
    const fake: FetchFn = async (url) =>
      url === ENLIGHTEN_LOGIN_URL
        ? new Response(JSON.stringify({ session_id: "S" }), { status: 200 })
        : new Response("<html>error</html>", { status: 200 });
    await expect(requestToken("a", "b", "1", fake)).rejects.toThrow(/not a token/);
  });

  it("reports an HTTP failure", async () => {
    const fake: FetchFn = async () => new Response("", { status: 503 });
    await expect(requestToken("a", "b", "1", fake)).rejects.toThrow(/HTTP 503/);
  });
});

describe("RenewalGate", () => {
  const spacing = 15 * 60_000;

  it("lets the first request through", () => {
    expect(new RenewalGate(spacing).canTry(0)).toBe(true);
  });

  it("waits after a successful request too, so a refused new token is not re-asked on every poll", () => {
    const gate = new RenewalGate(spacing);
    gate.recordAttempt(1_000);
    expect(gate.canTry(1_000 + 15_000)).toBe(false); // next poll, 15 s later
    expect(gate.canTry(1_000 + spacing - 1)).toBe(false);
    expect(gate.canTry(1_000 + spacing)).toBe(true);
  });

  it("opens again after a reset (plugin restart)", () => {
    const gate = new RenewalGate(spacing);
    gate.recordAttempt(1_000);
    gate.reset();
    expect(gate.canTry(2_000)).toBe(true);
  });
});
