// End-to-end parity against a running routing service: for each city and profile, download
// the whole-day bundle, then route every consecutive demo-point pair both on the server and
// on-device from the bundle, and require the same ease score and (near) same length.
// Usage: npm run parity:live   (needs the API on NEXT_PUBLIC_ROUTE_API or :8000)
import { OfflineRouter } from "../src/lib/offlineRouter";
import type { Bundle, City, RouteResponse } from "../src/lib/api";

const API = process.env.NEXT_PUBLIC_ROUTE_API ?? "http://127.0.0.1:8000";
const post = async <T,>(path: string, body: unknown): Promise<T> => {
  const r = await fetch(API + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path} ${r.status} ${await r.text()}`);
  return r.json() as Promise<T>;
};

async function main() {
  const cities = (await (await fetch(API + "/cities")).json()) as Record<string, City>;
  let fail = 0, n = 0;
  for (const [cityId, city] of Object.entries(cities)) {
    const pts = Object.entries(city.demo_points);
    for (const profile of ["wheelchair", "blind", "low_vision"] as const) {
      const ctx = city.default_context;
      const bundle = await post<Bundle>("/bundle", { city: cityId, profile, stops: pts.map(([, p]) => p), context: ctx });
      const router = new OfflineRouter(bundle.graph, bundle.weights, bundle.reports);
      for (let i = 0; i + 1 < pts.length; i++) {
        const [a, o] = pts[i], [b, d] = pts[i + 1];
        const srv = await post<RouteResponse>("/route", { city: cityId, profile, origin: o, destination: d, context: ctx });
        const dev = router.route(o, d, profile, ctx);
        const ok = Math.abs(dev.ease_score - srv.best.ease_score) <= 1 && Math.abs(dev.length_m - srv.best.length_m) <= Math.max(5, srv.best.length_m * 0.01);
        n++;
        if (!ok) fail++;
        console.log(`${ok ? "OK  " : "FAIL"} ${cityId} ${profile.padEnd(10)} ${a} -> ${b}: server ${srv.best.length_m} m ease ${srv.best.ease_score} | device ${dev.length_m} m ease ${dev.ease_score}`);
      }
    }
  }
  console.log(`${n - fail}/${n} legs match`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
