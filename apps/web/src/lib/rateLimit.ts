/**
 * Model-call limits shared by every LLM route: per trusted client, plus a global cap
 * that rotating IPs/headers can't bypass. In-memory suits a single demo instance; a
 * deployment needs auth, a shared store and an AI Gateway spend cap.
 */
const WINDOW_MS = 60_000, PER_IP = 8, GLOBAL = 60, MAX_TRACKED = 5_000;
const hits = new Map<string, { start: number; n: number }>();
let globalWindow = { start: 0, n: 0 };

/**
 * Client identity for per-IP limits. Proxy headers are only trusted when the deployment
 * declares a proxy (TRUSTED_PROXY=vercel uses x-real-ip; TRUSTED_PROXY=xff:N takes the
 * N-th entry from the right of X-Forwarded-For). With no declared proxy every caller
 * shares one bucket, so spoofed headers gain nothing; the GLOBAL cap bounds spend either way.
 */
export function trustedIp(req: Request): string {
  const mode = process.env.TRUSTED_PROXY ?? "";
  if (mode === "vercel") return req.headers.get("x-real-ip")?.trim() || "unknown";
  const m = /^xff:(\d+)$/.exec(mode);
  if (m) {
    const hops = req.headers.get("x-forwarded-for")?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
    return hops.at(-Number(m[1])) ?? "unknown";
  }
  return "direct";
}

export function allowModelCall(ip: string): boolean {
  const now = Date.now();
  if (now - globalWindow.start > WINDOW_MS) globalWindow = { start: now, n: 0 };
  if (globalWindow.n >= GLOBAL) return false;

  if (hits.size >= MAX_TRACKED) {
    for (const [k, h] of hits) if (now - h.start > WINDOW_MS) hits.delete(k);
    if (hits.size >= MAX_TRACKED) return false;               // still full: fail closed (rule parser answers)
  }
  const h = hits.get(ip);
  if (!h || now - h.start > WINDOW_MS) hits.set(ip, { start: now, n: 1 });
  else if (++h.n > PER_IP) return false;
  globalWindow.n += 1;
  return true;
}


export const hasModel = () => Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN);
