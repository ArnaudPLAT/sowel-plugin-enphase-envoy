/**
 * Gateway access token (a JWT issued by Enphase). Firmware 7 and later refuse
 * every data page without it. Owner tokens last a year, installer tokens about
 * twelve hours, so the plugin checks the expiry before each use.
 */

/** Renew when less than this is left. */
export const RENEW_MARGIN_S = 2 * 3600;

/** Expiry of a JWT in seconds since the epoch, or undefined if unreadable. */
export function tokenExpiry(token: string): number | undefined {
  const parts = token.trim().split(".");
  if (parts.length !== 3) return undefined;
  try {
    const json = Buffer.from(parts[1].replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf-8");
    const exp = (JSON.parse(json) as { exp?: unknown }).exp;
    return typeof exp === "number" && Number.isFinite(exp) ? exp : undefined;
  } catch {
    return undefined;
  }
}

/** True when the token is missing, unreadable, expired or about to expire. */
export function needsRenewal(token: string | undefined, nowS: number, marginS = RENEW_MARGIN_S): boolean {
  if (!token) return true;
  const exp = tokenExpiry(token);
  return exp === undefined || exp - nowS < marginS;
}

/**
 * Spacing between two token requests to Enphase, whatever their outcome.
 * A failed request must not be retried on every poll, and neither must a
 * successful one whose token the gateway then refuses: asking Enphase every
 * 15 seconds could get the account locked.
 */
export class RenewalGate {
  private nextAllowedAt = 0;

  constructor(private readonly spacingMs: number) {}

  canTry(nowMs: number): boolean {
    return nowMs >= this.nextAllowedAt;
  }

  /** Call after every request to Enphase, success or failure. */
  recordAttempt(nowMs: number): void {
    this.nextAllowedAt = nowMs + this.spacingMs;
  }

  reset(): void {
    this.nextAllowedAt = 0;
  }
}

export const ENLIGHTEN_LOGIN_URL = "https://enlighten.enphaseenergy.com/login/login.json";
export const ENTREZ_TOKEN_URL = "https://entrez.enphaseenergy.com/tokens";

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Ask Enphase for a new gateway token with the owner's Enlighten account:
 * log in to get a session, then request a token for this gateway's serial.
 * Accounts with two-factor authentication cannot be used this way.
 */
export async function requestToken(
  email: string,
  password: string,
  serial: string,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const form = new URLSearchParams({ "user[email]": email, "user[password]": password });
  const login = await fetchFn(ENLIGHTEN_LOGIN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(20_000),
  });
  if (!login.ok) throw new Error(`Enlighten login failed (HTTP ${login.status})`);
  const session = (await login.json()) as { session_id?: unknown; message?: unknown };
  if (typeof session.session_id !== "string" || session.session_id === "") {
    throw new Error("Enlighten login refused: check the email and password");
  }

  const res = await fetchFn(ENTREZ_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id: session.session_id, serial_num: serial, username: email }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Enphase token request failed (HTTP ${res.status})`);
  const token = (await res.text()).trim();
  if (tokenExpiry(token) === undefined) throw new Error("Enphase returned something that is not a token");
  return token;
}
