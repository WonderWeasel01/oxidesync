"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { AppLink } from "@/components/AppLink";
import { FloatingPlayerShell } from "@/components/FloatingPlayerShell";
import { GenericEmbedPlayer } from "@/components/GenericEmbedPlayer";
import { PartyCatalogOverlay } from "@/components/PartyCatalogOverlay";
import { PrivacyReferrerGuard } from "@/components/PrivacyReferrerGuard";
import { PlayerOverlay } from "@/components/PlayerOverlay";
import { SkipSegmentButton } from "@/components/SkipSegmentButton";
import { NextEpisodeCountdown } from "@/components/solo/NextEpisodeCountdown";
import { SoloTvPlayer } from "@/components/solo/SoloTvPlayer";
import { SoloWatchExtras } from "@/components/solo/SoloWatchControls";
import { useSkipSegments } from "@/hooks/useSkipSegments";
import {
  fetchCatalogDetail,
  fetchTvSeason,
  soloWatchPath,
  type CatalogItem,
  type CatalogMediaType,
} from "@/lib/catalog";
import { isDesktopApp } from "@/lib/desktop";
import { setDesktopWatchFullscreen } from "@/lib/desktopWindow";
import type { EmbedPlayerHandle } from "@/lib/embedPlayer";
import {
  exitDocumentFullscreen,
  getFullscreenElement,
  onFullscreenChange,
  requestElementFullscreen,
} from "@/lib/fullscreen";
import { navigateToHome, navigateToSoloWatch } from "@/lib/navigate";
import { withTvParam } from "@/lib/webos";
import type { LayoutToggleMode, PlayerLayoutMode } from "@/lib/playerLayout";
import { toggleLayoutMode } from "@/lib/playerLayout";
import {
  getActivePluginPreferredServer,
  getPreferredPlayPluginForTitle,
  getStreamPluginPlayer,
  resolveActivePlay,
  subscribeActivePluginServer,
  subscribePluginHost,
  type PlayContentKind,
} from "@/lib/plugins";
import { loadPlayerVolume, savePlayerVolume } from "@/lib/playerVolume";
import {
  detectReleaseTagPreferWarn,
  type ReleaseTag,
} from "@/lib/releaseType";
import {
  getContinueWatching,
  upsertContinueWatching,
} from "@/lib/soloContinueWatching";
import { markEpisodeWatched } from "@/lib/soloEpisodeWatch";
import {
  resolveNextEpisode,
  type NextEpisodeRef,
} from "@/lib/soloNextEpisode";
import { sendTvRemote } from "@/lib/tvRemote";
import { useHasStreamPlayback } from "@/hooks/useStreamPlugin";
import { useTvMode } from "@/hooks/useTvMode";

function parseSoloWatchRoute(): {
  media: CatalogMediaType | null;
  id: number | null;
  season: number;
  episode: number;
  t: number;
  contentKind: PlayContentKind | null;
} {
  if (typeof window === "undefined") {
    return {
      media: null,
      id: null,
      season: 1,
      episode: 1,
      t: 0,
      contentKind: null,
    };
  }
  const match = window.location.pathname.match(
    /\/solo\/watch\/(movie|tv)\/(\d+)/i
  );
  const params = new URLSearchParams(window.location.search);
  const qMedia = params.get("media")?.toLowerCase();
  const qId = params.get("id");
  const mediaFromQuery =
    qMedia === "movie" || qMedia === "tv" ? (qMedia as CatalogMediaType) : null;
  const contentRaw = params.get("content")?.toLowerCase();
  const contentKind: PlayContentKind | null =
    contentRaw === "anime" || contentRaw === "general" ? contentRaw : null;
  return {
    media:
      (match?.[1]?.toLowerCase() as CatalogMediaType | undefined) ??
      mediaFromQuery,
    id: match?.[2]
      ? Number(match[2])
      : qId
        ? Number(qId)
        : null,
    season: Number(params.get("s") || 1) || 1,
    episode: Number(params.get("e") || 1) || 1,
    t: Number(params.get("t") || 0) || 0,
    contentKind,
  };
}

export default function SoloWatchPage() {
  const tv = useTvMode();
  const desktop =
    !tv && (isDesktopApp() || process.env.NEXT_PUBLIC_DESKTOP === "1");
  const [route, setRoute] = useState(parseSoloWatchRoute);
  const [detail, setDetail] = useState<CatalogItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Desktop + TV autoplay: start as "playing" so the pause overlay does not
  // flash on every episode mount before the embed reports status.
  const [playing, setPlaying] = useState(true);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [tick, setTick] = useState({ currentTime: 0, duration: 0 });
  const [streamServer, setStreamServer] = useState<string | null>(() =>
    typeof window !== "undefined" ? getActivePluginPreferredServer() : null
  );
  const [layoutMode, setLayoutMode] = useState<PlayerLayoutMode>("fullwidth");
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [browsingCatalog, setBrowsingCatalog] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [pauseArt, setPauseArt] = useState<{
    posterUrl: string | null;
    backdropUrl: string | null;
    overview: string | null;
    episodeName: string | null;
  } | null>(null);
  /** Episode/movie runtime in seconds — seeds the progress bar for declarative embeds. */
  const [catalogDurationSec, setCatalogDurationSec] = useState(0);
  /**
   * Soft bar length only when neither the embed nor TMDB has reported a duration.
   * Never Math.max this with a real duration — a 22‑min episode must not stay at 45.
   */
  const fallbackDurationSec =
    route.media === "tv" ? 45 * 60 : route.media === "movie" ? 120 * 60 : 0;
  const knownDurationSec = Math.max(tick.duration, catalogDurationSec);
  const transportDurationSec =
    knownDurationSec > 0 ? knownDurationSec : fallbackDurationSec;
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [embedSettingsMode, setEmbedSettingsMode] = useState(false);
  const [embedUrl, setEmbedUrl] = useState<string | null>(null);
  const [providerId, setProviderId] = useState<string | null>(null);
  const [streamResolving, setStreamResolving] = useState(false);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [releaseTag, setReleaseTag] = useState<ReleaseTag | null>(null);
  const [pluginTick, setPluginTick] = useState(0);
  const [nextOffer, setNextOffer] = useState<NextEpisodeRef | null>(null);
  const canPlay = useHasStreamPlayback();
  const skipTitle = useMemo(
    () =>
      route.media && route.id
        ? {
            media: route.media,
            id: route.id,
            season: route.season,
            episode: route.episode,
            title: detail?.title,
          }
        : null,
    [
      detail?.title,
      route.episode,
      route.id,
      route.media,
      route.season,
    ]
  );
  const {
    action: skipAction,
    inCredits,
    creditsStartSec,
    segments: skipSegments,
    ready: skipReady,
  } = useSkipSegments(skipTitle, tick.currentTime, tick.duration);
  const hasCreditsMarks = (skipSegments?.credits?.length ?? 0) > 0;
  const embedRef = useRef<EmbedPlayerHandle>(null);
  /** Hidden <video> for AirPlay / Chromecast picker (iframe embeds are not castable). */
  const castVideoRef = useRef<HTMLVideoElement | null>(null);
  const [castMediaUrl, setCastMediaUrl] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const lastSaveRef = useRef(0);
  const progressRef = useRef({ currentTime: 0, duration: 0 });
  const resumedRef = useRef(false);
  const activeKeyRef = useRef("");
  /** After advancing episodes, ignore late ticks so the old clock is not saved on the next ep. */
  const suppressProgressRef = useRef(false);
  /**
   * After a title change, ignore near-end clocks from the previous embed
   * (late postMessage) until we see a plausible playhead for this episode.
   */
  const progressGateRef = useRef(true);
  const progressGateAtRef = useRef(0);
  const expectResumeRef = useRef(0);
  const detailRef = useRef<CatalogItem | null>(null);
  const enteredFsRef = useRef(false);
  const nextDismissedRef = useRef<string | null>(null);
  const nextLoadingRef = useRef(false);
  /** Ignore brief buffer/seek pauses so the pause art does not strobe. */
  const pauseFlashTimerRef = useRef<number | null>(null);

  const titleKey =
    route.media && route.id
      ? `${route.media}:${route.id}:${route.season}:${route.episode}`
      : "";
  const genresKey = (detail?.genres ?? []).join("|");

  const markPlaying = useCallback(() => {
    if (pauseFlashTimerRef.current != null) {
      window.clearTimeout(pauseFlashTimerRef.current);
      pauseFlashTimerRef.current = null;
    }
    setPlaying(true);
  }, []);

  const markPausedFromEmbed = useCallback(() => {
    if (pauseFlashTimerRef.current != null) {
      window.clearTimeout(pauseFlashTimerRef.current);
    }
    pauseFlashTimerRef.current = window.setTimeout(() => {
      pauseFlashTimerRef.current = null;
      setPlaying(false);
    }, 450);
  }, []);

  const markPausedImmediate = useCallback(() => {
    if (pauseFlashTimerRef.current != null) {
      window.clearTimeout(pauseFlashTimerRef.current);
      pauseFlashTimerRef.current = null;
    }
    setPlaying(false);
  }, []);

  const isFullscreen =
    (isNativeFullscreen || isPseudoFullscreen) && !browsingCatalog;

  const pipPlayerClass =
    "party-watch-pip fixed bottom-4 right-4 z-[120] aspect-video w-[min(22rem,42vw)] overflow-hidden rounded-xl bg-black shadow-[0_18px_50px_rgba(0,0,0,0.65)] ring-1 ring-white/15";
  const fullscreenPlayerClass =
    "solo-watch-stage is-fullscreen fixed inset-0 z-[100] h-[100dvh] w-[100dvw] bg-black";

  useEffect(() => {
    const sync = () => setRoute(parseSoloWatchRoute());
    sync();
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);

  useEffect(() => {
    const sync = () =>
      setStreamServer(getActivePluginPreferredServer(providerId));
    sync();
    return subscribeActivePluginServer(sync, providerId);
  }, [pluginTick, providerId]);

  useEffect(() => {
    const saved = loadPlayerVolume();
    setVolume(saved.volume);
    setMuted(saved.muted);
  }, []);

  useEffect(() => {
    if (!embedSettingsMode) return;
    const t = window.setTimeout(() => setEmbedSettingsMode(false), 25000);
    return () => window.clearTimeout(t);
  }, [embedSettingsMode]);

  useEffect(() => {
    activeKeyRef.current = titleKey;
    progressRef.current = { currentTime: 0, duration: 0 };
    setTick({ currentTime: 0, duration: 0 });
    setCatalogDurationSec(0);
    resumedRef.current = false;
    lastSaveRef.current = 0;
    // Stay suppressed until onTimeUpdate accepts a trusted early playhead.
    // Clearing suppress here let the previous episode's end clock mark the
    // next episode as finished before the timer reset painted.
    suppressProgressRef.current = true;
    progressGateRef.current = true;
    progressGateAtRef.current = Date.now();
    expectResumeRef.current = route.t > 5 ? route.t : 0;
    if (pauseFlashTimerRef.current != null) {
      window.clearTimeout(pauseFlashTimerRef.current);
      pauseFlashTimerRef.current = null;
    }
    // Stay "playing" intent across remounts so the curtain does not stick;
    // embed autoplay + kickstart below actually starts media.
    setPlaying(true);
    setNextOffer(null);
    nextDismissedRef.current = null;
    nextLoadingRef.current = false;
    if (!route.media || !route.id) {
      setDetail(null);
      detailRef.current = null;
    }
  }, [titleKey, route.media, route.id, route.t]);

  // Drop the previous episode's stream immediately on identity change only —
  // never blank the player when detail/plugin metadata arrives mid-flight.
  useEffect(() => {
    setEmbedUrl(null);
    setCastMediaUrl(null);
    setReleaseTag(null);
    setStreamError(null);
  }, [route.media, route.id, route.season, route.episode]);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  useEffect(() => {
    if (!detail || !route.media || !route.id) {
      setPauseArt(null);
      setCatalogDurationSec(0);
      return;
    }
    let cancelled = false;
    const media = route.media;
    const id = route.id;
    const season = route.season;
    const episode = route.episode;
    void (async () => {
      let overview = (detail.overview || "").trim() || null;
      let episodeName: string | null = null;
      let runtimeSec =
        media === "movie" && detail.runtime && detail.runtime > 0
          ? detail.runtime * 60
          : 0;
      if (media === "tv") {
        try {
          const seasonData = await fetchTvSeason(id, season);
          if (cancelled) return;
          const ep = seasonData.episodes.find(
            (e) => e.episode_number === episode
          );
          if (ep) {
            episodeName = (ep.name || "").trim() || null;
            const epOverview = (ep.overview || "").trim();
            if (epOverview) overview = epOverview;
            if (ep.runtime && ep.runtime > 0) {
              runtimeSec = ep.runtime * 60;
            } else if (detail.runtime && detail.runtime > 0) {
              runtimeSec = detail.runtime * 60;
            }
          } else if (detail.runtime && detail.runtime > 0) {
            runtimeSec = detail.runtime * 60;
          }
        } catch {
          if (detail.runtime && detail.runtime > 0) {
            runtimeSec = detail.runtime * 60;
          }
        }
      }
      if (cancelled) return;
      setPauseArt({
        posterUrl: detail.poster_url ?? null,
        backdropUrl: detail.backdrop_url ?? null,
        overview,
        episodeName,
      });
      setCatalogDurationSec(runtimeSec);
      if (runtimeSec > 0) {
        progressRef.current = {
          ...progressRef.current,
          duration: Math.max(progressRef.current.duration, runtimeSec),
        };
        setTick((prev) => ({
          ...prev,
          duration: Math.max(prev.duration, runtimeSec),
        }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [detail, route.episode, route.id, route.media, route.season]);

  useEffect(() => {
    if (!route.media || !route.id) {
      setLoading(false);
      setError("Invalid title");
      return;
    }
    const loadKey = titleKey;
    setLoading(true);
    setError(null);
    void fetchCatalogDetail(route.media, route.id)
      .then((item) => {
        if (activeKeyRef.current !== loadKey) return;
        setDetail(item);
        detailRef.current = item;
        const existing = getContinueWatching(item.media_type, item.id);
        const sameEpisode =
          item.media_type !== "tv" ||
          (existing?.season === route.season &&
            existing?.episode === route.episode);
        const seedTime =
          route.t > 5
            ? route.t
            : sameEpisode && existing && existing.currentTime > 5
              ? existing.currentTime
              : 0;
        upsertContinueWatching({
          item,
          season: route.season,
          episode: route.episode,
          currentTime: seedTime,
          duration: sameEpisode && existing ? existing.duration : 0,
          force: true,
          preservePosition: sameEpisode,
          // URL/?t= or same-episode resume must win over a stale other-ep row.
          forceReplaceTime: seedTime > 5 || !sameEpisode,
        });
        expectResumeRef.current = seedTime > 5 ? seedTime : 0;
        if (seedTime > 5) {
          progressRef.current = {
            currentTime: seedTime,
            duration: sameEpisode && existing ? existing.duration : 0,
          };
          setTick(progressRef.current);
        }
      })
      .catch((e) => {
        if (activeKeyRef.current !== loadKey) return;
        setError(e instanceof Error ? e.message : "Could not load title");
      })
      .finally(() => {
        if (activeKeyRef.current === loadKey) setLoading(false);
      });
  }, [titleKey, route.media, route.id, route.season, route.episode, route.t]);

  useEffect(() => subscribePluginHost(() => setPluginTick((n) => n + 1)), []);

  useEffect(() => {
    let cancelled = false;
    if (!canPlay || !route.media || !route.id) {
      setEmbedUrl(null);
      setProviderId(null);
      setStreamResolving(false);
      setStreamError(null);
      return;
    }
    const titleRef = {
      media: route.media,
      id: route.id,
      season: route.season,
      episode: route.episode,
      title: detail?.title,
      contentKind: route.contentKind ?? undefined,
      genres: detail?.genres,
      originalLanguage: detail?.original_language,
    };
    const plugin = getPreferredPlayPluginForTitle(titleRef);
    const playPluginId = plugin?.manifest.id ?? null;
    setProviderId(playPluginId);
    setStreamResolving(true);
    setStreamError(null);
    // Keep the current frame up while a refinement resolve runs (detail /
    // plugin boot). Blanking here caused start/stop flashing on next episode.
    void resolveActivePlay(titleRef, {
      lastServer: streamServer ?? getActivePluginPreferredServer(playPluginId),
      controlsEnabled: !desktop,
      autoplay: true,
    })
      .then((source) => {
        if (cancelled) return;
        const nextUrl = source?.url ?? null;
        setEmbedUrl((prev) => (prev === nextUrl ? prev : nextUrl));
        setProviderId(source?.providerId ?? plugin?.manifest.id ?? null);
        // Direct media can be AirPlayed / Chromecast; iframe embeds cannot.
        const castUrl =
          source && (source.kind === "hls" || source.kind === "url")
            ? source.url
            : null;
        setCastMediaUrl((prev) => (prev === castUrl ? prev : castUrl));
        if (!source?.url) {
          setStreamError("No stream URL from enabled extensions.");
        }
      })
      .catch((e) => {
        if (cancelled) return;
        setEmbedUrl(null);
        setStreamError(
          e instanceof Error ? e.message : "Could not resolve stream"
        );
      })
      .finally(() => {
        if (!cancelled) setStreamResolving(false);
      });
    return () => {
      cancelled = true;
    };
  }, [
    canPlay,
    route.media,
    route.id,
    route.season,
    route.episode,
    streamServer,
    desktop,
    detail?.title,
    genresKey,
    detail?.original_language,
    route.contentKind,
    pluginTick,
  ]);

  const StreamPlayer = getStreamPluginPlayer(providerId);
  const useStreamSyncPlayer = Boolean(embedUrl && StreamPlayer);
  // Send to TV must work for declarative/default embeds too (GenericEmbedPlayer),
  // not only plugins with a custom sync player + server picker.
  const showWatchExtras = Boolean(route.media && route.id);

  const saveProgress = useCallback(
    (
      currentTime: number,
      duration: number,
      force = false,
      opts?: { updateUi?: boolean; bypassSuppress?: boolean }
    ) => {
      const item = detailRef.current;
      if (!item || !route.media || !route.id) return;
      if (item.media_type !== route.media || Number(item.id) !== route.id) {
        return;
      }
      if (suppressProgressRef.current && !opts?.bypassSuppress) return;
      if (activeKeyRef.current !== titleKey) return;
      if (!Number.isFinite(currentTime) || currentTime < 0) return;

      progressRef.current = { currentTime, duration };
      if (opts?.updateUi !== false) {
        setTick({ currentTime, duration });
      }
      upsertContinueWatching({
        item,
        season: route.season,
        episode: route.episode,
        currentTime,
        duration,
        force,
        forceReplaceTime: true,
      });
    },
    [route.media, route.id, route.season, route.episode, titleKey]
  );

  const onTimeUpdate = useCallback(
    (currentTime: number, duration: number) => {
      if (activeKeyRef.current !== titleKey) return;
      if (!Number.isFinite(currentTime) || currentTime < 0) return;
      // Stale clock from the previous embed (past known duration).
      if (duration > 60 && currentTime > duration + 45) return;

      // Drop late end-of-previous-episode ticks that arrive after next/prev.
      if (progressGateRef.current) {
        const resumeAt = expectResumeRef.current;
        const gatedFor = Date.now() - progressGateAtRef.current;
        const nearResume =
          resumeAt >= 5 && Math.abs(currentTime - resumeAt) <= 90;
        const earlyPlayhead =
          currentTime <= 120 ||
          (duration > 60 && currentTime / duration < 0.35);
        const gateTimedOut = gatedFor > 12_000;
        if (!nearResume && !earlyPlayhead && !gateTimedOut) {
          return;
        }
        progressGateRef.current = false;
        suppressProgressRef.current = false;
      } else if (suppressProgressRef.current) {
        return;
      }

      progressRef.current = { currentTime, duration };
      setTick({ currentTime, duration });
      const now = Date.now();
      if (now - lastSaveRef.current < 5000) return;
      lastSaveRef.current = now;
      saveProgress(currentTime, duration);
    },
    [saveProgress, titleKey]
  );

  useEffect(() => {
    const keyAtStart = titleKey;
    const flush = () => {
      if (suppressProgressRef.current) return;
      if (activeKeyRef.current !== keyAtStart) return;
      const { currentTime, duration } = progressRef.current;
      if (currentTime > 5) saveProgress(currentTime, duration, true);
    };
    window.addEventListener("pagehide", flush);
    return () => {
      window.removeEventListener("pagehide", flush);
      flush();
    };
  }, [saveProgress, titleKey]);

  const tryResume = useCallback(() => {
    if (resumedRef.current || !route.media || !route.id) return;
    if (activeKeyRef.current !== titleKey) return;
    const saved = getContinueWatching(route.media, route.id);
    const fromQuery = route.t > 5 ? route.t : 0;
    const target =
      fromQuery ||
      (saved &&
      saved.currentTime >= 5 &&
      (route.media !== "tv" ||
        (saved.season === route.season && saved.episode === route.episode))
        ? saved.currentTime
        : 0);
    if (target < 5) return;
    resumedRef.current = true;
    const seekAttempts = [400, 1200, 2500];
    for (const ms of seekAttempts) {
      window.setTimeout(() => {
        if (activeKeyRef.current !== titleKey) return;
        embedRef.current?.seek(target);
      }, ms);
    }
  }, [route.media, route.id, route.season, route.episode, route.t, titleKey]);

  // Kickstart playback once the embed is mounted (desktop + TV Mac watch).
  useEffect(() => {
    if (!embedUrl) return;
    let cancelled = false;
    const kick = (ms: number) =>
      window.setTimeout(() => {
        if (cancelled) return;
        embedRef.current?.play();
        markPlaying();
        tryResume();
      }, ms);
    const timers = [400, 1200, 2800].map(kick);
    return () => {
      cancelled = true;
      timers.forEach((id) => window.clearTimeout(id));
    };
  }, [embedUrl, titleKey, tryResume, markPlaying]);

  const preloadNextRef = useRef<NextEpisodeRef | null>(null);

  // Warm the next episode as soon as the title is known (so the card can appear instantly).
  useEffect(() => {
    preloadNextRef.current = null;
    if (route.media !== "tv" || !detail?.id) return;
    let cancelled = false;
    void resolveNextEpisode(detail, route.season, route.episode).then((next) => {
      if (!cancelled) preloadNextRef.current = next;
    });
    return () => {
      cancelled = true;
    };
  }, [detail, route.episode, route.media, route.season]);

  const offerNextEpisode = useCallback(
    async (opts?: { markFinished?: boolean }) => {
      if (route.media !== "tv" || !route.id || !detail) return;
      if (nextDismissedRef.current === titleKey) return;
      if (nextOffer || nextLoadingRef.current) return;
      nextLoadingRef.current = true;
      try {
        const resolved =
          preloadNextRef.current ??
          (await resolveNextEpisode(detail, route.season, route.episode));
        if (activeKeyRef.current !== titleKey) return;
        if (!resolved) return;
        // Only flush real progress when offering next — never fabricate 100%
        // or stamp "Watched" while the user is still on this episode.
        if (
          opts?.markFinished &&
          !suppressProgressRef.current &&
          !progressGateRef.current
        ) {
          const { currentTime, duration } = progressRef.current;
          if (
            currentTime > 5 &&
            (duration <= 0 || currentTime <= duration + 45)
          ) {
            saveProgress(currentTime, duration, true);
          }
        }
        setNextOffer(resolved);
      } catch {
        /* catalog / network — stay quiet, keep Skip Credits */
      } finally {
        nextLoadingRef.current = false;
      }
    },
    [
      detail,
      nextOffer,
      route.episode,
      route.id,
      route.media,
      route.season,
      saveProgress,
      titleKey,
    ]
  );

  const playNextEpisode = useCallback(() => {
    if (!nextOffer || !route.media || !route.id) return;
    const next = nextOffer;
    const item = detailRef.current;
    const leavingSeason = route.season;
    const leavingEpisode = route.episode;
    // Final save for *this* episode, then freeze so pagehide cannot re-stamp
    // the old clock after Continue Watching has advanced to the next row.
    const { currentTime, duration } = progressRef.current;
    const endAt =
      duration > 0 ? Math.max(currentTime, duration) : Math.max(currentTime, 1);
    // Do not paint the end clock on the UI — the next paint must start at 0:00.
    if (endAt > 0) {
      saveProgress(endAt, duration > 0 ? duration : endAt, true, {
        updateUi: false,
        bypassSuppress: true,
      });
    }
    markEpisodeWatched(
      route.media,
      route.id,
      leavingSeason,
      leavingEpisode,
      1
    );
    suppressProgressRef.current = true;
    progressGateRef.current = true;
    progressGateAtRef.current = Date.now();
    expectResumeRef.current = 0;
    resumedRef.current = false;
    progressRef.current = { currentTime: 0, duration: 0 };
    setTick({ currentTime: 0, duration: 0 });
    if (item) {
      upsertContinueWatching({
        item,
        season: next.season,
        episode: next.episode,
        currentTime: 0,
        duration: 0,
        force: true,
        forceReplaceTime: true,
        contentKind: route.contentKind ?? undefined,
      });
    }
    setNextOffer(null);
    // Batch with setRoute so the next paint never shows the old episode URL
    // under the new titleKey (that looked like start/stop flashing).
    setEmbedUrl(null);
    setCastMediaUrl(null);
    setReleaseTag(null);
    setStreamError(null);
    markPlaying();
    // Soft-navigate on desktop so we keep window fullscreen and avoid a full
    // document reload that tears the player down (start/stop flash).
    if (desktop) {
      const path = soloWatchPath(
        route.media,
        route.id,
        next.season,
        next.episode,
        undefined,
        route.contentKind ? { contentKind: route.contentKind } : undefined
      );
      window.history.pushState(null, "", withTvParam(path));
      setRoute(parseSoloWatchRoute());
      return;
    }
    navigateToSoloWatch(
      route.media,
      route.id,
      next.season,
      next.episode,
      undefined,
      route.contentKind ? { contentKind: route.contentKind } : undefined
    );
  }, [
    desktop,
    markPlaying,
    nextOffer,
    route.contentKind,
    route.episode,
    route.id,
    route.media,
    route.season,
    saveProgress,
  ]);

  const cancelNextEpisode = useCallback(() => {
    nextDismissedRef.current = titleKey;
    setNextOffer(null);
  }, [titleKey]);

  // Never keep a next-episode card up during intro/recap (it stole Skip Intro).
  useEffect(() => {
    if (skipAction?.kind !== "intro" && skipAction?.kind !== "recap") return;
    if (!nextOffer) return;
    setNextOffer(null);
  }, [nextOffer, skipAction?.kind]);

  // Intro-skip credits (or Skip Credits action) → show next-episode countdown.
  useEffect(() => {
    if (route.media !== "tv") return;
    if (suppressProgressRef.current || progressGateRef.current) return;
    if (skipAction?.kind === "intro" || skipAction?.kind === "recap") return;
    if (!inCredits && skipAction?.kind !== "credits") return;
    // Fresh episode clocks must not inherit “credits” from a stale playhead.
    if (tick.currentTime < 30) return;
    void offerNextEpisode({ markFinished: true });
  }, [
    inCredits,
    offerNextEpisode,
    route.media,
    skipAction?.kind,
    tick.currentTime,
  ]);

  // Time-based next episode (works without intro-skip marks). With credits marks we
  // stay conservative; without them we offer in the last ~2 min / 90%.
  useEffect(() => {
    if (route.media !== "tv" || nextOffer) return;

    const maybeOfferFromClock = () => {
      if (suppressProgressRef.current || progressGateRef.current) return;
      if (nextDismissedRef.current === titleKey) return;
      if (skipAction?.kind === "intro" || skipAction?.kind === "recap") return;

      const embedTime = embedRef.current?.getCurrentTime?.() ?? 0;
      const embedDur = embedRef.current?.getDuration?.() ?? 0;
      const currentTime = Math.max(
        tick.currentTime,
        progressRef.current.currentTime,
        embedTime
      );
      const duration = Math.max(
        tick.duration,
        progressRef.current.duration,
        embedDur
      );
      if (duration < 60 || currentTime < 20) return;
      // Stale previous-episode clock vs new shorter runtime.
      if (currentTime > duration + 45) return;

      const ratio = currentTime / duration;
      const remaining = duration - currentTime;

      const pastCreditsMark =
        hasCreditsMarks &&
        creditsStartSec != null &&
        creditsStartSec > 60 &&
        currentTime >= creditsStartSec;

      // Wait until skip lookup settles so we do not fire early on a title
      // that actually has credits marks arriving a moment later.
      const noCreditsFallback =
        skipReady &&
        !hasCreditsMarks &&
        (ratio >= 0.9 || (remaining > 0 && remaining <= 120));
      const withCreditsFallback = hasCreditsMarks && ratio >= 0.96;

      if (!pastCreditsMark && !noCreditsFallback && !withCreditsFallback) {
        return;
      }
      void offerNextEpisode({ markFinished: true });
    };

    maybeOfferFromClock();
    // Embeds often stop timeupdates near the end — poll the player clock.
    const poll = window.setInterval(maybeOfferFromClock, 2000);
    return () => window.clearInterval(poll);
  }, [
    creditsStartSec,
    hasCreditsMarks,
    nextOffer,
    offerNextEpisode,
    route.media,
    skipAction?.kind,
    skipReady,
    tick.currentTime,
    tick.duration,
    titleKey,
  ]);

  const applyVolume = useCallback((vol: number, mute: boolean) => {
    setVolume(vol);
    setMuted(mute);
    embedRef.current?.setVolume(vol);
    embedRef.current?.setMuted(mute);
    savePlayerVolume(vol, mute);
  }, []);

  const exitToCatalogPip = useCallback(async () => {
    // Stay in desktop fullscreen; only shrink the player to corner PiP.
    setBrowsingCatalog(true);
    setIsPseudoFullscreen(true);
    await setDesktopWatchFullscreen(true);
  }, []);

  const closeCatalogBrowse = useCallback(async () => {
    setBrowsingCatalog(false);
    setIsPseudoFullscreen(true);
    await setDesktopWatchFullscreen(true);
  }, []);

  const handleFullscreen = useCallback(async () => {
    if (browsingCatalog) {
      await closeCatalogBrowse();
      return;
    }
    // Desktop: floating-window control → same corner PiP as Escape.
    if (desktop) {
      if (isFullscreen) {
        await exitToCatalogPip();
        return;
      }
      setIsPseudoFullscreen(true);
      await setDesktopWatchFullscreen(true);
      return;
    }
    const el = stageRef.current;
    if (!el) return;
    if (isFullscreen) {
      setIsPseudoFullscreen(false);
      await exitDocumentFullscreen().catch(() => undefined);
      return;
    }
    try {
      await requestElementFullscreen(el);
      setIsNativeFullscreen(true);
    } catch {
      setIsPseudoFullscreen(true);
    }
  }, [
    browsingCatalog,
    closeCatalogBrowse,
    desktop,
    exitToCatalogPip,
    isFullscreen,
  ]);

  // Desktop watch: start fullscreen (no windowed player chrome).
  useEffect(() => {
    if (!desktop || !embedUrl || enteredFsRef.current || browsingCatalog) return;
    enteredFsRef.current = true;
    const id = window.setTimeout(() => {
      void (async () => {
        setIsPseudoFullscreen(true);
        await setDesktopWatchFullscreen(true);
      })();
    }, 120);
    return () => window.clearTimeout(id);
  }, [browsingCatalog, desktop, embedUrl]);

  useEffect(() => {
    return onFullscreenChange(() => {
      const active = getFullscreenElement() === stageRef.current;
      setIsNativeFullscreen(active);
      if (active) setIsPseudoFullscreen(false);
    });
  }, []);

  useEffect(() => {
    if (!desktop) return;
    return () => {
      // Soft episode switches stay on /solo/watch — keep native fullscreen.
      if (
        typeof window !== "undefined" &&
        /\/solo\/watch\/?/i.test(window.location.pathname)
      ) {
        return;
      }
      void setDesktopWatchFullscreen(false);
      void exitDocumentFullscreen().catch(() => undefined);
    };
  }, [desktop]);

  // Desktop: Escape shrinks player to corner PiP + catalog (same as party browse).
  useEffect(() => {
    if (!desktop || !embedUrl || browsingCatalog) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (serverPickerOpen || embedSettingsMode) return;
      if (
        document.querySelector(
          ".solo-server-picker-backdrop, .solo-tv-target-backdrop, .solo-search-overlay"
        )
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      void exitToCatalogPip();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [
    browsingCatalog,
    desktop,
    embedUrl,
    embedSettingsMode,
    exitToCatalogPip,
    serverPickerOpen,
  ]);

  const showPlayer = Boolean(embedUrl) && (!error || Boolean(route.id));

  const playerNode =
    embedUrl && useStreamSyncPlayer && StreamPlayer ? (
      <StreamPlayer
        key={`stream-${titleKey}-${streamServer || "auto"}`}
        ref={embedRef}
        embedUrl={embedUrl}
        lastServer={streamServer}
        volume={desktop ? volume : 1}
        muted={muted}
        interactive={!desktop || embedSettingsMode}
        autoplay
        onPlay={() => {
          markPlaying();
          tryResume();
          const t = progressRef.current.currentTime;
          if (detail && t > 5) {
            saveProgress(t, progressRef.current.duration, true);
          }
        }}
        onPause={() => {
          markPausedFromEmbed();
          const { currentTime, duration } = progressRef.current;
          if (currentTime > 0) saveProgress(currentTime, duration, true);
        }}
        onSeeked={() => undefined}
        onTimeUpdate={onTimeUpdate}
        onEnded={() => {
          if (detail) {
            saveProgress(
              progressRef.current.duration || progressRef.current.currentTime,
              progressRef.current.duration || progressRef.current.currentTime,
              true
            );
          }
          // Fallback when intro-skip has no credits mark for this title.
          void offerNextEpisode({ markFinished: true });
        }}
        onSourceUsed={(info) => {
          setReleaseTag(
            detectReleaseTagPreferWarn(info.source, info.sourceId)
          );
        }}
      />
    ) : embedUrl ? (
      <GenericEmbedPlayer
        key={`embed-${titleKey}-${providerId || "generic"}`}
        ref={embedRef}
        embedUrl={embedUrl}
        title={detail?.title}
        // Same as builtin StreamPlayer: Oxide transport owns clicks on desktop.
        // Catalog trailers stay on SoloTitleModal YouTube — not this player.
        interactive={!desktop || embedSettingsMode}
        initialTime={route.t > 5 ? route.t : 0}
        estimatedDuration={catalogDurationSec > 0 ? catalogDurationSec : 0}
        onPlay={() => {
          markPlaying();
          tryResume();
        }}
        onPause={() => {
          markPausedFromEmbed();
          const { currentTime, duration } = progressRef.current;
          if (currentTime > 0) saveProgress(currentTime, duration, true);
        }}
        onTimeUpdate={onTimeUpdate}
        onEnded={() => {
          if (detail) {
            saveProgress(
              progressRef.current.duration || progressRef.current.currentTime,
              progressRef.current.duration || progressRef.current.currentTime,
              true
            );
          }
          void offerNextEpisode({ markFinished: true });
        }}
      />
    ) : null;

  if (!canPlay) {
    return (
      <div className="solo-shell solo-watch-shell">
        <div className="solo-state">
          <AppLink href="/solo/" className="solo-btn-secondary inline-flex">
            Browse catalog
          </AppLink>
        </div>
      </div>
    );
  }

  if (tv && route.media && route.id) {
    return (
      <SoloTvPlayer
        media={route.media}
        id={route.id}
        season={route.season}
        episode={route.episode}
        title={detail?.title}
        detail={detail}
        resumeSeconds={route.t > 5 ? route.t : undefined}
      />
    );
  }

  if (desktop) {
    return (
      <div className="solo-shell solo-watch-shell solo-watch-desktop">
        <PrivacyReferrerGuard />
        {(error || streamError) && !embedUrl && !streamResolving && (
          <div className="solo-state solo-state-error">
            <p>{error || streamError}</p>
            <AppLink href="/solo/" className="solo-btn-secondary mt-4 inline-flex">
              Browse catalog
            </AppLink>
          </div>
        )}

        {streamResolving && !embedUrl && (
          <div className="solo-state">
            <p className="font-mono text-sm tracking-wide text-white/70">
              Resolving stream…
            </p>
          </div>
        )}

        {showPlayer && embedUrl && playerNode && (
          <FloatingPlayerShell
            ref={stageRef}
            isFullscreen={isFullscreen}
            isPip={browsingCatalog}
            inlineClassName="solo-watch-stage"
            fullscreenClassName={fullscreenPlayerClass}
            pipClassName={pipPlayerClass}
          >
            {!browsingCatalog && (
              <div
                className={`solo-watch-stage-top ${
                  chromeVisible ? "is-visible" : "is-hidden"
                }`}
              >
                <AppLink href="/solo/" className="solo-watch-back">
                  ← Back
                </AppLink>
                <p className="solo-watch-stage-title truncate">
                  {detail?.title ?? (loading ? "Loading…" : "Solo watch")}
                  {route.media === "tv"
                    ? ` · S${route.season}E${route.episode}`
                    : ""}
                </p>
                {releaseTag ? (
                  <span
                    className={`solo-release-tag${
                      releaseTag.warn ? " is-warn" : ""
                    }`}
                    title={releaseTag.title}
                  >
                    {releaseTag.label}
                  </span>
                ) : null}
              </div>
            )}

            <div className="solo-watch-stage-player h-full w-full">
              <PlayerOverlay
                fillScreen
                edgeToEdge
                controlsPlacement="below"
                showLayoutToggle={false}
                controlsPinned={
                  serverPickerOpen ||
                  embedSettingsMode ||
                  browsingCatalog ||
                  Boolean(nextOffer)
                }
                allowEmbedInteraction={embedSettingsMode}
                onControlsVisibleChange={setChromeVisible}
                playing={playing}
                currentTime={tick.currentTime}
                duration={transportDurationSec}
                isFullscreen={isFullscreen}
                windowControl="float"
                isFloatingWindow={browsingCatalog}
                castVideoRef={castVideoRef}
                castMediaUrl={castMediaUrl}
                onPlay={() => {
                  embedRef.current?.play();
                  markPlaying();
                  tryResume();
                  void sendTvRemote({ action: "play" });
                }}
                onPause={() => {
                  embedRef.current?.pause();
                  markPausedImmediate();
                  const { currentTime, duration } = progressRef.current;
                  if (currentTime > 0) saveProgress(currentTime, duration, true);
                  void sendTvRemote({ action: "pause" });
                }}
                onSeek={(time) => {
                  progressGateRef.current = false;
                  const duration = Math.max(
                    embedRef.current?.getDuration?.() ?? 0,
                    progressRef.current.duration,
                    tick.duration,
                    catalogDurationSec,
                    transportDurationSec
                  );
                  const next =
                    duration > 0
                      ? Math.max(0, Math.min(duration, time))
                      : Math.max(0, time);
                  embedRef.current?.seek(next);
                  progressRef.current = {
                    currentTime: next,
                    duration: Math.max(progressRef.current.duration, duration),
                  };
                  setTick(progressRef.current);
                  saveProgress(next, progressRef.current.duration, true);
                  void sendTvRemote({ action: "seek", time: next });
                }}
                onSkip={(delta) => {
                  progressGateRef.current = false;
                  const embedTime = embedRef.current?.getCurrentTime?.() ?? 0;
                  const base = Math.max(
                    embedTime,
                    progressRef.current.currentTime,
                    tick.currentTime
                  );
                  const embedDur = embedRef.current?.getDuration?.() ?? 0;
                  const duration = Math.max(
                    embedDur,
                    progressRef.current.duration,
                    tick.duration,
                    catalogDurationSec,
                    transportDurationSec
                  );
                  const raw = base + delta;
                  const next =
                    duration > 0
                      ? Math.max(0, Math.min(duration, raw))
                      : Math.max(0, raw);
                  embedRef.current?.seek(next);
                  progressRef.current = {
                    currentTime: next,
                    duration: Math.max(progressRef.current.duration, duration),
                  };
                  setTick(progressRef.current);
                  saveProgress(next, progressRef.current.duration, true);
                  void sendTvRemote({ action: "skip", delta });
                }}
                onFullscreen={() => {
                  void handleFullscreen();
                }}
                volume={volume}
                muted={muted}
                onVolumeChange={(vol) => applyVolume(vol, vol === 0 ? true : false)}
                onToggleMute={() => applyVolume(volume || 0.7, !muted)}
                layoutMode={layoutMode}
                onLayoutChange={(mode: LayoutToggleMode) => {
                  setLayoutMode((prev) => toggleLayoutMode(prev, mode));
                }}
                fullscreenChatToasts={false}
                pauseMedia={
                  browsingCatalog || !detail
                    ? null
                    : {
                        title: detail.title,
                        subtitle:
                          route.media === "tv"
                            ? [
                                `S${route.season}E${route.episode}`,
                                pauseArt?.episodeName,
                              ]
                                .filter(Boolean)
                                .join(" · ")
                            : route.media === "movie"
                              ? "Movie"
                              : undefined,
                        description:
                          pauseArt?.overview ?? detail.overview ?? null,
                        posterUrl:
                          pauseArt?.posterUrl ?? detail.poster_url ?? null,
                        backdropUrl:
                          pauseArt?.backdropUrl ??
                          detail.backdrop_url ??
                          null,
                      }
                }
                extraRightControls={
                  showWatchExtras && !browsingCatalog ? (
                    <SoloWatchExtras
                      playing={playing}
                      currentTime={tick.currentTime}
                      media={route.media}
                      id={route.id}
                      season={route.season}
                      episode={route.episode}
                      title={detail?.title}
                      posterUrl={detail?.poster_url ?? null}
                      contentKind={route.contentKind}
                      pluginId={providerId}
                      onPickerOpenChange={setServerPickerOpen}
                      onOpenEmbedSettings={() => setEmbedSettingsMode(true)}
                      onTvTargetChosen={() => {
                        // Stop desktop audio/video as soon as a TV is chosen.
                        embedRef.current?.pause();
                        embedRef.current?.setMuted(true);
                        markPausedImmediate();
                      }}
                      onSentToTv={() => {
                        embedRef.current?.pause();
                        embedRef.current?.setMuted(true);
                        markPausedImmediate();
                        // Leave the watch page so cast isn't doubled with the
                        // desktop player (cast bar lives on the catalog shell).
                        navigateToHome();
                      }}
                      onServerChange={(server) => {
                        const { currentTime, duration } = progressRef.current;
                        if (currentTime > 0) {
                          saveProgress(currentTime, duration, true);
                        }
                        resumedRef.current = false;
                        setStreamServer(server);
                        markPausedImmediate();
                      }}
                    />
                  ) : null
                }
                nextPrompt={
                  browsingCatalog || !nextOffer ? null : (
                    <NextEpisodeCountdown
                      next={nextOffer}
                      onPlay={playNextEpisode}
                      onCancel={cancelNextEpisode}
                    />
                  )
                }
                skipPrompt={
                  browsingCatalog ? null : (
                    <SkipSegmentButton
                      action={
                        // Prefer Next Episode card over Skip Credits once offered.
                        nextOffer && skipAction?.kind === "credits"
                          ? null
                          : skipAction
                      }
                      onSkip={(seekTo, kind) => {
                        progressGateRef.current = false;
                        embedRef.current?.seek(seekTo);
                        progressRef.current = {
                          ...progressRef.current,
                          currentTime: seekTo,
                        };
                        setTick(progressRef.current);
                        saveProgress(
                          seekTo,
                          progressRef.current.duration,
                          true
                        );
                        void sendTvRemote({ action: "seek", time: seekTo });
                        if (kind === "credits") {
                          const dur =
                            progressRef.current.duration || seekTo;
                          saveProgress(dur, dur, true);
                          void offerNextEpisode({ markFinished: true });
                        }
                      }}
                    />
                  )
                }
              >
                {/* Relay for system cast picker; kept tiny so it never covers the embed. */}
                <video
                  ref={castVideoRef}
                  className="pointer-events-none absolute h-px w-px opacity-0"
                  playsInline
                  preload="metadata"
                  {...{ "x-webkit-airplay": "allow" }}
                  disableRemotePlayback={false}
                  src={castMediaUrl || undefined}
                  aria-hidden
                  tabIndex={-1}
                />
                {playerNode}
                {embedSettingsMode ? (
                  <div className="solo-embed-settings-tip" role="status">
                    Use the player gear for subtitle tracks. Tap Settings when
                    done.
                    <button
                      type="button"
                      className="solo-embed-settings-linkish"
                      style={{
                        pointerEvents: "auto",
                        display: "block",
                        margin: "0.35rem auto 0",
                        textAlign: "center",
                      }}
                      onClick={() => setEmbedSettingsMode(false)}
                    >
                      Done
                    </button>
                  </div>
                ) : null}
                {!playing &&
                  !embedSettingsMode &&
                  !browsingCatalog &&
                  !detail && (
                  <button
                    type="button"
                    className="solo-play-curtain"
                    onClick={() => {
                      embedRef.current?.play();
                      markPlaying();
                      tryResume();
                    }}
                  >
                    <span>Play</span>
                  </button>
                )}
              </PlayerOverlay>
            </div>
          </FloatingPlayerShell>
        )}

        {browsingCatalog && (
          <PartyCatalogOverlay
            onClose={() => {
              void closeCatalogBrowse();
            }}
            hasVideo={Boolean(embedUrl)}
            showBanner={false}
          />
        )}
      </div>
    );
  }

  return (
    <div className="solo-shell solo-watch-shell">
      <PrivacyReferrerGuard />
      <header className="solo-watch-bar">
        <AppLink href="/solo/" className="solo-top-link">
          ← Back
        </AppLink>
        <div className="min-w-0 flex-1">
          <h1 className="solo-watch-title truncate">
            {detail?.title ?? (loading ? "Loading…" : "Solo watch")}
          </h1>
          {detail && (
            <p className="solo-card-meta">
              {detail.media_type === "tv" ? "TV" : "Movie"}
              {detail.year ? ` · ${detail.year}` : ""}
              {detail.rating > 0 ? ` · ★ ${detail.rating.toFixed(1)}` : ""}
              {detail.imdb_id ? ` · ${detail.imdb_id}` : ""}
              {route.media === "tv"
                ? ` · S${route.season}E${route.episode}`
                : ""}
            </p>
          )}
        </div>
        <AppLink href="/solo/" className="solo-top-link shrink-0">
          Home
        </AppLink>
      </header>

      {error && !embedUrl && (
        <div className="solo-state solo-state-error">
          <p>{error}</p>
          <AppLink href="/solo/" className="solo-btn-secondary mt-4 inline-flex">
            Browse catalog
          </AppLink>
        </div>
      )}

      {showPlayer && embedUrl && playerNode && (
        <div className="solo-player-wrap">
          <div className="solo-player">
            {playerNode}
            {!playing && useStreamSyncPlayer && (
              <button
                type="button"
                className="solo-play-curtain"
                onClick={() => {
                  embedRef.current?.play();
                  markPlaying();
                  tryResume();
                }}
              >
                <span>Play</span>
              </button>
            )}
          </div>

          {detail?.overview && (
            <p className="solo-watch-overview">{detail.overview}</p>
          )}
        </div>
      )}
    </div>
  );
}
