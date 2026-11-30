// Run: npx tsx --test scripts/pdr.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { StepDetector, TraceRecorder } from "../src/lib/pdr";

test("recorder splits walk segments on turns and flushes before landmarks", () => {
  const r = new TraceRecorder();
  r.setHeading(0); r.step(10);
  r.setHeading(10); r.step(4);         // small wobble stays in the same segment
  r.setHeading(90); r.step(6);         // a real turn starts a new one
  r.mark({ type: "landmark", kind: "elevator" });
  assert.equal(r.events.length, 3);
  assert.deepEqual(r.events.map((e) => e.type), ["walk", "walk", "landmark"]);
  const [a, b] = r.events as { steps: number; heading_deg: number }[];
  assert.equal(a.steps, 14);
  assert.ok(a.heading_deg > 0 && a.heading_deg < 5, `mean heading ${a.heading_deg}`);
  assert.equal(b.steps, 6);
  assert.equal(b.heading_deg, 90);
});

test("heading mean wraps correctly around north", () => {
  const r = new TraceRecorder();
  r.setHeading(350); r.step(5); r.setHeading(10); r.step(5);
  r.flush();
  const h = (r.events[0] as { heading_deg: number }).heading_deg;
  assert.ok(h < 1 || h > 359, `expected ~0, got ${h}`);
});

test("step detector counts walking peaks and ignores jitter", () => {
  let steps = 0;
  const d = new StepDetector(() => steps++);
  let t = 0;
  for (let i = 0; i < 200; i++) { t += 20; d.push(0, 0, 9.81 + (Math.random() - 0.5) * 0.4, t); } // standing still
  assert.equal(steps, 0);
  for (let s = 0; s < 10; s++) for (let i = 0; i < 25; i++) { // 10 steps at 2 Hz, 50 Hz sampling
    t += 20; d.push(0, 0, 9.81 + 3 * Math.sin((i / 25) * 2 * Math.PI), t);
  }
  assert.ok(steps >= 9 && steps <= 10, `detected ${steps}`);
});

import { parseVoiceCommand } from "../src/lib/indoorVoice";

test("voice commands map to trace events", () => {
  assert.deepEqual(parseVoiceCommand("elevator here"), { type: "landmark", kind: "elevator" });
  assert.deepEqual(parseVoiceCommand("going up in the lift"), { type: "level", delta: 1, via: "elevator" });
  assert.deepEqual(parseVoiceCommand("taking the stairs down"), { type: "level", delta: -1, via: "stairs" });
  assert.equal(parseVoiceCommand("wet floor sign")?.type, "obstacle");
  assert.equal((parseVoiceCommand("the lift is out of order") as { kind: string }).kind, "broken_elevator");
  assert.equal((parseVoiceCommand("ticket gate barriers") as { kind: string }).kind, "gate");
  assert.equal((parseVoiceCommand("barrier blocking the corridor") as { kind: string }).kind, "barrier");
  assert.equal((parseVoiceCommand("reception desk") as { kind: string }).kind, "desk");
  assert.equal(parseVoiceCommand("hello there"), null);
});
