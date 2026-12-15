import { corsOptions } from "@/lib/cors";
import { env } from "@/lib/env";
import { NextResponse } from "next/server";
import { findAvailableDates, type PreferredWindow } from "@/lib/scheduler";

// Read-only. The earliest date with a free 60-minute design visit, checked from the home base, for the
// "Next free design visit: Tue 9 Dec" line on landing page D. It books nothing and writes nothing.
// Cached at Vercel's edge for 24 hours (Brandon, 15 Dec 2026: once a day), so visitors share one result
// instead of each running a search. It was 30 min, which cost up to 48 full date searches of TomTom a day.
// The real calendar later checks the visitor's own address, so a far address may get a later first day.

export const OPTIONS = corsOptions;
export const maxDuration = 30;

const WINDOWS: PreferredWindow[] = ["morning", "afternoon", "evening"];

export async function GET() {
  try {
    const home = { lat: env.homeBaseLat, lng: env.homeBaseLng };
    const firsts = await Promise.all(
      WINDOWS.map((w) => findAvailableDates(home, 60, w, undefined, 1).then((d) => d[0] ?? null).catch(() => null)),
    );
    const date = firsts.filter((d): d is string => !!d).sort()[0] ?? null;
    // Public and read-only, so any origin may read it. One fixed CORS header, because the edge cache
    // keeps a single copy for every visitor (a per-origin header would be cached for the wrong origin).
    return NextResponse.json(
      { date },
      {
        headers: {
          "Cache-Control": "public, max-age=0, s-maxage=86400, stale-while-revalidate=3600",
          "Access-Control-Allow-Origin": "*",
        },
      },
    );
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Unexpected error" },
      { status: 500, headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" } },
    );
  }
}
