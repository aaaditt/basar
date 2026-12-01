/**
 * Pedestrian dead reckoning on a phone (or glasses relaying IMU data): step detection from
 * the accelerometer and heading from the compass, aggregated into the walk events the
 * venue graph ingests. A simulator drives the same recorder on desktops without sensors.
 */

export type TraceEvent =
  | { type: "walk"; steps: number; heading_deg: number }
  | { type: "landmark"; kind: string; label?: string; link_outdoor?: boolean; room_number?: string; block?: string; side?: "left" | "right" | "ahead" }
  | { type: "level"; delta: number; via: "elevator" | "stairs" | "escalator" | "ramp"; label?: string }
  | { type: "obstacle"; kind: string; note?: string };

const norm = (h: number) => ((h % 360) + 360) % 360;
const angDiff = (a: number, b: number) => Math.abs(((a - b + 540) % 360) - 180);

/** Collects steps + heading into walk segments; flushes on turns and on every marked event. */
export class TraceRecorder {
  events: TraceEvent[] = [];
  private segSteps = 0;
  private segSin = 0;
  private segCos = 0;
  heading = 0;
  totalSteps = 0;
  onChange?: () => void;

  private segHeading() { return norm((Math.atan2(this.segSin, this.segCos) * 180) / Math.PI); }

  setHeading(h: number) { this.heading = norm(h); this.onChange?.(); }

  step(n = 1) {
    if (this.segSteps > 0 && angDiff(this.heading, this.segHeading()) > 25) this.flush();
    const r = (this.heading * Math.PI) / 180;
    this.segSteps += n; this.totalSteps += n;
    this.segSin += Math.sin(r) * n; this.segCos += Math.cos(r) * n;
    this.onChange?.();
  }

  flush() {
    if (this.segSteps > 0) {
      this.events.push({ type: "walk", steps: this.segSteps, heading_deg: Math.round(this.segHeading() * 10) / 10 });
      this.segSteps = 0; this.segSin = 0; this.segCos = 0;
    }
  }

  mark(ev: Exclude<TraceEvent, { type: "walk" }>) {
    this.flush();
    this.events.push(ev);
    this.onChange?.();
  }

  reset() { this.events = []; this.segSteps = 0; this.segSin = 0; this.segCos = 0; this.totalSteps = 0; this.onChange?.(); }
}

/** Peak-based step detector on accelerometer magnitude (m/s²). */
export class StepDetector {
  private avg = 9.81;
  private last = 0;
  private above = false;
  constructor(private onStep: () => void, private threshold = 1.3, private minGapMs = 300) {}

  push(ax: number, ay: number, az: number, t: number) {
    const mag = Math.hypot(ax, ay, az);
    this.avg = this.avg * 0.95 + mag * 0.05; // slow baseline (gravity + posture)
    const d = mag - this.avg;
    if (!this.above && d > this.threshold && t - this.last > this.minGapMs) {
      this.above = true; this.last = t; this.onStep();
    } else if (this.above && d < 0) this.above = false;
  }
}

/** Start device sensors. Returns a stop function, or throws if unavailable/denied. */
export async function startSensors(rec: TraceRecorder): Promise<() => void> {
  const DM = (window as unknown as { DeviceMotionEvent?: { requestPermission?: () => Promise<string> } }).DeviceMotionEvent;
  const DO = (window as unknown as { DeviceOrientationEvent?: { requestPermission?: () => Promise<string> } }).DeviceOrientationEvent;
  if (!DM) throw new Error("Motion sensors are not available on this device");
  if (DM.requestPermission && (await DM.requestPermission()) !== "granted") throw new Error("Motion permission denied");
  if (DO?.requestPermission && (await DO.requestPermission()) !== "granted") throw new Error("Compass permission denied");

  const det = new StepDetector(() => rec.step(1));
  const onMotion = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    if (a?.x != null && a.y != null && a.z != null) det.push(a.x, a.y, a.z, e.timeStamp);
  };
  const onOrient = (e: DeviceOrientationEvent & { webkitCompassHeading?: number }) => {
    if (typeof e.webkitCompassHeading === "number") rec.setHeading(e.webkitCompassHeading); // iOS: true heading
    else if (e.absolute && e.alpha != null) rec.setHeading(360 - e.alpha);                // Android absolute
  };
  window.addEventListener("devicemotion", onMotion);
  window.addEventListener("deviceorientationabsolute", onOrient as EventListener);
  window.addEventListener("deviceorientation", onOrient as EventListener);
  return () => {
    window.removeEventListener("devicemotion", onMotion);
    window.removeEventListener("deviceorientationabsolute", onOrient as EventListener);
    window.removeEventListener("deviceorientation", onOrient as EventListener);
  };
}
