const MASK = "[redacted]";
const MIN_SECRET_LENGTH = 8;

const TOKEN_PATTERNS: readonly RegExp[] = [
  /https:\/\/(?:\w+\.)?discord(?:app)?\.com\/api\/webhooks\/[^\s"'<>]+/gi,
  /\bgithub_pat_\w{10,}/g,
  /\bgh[opsur]_[A-Za-z0-9]{10,}/g,
  /\bsq[apu]_[A-Za-z0-9]{10,}/g,
  /\bsk-[\w-]{10,}/g,
];

export interface Redactor {
  text(value: string): string;
  /** Redacts every string and key of a JSON-like value. Returns a copy. */
  deep(value: unknown): unknown;
}

function homePattern(homeDir: string): RegExp | undefined {
  const parts = homeDir.split(/[\\/]+/).filter((part) => part !== "");
  if (parts.length === 0) return undefined;
  const escaped = parts.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const lead = /^[\\/]/.test(homeDir) ? String.raw`[\\/]+` : "";
  // One or more separators, so JSON-escaped backslashes match too. The lookahead keeps "C:\Users\annabel" intact.
  return new RegExp(`${lead}${escaped.join(String.raw`[\\/]+`)}(?![\\w-])`, "gi");
}

export function createRedactor(secrets: readonly string[], homeDir: string): Redactor {
  // Longest first, so a secret that contains another one is removed whole.
  const known = secrets.filter((s) => s.length >= MIN_SECRET_LENGTH).sort((a, b) => b.length - a.length);
  const home = homePattern(homeDir);

  const text = (value: string): string => {
    let out = value;
    for (const secret of known) out = out.replaceAll(secret, MASK);
    for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, MASK);
    return home === undefined ? out : out.replace(home, "~");
  };

  const deep = (value: unknown): unknown => {
    if (typeof value === "string") return text(value);
    if (Array.isArray(value)) return value.map(deep);
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([key, item]) => [text(key), deep(item)]));
    }
    return value;
  };

  return { text, deep };
}
