// Alle Funktionen liefern pro Tag einen Wert, der nur Daten bis zu diesem Tag nutzt. NaN = noch zu wenig Historie.
export function sma(x: number[], n: number): number[] {
  const out = new Array(x.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i];
    if (i >= n) sum -= x[i - n];
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(x: number[], n: number): number[] {
  const out = new Array(x.length).fill(NaN);
  const start = x.findIndex((v) => !Number.isNaN(v));
  if (start < 0 || x.length < start + n) return out;
  let prev = 0;
  for (let i = start; i < start + n; i++) prev += x[i] / n;
  out[start + n - 1] = prev;
  const k = 2 / (n + 1);
  for (let i = start + n; i < x.length; i++) out[i] = prev = x[i] * k + prev * (1 - k);
  return out;
}

export function rsi(c: number[], n = 14): number[] {
  const out = new Array(c.length).fill(NaN);
  let up = 0, down = 0;
  for (let i = 1; i < c.length; i++) {
    const g = Math.max(c[i] - c[i - 1], 0), l = Math.max(c[i - 1] - c[i], 0);
    if (i <= n) { up += g / n; down += l / n; }
    else { up = (up * (n - 1) + g) / n; down = (down * (n - 1) + l) / n; }
    if (i >= n) out[i] = up + down === 0 ? 50 : (100 * up) / (up + down);
  }
  return out;
}

export function atr(h: number[], l: number[], c: number[], n = 14): number[] {
  const out = new Array(c.length).fill(NaN);
  let a = 0;
  for (let i = 1; i < c.length; i++) {
    const tr = Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    a = i <= n ? a + tr / n : (a * (n - 1) + tr) / n;
    if (i >= n) out[i] = a;
  }
  return out;
}

export function macdHist(c: number[]): number[] {
  const fast = ema(c, 12), slow = ema(c, 26);
  const line = c.map((_, i) => fast[i] - slow[i]);
  const signal = ema(line, 9);
  return line.map((v, i) => v - signal[i]);
}
