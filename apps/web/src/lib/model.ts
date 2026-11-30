/**
 * TypeScript interpreter of shared/weights.json — a faithful port of
 * services/route/app/cost.py so the device routes identically when offline.
 * Parity is enforced by scripts/parity.test.mjs. Change both or neither.
 */

export type Tags = Record<string, unknown>;
export type Spec = string | string[] | null | { not: string[] };
export interface Rule {
  id: string;
  scope: "node" | "edge";
  when: Record<string, Spec>;
  context?: { temperature_c_gte?: number; raining?: boolean; is_dark?: boolean };
  effect: "block" | "penalty_s" | "multiplier";
  value?: number;
  kind?: "bad" | "good" | "uncertain";
  label: string;
  label_plural?: string;
}
export interface ProfileCfg {
  label: string;
  speed_mps: number;
  eta: { signal_wait_s: number; uncontrolled_crossing_s: number; surface_eta_weight: number };
  surface_multipliers: Record<string, number>;
  unknown_surface_multiplier: number;
  incline: { block_pct: number; steep_pct: number; steep_multiplier: number; moderate_pct: number; moderate_multiplier: number; unknown_value_multiplier: number };
  rules: Rule[];
  confidence_checks: { scope: "node" | "edge"; when: Record<string, Spec>; requires: string[]; label: string }[];
}
export interface Weights {
  common_rules: Rule[];
  report_effects: Record<string, Record<string, { effect: "block" | "penalty_s"; value?: number }>>;
  profiles: Record<string, ProfileCfg>;
}
export interface Context { temperature_c: number; raining: boolean; is_dark: boolean }
export interface Hit { rule_id: string; label: string; label_plural?: string; kind: string; scope: "node" | "edge"; blocking?: boolean }
export interface Eval { blocked: boolean; cost_s: number; eta_s: number; hits: Hit[] }
export interface Report { kind: string; lat: number; lon: number; [k: string]: unknown }

export function tagValues(tags: Tags, key: string): string[] {
  const raw = tags[key];
  if (raw === undefined || raw === null) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const item of items) {
    if (item === null || item === undefined || (typeof item === "number" && Number.isNaN(item))) continue;
    for (const part of String(item).split(";")) {
      const p = part.trim();
      if (p) out.push(p);
    }
  }
  return out;
}

export function matchSpec(values: string[], spec: Spec | "*"): boolean {
  if (spec === null) return values.length === 0;
  if (spec === "*") return values.length > 0;
  if (typeof spec === "string") return values.includes(spec);
  if (Array.isArray(spec)) return values.some((v) => spec.includes(v));
  if ("not" in spec) return values.length === 0 || !values.some((v) => spec.not.includes(v));
  throw new Error(`Unsupported spec ${JSON.stringify(spec)}`);
}

export const matchWhen = (tags: Tags, when: Record<string, Spec>) =>
  Object.entries(when).every(([k, spec]) => matchSpec(tagValues(tags, k), spec));

function ctxAllows(ctx: Context, spec?: Rule["context"]): boolean {
  if (!spec) return true;
  if (spec.temperature_c_gte !== undefined && ctx.temperature_c < spec.temperature_c_gte) return false;
  if (spec.raining !== undefined && ctx.raining !== spec.raining) return false;
  if (spec.is_dark !== undefined && ctx.is_dark !== spec.is_dark) return false;
  return true;
}

const INCLINE_RE = /^(-?\d+(?:\.\d+)?)\s*(%|°)?$/;
export function parseInclinePct(values: string[]): number | "unknown" | null {
  if (!values.length) return null;
  let best: number | null = null;
  for (const v of values) {
    const m = INCLINE_RE.exec(v.trim());
    if (!m) continue;
    let num = Math.abs(parseFloat(m[1]));
    if (m[2] === "°") num = Math.tan((num * Math.PI) / 180) * 100;
    best = best === null ? num : Math.max(best, num);
  }
  return best ?? "unknown";
}

export class Profile {
  readonly cfg: ProfileCfg;
  readonly speed: number;
  readonly edgeRules: Rule[];
  readonly nodeRules: Rule[];

  constructor(readonly name: string, readonly ctx: Context, private weights: Weights) {
    const cfg = weights.profiles[name];
    if (!cfg) throw new Error(`Unknown profile ${name}`);
    this.cfg = cfg;
    this.speed = cfg.speed_mps;
    const active = [...weights.common_rules, ...cfg.rules].filter((r) => ctxAllows(ctx, r.context));
    this.edgeRules = active.filter((r) => r.scope === "edge");
    this.nodeRules = active.filter((r) => r.scope === "node");
  }

  evalEdge(tags: Tags, length: number, reports: Report[] = []): Eval {
    const ev: Eval = { blocked: false, cost_s: 0, eta_s: 0, hits: [] };
    const base = length / this.speed;
    const sm = this.cfg.surface_multipliers;

    const surfaces = tagValues(tags, "surface");
    let surf: number;
    if (surfaces.length) {
      surf = Math.max(...surfaces.map((s) => sm[s] ?? 1));
      if (surf >= 1.5) {
        const worst = surfaces.reduce((a, b) => ((sm[b] ?? 1) > (sm[a] ?? 1) ? b : a));
        ev.hits.push({ rule_id: `surface_${worst}`, label: `${worst.replaceAll("_", " ")} surface`, kind: "bad", scope: "edge" });
      }
    } else surf = this.cfg.unknown_surface_multiplier;

    const ic = this.cfg.incline;
    const inc = parseInclinePct(tagValues(tags, "incline"));
    let incMult = 1;
    if (inc === "unknown") incMult = ic.unknown_value_multiplier;
    else if (typeof inc === "number") {
      if (inc >= ic.block_pct) {
        ev.blocked = true;
        ev.hits.push({ rule_id: "incline_block", label: `${inc.toFixed(0)}% incline`, kind: "bad", scope: "edge", blocking: true });
      } else if (inc >= ic.steep_pct) {
        incMult = ic.steep_multiplier;
        ev.hits.push({ rule_id: "incline_steep", label: "steep incline", kind: "bad", scope: "edge" });
      } else if (inc >= ic.moderate_pct) incMult = ic.moderate_multiplier;
    }

    const physical = surf * incMult;
    let mult = physical;
    let penalty = 0;
    for (const r of this.edgeRules) if (matchWhen(tags, r.when)) [mult, penalty] = this.apply(r, ev, mult, penalty);
    for (const rep of reports) [mult, penalty] = this.applyReport(rep, ev, mult, penalty, "edge");
    ev.cost_s = base * mult + penalty;
    ev.eta_s = base * (1 + (physical - 1) * this.cfg.eta.surface_eta_weight);
    return ev;
  }

  evalNode(tags: Tags, reports: Report[] = []): Eval {
    const ev: Eval = { blocked: false, cost_s: 0, eta_s: 0, hits: [] };
    let penalty = 0;
    for (const r of this.nodeRules) if (matchWhen(tags, r.when)) [, penalty] = this.apply(r, ev, 1, penalty);
    for (const rep of reports) [, penalty] = this.applyReport(rep, ev, 1, penalty, "node");
    ev.cost_s = penalty;
    if (tagValues(tags, "highway").includes("crossing")) {
      ev.eta_s = tagValues(tags, "crossing").includes("traffic_signals") ? this.cfg.eta.signal_wait_s : this.cfg.eta.uncontrolled_crossing_s;
    }
    return ev;
  }

  private apply(r: Rule, ev: Eval, mult: number, penalty: number): [number, number] {
    ev.hits.push({ rule_id: r.id, label: r.label, label_plural: r.label_plural, kind: r.kind ?? "bad", scope: r.scope, blocking: r.effect === "block" });
    if (r.effect === "block") ev.blocked = true;
    else if (r.effect === "multiplier") mult *= r.value ?? 1;
    else if (r.effect === "penalty_s") penalty += r.value ?? 0;
    return [mult, penalty];
  }

  private applyReport(rep: Report, ev: Eval, mult: number, penalty: number, scope: "node" | "edge"): [number, number] {
    const effects = this.weights.report_effects[rep.kind] ?? this.weights.report_effects.other;
    const eff = effects[this.name] ?? effects.default;
    ev.hits.push({ rule_id: `report_${rep.kind}`, label: `reported ${rep.kind.replaceAll("_", " ")}`, kind: "bad", scope, blocking: eff.effect === "block" });
    if (eff.effect === "block") ev.blocked = true;
    else penalty += eff.value ?? 0;
    return [mult, penalty];
  }
}
