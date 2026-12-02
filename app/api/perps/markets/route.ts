import { NextResponse } from "next/server";
import { parseExtendedMarkets } from "@/lib/extendedMarkets";

const MARKETS_URL = "https://api.starknet.extended.exchange/api/v1/info/markets";

export async function GET() {
  try {
    const response = await fetch(MARKETS_URL, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Lendora/1.0",
      },
      next: { revalidate: 15 },
    });
    if (!response.ok) {
      return NextResponse.json(
        { error: "Extended market data is unavailable." },
        { status: 502 },
      );
    }
    const payload: unknown = await response.json();
    const markets = parseExtendedMarkets(payload);
    if (markets.length === 0) {
      return NextResponse.json(
        { error: "Extended returned no active perpetual markets." },
        { status: 502 },
      );
    }
    return NextResponse.json(
      { markets },
      {
        headers: {
          "Cache-Control": "public, s-maxage=15, stale-while-revalidate=30",
        },
      },
    );
  } catch {
    return NextResponse.json(
      { error: "Extended market data is unavailable." },
      { status: 502 },
    );
  }
}
