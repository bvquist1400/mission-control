/**
 * Ravelry 1/4: the personal key (Ravelry's "Basic Auth: personal account access", which grants FULL access to the
 * account) is read from server env only. It is never sent to the browser, logged, or put in an error, a note or a
 * comment. Any variable missing → "Ravelry isn't set up" and no outgoing call. Only RAVELRY_OWNER_ID (a Baseline user
 * id) may use it; every other signed-in user gets the same "isn't set up".
 */
import { secureCompare } from "@/lib/secure-compare";

export const RAVELRY_ENV_NAMES = ["RAVELRY_USERNAME", "RAVELRY_KEY_USER", "RAVELRY_KEY_PASSWORD", "RAVELRY_OWNER_ID"] as const;
export const RAVELRY_API_BASE = "https://api.ravelry.com";

export interface RavelryConfig {
  username: string;
  keyUser: string;
  keyPassword: string;
  ownerId: string;
  apiBase: string;
}

type Env = Record<string, string | undefined>;

/**
 * A loopback base for local development only (the screenshots' fake Ravelry). Ignored in production builds and for any
 * host that isn't this machine, so a stray env value can never send the key elsewhere.
 */
export function devApiBase(env: Env): string | null {
  const raw = env.RAVELRY_TEST_API_BASE?.trim();
  if (!raw || env.NODE_ENV === "production") return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function readRavelryConfig(env: Env = process.env): RavelryConfig | null {
  const value = (name: (typeof RAVELRY_ENV_NAMES)[number]) => env[name]?.trim() ?? "";
  const username = value("RAVELRY_USERNAME"), keyUser = value("RAVELRY_KEY_USER");
  const keyPassword = value("RAVELRY_KEY_PASSWORD"), ownerId = value("RAVELRY_OWNER_ID");
  if (!username || !keyUser || !keyPassword || !ownerId) return null;
  // A username is letters, digits, _ and - on Ravelry; anything else would change the request path.
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(username)) return null;
  return { username, keyUser, keyPassword, ownerId: ownerId.toLowerCase(), apiBase: devApiBase(env) ?? RAVELRY_API_BASE };
}

/** The key is usable by this caller: configured, the owner, signed in through the browser (never a machine key). */
export function ravelryGate(userId: string | null | undefined, authSource: string | null | undefined, env: Env = process.env):
  { ok: true; config: RavelryConfig } | { ok: false } {
  const config = readRavelryConfig(env);
  if (!config || authSource !== "session" || !secureCompare((userId ?? "").toLowerCase(), config.ownerId)) return { ok: false };
  return { ok: true, config };
}

/** For the screen: may this user see the Ravelry buttons (configured + owner)? No secret leaves the server. */
export function ravelryAvailableFor(userId: string | null | undefined, env: Env = process.env): boolean {
  const config = readRavelryConfig(env);
  return Boolean(config && secureCompare((userId ?? "").toLowerCase(), config.ownerId));
}
