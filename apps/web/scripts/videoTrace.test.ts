// Run: npx tsx --test scripts/videoTrace.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { framesToTrace, sampleTimes, type MapFrame, type MapLandmark } from "../src/lib/videoTrace";

const f = (landmarks: MapLandmark[] = [], extra: Partial<MapFrame> = {}): MapFrame =>
  ({ landmarks, turn: "none", level_change: null, level_via: null, ...extra });
const room = (n: string): MapLandmark => ({ kind: "room", label: `Room ${n}`, room_number: n, block: "B", side: "left" });

test("time between frames becomes walking steps at the current heading", () => {
  const ev = framesToTrace([{ t_s: 0, frame: f() }, { t_s: 7, frame: f([room("204")]) }]);
  assert.deepEqual(ev[0], { type: "walk", steps: 12, heading_deg: 0 }); // 7 s * 1.2 m/s / 0.7 m = 12.0
  assert.deepEqual(ev[1], { type: "landmark", kind: "room", label: "Room 204", side: "left", room_number: "204", block: "B" });
});

test("a landmark still in view in the next frame is not added twice", () => {
  const ev = framesToTrace([{ t_s: 0, frame: f([room("204")]) }, { t_s: 1.5, frame: f([room("204")]) }, { t_s: 3, frame: f([room("206")]) }]);
  assert.equal(ev.filter((e) => e.type === "landmark").length, 2);
});

test("turns rotate the heading of later walking; level changes emit connector events", () => {
  const ev = framesToTrace([
    { t_s: 0, frame: f([], { turn: "right" }) },
    { t_s: 3, frame: f([], { level_change: "up", level_via: "elevator" }) },
    { t_s: 6, frame: f([{ kind: "shop", label: "Bookstore", room_number: null, block: null, side: "right" }]) },
  ]);
  assert.equal(ev[0].type === "walk" && ev[0].heading_deg, 90);
  assert.ok(ev.some((e) => e.type === "level" && e.delta === 1 && e.via === "elevator"));
  assert.ok(ev.some((e) => e.type === "landmark" && e.kind === "shop" && e.label === "Bookstore"));
});

test("invalid room numbers from the model are dropped rather than rejected by the server", () => {
  const ev = framesToTrace([{ t_s: 0, frame: f([{ ...room("x"), room_number: "204<script>" }]) }]);
  assert.equal(ev[0].type === "landmark" && ev[0].room_number, undefined);
});

test("sample times stay within the clip and the frame cap", () => {
  const t = sampleTimes(60, 1.5, 8);
  assert.equal(t.length, 8);
  assert.equal(t[0], 0);
  assert.ok(t[7] < 60);
  assert.deepEqual(sampleTimes(0, 1.5, 8), []);
});
