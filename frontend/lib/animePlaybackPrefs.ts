/**
 * Shared playback prefs.
 * - `subtitles` → anime stream plugins
 * - `skipIntro` / `skipOutro` → intro-skip companion plugins (e.g. TheIntroDB)
 */

export type AnimePlaybackPrefs = {
  /** Soft-subs on (embed captions toggle when supported). */
  subtitles: boolean;
  /** Auto-jump past intro when marks exist (intro-skip plugins). */
  skipIntro: boolean;
  /** Auto-jump past end credits / outro when marks exist (intro-skip plugins). */
  skipOutro: boolean;
};

const KEY = "oxidesync_anime_playback_prefs";
const EVENT = "oxidesync-anime-playback-prefs";

const DEFAULTS: AnimePlaybackPrefs = {
  subtitles: true,
  skipIntro: false,
  skipOutro: false,
};

function normalize(parsed: Partial<AnimePlaybackPrefs>): AnimePlaybackPrefs {
  return {
    subtitles: parsed.subtitles !== false,
    skipIntro: parsed.skipIntro === true,
    skipOutro: parsed.skipOutro === true,
  };
}

export function getAnimePlaybackPrefs(): AnimePlaybackPrefs {
  if (typeof window === "undefined") return { ...DEFAULTS };
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { ...DEFAULTS };
    return normalize(JSON.parse(raw) as Partial<AnimePlaybackPrefs>);
  } catch {
    return { ...DEFAULTS };
  }
}

export function setAnimePlaybackPrefs(
  patch: Partial<AnimePlaybackPrefs>
): AnimePlaybackPrefs {
  const next = { ...getAnimePlaybackPrefs(), ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  }
  return next;
}

export function subscribeAnimePlaybackPrefs(
  cb: (prefs: AnimePlaybackPrefs) => void
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const onCustom = (e: Event) => {
    const detail = (e as CustomEvent<AnimePlaybackPrefs>).detail;
    cb(detail ?? getAnimePlaybackPrefs());
  };
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) cb(getAnimePlaybackPrefs());
  };
  window.addEventListener(EVENT, onCustom);
  window.addEventListener("storage", onStorage);
  return () => {
    window.removeEventListener(EVENT, onCustom);
    window.removeEventListener("storage", onStorage);
  };
}
