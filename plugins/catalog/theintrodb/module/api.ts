/** Client for https://api.theintrodb.org (v4). No auth for GET /media. */

export type IntroDbSegmentKind = "intro" | "recap" | "credits" | "preview";

export interface IntroDbRawSegment {
  start_ms: number | null;
  end_ms: number | null;
}

export interface IntroDbMediaResponse {
  tvdb_id?: number;
  type?: "movie" | "tv";
  season?: number;
  episode?: number;
  intro?: IntroDbRawSegment[];
  recap?: IntroDbRawSegment[];
  credits?: IntroDbRawSegment[];
  preview?: IntroDbRawSegment[];
  error?: string;
  code?: string;
}

export interface SkipSegment {
  kind: IntroDbSegmentKind;
  /** Inclusive start in seconds (0 when API sends null). */
  startSec: number;
  /** Exclusive end in seconds; null means “to end of media”. */
  endSec: number | null;
}

export interface SkipSegments {
  intro: SkipSegment[];
  recap: SkipSegment[];
  credits: SkipSegment[];
  preview: SkipSegment[];
}

const API_BASE = "https://api.theintrodb.org/v4";

function msToSec(ms: number | null | undefined, fallback: number): number {
  if (ms == null || !Number.isFinite(ms)) return fallback;
  return Math.max(0, ms / 1000);
}

function normalizeSegments(
  kind: IntroDbSegmentKind,
  rows: IntroDbRawSegment[] | undefined
): SkipSegment[] {
  if (!Array.isArray(rows) || !rows.length) return [];
  return rows
    .map((row) => {
      const startSec = msToSec(row.start_ms, 0);
      const endSec =
        row.end_ms == null || !Number.isFinite(row.end_ms)
          ? null
          : Math.max(0, row.end_ms / 1000);
      if (endSec != null && endSec <= startSec) return null;
      return { kind, startSec, endSec } satisfies SkipSegment;
    })
    .filter((s): s is SkipSegment => !!s);
}

export function emptySkipSegments(): SkipSegments {
  return { intro: [], recap: [], credits: [], preview: [] };
}

export function parseIntroDbMedia(data: IntroDbMediaResponse): SkipSegments {
  return {
    intro: normalizeSegments("intro", data.intro),
    recap: normalizeSegments("recap", data.recap),
    credits: normalizeSegments("credits", data.credits),
    preview: normalizeSegments("preview", data.preview),
  };
}

export async function fetchIntroDbMedia(opts: {
  media: "movie" | "tv";
  tmdbId: number;
  season?: number;
  episode?: number;
  durationMs?: number;
  signal?: AbortSignal;
}): Promise<SkipSegments | null> {
  const id = Math.floor(Number(opts.tmdbId));
  if (!Number.isFinite(id) || id <= 0) return null;

  const qs = new URLSearchParams();
  qs.set("tmdb_id", String(id));
  // type is optional on GET /media (inferred from season/episode) but keep it
  // explicit for proxies / older caches that still expect the field.
  qs.set("type", opts.media === "tv" ? "tv" : "movie");
  if (opts.media === "tv") {
    qs.set("season", String(Math.max(1, Math.floor(opts.season || 1))));
    qs.set("episode", String(Math.max(1, Math.floor(opts.episode || 1))));
  }
  if (
    opts.durationMs != null &&
    Number.isFinite(opts.durationMs) &&
    opts.durationMs >= 300_000
  ) {
    qs.set("duration_ms", String(Math.floor(opts.durationMs)));
  }

  const res = await fetch(`${API_BASE}/media?${qs}`, {
    method: "GET",
    headers: { Accept: "application/json" },
    signal: opts.signal,
    cache: "no-store",
  });

  if (res.status === 404) return emptySkipSegments();
  if (!res.ok) return null;

  const data = (await res.json()) as IntroDbMediaResponse;
  if (data?.error) return emptySkipSegments();
  return parseIntroDbMedia(data);
}

/**
 * Pick the skip action that should be offered at `currentSec`.
 * Intro/recap win early; credits win near the end (“item done”).
 */
export function activeSkipAction(
  segments: SkipSegments | null | undefined,
  currentSec: number,
  durationSec: number
): { kind: IntroDbSegmentKind; label: string; seekTo: number } | null {
  if (!segments || !Number.isFinite(currentSec) || currentSec < 0) return null;
  const t = currentSec;
  const dur = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;

  const inRange = (s: SkipSegment) => {
    if (t + 0.35 < s.startSec) return false;
    if (s.endSec == null) return true;
    return t + 0.6 < s.endSec;
  };

  for (const s of segments.intro) {
    if (inRange(s) && s.endSec != null) {
      return { kind: "intro", label: "Skip Intro", seekTo: s.endSec };
    }
  }
  for (const s of segments.recap) {
    if (inRange(s) && s.endSec != null) {
      return { kind: "recap", label: "Skip Recap", seekTo: s.endSec };
    }
  }
  for (const s of segments.credits) {
    if (!inRange(s)) continue;
    const seekTo =
      s.endSec != null
        ? s.endSec
        : dur > 0
          ? Math.max(s.startSec, dur - 0.5)
          : s.startSec;
    return {
      kind: "credits",
      label: "Skip Credits",
      seekTo,
    };
  }
  return null;
}
