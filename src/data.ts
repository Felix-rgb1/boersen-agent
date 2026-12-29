import { existsSync, readFileSync } from "node:fs";
import type { Bar } from "./types.ts";

const valid = (b: Bar) => [b.o, b.h, b.l, b.c].every((x) => Number.isFinite(x) && x > 0) && Number.isFinite(b.v);

/** Inoffizielle Yahoo-Schnittstelle: kostenlos, ohne Schlüssel, aber ohne Garantie. */
export function parseYahoo(json: any, cutoff: string): Bar[] {
  const r = json?.chart?.result?.[0];
  if (!r?.timestamp) throw new Error(json?.chart?.error?.description ?? "keine Kursdaten in der Antwort");
  const q = r.indicators.quote[0], off = r.meta.gmtoffset ?? 0;
  const byDate = new Map<string, Bar>();
  r.timestamp.forEach((ts: number, i: number) => {
    const n = (x: unknown) => (typeof x === "number" ? x : NaN);
    const b = { d: new Date((ts + off) * 1000).toISOString().slice(0, 10), o: n(q.open[i]), h: n(q.high[i]), l: n(q.low[i]), c: n(q.close[i]), v: n(q.volume[i]) };
    if (valid(b) && b.d <= cutoff) byDate.set(b.d, b);
  });
  return [...byDate.values()].sort((a, b) => (a.d < b.d ? -1 : 1));
}

/** CSV mit Kopfzeile Date,Open,High,Low,Close,Volume und Datum als JJJJ-MM-TT. */
export function parseCsv(text: string, cutoff: string): Bar[] {
  return text.trim().split(/\r?\n/).slice(1).map((line) => {
    const [d, o, h, l, c, v] = line.split(",");
    return { d, o: +o, h: +h, l: +l, c: +c, v: +(v ?? 0) };
  }).filter((b) => /^\d{4}-\d\d-\d\d$/.test(b.d) && valid(b) && b.d <= cutoff).sort((a, b) => (a.d < b.d ? -1 : 1));
}

export async function loadBars(symbol: string, source: "yahoo" | "csv", range: string, cutoff: string): Promise<Bar[]> {
  if (source === "csv") {
    const file = `data/${symbol}.csv`;
    if (!existsSync(file)) throw new Error(`${file} fehlt`);
    return parseCsv(readFileSync(file, "utf8"), cutoff);
  }
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=1d`;
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseYahoo(await res.json(), cutoff);
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

/** Letzter Tag, an dem Xetra und die US-Börsen sicher geschlossen haben. Halbe Tageskerzen lösen so nie ein Signal aus. */
export function lastCompleteDay(now = new Date()): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  const today = `${p.year}-${p.month}-${p.day}`;
  if (`${p.hour}:${p.minute}` >= "22:30") return today;
  return new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10);
}
