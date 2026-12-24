/**
 * HTTPS client for the gateway's local pages. The gateway serves a
 * self-signed certificate, so certificate checks are turned off for these
 * requests only (never for the calls to Enphase's servers).
 */

import https from "node:https";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
  ) {
    super(`Gateway answered HTTP ${status} for ${path}`);
  }
}

const agent = new https.Agent({ rejectUnauthorized: false, keepAlive: true, maxSockets: 2 });

export type GetFn = (path: string) => Promise<string>;

export class EnvoyClient {
  constructor(
    private readonly host: string,
    private readonly getToken: () => string | undefined,
    private readonly timeoutMs = 15_000,
  ) {}

  /** GET a page and return its body; throws HttpError on a non-2xx answer. */
  get(path: string, withToken = true): Promise<string> {
    const token = withToken ? this.getToken() : undefined;
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          host: this.host,
          path,
          method: "GET",
          agent,
          timeout: this.timeoutMs,
          headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) reject(new HttpError(status, path));
            else resolve(Buffer.concat(chunks).toString("utf-8"));
          });
          res.on("error", reject);
        },
      );
      req.on("timeout", () => req.destroy(new Error(`Gateway did not answer within ${this.timeoutMs} ms`)));
      req.on("error", reject);
      req.end();
    });
  }

  async getJson<T>(path: string): Promise<T> {
    return JSON.parse(await this.get(path)) as T;
  }

  /** Serial number from the public /info page (no token needed). */
  async readSerial(): Promise<string> {
    const xml = await this.get("/info", false);
    const m = /<sn>\s*(\d+)\s*<\/sn>/.exec(xml);
    if (!m) throw new Error("Gateway /info page has no serial number");
    return m[1];
  }
}
