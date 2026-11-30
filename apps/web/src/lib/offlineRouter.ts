/**
 * On-device least-resistance router over a downloaded day bundle.
 * Mirrors services/route/app/router.py (snap → A* → evaluate) so the glasses keep
 * routing and re-routing with zero connectivity.
 */
import { Context, Eval, Profile, Report, Tags, Weights } from "./model";

export interface BundleNode { i: number; lat: number; lon: number; t: Tags; r?: { kind: string; note?: string }[] }
export interface BundleEdge { u: number; v: number; len: number; t: Tags; g?: [number, number][] }
export interface BundleGraph { nodes: BundleNode[]; edges: BundleEdge[] }

export interface LedgerItem { id: string; label: string; label_plural: string; kind: string; scope: string; amount: number; unit: "m" | "count" }
export interface OfflineRoute {
  length_m: number; eta_s: number; eta_min: number; cost_s: number; ease_score: number;
  blocked_by: string[]; ledger: LedgerItem[]; geometry: [number, number][]; nodes: number[];
}

const R = 6371000;
export function haversine(lat1: number, lon1: number, lat2: number, lon2: number) {
  const p1 = (lat1 * Math.PI) / 180, p2 = (lat2 * Math.PI) / 180;
  const dp = p2 - p1, dl = ((lon2 - lon1) * Math.PI) / 180;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

class MinHeap {
  private a: [number, number][] = [];
  get size() { return this.a.length; }
  push(item: [number, number]) {
    const a = this.a; a.push(item);
    let i = a.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break; [a[p], a[i]] = [a[i], a[p]]; i = p; }
  }
  pop(): [number, number] {
    const a = this.a; const top = a[0]; const last = a.pop()!;
    if (a.length) {
      a[0] = last; let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < a.length && a[l][0] < a[m][0]) m = l;
        if (r < a.length && a[r][0] < a[m][0]) m = r;
        if (m === i) break; [a[m], a[i]] = [a[i], a[m]]; i = m;
      }
    }
    return top;
  }
}

function pointSegM(lat: number, lon: number, a: BundleNode, b: BundleNode) {
  const k = Math.cos((lat * Math.PI) / 180) * 111320;
  const px = lon * k, py = lat * 110540, ax = a.lon * k, ay = a.lat * 110540, bx = b.lon * k, by = b.lat * 110540;
  const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

export class OfflineRouter {
  private nodes = new Map<number, BundleNode>();
  private adj = new Map<number, BundleEdge[]>();
  private edgeReports = new Map<string, Report[]>();
  /** Reports attached to a node (indoor obstacles), as router.py node_reports. */
  private nr(n: number): Report[] { return (this.nodes.get(n)?.r ?? []) as Report[]; }

  constructor(graph: BundleGraph, private weights: Weights, reports: Report[] = []) {
    for (const n of graph.nodes) { this.nodes.set(n.i, n); this.adj.set(n.i, []); }
    for (const e of graph.edges) this.adj.get(e.u)?.push(e);
    this.setReports(reports);
  }

  setReports(reports: Report[]) {
    this.edgeReports.clear();
    for (const rep of reports) {
      let best: BundleEdge | null = null, bestD = Infinity;
      for (const n of this.nearest(rep.lat, rep.lon, 6)) for (const e of this.adj.get(n) ?? []) {
        const d = pointSegM(rep.lat, rep.lon, this.nodes.get(e.u)!, this.nodes.get(e.v)!);
        if (d < bestD) { bestD = d; best = e; }
      }
      if (best && bestD < 40) for (const key of [`${best.u}-${best.v}`, `${best.v}-${best.u}`]) {
        this.edgeReports.set(key, [...(this.edgeReports.get(key) ?? []), rep]);
      }
    }
  }

  nearest(lat: number, lon: number, k = 1): number[] {
    const c = Math.cos((lat * Math.PI) / 180);
    const scored: [number, number][] = [];
    for (const n of this.nodes.values()) {
      const dx = (n.lon - lon) * c, dy = n.lat - lat;
      scored.push([dx * dx + dy * dy, n.i]);
    }
    scored.sort((a, b) => a[0] - b[0]);
    return scored.slice(0, k).map((s) => s[1]);
  }

  private bestEdge(p: Profile, u: number, v: number): [BundleEdge, Eval] | null {
    let best: [BundleEdge, Eval] | null = null;
    for (const e of this.adj.get(u) ?? []) {
      if (e.v !== v) continue;
      const ev = p.evalEdge(e.t, e.len, this.edgeReports.get(`${u}-${v}`) ?? []);
      if (!best || (!ev.blocked && (best[1].blocked || ev.cost_s < best[1].cost_s))) best = [e, ev];
    }
    return best;
  }

  private usable(p: Profile, n: number) {
    // Mirrors router.py _usable: own node with its reports, best edge with edge reports, neighbour tags only.
    if (p.evalNode(this.nodes.get(n)!.t, this.nr(n)).blocked) return false;
    return (this.adj.get(n) ?? []).some((e) => !this.bestEdge(p, n, e.v)![1].blocked && !p.evalNode(this.nodes.get(e.v)!.t).blocked);
  }

  /** Largest component passable under the profile's hard blocks (see router.py main_component). */
  private mainComponent(p: Profile): Set<number> {
    const adjU = new Map<number, number[]>();
    for (const [u, es] of this.adj) for (const e of es) {
      if (p.evalNode(this.nodes.get(u)!.t, this.nr(u)).blocked || p.evalNode(this.nodes.get(e.v)!.t, this.nr(e.v)).blocked) continue;
      if (p.evalEdge(e.t, e.len, this.edgeReports.get(`${u}-${e.v}`) ?? []).blocked) continue;
      (adjU.get(u) ?? adjU.set(u, []).get(u)!).push(e.v);
      (adjU.get(e.v) ?? adjU.set(e.v, []).get(e.v)!).push(u);
    }
    const seen = new Set<number>();
    let best = new Set<number>();
    for (const start of adjU.keys()) {
      if (seen.has(start)) continue;
      const comp = new Set<number>([start]); const stack = [start]; seen.add(start);
      while (stack.length) for (const v of adjU.get(stack.pop()!) ?? []) if (!seen.has(v)) { seen.add(v); comp.add(v); stack.push(v); }
      if (comp.size > best.size) best = comp;
    }
    return best;
  }

  route(from: { lat: number; lon: number }, to: { lat: number; lon: number }, profileName: string, ctx: Context): OfflineRoute {
    const p = new Profile(profileName, ctx, this.weights);
    const comp = this.mainComponent(p);
    const snap = (pt: { lat: number; lon: number }, k: number) =>
      this.nearest(pt.lat, pt.lon, 400).filter((n) => comp.has(n) && this.usable(p, n)).slice(0, k);
    const sources = snap(from, 2);
    const targets = snap(to, 4);
    for (const s of sources) for (const t of targets) {
      const path = this.astar(p, s, t);
      if (path) return this.evaluate(path, p);
    }
    throw new Error("No offline route in the downloaded area");
  }

  private astar(p: Profile, s: number, t: number): number[] | null {
    const tn = this.nodes.get(t)!;
    const floor = 0.5 / p.speed; // admissible, see router.py
    const h = (n: number) => { const x = this.nodes.get(n)!; return haversine(x.lat, x.lon, tn.lat, tn.lon) * floor; };
    const g = new Map<number, number>([[s, 0]]);
    const prev = new Map<number, number>();
    const nodeCost = new Map<number, Eval>();
    const heap = new MinHeap(); heap.push([h(s), s]);
    const done = new Set<number>();
    while (heap.size) {
      const [, u] = heap.pop();
      if (u === t) {
        const path = [t]; let c = t;
        while (prev.has(c)) { c = prev.get(c)!; path.push(c); }
        return path.reverse();
      }
      if (done.has(u)) continue;
      done.add(u);
      for (const e of this.adj.get(u) ?? []) {
        if (done.has(e.v)) continue;
        const ev = p.evalEdge(e.t, e.len, this.edgeReports.get(`${u}-${e.v}`) ?? []);
        if (ev.blocked) continue;
        let nv = nodeCost.get(e.v);
        if (!nv) { nv = p.evalNode(this.nodes.get(e.v)!.t, this.nr(e.v)); nodeCost.set(e.v, nv); }
        if (nv.blocked) continue;
        const cand = g.get(u)! + ev.cost_s + nv.cost_s;
        if (cand < (g.get(e.v) ?? Infinity)) { g.set(e.v, cand); prev.set(e.v, u); heap.push([cand + h(e.v), e.v]); }
      }
    }
    return null;
  }

  private evaluate(path: number[], p: Profile): OfflineRoute {
    let length = 0, eta = 0, cost = 0;
    const blocked: string[] = [];
    const ledger = new Map<string, LedgerItem>();
    const geometry: [number, number][] = [];
    const add = (ev: Eval, amount: number) => {
      for (const h of ev.hits) {
        const rec = ledger.get(h.rule_id) ?? { id: h.rule_id, label: h.label, label_plural: h.label_plural ?? `${h.label}s`, kind: h.kind, scope: h.scope, amount: 0, unit: h.scope === "edge" ? "m" : "count" };
        rec.amount += amount; ledger.set(h.rule_id, rec);
      }
    };
    for (let i = 0; i + 1 < path.length; i++) {
      const [u, v] = [path[i], path[i + 1]];
      const be = this.bestEdge(p, u, v)!;
      const [e, ev] = be;
      const nv = p.evalNode(this.nodes.get(v)!.t, this.nr(v));
      length += e.len; eta += ev.eta_s + nv.eta_s; cost += ev.cost_s + nv.cost_s;
      if (ev.blocked || nv.blocked) blocked.push(...[...ev.hits, ...nv.hits].filter((h) => h.blocking).map((h) => h.label));
      add(ev, e.len); add(nv, 1);
      const pts: [number, number][] = e.g ?? [[this.nodes.get(u)!.lon, this.nodes.get(u)!.lat], [this.nodes.get(v)!.lon, this.nodes.get(v)!.lat]];
      geometry.push(...(geometry.length ? pts.slice(1) : pts));
    }
    const base = length / p.speed;
    const ease = blocked.length ? 0 : cost <= 0 ? 100 : Math.round(Math.min(100, (100 * base) / cost));
    const order = { bad: 0, uncertain: 1, good: 2 } as Record<string, number>;
    return {
      length_m: Math.round(length), eta_s: Math.round(eta), eta_min: Math.round(eta / 6) / 10, cost_s: Math.round(cost),
      ease_score: ease, blocked_by: [...new Set(blocked)], nodes: path, geometry,
      ledger: [...ledger.values()].map((r) => ({ ...r, amount: Math.round(r.amount) }))
        .sort((a, b) => order[a.kind] - order[b.kind] || b.amount - a.amount),
    };
  }
}
