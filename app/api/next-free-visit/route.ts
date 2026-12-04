import { corsOptions } from "@/lib/cors";
import { env } from "@/lib/env";
import { jsonError, jsonOk } from "@/lib/http";
import { findAvailableDates, type PreferredWindow } from "@/lib/scheduler";

// Read-only. The earliest date with a free 60-minute design visit, checked from the home base, for the
// "Next free design visit: Tue 9 Dec" line on landing page D. It books nothing and writes nothing.
// Cached at Vercel's edge for 30 minutes, so visitors share one result instead of each running a search.
// The real calendar later checks the visitor's own address, so a far address may get a later first day.

export const OPTIONS = corsOptions;
export const maxDuration = 30;

const WINDOWS: PreferredWindow[] = ["morning", "afternoon", "evening"];

export async function GET(request: Request) {
  try {
    const home = { lat: env.homeBaseLat, lng: env.homeBaseLng };
    const firsts = await Promise.all(
      WINDOWS.map((w) => findAvailableDates(home, 60, w, undefined, 1).then((d) => d[0] ?? null).catch(() => null)),
    );
    const date = firsts.filter((d): d is string => !!d).sort()[0] ?? null;
    return jsonOk({ date }, request, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=1800, stale-while-revalidate=3600" },
    });
  } catch (error) {
    return jsonError(error instanceof Error ? error.message : "Unexpected error", request, 500);
  }
}
