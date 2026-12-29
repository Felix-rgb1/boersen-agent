export type Bar = { d: string; o: number; h: number; l: number; c: number; v: number };
export type Config = {
  source: "yahoo" | "csv"; startCapitalEur: number; riskPct: number; maxPositions: number; maxPositionPct: number;
  feeEur: number; slippagePct: number; minTurnover: number; earningsMode: "block" | "warn"; earningsDays: number;
  minCrv: number; stopMode: "atr" | "swing"; atrMult: number; swingDays: number; breakoutVolume: number;
  rsiMin: number; rsiMax: number; reboundDrawdownPct: number; timeStopDays: number; timeStopMinGainPct: number;
  timeStopAction: "remind" | "close"; pivotDays: number; backtestRange: string; universe: string[];
};
export type Earnings = Record<string, string[]>;
export type Strategy = "A_MOMENTUM" | "B_REBOUND";
export type Signal = {
  symbol: string; strategy: Strategy; date: string; close: number; stop: number; target: number;
  targetBasis: string; crv: number; checks: Record<string, boolean>; metrics: Record<string, number>;
};
export type Order = { symbol: string; strategy: Strategy; signalDate: string; stop: number; target: number; crv: number; refClose: number; refDate: string };
export type Position = {
  symbol: string; strategy: Strategy; entryDate: string; entry: number; qty: number; stop: number; target: number;
  costEur: number; riskEur: number; daysHeld: number; reminded: boolean; refClose: number; refDate: string;
};
export type Trade = {
  symbol: string; strategy: Strategy; entryDate: string; exitDate: string; entry: number; exit: number; qty: number;
  pnlEur: number; r: number; reason: string; daysHeld: number;
};
export type State = {
  cashEur: number; lastDate: string | null; positions: Position[]; orders: Order[]; trades: Trade[];
  equity: { d: string; eur: number }[];
};
export type AgentEvent = { type: string; date: string; symbol: string; [k: string]: unknown };
