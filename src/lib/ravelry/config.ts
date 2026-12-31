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

/**
 * Ravelry 2b: the off switch. RAVELRY_AUTO_SEND=off (or false, 0, no) stops every automatic send of needles, gauge and
 * notes: no read, no write. Edits still wait, and go once it is on again. The Send button for the % is not part of it.
 */
export function ravelryEditsOn(env: Env = process.env): boolean {
  return !["off", "false", "0", "no"].includes(env.RAVELRY_AUTO_SEND?.trim().toLowerCase() ?? "");
}

/**
 * Ravelry 2b: who may set off an automatic send: the owner, signed in through the browser or through the assistant's own
 * sign-in (mcp_oauth). An edit made with a machine key or a bearer token is saved and waits; the craft page sends it the
 * next time he opens it. Writes stay limited to `fieldUpdateBody`; no assistant tool writes to Ravelry.
 */
export function ravelryEditGate(userId: string | null | undefined, authSource: string | null | undefined, env: Env = process.env):
  { ok: true; config: RavelryConfig } | { ok: false } {
  const config = readRavelryConfig(env);
  if (!config || !ravelryEditsOn(env) || !["session", "mcp_oauth"].includes(authSource ?? "") || !secureCompare((userId ?? "").toLowerCase(), config.ownerId)) return { ok: false };
  return { ok: true, config };
}

/** For the screen: may this user see the Ravelry buttons (configured + owner)? No secret leaves the server. */
export function ravelryAvailableFor(userId: string | null | undefined, env: Env = process.env): boolean {
  const config = readRavelryConfig(env);
  return Boolean(config && secureCompare((userId ?? "").toLowerCase(), config.ownerId));
}

/**
 * Ravelry 2a: the AI assistant's READ gate, separate from `ravelryGate` (which stays session-only for the 1/4 routes).
 * Open only when all hold: the key is configured, the caller is RAVELRY_OWNER_ID, and the request came through the
 * MCP's signed-in path (`authSource === "mcp_oauth"`). That source is set in exactly one place,
 * `requireMcpOauthRoute` (src/lib/mcp/oauth.ts), after it finds the opaque OAuth access token's hash in
 * oauth_mcp_access_tokens, unexpired, with the scope the upstream router asks for (mcp.read for these GETs), and
 * resolves its user; the upstream router then hands that context to the route in-process (internal-auth symbol, never
 * a header). So the legacy static Mission Control key (`legacy_api_key`), the Actions and FamCal keys, a Supabase
 * bearer token, a browser session, another user's OAuth token and an unconfigured key all get the same "isn't set up".
 * The routes behind it only read (GET, allow-listed); this gate never opens a write.
 */
export function ravelryReadGate(userId: string | null | undefined, authSource: string | null | undefined, env: Env = process.env):
  { ok: true; config: RavelryConfig } | { ok: false } {
  const config = readRavelryConfig(env);
  if (!config || authSource !== "mcp_oauth" || !secureCompare((userId ?? "").toLowerCase(), config.ownerId)) return { ok: false };
  return { ok: true, config };
}
