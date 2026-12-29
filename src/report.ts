import type { State, Trade } from "./types.ts";
import type { Market } from "./engine.ts";

export function stats(trades: Trade[]) {
  const wins = trades.filter((t) => t.pnlEur > 0), sum = (x: Trade[]) => x.reduce((s, t) => s + t.pnlEur, 0);
  const loss = -sum(trades.filter((t) => t.pnlEur <= 0));
  return {
    trades: trades.length, trefferquote: trades.length ? (100 * wins.length) / trades.length : NaN,
    schnittR: trades.length ? trades.reduce((s, t) => s + t.r, 0) / trades.length : NaN,
    profitfaktor: loss > 0 ? sum(wins) / loss : NaN, ergebnisEur: sum(trades),
  };
}

export function maxDrawdown(eq: number[]): number {
  let peak = -Infinity, dd = 0;
  for (const e of eq) { peak = Math.max(peak, e); dd = Math.max(dd, 1 - e / peak); }
  return dd * 100;
}

/** Vergleich: dasselbe Geld zu Beginn gleichmäßig auf alle Aktien der Liste verteilt und nie gehandelt (ohne Gebühren). */
export function buyAndHold(m: Market, dates: string[], capital: number): number[] {
  const list = [...m.series.values()].filter((s) => s.bars[0].d <= dates[0]);
  const last = new Map<string, number>(), first = new Map<string, number>();
  let k = 0, rate = m.usdPerEur[0].c;
  for (const s of list) { let c = s.bars[0].c; for (const b of s.bars) { if (b.d > dates[0]) break; c = b.c; } last.set(s.symbol, c); }
  return dates.map((d) => {
    while (k < m.usdPerEur.length && m.usdPerEur[k].d <= d) rate = m.usdPerEur[k++].c;
    let sum = 0;
    for (const s of list) {
      const i = s.index.get(d);
      if (i !== undefined) last.set(s.symbol, s.bars[i].c);
      const eur = last.get(s.symbol)! / (s.symbol.endsWith(".DE") ? 1 : rate);
      if (!first.has(s.symbol)) first.set(s.symbol, eur);
      sum += eur / first.get(s.symbol)!;
    }
    return (capital * sum) / list.length;
  });
}

const f = (x: number, n = 1) => (Number.isFinite(x) ? x.toFixed(n).replace(".", ",") : "–");
export function statsLine(name: string, t: Trade[]): string {
  const s = stats(t);
  return `${name.padEnd(12)} Trades ${s.trades} | Treffer ${f(s.trefferquote)} % | Schnitt ${f(s.schnittR, 2)} R | Profitfaktor ${f(s.profitfaktor, 2)} | Ergebnis ${f(s.ergebnisEur, 0)} €`;
}
export function summary(st: State): string {
  return [statsLine("Gesamt", st.trades), statsLine("A Momentum", st.trades.filter((t) => t.strategy === "A_MOMENTUM")), statsLine("B Rebound", st.trades.filter((t) => t.strategy === "B_REBOUND"))].join("\n");
}
export { f as fmt };
