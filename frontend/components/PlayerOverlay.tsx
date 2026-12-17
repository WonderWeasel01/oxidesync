"use client";

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";

import { CastButton } from "@/components/CastButton";
import {
  CinemaIcon,
  CloseIcon,
  ExpandWindowIcon,
  FloatingWindowIcon,
  Forward10Icon,
  FullscreenExitIcon,
  FullscreenIcon,
  PauseIcon,
  PlayIcon,
  Rewind10Icon,
  VolumeIcon,
  VolumeMuteIcon,
} from "@/components/PlayerIcons";
import { FullscreenChatToasts } from "@/components/FullscreenChatToasts";
import { QualityPicker } from "@/components/QualityPicker";
import type { QualityOption } from "@/hooks/useHlsQuality";
import type { LayoutToggleMode, PlayerLayoutMode } from "@/lib/playerLayout";
import type { ChatMessage } from "@/types";

interface PlayerOverlayProps {
  fillScreen?: boolean;
  edgeToEdge?: boolean;
  letterbox?: boolean;
  playing: boolean;
  currentTime: number;
  duration: number;
  isFullscreen: boolean;
  onPlay: () => void;
  onPause: () => void;
  onSeek: (time: number) => void;
  onSkip: (delta: number) => void;
  onFullscreen: () => void;
  /** fullscreen = classic FS toggle; float = corner PiP / floating window (solo desktop). */
  windowControl?: "fullscreen" | "float";
  /** When windowControl is float: true while the player is in the corner mini-player. */
  isFloatingWindow?: boolean;
  /** Stop playback and leave the player (solo desktop). */
  onClose?: () => void;
  volume: number;
  muted: boolean;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  layoutMode: PlayerLayoutMode;
  onLayoutChange: (mode: LayoutToggleMode) => void;
  chatMessages?: ChatMessage[];
  fullscreenChatToasts?: boolean;
  controlsDisabled?: boolean;
  /** Let embed iframe receive clicks (e.g. YouTube guest first play). */
  allowEmbedInteraction?: boolean;
  /** Hide our overlay controls (use embed UI instead). */
  hideOverlayControls?: boolean;
  qualityOptions?: QualityOption[];
  qualityLevel?: number;
  onQualityChange?: (level: number) => void;
  showQualityPicker?: boolean;
  qualityLoading?: boolean;
  extraRightControls?: React.ReactNode;
  /** Native <video> for AirPlay / Chromecast (not iframe embeds). */
  castVideoRef?: React.RefObject<HTMLVideoElement | null>;
  /** Absolute media URL Chromecast receivers can fetch (optional). */
  castMediaUrl?: string | null;
  /** Optional chips above the progress bar. */
  aboveSeekControls?: React.ReactNode;
  emptyStateContent?: React.ReactNode;
  /** overlay = fade on video (party). below = bar under video (solo desktop, still auto-hides). */
  controlsPlacement?: "overlay" | "below";
  /** Hide cinema / layout toggle (solo watch). */
  showLayoutToggle?: boolean;
  /** Fired when chrome visibility changes (solo can hide Back bar too). */
  onControlsVisibleChange?: (visible: boolean) => void;
  /** Skip Intro / Skip Credits (intro-skip companion). */
  skipPrompt?: React.ReactNode;
  /** Next-episode countdown (shown with / after credits). */
  nextPrompt?: React.ReactNode;
  /** Keep the transport bar visible (e.g. while a Sub/Dub sheet is open). */
  controlsPinned?: boolean;
  /** When paused: blurred backdrop + title / synopsis (watch party). */
  pauseMedia?: {
    title: string;
    subtitle?: string;
    /** Episode or movie overview (progress lives on the transport bar). */
    description?: string | null;
    posterUrl?: string | null;
    backdropUrl?: string | null;
  } | null;
  children: React.ReactNode;
}

const HIDE_DELAY_MS = 5000;

function formatTime(seconds: number): string {
  if (!isFinite(seconds)) return "0:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export function PlayerOverlay({
  fillScreen,
  edgeToEdge,
  letterbox,
  playing,
  currentTime,
  duration,
  isFullscreen,
  onPlay,
  onPause,
  onSeek,
  onSkip,
  onFullscreen,
  windowControl = "fullscreen",
  isFloatingWindow = false,
  onClose,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  layoutMode,
  onLayoutChange,
  chatMessages = [],
  fullscreenChatToasts = true,
  controlsDisabled = false,
  allowEmbedInteraction = false,
  hideOverlayControls = false,
  qualityOptions = [],
  qualityLevel = -1,
  onQualityChange,
  showQualityPicker = false,
  qualityLoading = false,
  extraRightControls,
  castVideoRef,
  castMediaUrl = null,
  aboveSeekControls,
  emptyStateContent,
  controlsPlacement = "overlay",
  showLayoutToggle = true,
  onControlsVisibleChange,
  skipPrompt = null,
  nextPrompt = null,
  controlsPinned = false,
  pauseMedia = null,
  children,
}: PlayerOverlayProps) {
  const showEmptyPicker = !!emptyStateContent;
  const below = controlsPlacement === "below";
  const [controlsVisible, setControlsVisible] = useState(true);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const controlsPinnedRef = useRef(controlsPinned);
  controlsPinnedRef.current = controlsPinned;
  const playingRef = useRef(playing);
  playingRef.current = playing;
  const keepChrome = controlsPinned || !playing;

  const scheduleHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (controlsPinnedRef.current || !playingRef.current) {
      setControlsVisible(true);
      return;
    }
    hideTimer.current = setTimeout(() => {
      if (controlsPinnedRef.current || !playingRef.current) {
        setControlsVisible(true);
        return;
      }
      setControlsVisible(false);
    }, HIDE_DELAY_MS);
  }, []);

  const showControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  const registerActivity = useCallback(() => {
    setControlsVisible(true);
    scheduleHide();
  }, [scheduleHide]);

  const hideControlsInstant = useCallback(() => {
    if (controlsPinnedRef.current || !playingRef.current) return;
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
    setControlsVisible(false);
  }, []);

  const handleMouseLeave = useCallback(() => {
    if (isFullscreen || below) return;
    hideControlsInstant();
  }, [isFullscreen, below, hideControlsInstant]);

  const isTheaterSurface = !!letterbox;

  useEffect(() => {
    onControlsVisibleChange?.(controlsVisible);
  }, [controlsVisible, onControlsVisibleChange]);

  // TV: when the transport bar hides, park remote focus on Skip Intro if shown.
  useEffect(() => {
    if (controlsVisible) return;
    if (!document.documentElement.classList.contains("webos-tv")) return;
    const focusSkip = () => {
      const btn = document.querySelector<HTMLButtonElement>(
        ".oxide-skip-segment-wrap--lowered .oxide-skip-segment"
      );
      if (!btn) return false;
      btn.focus({ preventScroll: true });
      btn.classList.add("is-tv-focused");
      return true;
    };
    if (focusSkip()) return;
    const id = window.setTimeout(() => {
      focusSkip();
    }, 80);
    return () => window.clearTimeout(id);
  }, [controlsVisible]);

  // TV: Skip Intro sits above the transport bar — ArrowUp must leave it (show chrome).
  useEffect(() => {
    if (!document.documentElement.classList.contains("webos-tv")) return;
    const onKey = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null;
      const onSkip =
        active?.matches?.(".oxide-skip-segment, [data-oxide='skip-intro']") ||
        active?.closest?.(".oxide-skip-segment");
      if (!onSkip) return;

      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        setControlsVisible(true);
        scheduleHide();
        window.requestAnimationFrame(() => {
          const back = document.querySelector<HTMLElement>(
            ".solo-watch-back, .solo-tv-back, [data-oxide='watch-back']"
          );
          const play = document.querySelector<HTMLElement>(
            ".solo-watch-stage .solo-watch-ctrl, .solo-watch-transport [aria-label='Play'], .solo-watch-transport [aria-label='Pause']"
          );
          const target = back || play;
          if (!target) return;
          target.focus({ preventScroll: true });
          target.classList.add("is-tv-focused");
          active?.classList.remove("is-tv-focused");
        });
        return;
      }

      if (e.key === "ArrowDown") {
        e.preventDefault();
        e.stopPropagation();
        setControlsVisible(true);
        scheduleHide();
        window.requestAnimationFrame(() => {
          const play = document.querySelector<HTMLElement>(
            ".solo-watch-transport [aria-label='Play'], .solo-watch-transport [aria-label='Pause'], .solo-watch-stage button[aria-label='Play'], .solo-watch-stage button[aria-label='Pause']"
          );
          if (!play) return;
          play.focus({ preventScroll: true });
          play.classList.add("is-tv-focused");
          active?.classList.remove("is-tv-focused");
        });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [scheduleHide]);

  useEffect(() => {
    if (below) scheduleHide();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [below, scheduleHide]);

  useEffect(() => {
    if (!keepChrome) {
      scheduleHide();
      return;
    }
    setControlsVisible(true);
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, [keepChrome, scheduleHide]);

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;
  const volumePct = (muted ? 0 : volume) * 100;
  const wantPauseOverlay =
    !playing &&
    !showEmptyPicker &&
    !hideOverlayControls &&
    Boolean(pauseMedia?.title);
  const [pauseOverlayMounted, setPauseOverlayMounted] =
    useState(wantPauseOverlay);
  const [pauseOverlayVisible, setPauseOverlayVisible] =
    useState(wantPauseOverlay);
  const lastPauseMediaRef = useRef(pauseMedia);
  if (pauseMedia?.title) lastPauseMediaRef.current = pauseMedia;
  const displayPauseMedia = pauseMedia?.title
    ? pauseMedia
    : lastPauseMediaRef.current;
  const pauseArt =
    displayPauseMedia?.backdropUrl || displayPauseMedia?.posterUrl || null;

  useEffect(() => {
    if (wantPauseOverlay) {
      setPauseOverlayMounted(true);
      const reduce =
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (reduce) {
        setPauseOverlayVisible(true);
        return;
      }
      const id = window.requestAnimationFrame(() => {
        window.requestAnimationFrame(() => setPauseOverlayVisible(true));
      });
      return () => window.cancelAnimationFrame(id);
    }

    setPauseOverlayVisible(false);
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setPauseOverlayMounted(false);
      return;
    }
    const t = window.setTimeout(() => setPauseOverlayMounted(false), 160);
    return () => window.clearTimeout(t);
  }, [wantPauseOverlay]);

  const handleSurfaceClick = useCallback(() => {
    showControls();
    if (controlsDisabled || allowEmbedInteraction) return;
    if (playing) onPause();
    else onPlay();
  }, [showControls, controlsDisabled, allowEmbedInteraction, playing, onPause, onPlay]);

  const shellClass = below
    ? "relative h-full min-h-0 w-full overflow-hidden bg-black rounded-none"
    : letterbox
      ? "relative flex h-full min-h-0 w-full items-center justify-center overflow-hidden bg-black rounded-none"
      : fillScreen
        ? "relative h-full min-h-0 w-full overflow-hidden bg-black rounded-none"
        : edgeToEdge
          ? "relative aspect-video w-full overflow-hidden bg-black rounded-none"
          : "relative aspect-video w-full overflow-hidden rounded-xl bg-black";

  const surfaceClass =
    "relative m-auto aspect-video h-full max-h-full w-full max-w-full overflow-hidden bg-black";

  const seekMax = duration > 0 ? duration : Math.max(currentTime, 1);
  const seekValue = Math.min(Math.max(currentTime, 0), seekMax);

  const transportBar = !showEmptyPicker && !hideOverlayControls ? (
    <div
      className={
        below
          ? `absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black via-black/90 to-transparent px-4 pb-4 pt-14 transition-all duration-300 ${
              controlsVisible
                ? "pointer-events-auto translate-y-0 opacity-100"
                : "pointer-events-none translate-y-3 opacity-0"
            }`
          : `absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/60 to-transparent px-4 pb-4 pt-16 transition-all duration-300 ${
              controlsVisible
                ? "pointer-events-auto translate-y-0 opacity-100"
                : "pointer-events-none translate-y-4 opacity-0"
            }`
      }
      onPointerDown={registerActivity}
      onPointerMove={registerActivity}
      onClick={(e) => e.stopPropagation()}
    >
      {aboveSeekControls ? (
        <div
          className="mb-2.5 flex flex-wrap items-center justify-end gap-1.5"
          onMouseEnter={registerActivity}
          onFocusCapture={registerActivity}
        >
          {aboveSeekControls}
        </div>
      ) : null}
      <div className="mb-3 flex items-center gap-3">
        <span className="w-12 shrink-0 text-right font-mono text-xs text-white/80">
          {formatTime(currentTime)}
        </span>
        <div
          className="player-seek relative h-4 flex-1"
          style={
            {
              "--seek-pct": `${Math.min(100, Math.max(0, progress))}%`,
            } as CSSProperties
          }
        >
          <div className="player-seek-track" aria-hidden />
          <input
            type="range"
            min={0}
            max={seekMax}
            step={0.1}
            value={seekValue}
            disabled={controlsDisabled}
            aria-label="Seek"
            onChange={(e) => {
              onSeek(parseFloat(e.target.value));
              registerActivity();
            }}
            className="player-seek-input absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent"
          />
        </div>
        <span className="w-12 shrink-0 font-mono text-xs text-white/60">
          {formatTime(duration)}
        </span>
      </div>

      <div className="flex w-full items-center justify-between gap-2 overflow-x-auto">
        <div className="flex shrink-0 items-center gap-1">
          <OverlayButton
            label="Skip back 10 seconds"
            disabled={controlsDisabled}
            onClick={() => {
              onSkip(-10);
              registerActivity();
            }}
          >
            <Rewind10Icon />
          </OverlayButton>
          <OverlayButton
            label={playing ? "Pause" : "Play"}
            disabled={controlsDisabled}
            onClick={() => {
              if (playing) onPause();
              else onPlay();
              registerActivity();
            }}
            primary
          >
            {playing ? <PauseIcon className="h-7 w-7" /> : <PlayIcon className="h-7 w-7" />}
          </OverlayButton>
          <OverlayButton
            label="Skip forward 10 seconds"
            disabled={controlsDisabled}
            onClick={() => {
              onSkip(10);
              registerActivity();
            }}
          >
            <Forward10Icon />
          </OverlayButton>
        </div>

        <div className="flex shrink-0 items-center justify-end gap-1.5">
          {showLayoutToggle && (
            <OverlayButton
              label="Cinema mode"
              active={layoutMode === "fullwidth"}
              onClick={() => {
                onLayoutChange("fullwidth");
                registerActivity();
              }}
            >
              <CinemaIcon />
            </OverlayButton>
          )}
          {windowControl === "float" ? (
            <OverlayButton
              label={
                isFloatingWindow
                  ? "Back to player"
                  : "Floating window"
              }
              active={isFloatingWindow}
              onClick={() => {
                onFullscreen();
                registerActivity();
              }}
            >
              {isFloatingWindow ? (
                <ExpandWindowIcon />
              ) : (
                <FloatingWindowIcon />
              )}
            </OverlayButton>
          ) : (
            <OverlayButton
              label={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
              active={isFullscreen}
              onClick={() => {
                onFullscreen();
                registerActivity();
              }}
            >
              {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
            </OverlayButton>
          )}
          {onClose ? (
            <OverlayButton
              label="Close player"
              onClick={() => {
                onClose();
                registerActivity();
              }}
            >
              <CloseIcon />
            </OverlayButton>
          ) : null}
          <div
            className="flex shrink-0 items-center gap-1.5 border-l border-white/10 pl-1.5"
            onMouseEnter={registerActivity}
            onFocusCapture={registerActivity}
          >
            {extraRightControls}
            {castVideoRef ? (
              <CastButton
                videoRef={castVideoRef}
                mediaUrl={castMediaUrl}
                onActivity={registerActivity}
                alwaysShow
              />
            ) : null}
            {showQualityPicker && (
              <QualityPicker
                options={qualityOptions}
                value={qualityLevel}
                onChange={onQualityChange}
                onActivity={registerActivity}
                loading={qualityLoading}
              />
            )}
            <OverlayButton
              label={muted || volume === 0 ? "Unmute" : "Mute"}
              onClick={() => {
                onToggleMute();
                registerActivity();
              }}
            >
              {muted || volume === 0 ? <VolumeMuteIcon /> : <VolumeIcon />}
            </OverlayButton>
            <div
              className="player-seek relative h-4 w-14 shrink-0 sm:w-20"
              style={
                {
                  "--seek-pct": `${Math.min(100, Math.max(0, volumePct))}%`,
                } as CSSProperties
              }
            >
              <div className="player-seek-track" aria-hidden />
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={(e) => {
                  onVolumeChange(parseFloat(e.target.value));
                  registerActivity();
                }}
                aria-label="Volume"
                className="player-seek-input absolute inset-0 h-full w-full cursor-pointer appearance-none bg-transparent"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  ) : null;

  const surfaceHit =
    !showEmptyPicker && !hideOverlayControls ? (
      <button
        type="button"
        aria-label={playing ? "Pause" : "Play"}
        disabled={controlsDisabled}
        className={`absolute inset-0 z-10 bg-transparent ${
          controlsDisabled || allowEmbedInteraction
            ? "pointer-events-none cursor-default"
            : "cursor-pointer"
        }`}
        onClick={handleSurfaceClick}
      />
    ) : null;

  return (
    <div
      className={`group ${shellClass}`}
      onMouseEnter={isTheaterSurface ? undefined : showControls}
      onMouseMove={below ? registerActivity : undefined}
      onMouseLeave={isTheaterSurface ? undefined : handleMouseLeave}
    >
      <div
        data-oxide-player-surface=""
        className={
          below
            ? "relative h-full min-h-0 w-full overflow-hidden bg-black"
            : letterbox
              ? surfaceClass
              : "relative h-full w-full min-h-0 overflow-hidden"
        }
        onMouseEnter={isTheaterSurface ? showControls : undefined}
        onMouseLeave={isTheaterSurface ? hideControlsInstant : undefined}
      >
        {children}
        {pauseOverlayMounted && displayPauseMedia?.title ? (
          <div
            className={`oxide-pause-overlay${
              pauseOverlayVisible ? " is-visible" : ""
            }`}
            aria-live="polite"
            aria-hidden={!pauseOverlayVisible}
          >
            {pauseArt ? (
              <div
                className="oxide-pause-overlay-art"
                style={{ backgroundImage: `url(${pauseArt})` }}
                aria-hidden
              />
            ) : null}
            <div className="oxide-pause-overlay-scrim" aria-hidden />
            <div className="oxide-pause-overlay-panel">
              {displayPauseMedia.posterUrl ? (
                <div className="oxide-pause-overlay-poster">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={displayPauseMedia.posterUrl} alt="" />
                </div>
              ) : null}
              <div className="oxide-pause-overlay-copy">
                <p className="oxide-pause-overlay-kicker">Paused</p>
                <h2 className="oxide-pause-overlay-title">
                  {displayPauseMedia.title}
                </h2>
                {displayPauseMedia.subtitle ? (
                  <p className="oxide-pause-overlay-sub">
                    {displayPauseMedia.subtitle}
                  </p>
                ) : null}
                {displayPauseMedia.description ? (
                  <p className="oxide-pause-overlay-desc">
                    {displayPauseMedia.description}
                  </p>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}
        <FullscreenChatToasts
          messages={chatMessages}
          enabled={isFullscreen && fullscreenChatToasts}
        />
        {surfaceHit}
        {skipPrompt || nextPrompt ? (
          <div
            className={`oxide-skip-segment-wrap pointer-events-none absolute right-3 z-50 sm:right-5 ${
              controlsVisible || nextPrompt
                ? "oxide-skip-segment-wrap--raised"
                : "oxide-skip-segment-wrap--lowered"
            }${nextPrompt ? " has-next-episode" : ""}`}
          >
            <div className="oxide-skip-segment-stack pointer-events-auto">
              {nextPrompt}
              {skipPrompt}
            </div>
          </div>
        ) : null}
        {transportBar}
      </div>

      {showEmptyPicker && (
        <div
          className="absolute inset-0 z-20 flex items-center justify-center overflow-auto p-3 sm:p-4"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="party-video-empty flex w-full max-w-lg max-h-full min-h-0 items-stretch justify-center">
            {emptyStateContent}
          </div>
        </div>
      )}
    </div>
  );
}

function OverlayButton({
  children,
  label,
  onClick,
  primary = false,
  active = false,
  disabled = false,
}: {
  children: React.ReactNode;
  label: string;
  onClick: () => void;
  primary?: boolean;
  active?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      data-tv-card="1"
      tabIndex={0}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      onFocus={(e) => {
        e.currentTarget.classList.add("is-tv-focused");
      }}
      onBlur={(e) => {
        e.currentTarget.classList.remove("is-tv-focused");
      }}
      className={`flex shrink-0 items-center justify-center rounded-full transition-all active:scale-95 disabled:cursor-not-allowed disabled:opacity-40 ${
        primary
          ? "h-12 w-12 bg-white text-black shadow-lg hover:bg-white/90"
          : active
            ? "h-10 w-10 bg-accent/80 text-white"
            : "h-10 w-10 text-white/90 hover:bg-white/15"
      }`}
    >
      {children}
    </button>
  );
}
