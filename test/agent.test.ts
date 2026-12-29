import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { Bar, Config } from "../src/types.ts";
import { atr, macdHist, rsi, sma } from "../src/indicators.ts";
import { buildSeries, evaluate } from "../src/signals.ts";
import { daysToEarnings, newState, processDay, type Market } from "../src/engine.ts";
import { lastCompleteDay, parseCsv, parseYahoo } from "../src/data.ts";

const cfg: Config = JSON.parse(readFileSync(new URL("../config.json", import.meta.url), "utf8"));

function rng(seed: number) { return () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; }; }
function days(n: number, start = "2020-01-02"): string[] {
  const out: string[] = [];
  for (let t = Date.parse(start); out.length < n; t += 864e5) { const w = new Date(t).getUTCDay(); if (w && w !== 6) out.push(new Date(t).toISOString().slice(0, 10)); }
  return out;
}
function walk(seed: number, n: number): Bar[] {
  const r = rng(seed); let c = 100, vol = 0;
  return days(n).map((d) => {
    vol = 0.9 * vol + (r() - 0.5) * 0.004;
    const o = c * (1 + (r() - 0.5) * 0.01); c = o * (1 + vol + (r() - 0.495) * 0.035);
    return { d, o, h: Math.max(o, c) * (1 + r() * 0.008), l: Math.min(o, c) * (1 - r() * 0.008), c, v: 1e6 * (0.5 + r() * 1.5) };
  });
}
const market = (all: Record<string, Bar[]>): Market => ({ series: new Map(Object.entries(all).map(([k, b]) => [k, buildSeries(k, b)])), usdPerEur: [{ d: "1900-01-01", c: 1.25 }] });

test("Indikatoren mit bekannten Werten", () => {
  assert.deepEqual(sma([1, 2, 3, 4], 2).slice(1), [1.5, 2.5, 3.5]);
  const up = Array.from({ length: 60 }, (_, i) => 100 + i);
  assert.equal(rsi(up)[59], 100);
  assert.ok(Math.abs(rsi(up.map((x, i) => (i % 2 ? 101 : 100)))[14] - 50) < 1e-9);
  assert.ok(Math.abs(atr(up.map((x) => x + 1), up.map((x) => x - 1), up)[59] - 2) < 1e-9);
  assert.ok(Math.abs(macdHist(up)[59]) < 1e-9);
});

test("Kein Blick in die Zukunft: gekürzte Historie ergibt dieselben Signale", () => {
  let found = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const bars = walk(seed, 900), full = buildSeries("X.DE", bars);
    for (let i = 252; i < 900; i++) {
      const e = evaluate(full, i, cfg);
      if (!e.signals.length) continue;
      found++;
      assert.deepEqual(evaluate(buildSeries("X.DE", bars.slice(0, i + 1)), i, cfg), e);
    }
  }
  assert.ok(found > 10, `nur ${found} Signale`);
});

test("Jedes Signal erfüllt CRV, Stop und Regeln beider Strategien", () => {
  const seen = new Set<string>();
  for (let seed = 1; seed <= 40; seed++) {
    const bars = walk(seed, 900), s = buildSeries("X.DE", bars);
    for (let i = 252; i < 900; i++) for (const g of evaluate(s, i, cfg).signals) {
      seen.add(g.strategy);
      assert.ok(g.stop < g.close && g.target > g.close && (g.target - g.close) / (g.close - g.stop) >= 2);
      if (g.strategy === "A_MOMENTUM") {
        assert.ok(g.close > Math.max(...bars.slice(i - 20, i).map((b) => b.h)));
        assert.ok(g.metrics.rsi14 >= 50 && g.metrics.rsi14 <= 72 && g.metrics.volumen_faktor > 1.3 && g.close > g.metrics.sma200);
      } else {
        assert.ok(g.metrics.abstand_52w_hoch_pct >= 15 && g.close > g.metrics.sma20);
        assert.ok(Math.min(...bars.slice(i - 4, i + 1).map((b) => b.l)) > Math.min(...bars.slice(i - 19, i + 1).map((b) => b.l)));
      }
    }
  }
  assert.deepEqual([...seen].sort(), ["A_MOMENTUM", "B_REBOUND"]);
});

test("Depot: Geld geht auf, Limits halten, Feiertagspause wirkt", () => {
  const all = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [i % 2 ? `S${i}` : `S${i}.DE`, walk(i + 100, 1100)]));
  const m = market(all), st = newState(cfg);
  let signals = 0;
  for (const d of days(1100).slice(252)) {
    for (const e of processDay(st, d, m, cfg, {})) if (e.type === "SIGNAL") {
      signals++;
      assert.ok(!(d.slice(5) >= "12-24" || d.slice(5) <= "01-01"));
      assert.ok((e.position as any).risk_eur <= st.equity.at(-1)!.eur * 0.01 + 0.01);
    }
    assert.ok(st.positions.length <= cfg.maxPositions && st.cashEur >= 0);
  }
  assert.ok(signals > 10 && st.trades.length > 10);
  const invested = st.positions.reduce((s, p) => s + p.costEur, 0), pnl = st.trades.reduce((s, t) => s + t.pnlEur, 0);
  assert.ok(Math.abs(cfg.startCapitalEur + pnl - invested - st.cashEur) < 1e-6);
  for (const t of st.trades) assert.ok(t.entryDate <= t.exitDate);
});

test("Kurslücke unter den Stop: Verkauf zur schlechteren Eröffnung", () => {
  const b = (d: string, o: number, h: number, l: number, c: number): Bar => ({ d, o, h, l, c, v: 1e6 });
  const m = market({ "X.DE": [b("2026-03-02", 100, 101, 99, 100), b("2026-03-03", 100, 102, 99, 101), b("2026-03-04", 80, 130, 79, 85)] });
  const st = newState(cfg);
  st.orders.push({ symbol: "X.DE", strategy: "A_MOMENTUM", signalDate: "2026-03-02", stop: 95, target: 120, crv: 4, refClose: 100, refDate: "2026-03-02" });
  processDay(st, "2026-03-03", m, cfg, {});
  assert.equal(st.positions[0].qty, 19); // 100 € Risiko / 5,10 €
  processDay(st, "2026-03-04", m, cfg, {});
  assert.equal(st.trades[0].reason, "STOP_LOSS");
  assert.ok(Math.abs(st.trades[0].exit - 79.92) < 1e-9);
});

test("Zeit-Stopp erinnert genau einmal, Split wird angepasst", () => {
  const ds = days(40), flat = ds.map((d) => ({ d, o: 50, h: 50.5, l: 49.5, c: 50, v: 1e6 }));
  const m = market({ "X.DE": flat }), st = newState(cfg);
  // Position wurde vor einem 2:1-Split zu 100 gekauft, die Quelle liefert jetzt halbierte Kurse.
  st.positions.push({ symbol: "X.DE", strategy: "A_MOMENTUM", entryDate: ds[0], entry: 100, qty: 10, stop: 90, target: 120, costEur: 1001, riskEur: 100, daysHeld: 1, reminded: false, refClose: 100, refDate: ds[0] });
  const ev = ds.slice(1).flatMap((d) => processDay(st, d, m, cfg, {}));
  assert.equal(ev.filter((e) => e.type === "ZEIT_STOPP_ERINNERUNG").length, 1);
  assert.deepEqual([st.positions[0].qty, st.positions[0].stop, st.positions[0].target], [20, 45, 60]);
});

test("Quartalszahlen, Datenformate und Tagesabschluss", () => {
  assert.equal(daysToEarnings({ X: ["2027-01-27"] }, "X", "2027-01-22"), 3);
  assert.equal(daysToEarnings({}, "X", "2027-01-22"), null);
  const y = { chart: { result: [{ meta: { gmtoffset: 3600 }, timestamp: [1767603600, 1767690000], indicators: { quote: [{ open: [1, null], high: [2, null], low: [1, null], close: [2, null], volume: [5, null] }] } }] } };
  assert.deepEqual(parseYahoo(y, "2026-12-31"), [{ d: "2026-01-05", o: 1, h: 2, l: 1, c: 2, v: 5 }]);
  assert.equal(parseCsv("Date,Open,High,Low,Close,Volume\n2026-01-05,1,2,1,2,5\n", "2026-12-31").length, 1);
  assert.equal(lastCompleteDay(new Date("2026-12-29T13:00:00Z")), "2026-12-28");
  assert.equal(lastCompleteDay(new Date("2026-12-29T21:45:00Z")), "2026-12-29");
});
