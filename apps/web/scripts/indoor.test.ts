// Parity: on-device indoor guidance must say exactly what the server says.
// Fixtures: cd services/route && uv run python -m app.guide_fixtures ../../apps/web/scripts/fixtures/indoor.json
// Usage:    npx tsx scripts/indoor.test.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { arrivalPhrase, findRoom, guideOffline, parseRoomQuery } from "../src/lib/indoorGuide";
import type { Venue } from "../src/lib/api";

const fx = JSON.parse(readFileSync(join(__dirname, "fixtures", "indoor.json"), "utf8"));
const venues = new Map<string, Venue>(fx.venues.map((v: Venue) => [v.id, v]));
let fail = 0, found = 0, warned = 0;

for (const c of fx.cases) {
  const got = guideOffline(venues.get(c.venue)!, fx.weights, c.profile, c.from, c.to, c.now);
  const exp = c.expected;
  const same = JSON.stringify(got) === JSON.stringify(exp);
  if (exp.found) found++;
  if (exp.steps?.some((s: { warnings: string[] }) => s.warnings.length) || exp.start_warnings?.length) warned++;
  if (!same && fail++ < 5) {
    console.log(`FAIL ${c.venue} ${c.profile} ${c.from} -> ${c.to} @${c.now}`);
    console.log("  py:", JSON.stringify(exp).slice(0, 400));
    console.log("  ts:", JSON.stringify(got).slice(0, 400));
  }
}
console.log(`${fx.cases.length - fail}/${fx.cases.length} identical (${found} routable, ${warned} with obstacle warnings)`);

// Room finder: same parse, same node, same spoken arrival as the server.
let roomFail = 0;
for (const c of fx.room_cases ?? []) {
  const v = venues.get(c.venue)!;
  const node = findRoom(v, c.query);
  const got = { parsed: parseRoomQuery(c.query), node, arrival: node ? arrivalPhrase(v.nodes[node]) : null };
  const exp = { parsed: c.parsed, node: c.node, arrival: c.arrival };
  if (JSON.stringify(got) !== JSON.stringify(exp)) { roomFail++; console.log(`FAIL room "${c.query}"`, JSON.stringify(exp), JSON.stringify(got)); }
}
console.log(`${(fx.room_cases?.length ?? 0) - roomFail}/${fx.room_cases?.length ?? 0} room-finder cases identical`);
fail += roomFail;
process.exit(fail ? 1 : 0);
