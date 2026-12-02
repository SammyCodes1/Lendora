export type ExtendedMarket = {
  name: string;
  uiName: string;
  category: string;
  assetName: string;
  markPrice: number;
  /** Daily change as a fraction. -0.0083 is -0.83%. */
  dailyChange: number | null;
  /** Funding rate as a fraction of position notional. */
  fundingRate: number | null;
  openInterestUsd: number | null;
  maxLeverage: number | null;
  dailyVolumeUsd: number;
};

const EXTENDED_ORIGIN = "https://app.extended.exchange";

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function num(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function parseExtendedMarkets(payload: unknown): ExtendedMarket[] {
  const body = asRecord(payload);
  const rows = Array.isArray(body?.data) ? body.data : [];
  const markets: ExtendedMarket[] = [];

  for (const row of rows) {
    const market = asRecord(row);
    if (!market) continue;
    if (text(market.type) !== "PERPETUAL") continue;
    if (text(market.status) !== "ACTIVE") continue;
    const name = text(market.name);
    const stats = asRecord(market.marketStats);
    const config = asRecord(market.tradingConfig);
    const markPrice = num(stats?.markPrice);
    const dailyVolumeUsd = num(stats?.dailyVolume);
    if (!name || markPrice === null || markPrice <= 0 || dailyVolumeUsd === null) continue;

    markets.push({
      name,
      uiName: text(market.uiName) || name,
      category: text(market.category) || "Market",
      assetName: text(market.assetName) || name,
      markPrice,
      dailyChange: num(stats?.dailyPriceChangePercentage),
      fundingRate: num(stats?.fundingRate),
      openInterestUsd: num(stats?.openInterest),
      maxLeverage: num(config?.maxLeverage),
      dailyVolumeUsd,
    });
  }

  return markets.sort((a, b) => b.dailyVolumeUsd - a.dailyVolumeUsd);
}

export function extendedTradeUrl(marketName: string) {
  return `${EXTENDED_ORIGIN}/perp/${encodeURIComponent(marketName)}`;
}

export function formatUsd(value: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: Math.abs(value) >= 1000 ? "compact" : "standard",
    maximumFractionDigits: Math.abs(value) >= 1000 ? 2 : value >= 1 ? 2 : 4,
  }).format(value);
}

export function formatPrice(value: number) {
  const digits = value >= 1000 ? 2 : value >= 1 ? 4 : 6;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: Math.min(2, digits),
    maximumFractionDigits: digits,
  });
}

export function formatPercent(fraction: number | null) {
  if (fraction === null) return "—";
  const pct = fraction * 100;
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(Math.abs(pct) >= 1 ? 2 : 4)}%`;
}
