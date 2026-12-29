import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { AgentEvent, Config, Earnings, State } from "./types.ts";
import { buildSeries } from "./signals.ts";
import { equityEur, inHolidayPause, newState, processDay, type Market } from "./engine.ts";
import { lastCompleteDay, loadBars } from "./data.ts";
import { buyAndHold, fmt, maxDrawdown, stats, summary } from "./report.ts";

process.chdir(fileURLToPath(new URL("..", import.meta.url)));
const cfg: Config = JSON.parse(readFileSync("config.json", "utf8"));
const earnings: Earnings = JSON.parse(readFileSync("earnings.json", "utf8"));
const STATE = "state/depot.json", LOG = "state/ereignisse.jsonl";
mkdirSync("state", { recursive: true });
mkdirSync("handy", { recursive: true });

/** Schreibt die Daten für die Handy-Seite (handy/index.html). */
function writePage(st: State) {
  const events: AgentEvent[] = existsSync(LOG) ? readFileSync(LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  writeFileSync("handy/data.json", JSON.stringify({
    updated: new Date().toISOString(), lastDate: st.lastDate, startEur: cfg.startCapitalEur, cashEur: st.cashEur,
    equity: st.equity, positions: st.positions, orders: st.orders, trades: st.trades.slice(-50).reverse(), tradeCount: st.trades.length,
    events: events.filter((e) => e.type !== "VERWORFEN").slice(-40).reverse(), holiday: st.lastDate ? inHolidayPause(st.lastDate) : false,
    repo: process.env.GITHUB_REPOSITORY ?? null,
  }));
}

async function loadMarket(range: string, extra: string[] = []): Promise<Market> {
  const cutoff = lastCompleteDay(), series: Market["series"] = new Map();
  let failed = 0;
  for (const symbol of new Set([...cfg.universe, ...extra])) {
    try {
      const bars = await loadBars(symbol, cfg.source, range, cutoff);
      if (!bars.length) throw new Error("keine Kerzen");
      series.set(symbol, buildSeries(symbol, bars));
    } catch (e) {
      // Ohne Kurse für eine offene Position könnte ein Stop übersehen werden: abbrechen, nichts speichern.
      if (extra.includes(symbol)) throw new Error(`Kurse für offene Position ${symbol} fehlen: ${(e as Error).message}`);
      console.warn(`Übersprungen: ${symbol} (${(e as Error).message})`);
      if (!series.size && ++failed >= 5) throw new Error("Die ersten 5 Abrufe sind fehlgeschlagen. Datenquelle nicht erreichbar oder gesperrt.");
    }
    if (cfg.source === "yahoo") await new Promise((r) => setTimeout(r, 300));
  }
  if (!series.size) throw new Error("Keine einzige Aktie geladen. Internetverbindung und Datenquelle prüfen.");
  const needsUsd = [...series.keys()].some((s) => !s.endsWith(".DE"));
  const usdPerEur = needsUsd ? (await loadBars("EURUSD=X", cfg.source, range, cutoff)).map(({ d, c }) => ({ d, c })) : [{ d: "1900-01-01", c: 1 }];
  if (!usdPerEur.length) throw new Error("EUR/USD-Kurse fehlen");
  return { series, usdPerEur };
}

const allDates = (m: Market) => [...new Set([...m.series.values()].flatMap((s) => s.bars.map((b) => b.d)))].sort();

function describe(e: AgentEvent): string {
  const p = e.position as { qty: number; risk_eur: number } | undefined;
  if (e.type === "SIGNAL") return `SIGNAL ${e.symbol} (${e.strategy}) | Einstieg ca. ${e.entry} ${e.currency} | Stop ${e.stop_loss} | Ziel ${e.target} | CRV ${e.crv} | ${p!.qty} Stück, Risiko ${p!.risk_eur} € | Spielgeld, keine Kaufempfehlung${(e.warnings as string[]).map((w) => `\n   Achtung: ${w}`).join("")}`;
  const { type, date, symbol, ...rest } = e;
  return `${type} ${symbol} ${Object.entries(rest).map(([k, v]) => `${k}=${typeof v === "number" ? v.toFixed(2) : v}`).join(" ")}`;
}

async function notify(events: AgentEvent[]) {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return;
  for (const e of events) {
    try {
      const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content: describe(e).slice(0, 1900), allowed_mentions: { parse: [] } }) });
      if (!res.ok) console.warn(`Discord-Meldung fehlgeschlagen: HTTP ${res.status}`);
    } catch (err) { console.warn(`Discord-Meldung fehlgeschlagen: ${(err as Error).message}`); }
    await new Promise((r) => setTimeout(r, 500));
  }
}

const loadState = (): State => (existsSync(STATE) ? JSON.parse(readFileSync(STATE, "utf8")) : newState(cfg));

async function scan() {
  const st = loadState();
  const m = await loadMarket("5y", [...new Set([...st.positions, ...st.orders].map((x) => x.symbol))]);
  const dates = allDates(m);
  // Verpasste Tage werden nachgeholt, der erste Lauf startet mit dem letzten abgeschlossenen Tag.
  const todo = st.lastDate ? dates.filter((d) => d > st.lastDate!) : dates.slice(-1);
  if (!todo.length) { writePage(st); console.log(`Nichts Neues seit ${st.lastDate}.`); return; }
  const events = todo.flatMap((d) => processDay(st, d, m, cfg, earnings));
  writeFileSync(STATE + ".tmp", JSON.stringify(st, null, 2));
  renameSync(STATE + ".tmp", STATE);
  for (const e of events) appendFileSync(LOG, JSON.stringify(e) + "\n");
  writePage(st);
  const important = events.filter((e) => e.type !== "VERWORFEN");
  console.log(`Geprüft: ${m.series.size} Aktien, ${todo.length} Handelstag(e) bis ${st.lastDate}. Verworfen wegen CRV: ${events.length - important.length}`);
  if (inHolidayPause(st.lastDate!)) console.log("Pause zwischen den Jahren: bis einschließlich 1. Januar keine neuen Signale.");
  console.log(important.length ? important.map(describe).join("\n") : "Keine Signale.");
  console.log(`Depotwert (Spielgeld): ${fmt(equityEur(st, m, st.lastDate!), 2)} €`);
  await notify(important);
}

function status() {
  const st = loadState();
  const eq = st.equity.at(-1)?.eur ?? st.cashEur;
  console.log(`Stand ${st.lastDate ?? "noch kein Lauf"} | Depotwert ${fmt(eq, 2)} € | Bargeld ${fmt(st.cashEur, 2)} € | Start ${cfg.startCapitalEur} €`);
  for (const p of st.positions) console.log(`${p.symbol}: ${p.qty} Stück seit ${p.entryDate}, Einstieg ${p.entry.toFixed(2)}, zuletzt ${p.refClose.toFixed(2)}, Stop ${p.stop.toFixed(2)}, Ziel ${p.target.toFixed(2)}`);
  for (const o of st.orders) console.log(`${o.symbol}: Spielgeld-Kauf zur nächsten Eröffnung geplant`);
  console.log(summary(st));
}

async function backtest() {
  const m = await loadMarket(cfg.backtestRange);
  const dates = allDates(m).slice(252);
  if (!dates.length) throw new Error("Zu wenig Historie: mindestens 253 Handelstage nötig");
  const st = newState(cfg);
  for (const d of dates) processDay(st, d, m, cfg, earnings);
  const eq = st.equity.map((e) => e.eur), hold = buyAndHold(m, dates, cfg.startCapitalEur);
  const pct = (x: number[]) => (x.at(-1)! / cfg.startCapitalEur - 1) * 100;
  console.log(`Backtest ${dates[0]} bis ${dates.at(-1)}, ${m.series.size} Aktien, Start ${cfg.startCapitalEur} €\n`);
  console.log(summary(st));
  console.log(`\nAgent:              ${fmt(pct(eq))} % | größter Rückgang ${fmt(maxDrawdown(eq))} %`);
  console.log(`Kaufen und Halten:  ${fmt(pct(hold))} % | größter Rückgang ${fmt(maxDrawdown(hold))} %`);
  console.log(`Offen am Ende: ${st.positions.length} Position(en), im Depotwert enthalten.`);
  console.log("\nNicht enthalten: Steuern, Dividenden, historische Quartalstermine. Die Aktienliste ist von heute, das schönt beide Ergebnisse.");
  const step = Math.max(1, Math.ceil(dates.length / 260));
  const keep = dates.map((_, i) => i).filter((i) => i % step === 0 || i === dates.length - 1);
  writeFileSync("handy/backtest.json", JSON.stringify({
    from: dates[0], to: dates.at(-1), symbols: m.series.size, agentPct: pct(eq), holdPct: pct(hold), agentDd: maxDrawdown(eq), holdDd: maxDrawdown(hold),
    all: stats(st.trades), a: stats(st.trades.filter((t) => t.strategy === "A_MOMENTUM")), b: stats(st.trades.filter((t) => t.strategy === "B_REBOUND")),
    curve: keep.map((i) => ({ d: dates[i], agent: Math.round(eq[i]), hold: Math.round(hold[i]) })),
  }));
  const head = "symbol,strategy,entryDate,exitDate,entry,exit,qty,pnlEur,r,reason,daysHeld";
  writeFileSync("state/backtest_trades.csv", [head, ...st.trades.map((t) => head.split(",").map((k) => (t as any)[k]).join(","))].join("\n"));
  writeFileSync("state/backtest_depotwert.csv", ["datum,agent,kaufen_und_halten", ...dates.map((d, i) => `${d},${eq[i].toFixed(2)},${hold[i].toFixed(2)}`)].join("\n"));
}

const cmd = process.argv[2];
const run = { scan, status, backtest }[cmd as "scan"];
if (!run) { console.error("Aufruf: npm run scan | status | backtest"); process.exit(1); }
try { await run(); } catch (e) { console.error(`Abbruch: ${(e as Error).message}`); process.exitCode = 1; }
