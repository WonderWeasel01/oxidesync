"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { Chat } from "@/components/Chat";
import { CyberDecor } from "@/components/CyberDecor";
import { CyberWindow } from "@/components/CyberWindow";
import { GenericEmbedPlayer } from "@/components/GenericEmbedPlayer";
import { PrivacyReferrerGuard } from "@/components/PrivacyReferrerGuard";
import { SkipSegmentButton } from "@/components/SkipSegmentButton";
import { TikTokPlayer } from "@/components/TikTokPlayer";
import { YouTubePlayer } from "@/components/YouTubePlayer";
import { SoloWatchExtras } from "@/components/solo/SoloWatchControls";
import { usePartyShareSurface } from "@/hooks/useStreamPlugin";
import { useSkipSegments } from "@/hooks/useSkipSegments";
import type { EmbedPlayerHandle } from "@/lib/embedPlayer";
import {
  activePluginHasServerChoice,
  activePluginOwnsEmbedUrl,
  canUsePartyShareSurface,
  getActivePluginPreferredServer,
  getStreamPluginIdForEmbedUrl,
  getStreamPluginPlayerForEmbedUrl,
  resolveActivePlay,
} from "@/lib/plugins";
import { isTikTokUrl } from "@/lib/tiktok";
import { isYouTubeUrl } from "@/lib/youtube";
import { FloatingPlayerShell } from "@/components/FloatingPlayerShell";
import { PartyCatalogOverlay } from "@/components/PartyCatalogOverlay";
import { WatchPageLayout } from "@/components/WatchPageLayout";
import { PlayerOverlay } from "@/components/PlayerOverlay";
import { RoomInfo } from "@/components/RoomInfo";
import { VideoPlayer } from "@/components/VideoPlayer";
import { useIsLgUp } from "@/hooks/useMediaQuery";
import { usePlaybackQuality } from "@/hooks/usePlaybackQuality";
import { usePlayerSync } from "@/hooks/usePlayerSync";
import { usePlayerVolume } from "@/hooks/usePlayerVolume";
import { useRoomState } from "@/hooks/useRoomState";
import { useWebSocket } from "@/hooks/useWebSocket";
import { VideoSource } from "@/components/VideoSource";
import { getDeviceId } from "@/lib/deviceId";
import {
  clearRoomSession,
  navigateToHome,
  redirectHomeWithFlash,
} from "@/lib/navigate";
import {
  clearPartyPickSession,
  setPartyPickSession,
} from "@/lib/partyRoomSession";
import { getActiveProfile } from "@/lib/profiles";
import {
  resolvePartyPlayMeta,
  storePartyPlayMeta,
} from "@/lib/partyPlayMeta";
import { fetchCatalogDetail, fetchTvSeason } from "@/lib/catalog";
import {
  videoUrl,
  advanceQueue,
  removeQueueItem,
  closeRoom,
  setVideoUrl,
} from "@/lib/api";
import { getStoredGiphyApiKey } from "@/lib/giphy";
import { derivePartyUpcomingEpisode } from "@/lib/partySeriesNext";
import {
  exitDocumentFullscreen,
  getFullscreenElement,
  onFullscreenChange,
  requestElementFullscreen,
} from "@/lib/fullscreen";
import {
  toggleLayoutMode,
  type LayoutToggleMode,
  type PlayerLayoutMode,
} from "@/lib/playerLayout";
import type { ServerMessage, VideoQualityOption } from "@/types";
import { normalizePlayback } from "@/lib/playback";
import { watchRouteFromLocation } from "@/lib/watchRoute";

function WatchRoomInner({ roomId, code }: { roomId: string; code: string }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const embedRef = useRef<EmbedPlayerHandle>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [username, setUsername] = useState("");
  /** Ghost default — typing replaces; empty submit uses this. */
  const [profileName, setProfileName] = useState("");
  const [joinNameError, setJoinNameError] = useState<string | null>(null);
  const [showJoin, setShowJoin] = useState(true);
  const [solo, setSolo] = useState(false);
  const usernameRef = useRef("");
  const autoJoinedRef = useRef(false);
  const advancingQueueRef = useRef(false);
  const pendingVideoSyncRef = useRef<ServerMessage & { type: "video_changed" } | null>(
    null
  );
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [tunnelError, setTunnelError] = useState<string | null>(null);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [playerLayout, setPlayerLayout] = useState<PlayerLayoutMode>("default");
  const [closingRoom, setClosingRoom] = useState(false);
  const [browsingCatalog, setBrowsingCatalog] = useState(false);
  const [openManualEntryKey, setOpenManualEntryKey] = useState(0);
  const [streamServer, setStreamServer] = useState<string | null>(null);
  const [serverPickerOpen, setServerPickerOpen] = useState(false);
  const [embedSettingsMode, setEmbedSettingsMode] = useState(false);
  const [pauseArt, setPauseArt] = useState<{
    posterUrl: string | null;
    backdropUrl: string | null;
    overview: string | null;
    episodeName: string | null;
  } | null>(null);
  const canPartyShare = usePartyShareSurface();
  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;
  const isDefault = playerLayout === "default" && !isFullscreen;
  const isFullwidth = playerLayout === "fullwidth" && !isFullscreen;
  const isLgUp = useIsLgUp();
  const useResizableDesktop = isLgUp && !isFullscreen;
  const defaultResizable = isDefault && useResizableDesktop;

  const room = useRoomState({ roomId, code });

  const hasHostKey =
    typeof sessionStorage !== "undefined" &&
    !!sessionStorage.getItem(`host_key_${roomId}`);
  const embedManualStart =
    room.videoIsEmbed &&
    !!room.videoEmbedUrl &&
    isYouTubeUrl(room.videoEmbedUrl) &&
    !hasHostKey &&
    !room.isHost;

  const isGuestViewer = !hasHostKey && !room.isHost;
  /** Guests always mirror host; only nav-bar actions may emit local time. */
  const followHostOnly = isGuestViewer;

  const canControlPlayback =
    room.isHost || room.guestControlsEnabled;
  const canChangeVideo = room.isHost || room.guestVideoControlEnabled;

  const exitFullscreenView = useCallback(async () => {
    if (getFullscreenElement()) {
      try {
        await exitDocumentFullscreen();
      } catch {
        /* ignore */
      }
    }
    setIsPseudoFullscreen(false);
  }, []);

  const handleLayoutChange = (mode: LayoutToggleMode) => {
    if (isFullscreen) {
      void exitFullscreenView();
      setPlayerLayout("fullwidth");
      window.scrollTo({ top: 0, behavior: "auto" });
      return;
    }

    const next = toggleLayoutMode(playerLayout, mode);
    setPlayerLayout(next);
    if (next === "fullwidth") {
      window.scrollTo({ top: 0, behavior: "auto" });
    }
  };

  useEffect(() => {
    const err = sessionStorage.getItem(`tunnel_error_${roomId}`);
    if (err) {
      setTunnelError(err);
      sessionStorage.removeItem(`tunnel_error_${roomId}`);
    }
  }, [roomId]);

  const wsSendRef = useRef<(msg: Parameters<ReturnType<typeof useWebSocket>["send"]>[0]) => void>(
    () => undefined
  );

  const {
    playback,
    syncStatus,
    syncDriftSec,
    guestSyncToHost,
    embedNeedsUserStart,
    embedSyncing,
    applyRemote,
    applyRemoteJoin,
    resetSyncForNewVideo,
    handleEmbedUserStarted,
    handlePlay,
    handlePause,
    handleSeeked,
    userPlay,
    userPause,
    userSeek,
    userSkip,
    setPlayback,
    refreshLocalTime,
  } = usePlayerSync({
    kind: room.videoIsEmbed ? "embed" : "video",
    videoRef,
    embedRef,
    onPlay: (time) => wsSendRef.current({ type: "play", time }),
    onPause: (time) => wsSendRef.current({ type: "pause", time }),
    onSeek: (time) => wsSendRef.current({ type: "seek", time }),
    onState: (time, playing) =>
      wsSendRef.current({ type: "state", time, playing }),
    onSyncReport: followHostOnly
      ? (driftMs) =>
          wsSendRef.current({ type: "sync_report", drift_ms: driftMs })
      : undefined,
    canControl: canControlPlayback,
    followHostOnly,
    embedManualStart,
  });

  const { volume, muted, setVolume, toggleMute } = usePlayerVolume({
    kind: room.videoIsEmbed ? "embed" : "video",
    videoRef,
    embedRef,
  });

  const playbackQuality = usePlaybackQuality({
    roomId,
    code,
    videoRef,
    hasVideo: room.hasVideo,
    videoIsEmbed: room.videoIsEmbed,
    videoIsHls: room.videoIsHls,
    videoQualities: room.videoQualities,
    setVideoQualities: room.setVideoQualities,
  });

  const partyPlayMeta = resolvePartyPlayMeta(
    roomId,
    room.videoEmbedUrl,
    room.videoFilename
  );
  const streamProviderId =
    getStreamPluginIdForEmbedUrl(room.videoEmbedUrl) ||
    partyPlayMeta?.providerId ||
    null;
  const showPartyStreamExtras =
    canChangeVideo &&
    room.videoIsEmbed &&
    !!room.videoEmbedUrl &&
    !!partyPlayMeta &&
    activePluginHasServerChoice(streamProviderId);
  const skipTitle = partyPlayMeta
    ? {
        media: partyPlayMeta.media,
        id: partyPlayMeta.id,
        season: partyPlayMeta.season,
        episode: partyPlayMeta.episode,
        title: partyPlayMeta.title || room.videoFilename || undefined,
        contentKind: partyPlayMeta.contentKind,
      }
    : null;
  const skipClock = followHostOnly
    ? playback.time
    : playback.playing
      ? currentTime || playback.time
      : playback.time;
  const { action: skipAction } = useSkipSegments(
    skipTitle,
    skipClock,
    duration
  );

  useEffect(() => {
    setStreamServer(getActivePluginPreferredServer(streamProviderId));
    setEmbedSettingsMode(false);
  }, [streamProviderId, room.videoEmbedUrl]);

  useEffect(() => {
    if (!partyPlayMeta) {
      setPauseArt(null);
      return;
    }
    let cancelled = false;
    const { media, id, season, episode } = partyPlayMeta;
    void (async () => {
      try {
        const detail = await fetchCatalogDetail(media, id);
        if (cancelled) return;
        let overview = (detail.overview || "").trim() || null;
        let episodeName: string | null = null;
        if (media === "tv") {
          try {
            const seasonData = await fetchTvSeason(id, season);
            const ep = seasonData.episodes.find(
              (e) => e.episode_number === episode
            );
            if (ep) {
              episodeName = (ep.name || "").trim() || null;
              const epOverview = (ep.overview || "").trim();
              if (epOverview) overview = epOverview;
            }
          } catch {
            /* keep show overview */
          }
        }
        if (cancelled) return;
        setPauseArt({
          posterUrl: detail.poster_url ?? null,
          backdropUrl: detail.backdrop_url ?? null,
          overview,
          episodeName,
        });
      } catch {
        if (!cancelled) setPauseArt(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    partyPlayMeta?.media,
    partyPlayMeta?.id,
    partyPlayMeta?.season,
    partyPlayMeta?.episode,
  ]);

  const { streamQuality, isHlsVideo, playbackHlsUrl } = playbackQuality;

  const joinPayloadRef = useRef<{
    code: string;
    host_key?: string;
    username: string;
    device_id: string;
  } | null>(null);

  const handleWsOpen = useCallback(() => {
    const payload = joinPayloadRef.current;
    if (payload) {
      wsSendRef.current({
        type: "join",
        code: payload.code,
        host_key: payload.host_key,
        username: payload.username,
        device_id: payload.device_id,
      });
    }
  }, []);

  const handleWsMessage = useCallback(
    (msg: ServerMessage) => {
      room.handleServerMessage(msg);

      switch (msg.type) {
        case "video_changed": {
          resetSyncForNewVideo();
          pendingVideoSyncRef.current = msg;
          setCurrentTime(0);
          setDuration(0);
          break;
        }
        case "play":
          pendingVideoSyncRef.current = null;
          applyRemote({ time: msg.time, playing: true }, "play");
          break;
        case "pause":
          pendingVideoSyncRef.current = null;
          applyRemote({ time: msg.time, playing: false }, "pause");
          break;
        case "seek":
          pendingVideoSyncRef.current = null;
          applyRemote(
            { time: msg.time, playing: playback.playing },
            "seek"
          );
          break;
        case "state":
          pendingVideoSyncRef.current = null;
          applyRemote({ time: msg.time, playing: msg.playing }, "state");
          break;
        case "joined":
          pendingVideoSyncRef.current = null;
          applyRemoteJoin(normalizePlayback(msg.playback));
          break;
      }
    },
    [room, applyRemote, applyRemoteJoin, playback.playing, resetSyncForNewVideo]
  );

  const videoSyncKey = `${room.videoFilename ?? ""}:${room.videoEmbedUrl ?? ""}:${room.videoIsHls}:${room.videoIsEmbed}`;

  useEffect(() => {
    const pending = pendingVideoSyncRef.current;
    if (!pending || !room.hasVideo) return;
    pendingVideoSyncRef.current = null;
    const playback = normalizePlayback(pending.playback);
    applyRemote(playback, playback.playing ? "play" : "pause");
  }, [videoSyncKey, room.hasVideo, applyRemote]);

  const { connected, send } = useWebSocket({
    roomId,
    code,
    enabled: !!code && !showJoin && !solo && !room.wasKicked && !room.wasRoomClosed,
    onMessage: handleWsMessage,
    onOpen: handleWsOpen,
  });

  wsSendRef.current = send;

  const handleJoin = useCallback((nameOverride?: string) => {
    const hostKey = sessionStorage.getItem(`host_key_${roomId}`) ?? undefined;
    const trimmed = (
      nameOverride?.trim() ||
      username.trim() ||
      profileName
    ).trim();
    if (!trimmed) {
      setJoinNameError("Enter a name to join");
      return;
    }
    setJoinNameError(null);
    setSolo(false);
    usernameRef.current = trimmed;
    joinPayloadRef.current = {
      code,
      host_key: hostKey,
      username: trimmed,
      device_id: getDeviceId(),
    };
    try {
      sessionStorage.removeItem(`pending_username_${roomId}`);
    } catch {
      /* ignore */
    }
    setShowJoin(false);
  }, [code, roomId, username, profileName]);

  useEffect(() => {
    setProfileName(getActiveProfile()?.name?.trim() || "");
  }, [roomId]);

  useEffect(() => {
    if (autoJoinedRef.current) return;
    let pending = "";
    try {
      pending = sessionStorage.getItem(`pending_username_${roomId}`) ?? "";
    } catch {
      pending = "";
    }
    // Returning from catalog pick-mode may still have the name on the party session.
    if (!pending.trim()) {
      try {
        const raw = sessionStorage.getItem("oxidesync_party_pick");
        if (raw) {
          const pick = JSON.parse(raw) as {
            roomId?: string;
            username?: string;
          };
          if (pick.roomId === roomId && pick.username?.trim()) {
            pending = pick.username.trim();
          }
        }
      } catch {
        /* ignore */
      }
    }
    if (!pending.trim()) return;
    autoJoinedRef.current = true;
    setUsername(pending);
    handleJoin(pending);
  }, [roomId, handleJoin]);

  const handleFullscreen = async () => {
    const el = containerRef.current;
    if (!el) return;

    if (isFullscreen) {
      await exitFullscreenView();
      setPlayerLayout("default");
      return;
    }

    setPlayerLayout("fullwidth");
    window.scrollTo({ top: 0, behavior: "auto" });

    try {
      await requestElementFullscreen(el);
    } catch {
      setIsPseudoFullscreen(true);
    }
  };

  useEffect(() => {
    return onFullscreenChange(() => {
      setIsNativeFullscreen(getFullscreenElement() === containerRef.current);
    });
  }, []);

  useEffect(() => {
    if (!isPseudoFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsPseudoFullscreen(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [isPseudoFullscreen]);

  useEffect(() => {
    if (room.videoIsEmbed) return;
    const video = videoRef.current;
    if (!video) return;
    const onMeta = () => setDuration(video.duration);
    const onTime = () => {
      if (!playback.playing) return;
      setCurrentTime(video.currentTime);
    };
    video.addEventListener("loadedmetadata", onMeta);
    video.addEventListener("timeupdate", onTime);
    return () => {
      video.removeEventListener("loadedmetadata", onMeta);
      video.removeEventListener("timeupdate", onTime);
    };
  }, [room.hasVideo, room.videoIsEmbed, playback.playing]);

  useEffect(() => {
    if (playback.playing) return;
    setCurrentTime(playback.time);
  }, [playback.time, playback.playing]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let raf = 0;
    const nudgeEmbeds = () => {
      raf = 0;
      // Kick iframe layout without a React setState (avoids pause-overlay thrash).
      el.querySelectorAll("iframe").forEach((frame) => {
        const node = frame as HTMLElement;
        const prev = node.style.transform;
        node.style.transform = "translateZ(0)";
        void node.offsetWidth;
        node.style.transform = prev;
      });
      window.dispatchEvent(new Event("resize"));
    };

    const onResize = () => {
      if (raf) return;
      raf = window.requestAnimationFrame(nudgeEmbeds);
    };

    const observer = new ResizeObserver(onResize);
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [room.hasVideo]);

  useEffect(() => {
    if (!room.wasRoomClosed) return;
    clearRoomSession(roomId);
    redirectHomeWithFlash(
      room.error ?? "The room was closed by the host. You have been sent back to home."
    );
  }, [room.wasRoomClosed, room.error, roomId]);

  const handleLayoutChanged = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    el.querySelectorAll("iframe").forEach((frame) => {
      const node = frame as HTMLElement;
      const prev = node.style.transform;
      node.style.transform = "translateZ(0)";
      void node.offsetWidth;
      node.style.transform = prev;
    });
    window.dispatchEvent(new Event("resize"));
  }, []);

  const youtubeAwaitingNavPlay = embedManualStart && embedNeedsUserStart;

  /** Guests mirror host on the nav bar — playback buttons only when allowed. */
  const navPlaybackDisabled =
    followHostOnly && !room.guestControlsEnabled && !youtubeAwaitingNavPlay;

  const handleNavPlay = useCallback(() => {
    if (youtubeAwaitingNavPlay) {
      guestSyncToHost();
      return;
    }
    if (navPlaybackDisabled) return;
    userPlay();
  }, [
    youtubeAwaitingNavPlay,
    navPlaybackDisabled,
    guestSyncToHost,
    userPlay,
  ]);

  const handleNavPause = useCallback(() => {
    if (navPlaybackDisabled || youtubeAwaitingNavPlay) return;
    userPause();
  }, [navPlaybackDisabled, youtubeAwaitingNavPlay, userPause]);

  const handleNavSeek = useCallback(
    (time: number) => {
      if (navPlaybackDisabled || youtubeAwaitingNavPlay) return;
      userSeek(time);
    },
    [navPlaybackDisabled, youtubeAwaitingNavPlay, userSeek]
  );

  const handleNavSkip = useCallback(
    (delta: number) => {
      if (navPlaybackDisabled || youtubeAwaitingNavPlay) return;
      userSkip(delta);
    },
    [navPlaybackDisabled, youtubeAwaitingNavPlay, userSkip]
  );

  const displayPlaying = youtubeAwaitingNavPlay ? false : playback.playing;

  const displayCurrentTime = followHostOnly ? playback.time : playback.playing
    ? currentTime || playback.time
    : playback.time;

  if (!code) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-red-400">Missing room code</p>
      </main>
    );
  }

  if (room.wasKicked) {
    return (
      <main className="cyber-page-bg flex min-h-screen items-center justify-center p-6">
        <CyberDecor />
        <div className="relative z-10 w-full max-w-sm">
          <CyberWindow title="ACCESS_DENIED" variant="dark">
            <h2 className="font-display text-sm font-bold uppercase tracking-wider text-white">
              Removed from room
            </h2>
            <p className="mt-2 font-body text-sm text-gray-400">
              {room.error ?? "You were removed by the host."}
            </p>
            <button
              type="button"
              onClick={() => {
                clearRoomSession(roomId);
                navigateToHome();
              }}
              className="cyber-btn mt-4 w-full"
            >
              Back to home
            </button>
          </CyberWindow>
        </div>
      </main>
    );
  }

  if (room.wasRoomClosed) {
    return (
      <main className="flex min-h-screen items-center justify-center p-6">
        <p className="text-gray-400">Sending you back to home...</p>
      </main>
    );
  }

  if (showJoin) {
    const canJoin = Boolean(username.trim() || profileName);
    return (
      <main className="cyber-page-bg flex min-h-screen items-center justify-center p-6">
        <CyberDecor />
        <div className="relative z-10 w-full max-w-sm">
          <CyberWindow title="JOIN_SESSION" variant="dark">
            <h2 className="font-display text-sm font-bold uppercase tracking-wider text-accent-glow">
              Join watch party
            </h2>
            <p className="mt-2 text-xs text-gray-400">
              Type a display name so others know who joined.
            </p>
            <form
              className="mt-4 space-y-3"
              onSubmit={(e) => {
                e.preventDefault();
                handleJoin();
              }}
            >
              <label className="block">
                <span className="sr-only">Your name</span>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => {
                    setUsername(e.target.value);
                    if (joinNameError) setJoinNameError(null);
                  }}
                  placeholder={profileName || "Your name"}
                  maxLength={32}
                  autoFocus
                  autoComplete="nickname"
                  className="cyber-input-dark solo-party-name-input w-full"
                  aria-invalid={!!joinNameError}
                  aria-describedby={
                    joinNameError ? "join-name-error" : undefined
                  }
                />
              </label>
              {joinNameError && (
                <p id="join-name-error" className="text-sm text-red-400">
                  {joinNameError}
                </p>
              )}
              <button
                type="submit"
                disabled={!canJoin}
                className="cyber-btn w-full disabled:cursor-not-allowed disabled:opacity-40"
              >
                Join room
              </button>
            </form>
          </CyberWindow>
        </div>
      </main>
    );
  }

  const src =
    room.hasVideo && !isHlsVideo && !room.videoIsEmbed
      ? videoUrl(roomId, code, streamQuality.qualityId)
      : null;

  const inlinePlayerClass = isFullwidth
    ? "relative z-10 h-full w-full min-h-0 bg-black"
    : isDefault && useResizableDesktop
      ? "relative h-full w-full min-h-0"
      : "relative w-full shrink-0";

  const fullscreenPlayerClass =
    "fixed inset-0 z-[100] h-[100dvh] w-[100dvw] bg-black";

  const pipPlayerClass =
    "party-watch-pip fixed bottom-4 right-4 z-[55] aspect-video w-[min(22rem,42vw)] overflow-hidden rounded-xl bg-black shadow-[0_18px_50px_rgba(0,0,0,0.65)] ring-1 ring-white/15";

  const updateRoomSettings = (
    patch: Partial<{
      guestControlsEnabled: boolean;
      fullscreenChatToasts: boolean;
      guestVideoControlEnabled: boolean;
      fileUploadEnabled: boolean;
      gifLibraryEnabled: boolean;
    }>
  ) => {
    if (!room.isHost) return;
    const hostKey = sessionStorage.getItem(`host_key_${roomId}`);
    if (!hostKey) return;

    const guestControlsEnabled =
      patch.guestControlsEnabled ?? room.guestControlsEnabled;
    const fullscreenChatToasts =
      patch.fullscreenChatToasts ?? room.fullscreenChatToasts;
    const guestVideoControlEnabled =
      patch.guestVideoControlEnabled ?? room.guestVideoControlEnabled;
    const fileUploadEnabled = patch.fileUploadEnabled ?? room.fileUploadEnabled;
    const gifLibraryEnabled = patch.gifLibraryEnabled ?? room.gifLibraryEnabled;

    const giphyKey = gifLibraryEnabled
      ? getStoredGiphyApiKey().trim()
      : "";

    // Only flip GIF on locally when a key will be registered on the server.
    const effectiveGif = gifLibraryEnabled && (!!giphyKey || room.gifLibraryEnabled);
    if (gifLibraryEnabled && !giphyKey && !room.gifLibraryEnabled) {
      return;
    }

    room.setGuestControlsEnabled(guestControlsEnabled);
    room.setFullscreenChatToasts(fullscreenChatToasts);
    room.setGuestVideoControlEnabled(guestVideoControlEnabled);
    room.setFileUploadEnabled(fileUploadEnabled);
    room.setGifLibraryEnabled(effectiveGif);

    const payload: {
      type: "update_settings";
      host_key: string;
      guest_controls_enabled: boolean;
      fullscreen_chat_toasts_enabled: boolean;
      guest_video_control_enabled: boolean;
      file_upload_enabled: boolean;
      gif_library_enabled: boolean;
      giphy_api_key?: string;
    } = {
      type: "update_settings",
      host_key: hostKey,
      guest_controls_enabled: guestControlsEnabled,
      fullscreen_chat_toasts_enabled: fullscreenChatToasts,
      guest_video_control_enabled: guestVideoControlEnabled,
      file_upload_enabled: fileUploadEnabled,
      gif_library_enabled: effectiveGif,
    };

    if (effectiveGif && giphyKey) {
      payload.giphy_api_key = giphyKey;
    }

    send(payload);
  };

  const hostKey =
    typeof sessionStorage !== "undefined"
      ? sessionStorage.getItem(`host_key_${roomId}`) ?? undefined
      : undefined;

  const handleVideoEnded = async () => {
    if (!canChangeVideo || advancingQueueRef.current) return;
    // Empty queue is ok for series: backend soft-advances to the next episode.
    if (
      room.queue.length === 0 &&
      !derivePartyUpcomingEpisode(
        room.videoEmbedUrl,
        room.videoFilename,
        room.videoIsEmbed
      )
    ) {
      return;
    }

    advancingQueueRef.current = true;
    try {
      await advanceQueue(roomId, code, room.isHost ? hostKey : undefined);
    } catch {
      /* ignore — another client may have advanced */
    } finally {
      window.setTimeout(() => {
        advancingQueueRef.current = false;
      }, 2000);
    }
  };

  const handlePlayNext = () => void handleVideoEnded();

  const handleRemoveFromQueue = async (itemId: string) => {
    if (!canChangeVideo) return;
    try {
      await removeQueueItem(
        roomId,
        itemId,
        code,
        room.isHost ? hostKey : undefined
      );
    } catch (err) {
      alert(err instanceof Error ? err.message : "Could not remove from queue");
    }
  };

  const handleVideoSet = (
    filename: string,
    isHls?: boolean,
    hlsUrl?: string,
    isEmbed?: boolean,
    embedUrl?: string,
    qualities?: VideoQualityOption[]
  ) => {
    room.setHasVideo(true);
    room.setVideoFilename(filename);
    room.setVideoIsHls(!!isHls);
    room.setVideoHlsUrl(hlsUrl ?? null);
    room.setVideoIsEmbed(!!isEmbed);
    room.setVideoEmbedUrl(embedUrl ?? null);
    room.setVideoQualities(qualities ?? []);
  };

  const handleCloseRoom = async () => {
    if (!room.isHost || closingRoom) return;

    const key = hostKey ?? joinPayloadRef.current?.host_key;
    if (!key) {
      alert("Host key missing — go to home and create the room again.");
      return;
    }

    setClosingRoom(true);
    try {
      await closeRoom(roomId, code, key);
      clearPartyPickSession();
      clearRoomSession(roomId);
      redirectHomeWithFlash("The room is closed.");
    } catch (err) {
      setClosingRoom(false);
      alert(err instanceof Error ? err.message : "Could not close room");
    }
  };

  const handleExitToHome = () => {
    clearPartyPickSession();
    clearRoomSession(roomId);
    navigateToHome();
  };

  const handleBrowseCatalog = () => {
    if (!canUsePartyShareSurface()) return;
    // Stay on the watch page so playback (and sync) keeps running in a corner PiP.
    void exitFullscreenView();
    setPartyPickSession({
      roomId,
      code,
      hostKey: room.isHost ? hostKey : undefined,
      username: usernameRef.current || username || undefined,
    });
    setBrowsingCatalog(true);
  };

  const handleCloseCatalogBrowse = () => {
    setBrowsingCatalog(false);
    clearPartyPickSession();
  };

  const handlePasteLink = () => {
    setOpenManualEntryKey((n) => n + 1);
    if (typeof document !== "undefined") {
      window.requestAnimationFrame(() => {
        document
          .getElementById("party-video-source")
          ?.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    }
  };

  const videoSourceProps = {
    roomId,
    code,
    hostKey: room.isHost ? hostKey : undefined,
    username: usernameRef.current || username,
    hasVideo: room.hasVideo,
    fileUploadEnabled: room.fileUploadEnabled,
    onVideoSet: handleVideoSet,
    onBrowseCatalog:
      canChangeVideo && canPartyShare ? handleBrowseCatalog : undefined,
    allowStreamEmbeds: canPartyShare,
    openManualEntryKey,
  };

  const showBottomVideoPicker = canChangeVideo && room.hasVideo;
  const isCinemaPanels = isFullwidth && !isFullscreen;
  const cinemaChatClass = isCinemaPanels
    ? showBottomVideoPicker
      ? "rounded-none"
      : "rounded-none lg:rounded-r-xl"
    : undefined;
  const cinemaPickerClass = isCinemaPanels
    ? "rounded-none lg:rounded-r-xl"
    : undefined;

  const emptyVideoPicker =
    canChangeVideo && !room.hasVideo ? (
      <VideoSource {...videoSourceProps} variant="overlay" />
    ) : undefined;

  const videoPickerPanel = showBottomVideoPicker ? (
    <VideoSource {...videoSourceProps} className={cinemaPickerClass} />
  ) : null;

  const handleKick = (targetClientId: string) => {
    if (!room.isHost || !hostKey) return;
    send({ type: "kick", host_key: hostKey, client_id: targetClientId });
  };

  const roomInfo = (
    <RoomInfo
      roomId={roomId}
      joinCode={code}
      shareUrl={room.shareUrl}
      memberCount={room.memberCount}
      members={room.members}
      selfClientId={room.clientId}
      isHost={room.isHost}
      onKick={room.isHost ? handleKick : undefined}
      hasVideo={room.hasVideo}
      videoFilename={room.videoFilename}
      videoEmbedUrl={room.videoEmbedUrl}
      videoIsEmbed={room.videoIsEmbed}
      videoIsHls={room.videoIsHls}
      queue={room.queue}
      canControlQueue={canChangeVideo}
      onPlayNext={handlePlayNext}
      onRemoveFromQueue={canChangeVideo ? handleRemoveFromQueue : undefined}
      syncStatus={syncStatus}
      syncDriftSec={syncDriftSec}
      syncPendingStart={embedManualStart && embedNeedsUserStart}
      onGuestSync={followHostOnly ? guestSyncToHost : undefined}
      className={
        isFullwidth && !isFullscreen
          ? "h-full min-h-0 w-full rounded-none lg:rounded-l-xl lg:rounded-r-none"
          : !isFullscreen
            ? "h-full min-h-0"
            : undefined
      }
      fullscreenChatToasts={room.fullscreenChatToasts}
      onFullscreenChatToastsChange={(enabled) =>
        updateRoomSettings({ fullscreenChatToasts: enabled })
      }
      guestControlsEnabled={room.guestControlsEnabled}
      onGuestControlsChange={(enabled) =>
        updateRoomSettings({ guestControlsEnabled: enabled })
      }
      guestVideoControlEnabled={room.guestVideoControlEnabled}
      onGuestVideoControlChange={(enabled) =>
        updateRoomSettings({ guestVideoControlEnabled: enabled })
      }
      fileUploadEnabled={room.fileUploadEnabled}
      onFileUploadChange={(enabled) =>
        updateRoomSettings({ fileUploadEnabled: enabled })
      }
      gifLibraryEnabled={room.gifLibraryEnabled}
      onGifLibraryChange={(enabled) =>
        updateRoomSettings({ gifLibraryEnabled: enabled })
      }
      onExitToHome={handleExitToHome}
      onCloseRoom={room.isHost ? handleCloseRoom : undefined}
      closingRoom={closingRoom}
    />
  );

  const chatPanel = (
    <Chat
      messages={room.chatMessages}
      onSend={(message) => send({ type: "chat", message })}
      disabled={!connected}
      gifLibraryEnabled={room.gifLibraryEnabled}
      roomGifProxy={
        room.gifLibraryEnabled
          ? { roomId, code }
          : null
      }
      className={cinemaChatClass}
    />
  );

  const errors = (
    <>
      {room.isHost && tunnelError && !room.shareUrl && (
        <p className="text-center text-sm text-amber-400">
          ngrok tunnel failed: {tunnelError}. Go back and check your key.
        </p>
      )}
      {room.error && (
        <p className="text-center text-sm text-red-400">{room.error}</p>
      )}
    </>
  );

  const layoutMode = isDefault ? "default" : "fullwidth";

  const pageSpacing = "gap-3 p-3 max-lg:pb-6";

  const mobileScroll = "max-lg:min-h-[100dvh] max-lg:overflow-y-auto";
  const desktopLock = "lg:h-[100dvh] lg:overflow-hidden";

  const mainClass = isFullscreen
    ? "flex min-h-screen flex-col"
    : isFullwidth
      ? `flex w-full flex-col bg-black ${mobileScroll} ${desktopLock} ${pageSpacing}`
      : `flex w-full flex-col ${mobileScroll} ${desktopLock} ${pageSpacing}`;

  const showGuestSyncOverlay = followHostOnly && !embedNeedsUserStart && embedSyncing;

  /** YouTube guests: block auto-play until first nav play click. */
  const youtubeManualStartMode = embedManualStart && embedNeedsUserStart;

  const guestSyncOverlay = showGuestSyncOverlay ? (
    <div className="pointer-events-none absolute inset-0 z-[13] flex flex-col items-center justify-center bg-black/75">
      <div
        className="h-12 w-12 animate-spin rounded-full border-4 border-white/20 border-t-accent"
        aria-hidden
      />
      <p className="mt-4 text-sm font-medium text-white">
        {syncStatus === "drifting"
          ? "Delayed — syncing with host..."
          : "Syncing with host..."}
      </p>
    </div>
  ) : null;

  const StreamPlayer = getStreamPluginPlayerForEmbedUrl(room.videoEmbedUrl);
  const useStreamSyncPlayer =
    Boolean(canPartyShare && StreamPlayer && room.videoEmbedUrl) &&
    activePluginOwnsEmbedUrl(room.videoEmbedUrl || "");

  const handlePartyServerChange = async (server: string | null) => {
    setStreamServer(server);
    if (!canChangeVideo || !partyPlayMeta) return;
    try {
      const source = await resolveActivePlay(
        {
          media: partyPlayMeta.media,
          id: partyPlayMeta.id,
          season: partyPlayMeta.season,
          episode: partyPlayMeta.episode,
          title: partyPlayMeta.title,
          contentKind: partyPlayMeta.contentKind,
        },
        {
          lastServer: server,
          autoplay: false,
          controlsEnabled: false,
        }
      );
      if (!source?.url) return;
      const label =
        partyPlayMeta.media === "tv"
          ? `${partyPlayMeta.title || room.videoFilename || "Stream"} · S${partyPlayMeta.season}E${partyPlayMeta.episode}`
          : partyPlayMeta.title || room.videoFilename || "Stream";
      await setVideoUrl(
        roomId,
        code,
        source.url,
        label,
        false,
        true,
        room.isHost ? hostKey ?? undefined : undefined,
        [],
        usernameRef.current || username || undefined
      );
      storePartyPlayMeta(roomId, {
        ...partyPlayMeta,
        providerId: source.providerId,
      });
      room.setVideoEmbedUrl(source.url);
      room.setVideoFilename(label);
      room.setVideoIsEmbed(true);
      room.setHasVideo(true);
    } catch {
      /* keep current source */
    }
  };

  const playerShell = (
    <FloatingPlayerShell
        ref={containerRef}
        isFullscreen={isFullscreen && !browsingCatalog}
        isPip={browsingCatalog}
        inlineClassName={inlinePlayerClass}
        fullscreenClassName={fullscreenPlayerClass}
        pipClassName={pipPlayerClass}
      >
        <PlayerOverlay
          fillScreen={
            isFullscreen ||
            defaultResizable ||
            browsingCatalog ||
            !displayPlaying
          }
          letterbox={
            displayPlaying &&
            room.hasVideo &&
            !isFullscreen &&
            !browsingCatalog &&
            !defaultResizable
          }
          edgeToEdge={false}
          playing={displayPlaying}
          currentTime={displayCurrentTime}
          duration={duration}
          isFullscreen={isFullscreen && !browsingCatalog}
          onPlay={handleNavPlay}
          onPause={handleNavPause}
          onSeek={handleNavSeek}
          onSkip={handleNavSkip}
          onFullscreen={() => {
            if (browsingCatalog) {
              handleCloseCatalogBrowse();
              return;
            }
            void handleFullscreen();
          }}
          volume={volume}
          muted={muted}
          onVolumeChange={setVolume}
          onToggleMute={toggleMute}
          layoutMode={playerLayout}
          onLayoutChange={handleLayoutChange}
          chatMessages={room.chatMessages}
          fullscreenChatToasts={
            browsingCatalog ? false : room.fullscreenChatToasts
          }
          controlsDisabled={navPlaybackDisabled}
          controlsPinned={serverPickerOpen || embedSettingsMode}
          allowEmbedInteraction={embedSettingsMode}
          showQualityPicker={
            browsingCatalog ? false : playbackQuality.showQualityPicker
          }
          castVideoRef={
            room.hasVideo && !room.videoIsEmbed ? videoRef : undefined
          }
          castMediaUrl={
            room.hasVideo && !room.videoIsEmbed
              ? playbackHlsUrl || src || null
              : null
          }
          qualityOptions={playbackQuality.qualityOptions}
          qualityLevel={playbackQuality.qualityLevel}
          onQualityChange={playbackQuality.onQualityChange}
          qualityLoading={playbackQuality.qualityLoading}
          emptyStateContent={browsingCatalog ? undefined : emptyVideoPicker}
          extraRightControls={
            showPartyStreamExtras && partyPlayMeta ? (
              <SoloWatchExtras
                currentTime={displayCurrentTime}
                media={partyPlayMeta.media}
                id={partyPlayMeta.id}
                season={partyPlayMeta.season}
                episode={partyPlayMeta.episode}
                title={partyPlayMeta.title || room.videoFilename || undefined}
                contentKind={partyPlayMeta.contentKind}
                pluginId={streamProviderId}
                onPickerOpenChange={setServerPickerOpen}
                onOpenEmbedSettings={() => setEmbedSettingsMode(true)}
                onServerChange={(server) => {
                  void handlePartyServerChange(server);
                }}
              />
            ) : null
          }
          skipPrompt={
            canControlPlayback ? (
              <SkipSegmentButton
                action={skipAction}
                onSkip={(seekTo) => {
                  embedRef.current?.seek(seekTo);
                  setCurrentTime(seekTo);
                  userSeek(seekTo);
                }}
              />
            ) : null
          }
          pauseMedia={
            browsingCatalog || !room.hasVideo
              ? null
              : {
                  title:
                    partyPlayMeta?.title ||
                    room.videoFilename ||
                    "Watch party",
                  subtitle:
                    partyPlayMeta?.media === "tv"
                      ? [
                          `S${partyPlayMeta.season}E${partyPlayMeta.episode}`,
                          pauseArt?.episodeName,
                        ]
                          .filter(Boolean)
                          .join(" · ")
                      : partyPlayMeta?.media === "movie"
                        ? "Movie"
                        : undefined,
                  description: pauseArt?.overview ?? null,
                  posterUrl: pauseArt?.posterUrl ?? null,
                  backdropUrl: pauseArt?.backdropUrl ?? null,
                }
          }
        >
          {room.videoIsEmbed && room.videoEmbedUrl ? (
            useStreamSyncPlayer && StreamPlayer ? (
              <div className="relative h-full w-full">
                <StreamPlayer
                  key={`party-stream-${streamProviderId || "x"}-${streamServer || "auto"}`}
                  ref={embedRef}
                  embedUrl={room.videoEmbedUrl}
                  lastServer={streamServer}
                  volume={volume}
                  muted={muted}
                  interactive={embedSettingsMode}
                  mutePlaybackEvents={followHostOnly}
                  onPlay={handlePlay}
                  onPause={handlePause}
                  onSeeked={handleSeeked}
                  onTimeUpdate={(time, dur) => {
                    if (!followHostOnly) setCurrentTime(time);
                    if (dur > 0) setDuration(dur);
                  }}
                  onEnded={() => void handleVideoEnded()}
                />
                {guestSyncOverlay}
              </div>
            ) : isYouTubeUrl(room.videoEmbedUrl) ? (
              <div className="relative h-full w-full">
                <YouTubePlayer
                  ref={embedRef}
                  videoUrl={room.videoEmbedUrl}
                  shouldPlay={displayPlaying}
                  volume={volume}
                  muted={muted}
                  manualStartMode={youtubeManualStartMode}
                  allowUserInteraction={false}
                  mutePlaybackEvents={followHostOnly}
                  onUserStarted={handleEmbedUserStarted}
                  onPlay={handlePlay}
                  onPause={handlePause}
                  onSeeked={handleSeeked}
                  onTimeUpdate={(time, dur) => {
                    if (!followHostOnly) setCurrentTime(time);
                    if (dur > 0) setDuration(dur);
                  }}
                  onEnded={() => void handleVideoEnded()}
                />
                {guestSyncOverlay}
                {!showGuestSyncOverlay && embedNeedsUserStart ? (
                  <div className="pointer-events-none absolute inset-0 z-[12] flex items-end justify-center bg-gradient-to-t from-black/80 via-black/20 to-transparent p-6 pb-10">
                    <p className="max-w-sm text-center text-sm text-amber-200">
                      Click play in the player controls below to start —
                      then you will follow the host&apos;s playback
                    </p>
                  </div>
                ) : null}
              </div>
            ) : isTikTokUrl(room.videoEmbedUrl) ? (
              <TikTokPlayer
                ref={embedRef}
                embedUrl={room.videoEmbedUrl}
                onPlay={handlePlay}
                onPause={handlePause}
                onSeeked={handleSeeked}
              />
            ) : (
              <GenericEmbedPlayer
                ref={embedRef}
                embedUrl={room.videoEmbedUrl}
                title={room.videoFilename || "Stream"}
                // Party guests follow host — host uses Oxide transport like solo.
                interactive={false}
                initialTime={playback.time > 5 ? playback.time : 0}
                estimatedDuration={duration > 0 ? duration : 0}
                onPlay={handlePlay}
                onPause={handlePause}
                onTimeUpdate={(time, dur) => {
                  if (!followHostOnly) setCurrentTime(time);
                  if (dur > 0) setDuration(dur);
                }}
                onEnded={() => void handleVideoEnded()}
              />
            )
          ) : (
            <div className="relative h-full w-full">
              <VideoPlayer
                ref={videoRef}
                src={src}
                hlsUrl={playbackHlsUrl}
                showPlaceholder={!canChangeVideo}
                onPlay={handlePlay}
                onPause={handlePause}
                onSeeked={handleSeeked}
                onEnded={() => void handleVideoEnded()}
              />
              {guestSyncOverlay}
            </div>
          )}
        </PlayerOverlay>
      </FloatingPlayerShell>
  );

  const showLayoutErrors =
    (room.isHost && !!tunnelError && !room.shareUrl) || !!room.error;

  const layoutPanels = (
    <WatchPageLayout
      mode={layoutMode}
      resizable={useResizableDesktop && !browsingCatalog}
      isFullscreen={isFullscreen || browsingCatalog}
      showVideoPicker={showBottomVideoPicker && !browsingCatalog}
      player={playerShell}
      roomInfo={roomInfo}
      chatArea={
        <div className="flex h-full min-h-0 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">{chatPanel}</div>
          {showLayoutErrors ? (
            <div className="shrink-0 pt-2">{errors}</div>
          ) : null}
        </div>
      }
      videoPicker={videoPickerPanel}
      onLayoutChanged={handleLayoutChanged}
    />
  );

  return (
    <main className={`${mainClass}${browsingCatalog ? " is-party-browsing" : ""}`}>
      <PrivacyReferrerGuard />
      {layoutPanels}
      {browsingCatalog && (
        <PartyCatalogOverlay
          onClose={handleCloseCatalogBrowse}
          hasVideo={room.hasVideo}
        />
      )}
    </main>
  );
}

export default function WatchPageClient() {
  const [mounted, setMounted] = useState(false);
  const [route, setRoute] = useState({ roomId: "", code: "" });

  useEffect(() => {
    setRoute(watchRouteFromLocation());
    setMounted(true);
  }, []);

  if (!mounted) {
    return (
      <main className="flex min-h-screen items-center justify-center">
        <p className="text-gray-400">Loading...</p>
      </main>
    );
  }

  return <WatchRoomInner roomId={route.roomId} code={route.code} />;
}
