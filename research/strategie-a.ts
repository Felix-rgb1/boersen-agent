// Untersuchung von Strategie A auf Ebene einzelner Signale (ohne Depotlimits, damit mehr Fälle vorliegen).
// Regeln, vor dem ersten Lauf festgelegt:
//  - Entwicklung nur mit Kursen bis 2022-12-31 (Daten werden wirklich abgeschnitten).
//  - Auswahl: höchster mittlerer R-Wert in der Entwicklung unter Varianten mit mindestens 40 Trades.
//  - Nur diese Variante und die Basis werden ab 2023-01-01 geprüft.
import { readFileSync } from "node:fs";
import type { Bar, Config } from "../src/types.ts";
import { buildSeries, evaluate, type Series } from "../src/signals.ts";
import { sma } from "../src/indicators.ts";
import { lastCompleteDay, loadBars } from "../src/data.ts";

const cfg: Config = JSON.parse(readFileSync("config.json", "utf8"));
const SPLIT = "2022-12-31", FEE = 0.0005, SLIP = 0.001;
type V = { name: string; cfg?: Partial<Config>; exit: "ziel" | "trail" | "zeit"; trail?: number; hold?: number; market?: boolean };
const VARIANTS: V[] = [
  { name: "Basis (2 ATR, Ziel)", exit: "ziel" },
  { name: "Stop 3 ATR, Ziel", exit: "ziel", cfg: { atrMult: 3 } },
  { name: "Stop Swing-Tief, Ziel", exit: "ziel", cfg: { stopMode: "swing" } },
  { name: "Volumen 2x, Ziel", exit: "ziel", cfg: { breakoutVolume: 2 } },
  { name: "Marktfilter, Ziel", exit: "ziel", market: true },
  { name: "Nachgezogener Stop 3 ATR", exit: "trail", trail: 3, cfg: { atrMult: 3 } },
  { name: "Nachgez. 3 ATR + Marktfilter", exit: "trail", trail: 3, cfg: { atrMult: 3 }, market: true },
  { name: "Stop 3 ATR, 30 Tage halten", exit: "zeit", hold: 30, cfg: { atrMult: 3 } },
];
type T = { symbol: string; entryDate: string; r: number; ret: number; excess: number; days: number; reason: string; mfeR: number; failed: boolean; hitLater: boolean; costR: number };

class Index { // gleichgewichteter Schnitt aller Aktien der Liste, als Vergleich und Marktfilter
  dates: string[]; level: number[] = []; avg: number[]; at = new Map<string, number>();
  constructor(series: Series[]) {
    this.dates = [...new Set(series.flatMap((s) => s.bars.map((b) => b.d)))].sort();
    let l = 1;
    this.dates.forEach((d, k) => {
      const r: number[] = [];
      for (const s of series) { const i = s.index.get(d); if (i) r.push(s.bars[i].c / s.bars[i - 1].c - 1); }
      if (r.length) l *= 1 + r.reduce((a, b) => a + b, 0) / series.length;
      this.level.push(l); this.at.set(d, k);
    });
    this.avg = sma(this.level, 200);
  }
  up(d: string) { const k = this.at.get(d)!; return this.level[k] > this.avg[k]; }
  ret(a: string, b: string) { return this.level[this.at.get(b)!] / this.level[this.at.get(a)!] - 1; }
}

function run(series: Series[], ix: Index, v: V, from: string): { trades: T[]; signals: number; gap: number } {
  const c: Config = { ...cfg, ...v.cfg, minCrv: v.exit === "ziel" ? cfg.minCrv : -1e9 };
  const trades: T[] = []; let signals = 0, gap = 0;
  for (const s of series) {
    const b = s.bars;
    for (let i = 252; i < b.length - 1; i++) {
      if (b[i].d < from || (b[i].d.slice(5) >= "12-24" || b[i].d.slice(5) <= "01-01")) continue;
      const g = evaluate(s, i, c).signals.find((x) => x.strategy === "A_MOMENTUM");
      if (!g || (v.market && !ix.up(b[i].d))) continue;
      signals++;
      const entry = b[i + 1].o * (1 + SLIP), risk = entry - g.stop;
      if (risk <= 0 || (v.exit === "ziel" && (g.target - entry) / risk < c.minCrv)) { gap++; continue; }
      let high = -Infinity, stop = g.stop, exit = NaN, reason = "OFFEN", k = i + 1, top = -Infinity, failed = false;
      const level = Math.max(...b.slice(i - 20, i).map((x) => x.h));
      for (; k < b.length; k++) {
        const t = b[k];
        if (t.l <= stop) { exit = Math.min(t.o, stop) * (1 - SLIP); reason = stop > g.stop ? "TRAIL" : "STOP"; break; }
        top = Math.max(top, t.h);
        if (v.exit === "ziel" && t.h >= g.target) { exit = Math.max(t.o, g.target); reason = "ZIEL"; break; }
        if (k <= i + 5 && t.c < level) failed = true;
        if (v.exit === "zeit" && k - i >= v.hold!) { exit = t.c * (1 - SLIP); reason = "ZEIT"; break; }
        high = Math.max(high, t.c);
        if (v.exit === "trail") stop = Math.max(stop, high - v.trail! * s.atr14[k]);
      }
      if (k >= b.length) { k = b.length - 1; exit = b[k].c; }
      let hitLater = false;
      if (reason === "STOP") for (let q = k + 1; q < Math.min(b.length, k + 61); q++) if (b[q].h >= g.target) { hitLater = true; break; }
      const ret = (exit * (1 - FEE)) / (entry * (1 + FEE)) - 1;
      trades.push({ symbol: s.symbol, entryDate: b[i + 1].d, r: (ret * entry) / risk, ret, excess: ret - ix.ret(b[i].d, b[k].d), days: k - i, reason, mfeR: Math.max(0, (top - entry) / risk), failed, hitLater, costR: (2 * (FEE + SLIP) * entry) / risk });
      i = k;
    }
  }
  return { trades, signals, gap };
}

const mean = (x: number[]) => x.reduce((a, b) => a + b, 0) / x.length;
const med = (x: number[]) => [...x].sort((a, b) => a - b)[Math.floor(x.length / 2)];
/** t-Wert über Monatsmittel, weil Trades im selben Monat stark zusammenhängen. */
function t(x: T[], f: (t: T) => number): number {
  const m = new Map<string, number[]>();
  for (const y of x) { const k = y.entryDate.slice(0, 7); m.set(k, [...(m.get(k) ?? []), f(y)]); }
  const a = [...m.values()].map(mean), mu = mean(a), sd = Math.sqrt(a.reduce((s, y) => s + (y - mu) ** 2, 0) / (a.length - 1));
  return mu / (sd / Math.sqrt(a.length));
}
const p = (x: number, n = 1) => (100 * x).toFixed(n) + "%";
const line = (n: string, x: T[]) => x.length < 2 ? `${n.padEnd(30)} n=${x.length}` : `${n.padEnd(30)} n=${String(x.length).padStart(4)} Treffer ${p(x.filter((y) => y.ret > 0).length / x.length, 0).padStart(4)} Schnitt ${mean(x.map((y) => y.r)).toFixed(3).padStart(6)} R (t=${t(x, (y) => y.r).toFixed(1)}) je Trade ${p(mean(x.map((y) => y.ret)), 2).padStart(7)} gegenüber Liste ${p(mean(x.map((y) => y.excess)), 2).padStart(7)} (t=${t(x, (y) => y.excess).toFixed(1)}) Tage ${mean(x.map((y) => y.days)).toFixed(0)}`;

/** Bringt das Signal an sich etwas? Kursverlauf danach, ohne Stop und Ziel, verglichen mit dem Schnitt der Liste. */
function forward(series: Series[], ix: Index, from: string) {
  const c: Config = { ...cfg, minCrv: -1e9 };
  const ev: { s: Series; i: number }[] = [];
  for (const s of series) { let last = -99; for (let i = 252; i < s.bars.length - 1; i++) if (s.bars[i].d >= from && i - last > 20 && evaluate(s, i, c).signals.some((x) => x.strategy === "A_MOMENTUM")) { ev.push({ s, i }); last = i; } }
  for (const h of [5, 10, 20, 60]) {
    const x = ev.filter((e) => e.i + h < e.s.bars.length).map((e) => { const a = e.s.bars[e.i], z = e.s.bars[e.i + h], ret = z.c / a.c - 1; return { entryDate: a.d, ret, excess: ret - ix.ret(a.d, z.d) } as T; });
    console.log(`  nach ${String(h).padStart(2)} Tagen: n=${x.length} Aktie ${p(mean(x.map((y) => y.ret)), 2)} | gegenüber Liste ${p(mean(x.map((y) => y.excess)), 2)} (t=${t(x, (y) => y.excess).toFixed(1)})`);
  }
}

const cutoff = lastCompleteDay(), raw = new Map<string, Bar[]>();
for (const s of cfg.universe) { raw.set(s, await loadBars(s, cfg.source, "10y", cutoff)); await new Promise((r) => setTimeout(r, 200)); }
const make = (to: string) => { const s = [...raw].map(([k, b]) => buildSeries(k, b.filter((x) => x.d <= to))); return { s, ix: new Index(s) }; };

const dev = make(SPLIT);
console.log(`ENTWICKLUNG bis ${SPLIT}, ${dev.s.length} Aktien`);
const res = VARIANTS.map((v) => ({ v, ...run(dev.s, dev.ix, v, "0000") }));
const base = res[0].trades, st = base.filter((x) => x.reason === "STOP");
console.log("\nDIAGNOSE Basis");
console.log(`  Signale ${res[0].signals}, wegen Eröffnungskurs gestrichen ${res[0].gap}, Trades ${base.length}`);
for (const r of ["STOP", "ZIEL", "OFFEN"]) { const x = base.filter((y) => y.reason === r); if (x.length) console.log(`  ${r}: ${x.length}, Schnitt ${mean(x.map((y) => y.r)).toFixed(2)} R, Median ${med(x.map((y) => y.days))} Tage`); }
console.log(`  Ausgestoppte: ${p(st.filter((x) => x.hitLater).length / st.length, 0)} erreichten das Ziel doch noch binnen 60 Tagen`);
console.log(`  Ausgestoppte: ${p(st.filter((x) => x.mfeR >= 1).length / st.length, 0)} lagen vorher mindestens 1 R im Plus`);
for (const f of [true, false]) { const x = base.filter((y) => y.failed === f); console.log(`  ${f ? "Fehlausbruch (Schluss binnen 5 Tagen wieder unter der Ausbruchsmarke)" : "Ausbruch hielt"}: ${x.length}, Schnitt ${mean(x.map((y) => y.r)).toFixed(2)} R`); }
console.log(`  Kosten je Trade: ${mean(base.map((x) => x.costR)).toFixed(3)} R`);
console.log("\nSIGNAL OHNE STOP UND ZIEL"); forward(dev.s, dev.ix, "0000");
console.log("\nVARIANTEN"); for (const r of res) console.log("  " + line(r.v.name, r.trades));
const best = res.filter((r) => r.trades.length >= 40).sort((a, b) => mean(b.trades.map((x) => x.r)) - mean(a.trades.map((x) => x.r)))[0];
console.log(`\nAUSGEWÄHLT nach der Regel: ${best?.v.name ?? "keine"}`);

if (process.argv.includes("--pruefen") && best) {
  const full = make(cutoff), from = "2023-01-01";
  console.log(`\nPRÜFUNG ab ${from} bis ${cutoff}`);
  for (const v of new Set([VARIANTS[0], best.v])) console.log("  " + line(v.name, run(full.s, full.ix, v, from).trades));
  console.log("  Signal ohne Stop und Ziel:"); forward(full.s, full.ix, from);
}
