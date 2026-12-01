// Run: npx tsx --test scripts/eyes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { EyesResult, beepInterval, clockPhrase, parseEyesCommand, toUtterances } from "../src/lib/eyes";

const empty: EyesResult = { hazards: [], text_read: [], room: null, target: null, summary: "" };
const step = { kind: "step_down", clock: 12, distance_m: 2, urgency: "stop" as const, say: "Step down" };

test("hazards are spoken most urgent first, stop interrupts and vibrates", () => {
  const r = { ...empty, hazards: [{ kind: "pole", clock: 2, distance_m: 4, urgency: "caution" as const, say: "Pole" }, step] };
  const u = toUtterances(r, "guard", new Map(), 0);
  assert.equal(u.length, 2);
  assert.equal(u[0].text, "Stop. Step down at 12 o'clock, 2 metres.");
  assert.ok(u[0].interrupt && u[0].vibrate);
  assert.equal(u[1].text, "Pole at 2 o'clock, 4 metres.");
});

test("guard mode does not repeat the same hazard within the window", () => {
  const mem = new Map<string, number>();
  const r = { ...empty, hazards: [{ ...step, distance_m: 3 }] };
  assert.equal(toUtterances(r, "guard", mem, 0).length, 1);
  assert.equal(toUtterances(r, "guard", mem, 3000).length, 0);       // same thing, 3 s later: silent
  assert.equal(toUtterances({ ...r, hazards: [{ ...step, clock: 1, distance_m: 1.2 }] }, "guard", mem, 4000).length, 1); // got close: warn again
  assert.equal(toUtterances(r, "guard", mem, 15_000).length, 1);     // window expired
});

test("guard mode skips info-level hazards but announces new room signs once", () => {
  const mem = new Map<string, number>();
  const r = { ...empty, hazards: [{ kind: "bench", clock: 9, distance_m: 3, urgency: "info" as const, say: "Bench" }], room: { number: "204", block: "B" } };
  const u = toUtterances(r, "guard", mem, 0);
  assert.deepEqual(u.map((x) => x.text), ["Sign: Room 204, Block B."]);
  assert.equal(toUtterances(r, "guard", mem, 2000).length, 0);
});

test("read and describe always answer", () => {
  assert.equal(toUtterances({ ...empty, text_read: ["Exit", "Toilets →"] }, "read", new Map(), 0)[0].text, "It says: Exit. Toilets →.");
  assert.match(toUtterances(empty, "read", new Map(), 0)[0].text, /can't see any readable text/);
  assert.equal(toUtterances({ ...empty, summary: "A corridor." }, "describe", new Map(), 0)[0].text, "A corridor.");
});

test("find reports position or asks to turn", () => {
  const hit = toUtterances({ ...empty, target: { visible: true, clock: 2, distance_m: 6 } }, "find", new Map(), 0, { target: "Room 204" });
  assert.equal(hit[0].text, "Room 204 at 2 o'clock, 6 metres.");
  const miss = toUtterances({ ...empty, target: { visible: false } }, "find", new Map(), 0, { target: "the lift" });
  assert.equal(miss[0].text, "the lift not in view. Turn slowly.");
});

test("beeps speed up when the target is centred and close", () => {
  assert.equal(beepInterval({ visible: false }), null);
  const centredNear = beepInterval({ visible: true, clock: 12, distance_m: 1 })!;
  const sideFar = beepInterval({ visible: true, clock: 3, distance_m: 14 })!;
  assert.ok(centredNear < sideFar, `${centredNear} < ${sideFar}`);
  assert.equal(clockPhrase(0), "ahead");
});

test("voice commands", () => {
  assert.deepEqual(parseEyesCommand("Find room 204"), { mode: "find", target: "room 204" });
  assert.deepEqual(parseEyesCommand("where is the lift?"), { mode: "find", target: "lift" });
  assert.deepEqual(parseEyesCommand("read this sign"), { mode: "read" });
  assert.deepEqual(parseEyesCommand("what's in front of me"), { mode: "describe" });
  assert.deepEqual(parseEyesCommand("stop"), { mode: "stop" });
  assert.equal(parseEyesCommand("banana"), null);
});
