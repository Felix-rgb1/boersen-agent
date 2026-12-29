import type { AgentEvent, Config, Earnings, Position, Signal, State } from "./types.ts";
import { evaluate, type Series } from "./signals.ts";

export type Market = { series: Map<string, Series>; usdPerEur: { d: string; c: number }[] };

export const newState = (cfg: Config): State => ({ cashEur: cfg.startCapitalEur, lastDate: null, positions: [], orders: [], trades: [], equity: [] });
const currency = (symbol: string) => (symbol.endsWith(".DE") ? "EUR" : "USD");

/** Euro-Wert einer Einheit der Handelswährung, letzter bekannter Kurs bis zum Datum. */
function toEur(m: Market, symbol: string, date: string): number {
  if (currency(symbol) === "EUR") return 1;
  let lo = 0, hi = m.usdPerEur.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (m.usdPerEur[mid].d <= date) lo = mid + 1; else hi = mid; }
  if (lo === 0) throw new Error(`Kein EUR/USD-Kurs für ${date}`);
  return 1 / m.usdPerEur[lo - 1].c;
}

export const inHolidayPause = (d: string) => d.slice(5) >= "12-24" || d.slice(5) <= "01-01";

/** Werktage bis zum nächsten bekannten Termin (Feiertage zählen mit), null = kein Termin hinterlegt. */
export function daysToEarnings(e: Earnings, symbol: string, date: string): number | null {
  const next = (e[symbol] ?? []).filter((x) => x >= date).sort()[0];
  if (!next) return null;
  let n = 0;
  for (let t = Date.parse(date) + 864e5; t <= Date.parse(next); t += 864e5) { const w = new Date(t).getUTCDay(); if (w !== 0 && w !== 6) n++; }
  return n;
}

export function equityEur(st: State, m: Market, date: string): number {
  return st.cashEur + st.positions.reduce((s, p) => s + p.qty * p.refClose * toEur(m, p.symbol, date), 0);
}

function size(equity: number, cash: number, entry: number, stop: number, fx: number, cfg: Config): number {
  const byRisk = (equity * cfg.riskPct) / 100 / ((entry - stop) * fx);
  const byCap = (equity * cfg.maxPositionPct) / 100 / (entry * fx);
  const byCash = (cash - cfg.feeEur) / (entry * fx);
  return Math.max(0, Math.floor(Math.min(byRisk, byCap, byCash)));
}

/** Nach einem Aktiensplit liefert die Datenquelle rückwirkend angepasste Kurse. Bestände werden dann mit angepasst. */
function adjustSplit(x: { symbol: string; stop: number; target: number; refClose: number; refDate: string; entry?: number; qty?: number }, s: Series) {
  const i = s.index.get(x.refDate);
  if (i === undefined) return;
  const f = s.bars[i].c / x.refClose;
  if (Math.abs(f - 1) < 0.15) return;
  x.stop *= f; x.target *= f; x.refClose *= f;
  if (x.entry !== undefined && x.qty !== undefined) { x.entry *= f; x.qty /= f; }
}

/** Verarbeitet genau einen abgeschlossenen Handelstag. Backtest und Spielgeld-Betrieb nutzen dieselbe Funktion. */
export function processDay(st: State, date: string, m: Market, cfg: Config, earnings: Earnings): AgentEvent[] {
  const ev: AgentEvent[] = [];
  const slip = cfg.slippagePct / 100;

  for (const x of [...st.positions, ...st.orders]) { const s = m.series.get(x.symbol); if (s) adjustSplit(x, s); }

  // 1. Signale vom Vortag zur Eröffnung ausführen, bestes CRV zuerst.
  const due = st.orders.filter((o) => m.series.get(o.symbol)?.index.has(date)).sort((x, y) => y.crv - x.crv);
  st.orders = st.orders.filter((o) => !due.includes(o));
  for (const o of due) {
    const s = m.series.get(o.symbol)!, open = s.bars[s.index.get(date)!].o, fx = toEur(m, o.symbol, date);
    const entry = open * (1 + slip);
    const skip = (reason: string) => ev.push({ type: "NICHT_AUSGEFUEHRT", date, symbol: o.symbol, reason });
    if (st.positions.length >= cfg.maxPositions) { skip("maximale Zahl an Positionen erreicht"); continue; }
    if (entry <= o.stop || (o.target - entry) / (entry - o.stop) < cfg.minCrv) { skip("Eröffnungskurs macht das CRV zu schlecht"); continue; }
    const qty = size(equityEur(st, m, date), st.cashEur, entry, o.stop, fx, cfg);
    if (qty < 1) { skip("Kapital reicht nicht für eine Aktie"); continue; }
    const costEur = qty * entry * fx + cfg.feeEur;
    st.cashEur -= costEur;
    st.positions.push({
      symbol: o.symbol, strategy: o.strategy, entryDate: date, entry, qty, stop: o.stop, target: o.target, costEur,
      riskEur: qty * (entry - o.stop) * fx, daysHeld: 0, reminded: false, refClose: entry, refDate: date,
    });
    ev.push({ type: "SPIELGELD_KAUF", date, symbol: o.symbol, strategy: o.strategy, entry, qty, stop: o.stop, target: o.target });
  }

  // 2. Offene Positionen prüfen. Treffen Stop und Ziel am selben Tag, zählt der Stop (vorsichtige Annahme).
  const close = (p: Position, exit: number, reason: string) => {
    const proceeds = p.qty * exit * toEur(m, p.symbol, date) - cfg.feeEur, pnlEur = proceeds - p.costEur;
    st.cashEur += proceeds;
    st.trades.push({ symbol: p.symbol, strategy: p.strategy, entryDate: p.entryDate, exitDate: date, entry: p.entry, exit, qty: p.qty, pnlEur, r: pnlEur / p.riskEur, reason, daysHeld: p.daysHeld });
    ev.push({ type: "SPIELGELD_VERKAUF", date, symbol: p.symbol, reason, exit, pnlEur });
  };
  st.positions = st.positions.filter((p) => {
    const s = m.series.get(p.symbol), i = s?.index.get(date);
    if (!s || i === undefined) return true;
    const t = s.bars[i];
    p.daysHeld++;
    if (t.l <= p.stop) { close(p, Math.min(t.o, p.stop) * (1 - slip), "STOP_LOSS"); return false; }
    if (t.h >= p.target) { close(p, Math.max(t.o, p.target), "ZIEL"); return false; }
    p.refClose = t.c; p.refDate = date;
    const gain = (t.c / p.entry - 1) * 100;
    if (p.daysHeld >= cfg.timeStopDays && gain < cfg.timeStopMinGainPct && !p.reminded) {
      if (cfg.timeStopAction === "close") { close(p, t.c * (1 - slip), "ZEIT_STOPP"); return false; }
      p.reminded = true;
      ev.push({ type: "ZEIT_STOPP_ERINNERUNG", date, symbol: p.symbol, daysHeld: p.daysHeld, gainPct: gain, text: "Totes Kapital? Position überprüfen." });
    }
    return true;
  });

  // 3. Neue Signale zum Schlusskurs suchen.
  const equity = equityEur(st, m, date);
  for (const s of m.series.values()) {
    const i = s.index.get(date);
    if (i === undefined || st.positions.some((p) => p.symbol === s.symbol) || st.orders.some((o) => o.symbol === s.symbol)) continue;
    const { signals, rejected } = evaluate(s, i, cfg);
    for (const r of rejected) ev.push({ type: "VERWORFEN", date, symbol: s.symbol, ...r });
    const sig = signals.sort((x, y) => y.crv - x.crv)[0];
    if (!sig) continue;
    const dte = daysToEarnings(earnings, s.symbol, date);
    const near = dte !== null && dte < cfg.earningsDays;
    const blocked = inHolidayPause(date) ? "Pause zwischen den Jahren" : near && cfg.earningsMode === "block" ? `Quartalszahlen in ${dte} Handelstagen` : null;
    if (blocked) { ev.push({ type: "NO_TRADE", date, symbol: s.symbol, strategy: sig.strategy, reason: blocked }); continue; }
    const warnings: string[] = [];
    if (dte === null) warnings.push("Kein Termin für Quartalszahlen hinterlegt, bitte selbst prüfen");
    if (near) warnings.push(`Quartalszahlen in ${dte} Handelstagen: Risiko einer Kurslücke`);
    ev.push(alertFor(sig, equity, toEur(m, s.symbol, date), cfg, warnings));
    st.orders.push({ symbol: s.symbol, strategy: sig.strategy, signalDate: date, stop: sig.stop, target: sig.target, crv: sig.crv, refClose: sig.close, refDate: date });
  }
  st.equity.push({ d: date, eur: equity });
  st.lastDate = date;
  return ev;
}

const round = (x: number, n = 2) => Number(x.toFixed(n));

function alertFor(s: Signal, equity: number, fx: number, cfg: Config, warnings: string[]): AgentEvent {
  const qty = size(equity, Infinity, s.close, s.stop, fx, cfg);
  return {
    type: "SIGNAL", date: s.date, symbol: s.symbol, strategy: s.strategy, currency: currency(s.symbol), mode: "SPIELGELD",
    entry: round(s.close), stop_loss: round(s.stop), target: round(s.target), target_basis: s.targetBasis, crv: round(s.crv),
    position: { qty, value_eur: round(qty * s.close * fx), risk_eur: round(qty * (s.close - s.stop) * fx), risk_pct_max: cfg.riskPct },
    checks: s.checks, metrics: Object.fromEntries(Object.entries(s.metrics).map(([k, v]) => [k, round(v)])), warnings,
    note: "Regel erfüllt, keine Kaufempfehlung.",
  };
}
