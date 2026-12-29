// Untersuchung von Strategie B auf Ebene einzelner Signale (ohne Depotlimits, damit mehr Fälle vorliegen).
// Regeln, vor dem ersten Lauf festgelegt:
//  - Entwicklung nur mit Kursen bis 2022-12-31 (Daten werden wirklich abgeschnitten).
//  - Auswahl: höchster mittlerer R-Wert in der Entwicklung unter Varianten mit mindestens 60 Trades.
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
  { name: "Mind. 30% unter Hoch, Ziel", exit: "ziel", cfg: { reboundDrawdownPct: 30 } },
  { name: "Marktfilter, Ziel", exit: "ziel", market: true },
  { name: "Nachgezogener Stop 3 ATR", exit: "trail", trail: 3, cfg: { atrMult: 3 } },
  { name: "Stop 3 ATR, 30 Tage halten", exit: "zeit", hold: 30, cfg: { atrMult: 3 } },
];
// Zusätzliche Aktien: große und mittlere Werte, bewusst auch viele, die stark gefallen sind.
const EXTRA = `AIR.DE BEI.DE CON.DE DHL.DE FRE.DE FME.DE HEI.DE HNR1.DE MTX.DE QIA.DE SY1.DE VOW3.DE VNA.DE ZAL.DE CBK.DE PUM.DE LXS.DE EVK.DE TKA.DE SZG.DE LHA.DE HFG.DE EVD.DE NDX1.DE AIXA.DE WCH.DE KRN.DE GBF.DE FRA.DE BOSS.DE RAA.DE SDF.DE TEG.DE LEG.DE NEM.DE BC8.DE EVT.DE GXI.DE SHL.DE DWS.DE
ABT ACN ADBE AIG AMGN AMT AXP BA BAC BIIB BK BMY BLK C CHTR CL CMCSA COF COP COST CRM CVS CVX DE DHR DUK EMR F FDX GD GE GILD GM GS HD HON IBM ISRG LIN LLY LMT LOW MA MCD MDLZ MDT MET MMM MO MRK MS NEE NFLX NOW PEP PM PYPL QCOM RTX SBUX SCHW SO SPG T TGT TMO TMUS TSLA TXN UNH UNP UPS USB V VZ WFC WMT
VFC LUMN AAL UAL DAL CCL RCL NCLH M KSS GPS EL DG DLTR ILMN ALB FCX NEM CLF X HAL SLB OXY DVN APA MGM WYNN LVS EXPE TRIP EBAY MU WDC STX NTAP HPQ BAX VTRS ZBH IFF DOW KHC CAG CPB HRL TAP MOS LNC UAA NWL MAT HAS`.split(/\s+/);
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
      const g = evaluate(s, i, c).signals.find((x) => x.strategy === "B_REBOUND");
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
  for (const s of series) { let last = -99; for (let i = 252; i < s.bars.length - 1; i++) if (s.bars[i].d >= from && i - last > 20 && evaluate(s, i, c).signals.some((x) => x.strategy === "B_REBOUND")) { ev.push({ s, i }); last = i; } }
  const ctl: { s: Series; i: number }[] = [];
  for (const s of series) for (let i = 252; i < s.bars.length - 1; i += 10) {
    if (s.bars[i].d < from) continue;
    const hi = Math.max(...s.bars.slice(i - 251, i + 1).map((x) => x.h));
    if (1 - s.bars[i].c / hi >= cfg.reboundDrawdownPct / 100) ctl.push({ s, i });
  }
  for (const h of [5, 10, 20, 60]) {
    const x = ev.filter((e) => e.i + h < e.s.bars.length).map((e) => { const a = e.s.bars[e.i], z = e.s.bars[e.i + h], ret = z.c / a.c - 1; return { entryDate: a.d, ret, excess: ret - ix.ret(a.d, z.d) } as T; });
    console.log(`  nach ${String(h).padStart(2)} Tagen: n=${x.length} Aktie ${p(mean(x.map((y) => y.ret)), 2)} | gegenüber Liste ${p(mean(x.map((y) => y.excess)), 2)} (t=${t(x, (y) => y.excess).toFixed(1)}) | Kontrolle: gefallene Aktien ohne Signalregel ${p(mean(ctl.filter((e) => e.i + h < e.s.bars.length).map((e) => e.s.bars[e.i + h].c / e.s.bars[e.i].c - 1 - ix.ret(e.s.bars[e.i].d, e.s.bars[e.i + h].d))), 2)}`);
  }
}

const cutoff = lastCompleteDay(), raw = new Map<string, Bar[]>();
const missing: string[] = [];
for (const s of new Set([...cfg.universe, ...EXTRA])) {
  try { const b = await loadBars(s, cfg.source, "10y", cutoff); if (b.length > 300) raw.set(s, b); else missing.push(s); } catch { missing.push(s); }
  await new Promise((r) => setTimeout(r, 150));
}
console.log(`Geladen ${raw.size}, ohne Daten: ${missing.join(" ") || "keine"}`);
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
console.log(`  Kosten je Trade: ${mean(base.map((x) => x.costR)).toFixed(3)} R`);
console.log("\nSIGNAL OHNE STOP UND ZIEL"); forward(dev.s, dev.ix, "0000");
console.log("\nVARIANTEN"); for (const r of res) console.log("  " + line(r.v.name, r.trades));
console.log("  " + line("Basis, nur neue Aktien", base.filter((x) => !cfg.universe.includes(x.symbol))));
const best = res.filter((r) => r.trades.length >= 60).sort((a, b) => mean(b.trades.map((x) => x.r)) - mean(a.trades.map((x) => x.r)))[0];
console.log(`\nAUSGEWÄHLT nach der Regel: ${best?.v.name ?? "keine"}`);

if (process.argv.includes("--pruefen") && best) {
  const full = make(cutoff), from = "2023-01-01";
  console.log(`\nPRÜFUNG ab ${from} bis ${cutoff}`);
  for (const v of new Set([VARIANTS[0], best.v])) {
    const x = run(full.s, full.ix, v, from).trades;
    console.log("  " + line(v.name, x));
    for (const y of ["2023", "2024", "2025", "2026"]) console.log("     " + line(y, x.filter((q) => q.entryDate.startsWith(y))));
  }
  console.log("  Signal ohne Stop und Ziel:"); forward(full.s, full.ix, from);
}
