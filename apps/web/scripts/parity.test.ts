// Parity: the on-device TS router must pick the same route as the Python server.
// Usage: npx tsx scripts/parity.test.ts <bundle.json>
import { readFileSync } from "node:fs";
import { OfflineRouter } from "../src/lib/offlineRouter";
import type { RouteResponse } from "../src/lib/api";

const bundle = JSON.parse(readFileSync(process.argv[2], "utf8"));
const router = new OfflineRouter(bundle.graph, bundle.weights, bundle.reports);
let fail = 0;
bundle.legs.forEach((leg: RouteResponse, i: number) => {
  const g = leg.best.geometry;
  const last = g[g.length - 1];
  const from = { lon: g[0][0], lat: g[0][1] }, to = { lon: last[0], lat: last[1] };
  const r = router.route(from, to, bundle.profile, bundle.context);
  const dLen = Math.abs(r.length_m - leg.best.length_m), dEase = Math.abs(r.ease_score - leg.best.ease_score);
  const ok = dLen <= 2 && dEase <= 1;
  if (!ok) fail++;
  console.log(`leg ${i}: ${ok ? "OK  " : "FAIL"} py ${leg.best.length_m}m ease ${leg.best.ease_score} eta ${leg.best.eta_min} | ts ${r.length_m}m ease ${r.ease_score} eta ${r.eta_min}`);
});
process.exit(fail ? 1 : 0);
