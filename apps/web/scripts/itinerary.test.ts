// Run: npx tsx --test scripts/itinerary.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildItinerary, nudgesFor, parseScheduleFallback, planDay, toMin } from "../src/lib/itinerary";

const DUBAI = ["Burj Khalifa / Dubai Mall Metro", "The Dubai Mall (Fashion Ave)", "Souk Al Bahar", "Dubai Opera", "Business Bay Metro"];
const ALIASES = { mall: "The Dubai Mall (Fashion Ave)", opera: "Dubai Opera", souk: "Souk Al Bahar" };

test("parses a spoken day with start, times, durations and aliases", () => {
  const p = parseScheduleFallback(
    "I'm at Business Bay Metro. Doctor at the mall at 11am for an hour, then lunch at Souk Al Bahar around 1:30, then the opera at 7pm",
    DUBAI, ALIASES);
  assert.equal(p.start, "Business Bay Metro");
  assert.deepEqual(p.stops.map((s) => [s.place, s.arrive_by, s.stay_min]), [
    ["The Dubai Mall (Fashion Ave)", "11:00", 60],
    ["Souk Al Bahar", "13:30", 45],
    ["Dubai Opera", "19:00", 45],
  ]);
});

test("speech-to-text long form 'I am at' is a start, not a stop", () => {
  const p = parseScheduleFallback("I am at Business Bay Metro then the opera at 7pm", DUBAI, ALIASES);
  assert.equal(p.start, "Business Bay Metro");
  assert.deepEqual(p.stops.map((s) => s.place), ["Dubai Opera"]);
});

test("planning at night for a morning appointment rolls to tomorrow", () => {
  const stops = [{ place: "B", arrive_by: "11:00", stay_min: 30 }];
  assert.deepEqual(planDay(toMin("22:30"), stops), { startMin: 360, tomorrow: true });
  assert.deepEqual(planDay(toMin("08:00"), stops), { startMin: 480, tomorrow: false });
});

test("departure = arrival - eta - accessibility buffer; low confidence adds margin", () => {
  const it = buildItinerary("A", toMin("08:00"), [{ place: "B", arrive_by: "11:00", stay_min: 60 }],
    [{ eta_min: 40, ease_score: 73, confidence: 0.29, summary: "" }]);
  // buffer = max(5, 6) + 5 (low confidence) = 11 -> depart 11:00 - 40 - 11 = 10:09
  assert.equal(it[0].buffer_min, 11);
  assert.equal(it[0].depart_min, toMin("10:09"));
  assert.equal(it[0].late_by_min, 0);
});

test("flags an infeasible connection instead of silently departing in the past", () => {
  const it = buildItinerary("A", toMin("08:00"), [
    { place: "B", arrive_by: "10:00", stay_min: 60 },
    { place: "C", arrive_by: "11:10", stay_min: 30 },
  ], [{ eta_min: 20, ease_score: 90, confidence: 1, summary: "" }, { eta_min: 30, ease_score: 90, confidence: 1, summary: "" }]);
  assert.equal(it[1].depart_min, toMin("11:00")); // can't leave before the 10:00 appointment + 60 min ends
  assert.equal(it[1].late_by_min, 20);
});

test("nudges: 10-minute warning, leave now, arrival", () => {
  const it = buildItinerary("A", toMin("08:00"), [{ place: "B", arrive_by: "11:00", stay_min: 30 }], [{ eta_min: 20, ease_score: 94, confidence: 1, summary: "Step-free." }]);
  const n = nudgesFor(it);
  assert.deepEqual(n.map((x) => x.kind), ["prepare", "leave", "arrive"]);
  assert.match(n[0].text, /Leave in 10 minutes for your 11:00 AM at B\. Your route has an ease score of 94/);
});
