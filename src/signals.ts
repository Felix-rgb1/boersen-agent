import type { Bar, Config, Signal, Strategy } from "./types.ts";
import { atr, macdHist, rsi, sma } from "./indicators.ts";

export type Series = {
  symbol: string; bars: Bar[]; index: Map<string, number>;
  sma20: number[]; sma50: number[]; sma200: number[]; rsi14: number[]; atr14: number[]; hist: number[];
  avgVol: number[]; avgTurnover: number[];
};

export function buildSeries(symbol: string, bars: Bar[]): Series {
  const c = bars.map((b) => b.c), v = bars.map((b) => b.v);
  return {
    symbol, bars, index: new Map(bars.map((b, i) => [b.d, i])),
    sma20: sma(c, 20), sma50: sma(c, 50), sma200: sma(c, 200), rsi14: rsi(c),
    atr14: atr(bars.map((b) => b.h), bars.map((b) => b.l), c), hist: macdHist(c),
    avgVol: sma(v, 20), avgTurnover: sma(bars.map((b) => b.c * b.v), 20),
  };
}

const YEAR = 252;
const maxHigh = (b: Bar[], from: number, to: number) => { let m = -Infinity; for (let i = from; i <= to; i++) m = Math.max(m, b[i].h); return m; };
const minLow = (b: Bar[], from: number, to: number) => { let m = Infinity; for (let i = from; i <= to; i++) m = Math.min(m, b[i].l); return m; };

/** Nächster Widerstand: tiefstes markantes Zwischenhoch über dem Kurs (n Tage davor und danach kein höheres Hoch). */
function resistance(b: Bar[], i: number, n: number): number | null {
  let best: number | null = null;
  for (let k = Math.max(n, i - YEAR + 1); k <= i - n; k++) {
    const h = b[k].h;
    if (h > b[i].c && (best === null || h < best) && maxHigh(b, k - n, k + n) === h) best = h;
  }
  return best;
}

/** Prüft beide Strategien zum Schlusskurs von Tag i. Nutzt ausschließlich Daten bis einschließlich Tag i. */
export function evaluate(s: Series, i: number, cfg: Config): { signals: Signal[]; rejected: { strategy: Strategy; reason: string }[] } {
  const signals: Signal[] = [], rejected: { strategy: Strategy; reason: string }[] = [];
  if (i < YEAR) return { signals, rejected };
  const b = s.bars, t = b[i];
  // Durchschnitte bis gestern, damit der Ausbruchstag seinen eigenen Vergleichswert nicht anhebt.
  if (s.avgTurnover[i - 1] < cfg.minTurnover) return { signals, rejected };

  const high20 = maxHigh(b, i - 20, i - 1);
  const low20 = minLow(b, i - 19, i);
  const high52 = maxHigh(b, i - YEAR + 1, i);
  const volRatio = t.v / s.avgVol[i - 1];
  const drawdown = (1 - t.c / high52) * 100;
  let reclaimed = false;
  for (let k = i - 5; k < i; k++) if (b[k].c < s.sma200[k]) reclaimed = true;

  const a = {
    trend: t.c > s.sma200[i] && (s.sma50[i] > s.sma200[i] || reclaimed),
    ausbruch_20_tage_hoch: t.c > high20,
    volumen: volRatio > cfg.breakoutVolume,
    rsi_im_bereich: s.rsi14[i] >= cfg.rsiMin && s.rsi14[i] <= cfg.rsiMax,
  };
  const r = {
    abstand_52w_hoch: drawdown >= cfg.reboundDrawdownPct,
    kein_neues_tief_10_tage: minLow(b, i - 9, i) > minLow(b, i - 19, i - 10),
    ueber_sma20: t.c > s.sma20[i],
    macd_dreht: s.hist[i] > 0 && s.hist[i - 1] <= 0,
  };

  const stop = cfg.stopMode === "atr" ? t.c - cfg.atrMult * s.atr14[i] : minLow(b, i - cfg.swingDays + 1, i);
  const metrics = {
    rsi14: s.rsi14[i], atr14: s.atr14[i], volumen_faktor: volRatio, sma20: s.sma20[i], sma50: s.sma50[i], sma200: s.sma200[i],
    abstand_52w_hoch_pct: drawdown,
  };
  for (const [strategy, checks] of [["A_MOMENTUM", a], ["B_REBOUND", r]] as [Strategy, Record<string, boolean>][]) {
    if (!Object.values(checks).every(Boolean)) continue;
    let target = resistance(b, i, cfg.pivotDays), targetBasis = "naechster_widerstand";
    if (target === null) {
      if (strategy === "B_REBOUND") { target = high52; targetBasis = "52_wochen_hoch"; }
      else { target = high20 + (high20 - low20); targetBasis = "hoehe_der_20_tage_spanne"; }
    }
    const crv = (target - t.c) / (t.c - stop);
    if (!(t.c > stop) || !(stop > 0) || !(crv >= cfg.minCrv)) { rejected.push({ strategy, reason: `CRV ${crv.toFixed(2)} unter ${cfg.minCrv}` }); continue; }
    signals.push({ symbol: s.symbol, strategy, date: t.d, close: t.c, stop, target, targetBasis, crv, checks, metrics });
  }
  return { signals, rejected };
}
