"use client";

import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";

import { usePrivacyEgress } from "@/hooks/usePrivacyEgress";
import {
  buildEmbedControlPayloads,
  parseEmbedControlMessage,
  parseEmbedProgressMessage,
} from "@/lib/embedProgress";
import type { EmbedPlayerHandle } from "@/lib/embedPlayer";
import { streamEmbedReferrerPolicy } from "@/lib/privacyEmbed";

interface GenericEmbedPlayerProps {
  embedUrl: string;
  title?: string;
  /**
   * When false, Oxide transport owns pointer events (desktop stream plugins).
   * Catalog trailers stay on their own YouTube embeds — not this component.
   */
  interactive?: boolean;
  /** Resume seed (seconds) — applied once per embedUrl. */
  initialTime?: number;
  /** Catalog/TMDB runtime fallback when the embed never reports duration. */
  estimatedDuration?: number;
  onPlay?: () => void;
  onPause?: () => void;
  onTimeUpdate?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
}

function postPayloads(iframe: HTMLIFrameElement | null, payloads: unknown[]) {
  if (!iframe?.contentWindow) return;
  for (const payload of payloads) {
    try {
      iframe.contentWindow.postMessage(payload, "*");
    } catch {
      /* ignore */
    }
  }
  try {
    const origin = new URL(iframe.src || "").origin;
    if (origin && origin !== "null") {
      for (const payload of payloads) {
        try {
          iframe.contentWindow.postMessage(payload, origin);
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore bad src */
  }
}

/**
 * Stream-plugin iframe player (declarative providers).
 * Same transport contract as builtin sync players: play/pause/seek/skip + time updates.
 * Catalog trailers do not use this — they use the title-modal YouTube embed.
 */
export const GenericEmbedPlayer = forwardRef<
  EmbedPlayerHandle,
  GenericEmbedPlayerProps
>(function GenericEmbedPlayer(
  {
    embedUrl,
    title,
    interactive = false,
    initialTime = 0,
    estimatedDuration = 0,
    onPlay,
    onPause,
    onTimeUpdate,
    onEnded,
  },
  ref
) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const privacy = usePrivacyEgress();
  const referrerPolicy = streamEmbedReferrerPolicy(embedUrl);

  const currentTimeRef = useRef(Math.max(0, initialTime || 0));
  const durationRef = useRef(Math.max(0, estimatedDuration || 0));
  /** Once the embed reports duration, never re-inflate it with a catalog estimate. */
  const durationFromEmbedRef = useRef(false);
  const playingRef = useRef(true);
  const lastWallRef = useRef(performance.now());
  /** True while Oxide transport owns the clock after seek/skip (embed often ignores seek). */
  const hostClockLockRef = useRef(false);
  const hostSeekTargetRef = useRef<number | null>(null);
  const seededUrlRef = useRef<string | null>(null);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onPlayRef = useRef(onPlay);
  const onPauseRef = useRef(onPause);
  const onEndedRef = useRef(onEnded);

  onTimeUpdateRef.current = onTimeUpdate;
  onPlayRef.current = onPlay;
  onPauseRef.current = onPause;
  onEndedRef.current = onEnded;

  const emitProgress = useCallback(() => {
    onTimeUpdateRef.current?.(currentTimeRef.current, durationRef.current);
  }, []);

  const applyHostTime = useCallback(
    (time: number, duration?: number) => {
      const nextDur =
        typeof duration === "number" && duration > 0
          ? duration
          : durationRef.current;
      const nextTime = Math.max(0, time);
      currentTimeRef.current =
        nextDur > 0 ? Math.min(nextTime, nextDur) : nextTime;
      if (nextDur > 0) durationRef.current = nextDur;
      lastWallRef.current = performance.now();
      emitProgress();

      if (nextDur > 30 && currentTimeRef.current >= nextDur - 0.35) {
        playingRef.current = false;
        onEndedRef.current?.();
      }
    },
    [emitProgress]
  );

  const seekTo = useCallback(
    (time: number, opts?: { fromHost?: boolean; delta?: number }) => {
      const dur = durationRef.current;
      const clamped =
        dur > 0 ? Math.max(0, Math.min(dur, time)) : Math.max(0, time);

      if (opts?.fromHost !== false) {
        // Oxide scrub / ±10 owns the timer until the embed catches up (if ever).
        hostClockLockRef.current = true;
        hostSeekTargetRef.current = clamped;
      }

      applyHostTime(clamped, dur);
      const iframe = iframeRef.current;
      if (typeof opts?.delta === "number" && opts.delta !== 0) {
        postPayloads(iframe, buildEmbedControlPayloads("skip", opts.delta));
      }
      postPayloads(iframe, buildEmbedControlPayloads("seek", clamped));
      // Re-assert shortly — many embeds ignore the first postMessage.
      window.setTimeout(() => {
        if (!hostClockLockRef.current) return;
        postPayloads(
          iframeRef.current,
          buildEmbedControlPayloads("seek", currentTimeRef.current)
        );
      }, 350);
    },
    [applyHostTime]
  );

  const setPlaying = useCallback((playing: boolean, notify = true) => {
    playingRef.current = playing;
    lastWallRef.current = performance.now();
    postPayloads(
      iframeRef.current,
      buildEmbedControlPayloads(playing ? "play" : "pause")
    );
    if (notify) {
      if (playing) onPlayRef.current?.();
      else onPauseRef.current?.();
    }
  }, []);

  // Seed once per embed URL; catalog estimate may rise later until embed reports.
  useEffect(() => {
    if (seededUrlRef.current !== embedUrl) {
      seededUrlRef.current = embedUrl;
      currentTimeRef.current = Math.max(0, initialTime || 0);
      durationRef.current = Math.max(0, estimatedDuration || 0);
      durationFromEmbedRef.current = false;
      playingRef.current = true;
      hostClockLockRef.current = false;
      hostSeekTargetRef.current = null;
      lastWallRef.current = performance.now();
      emitProgress();
      return;
    }
    if (
      !durationFromEmbedRef.current &&
      estimatedDuration > durationRef.current
    ) {
      durationRef.current = estimatedDuration;
      emitProgress();
    }
  }, [embedUrl, initialTime, estimatedDuration, emitProgress]);

  // Local clock always advances while playing. Host seek/skip keeps ownership
  // so inbound embed ticks cannot snap the bar back.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const now = performance.now();
      const dt = (now - lastWallRef.current) / 1000;
      lastWallRef.current = now;
      if (playingRef.current && dt > 0 && dt < 1.5) {
        const dur = durationRef.current;
        const next = currentTimeRef.current + dt;
        currentTimeRef.current = dur > 0 ? Math.min(next, dur) : next;
        emitProgress();
        if (dur > 30 && currentTimeRef.current >= dur - 0.35) {
          playingRef.current = false;
          onEndedRef.current?.();
        }
      }
      raf = window.requestAnimationFrame(tick);
    };
    raf = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(raf);
  }, [embedUrl, emitProgress]);

  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      const iframe = iframeRef.current;
      if (!iframe) return;
      if (ev.source && ev.source !== iframe.contentWindow) return;

      const progress = parseEmbedProgressMessage(ev.data);
      if (progress) {
        if (typeof progress.playing === "boolean" && !hostClockLockRef.current) {
          playingRef.current = progress.playing;
        }
        if (progress.duration > 0) {
          // Trust the embed even when shorter than a catalog/45‑min estimate.
          durationFromEmbedRef.current = true;
          durationRef.current = progress.duration;
        }

        if (hostClockLockRef.current) {
          const target =
            hostSeekTargetRef.current ?? currentTimeRef.current;
          const embedTime = progress.currentTime;
          // Unlock only when the embed actually followed our seek.
          if (
            Number.isFinite(embedTime) &&
            Math.abs(embedTime - target) <= 2.5
          ) {
            hostClockLockRef.current = false;
            hostSeekTargetRef.current = null;
            applyHostTime(embedTime, progress.duration || undefined);
          } else {
            // Keep Oxide bar where the user scrubbed; nudge embed again.
            emitProgress();
            postPayloads(
              iframe,
              buildEmbedControlPayloads("seek", currentTimeRef.current)
            );
          }
        } else if (Number.isFinite(progress.currentTime)) {
          // Gentle sync when user is not scrubbing.
          const drift = Math.abs(
            progress.currentTime - currentTimeRef.current
          );
          if (drift < 2.5 || progress.currentTime > currentTimeRef.current) {
            applyHostTime(
              progress.currentTime,
              progress.duration || undefined
            );
          } else {
            emitProgress();
          }
        } else {
          emitProgress();
        }
      }

      const control = parseEmbedControlMessage(ev.data);
      if (!control) return;
      if (control.action === "play") {
        setPlaying(true);
        return;
      }
      if (control.action === "pause") {
        setPlaying(false);
        return;
      }
      if (control.action === "seek") {
        seekTo(control.time, { fromHost: true });
        return;
      }
      if (control.action === "skip") {
        seekTo(currentTimeRef.current + control.delta, {
          fromHost: true,
          delta: control.delta,
        });
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [applyHostTime, emitProgress, seekTo, setPlaying]);

  useImperativeHandle(
    ref,
    () => ({
      play: () => setPlaying(true),
      pause: () => setPlaying(false),
      seek: (time: number) => {
        const delta = time - currentTimeRef.current;
        const includeDelta =
          Number.isFinite(delta) &&
          Math.abs(delta) >= 1 &&
          Math.abs(delta) <= 120;
        seekTo(time, {
          fromHost: true,
          delta: includeDelta ? delta : undefined,
        });
      },
      setVolume: () => undefined,
      setMuted: () => undefined,
      getCurrentTime: () => currentTimeRef.current,
      getDuration: () => durationRef.current,
      getVolume: () => 1,
      getMuted: () => false,
      isReady: () => true,
      isPlaying: () => playingRef.current,
    }),
    [seekTo, setPlaying]
  );

  return (
    <iframe
      ref={iframeRef}
      key={`embed-${privacy.privacy ? "priv" : "std"}`}
      className="h-full w-full border-0"
      src={embedUrl}
      title={title || "Stream"}
      allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
      allowFullScreen
      referrerPolicy={referrerPolicy}
      style={{ pointerEvents: interactive ? "auto" : "none" }}
    />
  );
});
