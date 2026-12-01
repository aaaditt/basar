// Run: npx tsx --test scripts/glassesHud.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { GLASSES_DEMO, clockFromX, hazardLine, hudAt } from "../src/lib/glassesHud";

test("clock direction from horizontal position", () => {
  assert.equal(clockFromX(0.5), 12);
  assert.equal(clockFromX(0.72), 1);
  assert.equal(clockFromX(0.95), 2);
  assert.equal(clockFromX(0.02), 10);
  assert.equal(clockFromX(0.3), 11);
});

test("room hologram shows only while the plaque is in view, and moves smoothly", () => {
  assert.equal(hudAt(GLASSES_DEMO, 3).items.length, 0);
  const a = hudAt(GLASSES_DEMO, 8.25).items.find((i) => i.id === "room215")!;
  assert.ok(a.box[0] < 0.53 && a.box[0] > 0.49); // halfway between keyframes
  assert.equal(hudAt(GLASSES_DEMO, 10).items.find((i) => i.id === "room215"), undefined);
});

test("cues advance with time and hazards escalate to stop", () => {
  assert.equal(hudAt(GLASSES_DEMO, 0).cue?.arrow, "straight");
  assert.equal(hudAt(GLASSES_DEMO, 5).cue?.arrow, "right");
  const chair = hudAt(GLASSES_DEMO, 18.2).items.find((i) => i.id === "chair1")!;
  assert.equal(chair.urgency, "stop");
  assert.match(hazardLine(chair), /^Stop\. Chair at 12 o'clock, 1 metre\.$/);
});

test("timeline is well formed", () => {
  for (const tr of GLASSES_DEMO.tracks) {
    tr.keys.forEach((k, i) => { if (i) assert.ok(k.t > tr.keys[i - 1].t, tr.id); k.box.forEach((v) => assert.ok(v >= 0 && v <= 1, tr.id)); });
  }
  GLASSES_DEMO.cues.forEach((c, i) => { if (i) assert.ok(c.t > GLASSES_DEMO.cues[i - 1].t); });
});
