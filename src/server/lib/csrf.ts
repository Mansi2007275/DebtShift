import { randomBytes } from "node:crypto";

const DEFAULT_TTL_MS = 6 * 60 * 60_000;
const DEFAULT_MAX = 200;

/**
 * One random token per page load. Start and stop must send one back. A page on another origin cannot read it,
 * because the API sends no CORS headers and checks the Host header.
 */
export class CsrfTokens {
  private readonly tokens = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly ttlMs = DEFAULT_TTL_MS,
    private readonly max = DEFAULT_MAX,
    private readonly random: () => string = () => randomBytes(32).toString("base64url"),
  ) {}

  issue(): string {
    this.prune();
    while (this.tokens.size >= this.max) {
      const oldest = this.tokens.keys().next().value;
      if (oldest === undefined) break;
      this.tokens.delete(oldest);
    }
    const token = this.random();
    this.tokens.set(token, this.now() + this.ttlMs);
    return token;
  }

  verify(token: unknown): boolean {
    if (typeof token !== "string" || token === "") return false;
    const expires = this.tokens.get(token);
    return expires !== undefined && expires > this.now();
  }

  private prune(): void {
    const now = this.now();
    for (const [token, expires] of this.tokens) if (expires <= now) this.tokens.delete(token);
  }
}

/** Only the loopback names of this server. Anything else could be a DNS rebinding attempt. */
export function isAllowedHost(host: string | undefined, port: number): boolean {
  if (host === undefined) return false;
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

export function allowedOrigins(port: number, extra: readonly string[] = []): string[] {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`, ...extra];
}

/** A state-changing request must come from one of our own pages. A missing Origin is refused. */
export function isAllowedOrigin(origin: string | undefined, allowed: readonly string[]): boolean {
  return origin !== undefined && allowed.includes(origin);
}
