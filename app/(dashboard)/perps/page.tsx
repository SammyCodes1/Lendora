"use client";

import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight, LineChart, Search } from "lucide-react";
import { PageHeader } from "@/components/layout/PageHeader";
import { PageTransition } from "@/components/layout/PageTransition";
import { GlassCard } from "@/components/ui/GlassCard";
import {
  extendedTradeUrl,
  formatPercent,
  formatPrice,
  formatUsd,
  type ExtendedMarket,
} from "@/lib/extendedMarkets";

export default function PerpsPage() {
  const [markets, setMarkets] = useState<ExtendedMarket[]>([]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const response = await fetch("/api/perps/markets");
        const payload = (await response.json()) as {
          markets?: ExtendedMarket[];
          error?: string;
        };
        if (!response.ok || !payload.markets) {
          throw new Error(payload.error || "Extended market data is unavailable.");
        }
        if (!cancelled) setMarkets(payload.markets);
      } catch (caught) {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : "Extended market data is unavailable.");
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, []);

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return markets;
    return markets.filter((market) =>
      `${market.uiName} ${market.assetName} ${market.category}`.toLowerCase().includes(needle),
    );
  }, [markets, query]);

  return (
    <PageTransition>
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 pb-12 sm:px-6 lg:px-8">
        <PageHeader
          icon={<LineChart />}
          title="Perps"
          description="Lendora's own vault is a single BTC-USD market: USDC margin, 3x max, and the vault takes the other side. Extended markets below are separate. Neither is lending collateral."
        />

        <GlassCard className="p-4 sm:p-5">
          <p className="text-[10px] font-semibold uppercase tracking-[0.14em] text-white/35">Lendora vault</p>
          <h2 className="mt-1 text-lg font-semibold text-white">BTC-USD · 3x · USDC</h2>
          <p className="mt-2 max-w-3xl text-sm leading-6 text-white/55">
            One isolated contract. Liquidity providers deposit USDC and take the other side of every trade. Traders post USDC margin at 1x to 3x. The open and close fee is 0.05% and goes to an insurance fund. Funding is hourly and crowded longs pay. A position can be liquidated once equity falls below 10% of notional. Leverage can liquidate the margin to zero. This contract is tested and not deployed on Arc yet.
          </p>
        </GlassCard>

        <GlassCard className="p-4 sm:p-5">
          <label className="flex items-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2">
            <Search className="h-4 w-4 text-white/40" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search BTC, ETH, EUR…"
              className="w-full bg-transparent text-sm text-white outline-none placeholder:text-white/30"
            />
          </label>

          {error ? (
            <div role="alert" className="mt-4 rounded-xl border border-red-400/20 bg-red-400/[0.07] px-4 py-3 text-sm text-red-100">
              {error}{" "}
              <a className="underline" href="https://app.extended.exchange" target="_blank" rel="noreferrer">
                Open Extended
              </a>
            </div>
          ) : null}

          <div className="mt-4 overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="text-[11px] uppercase tracking-wider text-white/40">
                <tr>
                  <th className="px-3 py-2 font-medium">Market</th>
                  <th className="px-3 py-2 font-medium">Mark</th>
                  <th className="px-3 py-2 font-medium">24h</th>
                  <th className="px-3 py-2 font-medium">Funding</th>
                  <th className="px-3 py-2 font-medium">Open interest</th>
                  <th className="px-3 py-2 font-medium">Max</th>
                  <th className="px-3 py-2 font-medium">Volume</th>
                  <th className="px-3 py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {loading
                  ? Array.from({ length: 6 }).map((_, index) => (
                      <tr key={index} className="border-t border-white/[0.06]">
                        <td className="px-3 py-3" colSpan={8}>
                          <div className="h-5 animate-pulse rounded bg-white/[0.05]" />
                        </td>
                      </tr>
                    ))
                  : visible.map((market) => (
                      <tr key={market.name} className="border-t border-white/[0.06]">
                        <td className="px-3 py-3">
                          <p className="font-medium text-white">{market.uiName}</p>
                          <p className="text-[11px] text-white/40">{market.category}</p>
                        </td>
                        <td className="px-3 py-3 font-mono text-white">{formatPrice(market.markPrice)}</td>
                        <td className={`px-3 py-3 font-mono ${(market.dailyChange ?? 0) >= 0 ? "text-emerald-300" : "text-red-300"}`}>
                          {formatPercent(market.dailyChange)}
                        </td>
                        <td className="px-3 py-3 font-mono text-white/80">{formatPercent(market.fundingRate)}</td>
                        <td className="px-3 py-3 font-mono text-white/80">
                          {market.openInterestUsd === null ? "—" : formatUsd(market.openInterestUsd)}
                        </td>
                        <td className="px-3 py-3 font-mono text-white/80">
                          {market.maxLeverage === null ? "—" : `${market.maxLeverage}x`}
                        </td>
                        <td className="px-3 py-3 font-mono text-white/80">{formatUsd(market.dailyVolumeUsd)}</td>
                        <td className="px-3 py-3 text-right">
                          <a
                            href={extendedTradeUrl(market.name)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-lg border border-white/15 px-2.5 py-1.5 text-xs text-white/80 hover:bg-white/[0.06] hover:text-white"
                          >
                            Trade on Extended
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </a>
                        </td>
                      </tr>
                    ))}
              </tbody>
            </table>
            {!loading && !error && visible.length === 0 ? (
              <p className="px-3 py-6 text-sm text-white/45">No markets match that search.</p>
            ) : null}
          </div>
          <p className="mt-4 text-xs leading-5 text-white/40">
            Positions, margin, funding, and liquidations stay on Extended. A trade opens their screen in a new tab.
          </p>
        </GlassCard>
      </div>
    </PageTransition>
  );
}
