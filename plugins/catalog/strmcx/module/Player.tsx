"use client";

import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";

import { usePrivacyEgress } from "@/hooks/usePrivacyEgress";
import type { EmbedPlayerHandle } from "@/lib/embedPlayer";
import type { StreamPluginPlayerProps } from "@/lib/plugins/players";
import { streamEmbedReferrerPolicy } from "@/lib/privacyEmbed";

import {
  connectStrmcxHost,
  normalizeEmbedUrl,
  type StrmcxHostBridge,
} from "./embed";
import { preferredAudio } from "./servers";

/** Iframe player for strm.cx (Vidstack / strmcx-player + MessageChannel host API). */
export const StrmcxPlayer = forwardRef<
  EmbedPlayerHandle,
  StreamPluginPlayerProps
>(function StrmcxPlayer(
  {
    embedUrl,
    lastServer = null,
    volume,
    muted,
    mutePlaybackEvents = false,
    interactive = false,
    autoplay = true,
    onPlay,
    onPause,
    onSeeked,
    onTimeUpdate,
    onEnded,
    onError,
  },
  ref
) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const bridgeRef = useRef<StrmcxHostBridge | null>(null);
  const privacy = usePrivacyEgress();
  const [ready, setReady] = useState(false);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const applyingRemote = useRef(false);
  const mutePlaybackEventsRef = useRef(mutePlaybackEvents);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const onPlayRef = useRef(onPlay);
  const onPauseRef = useRef(onPause);
  const onSeekedRef = useRef(onSeeked);
  const onTimeUpdateRef = useRef(onTimeUpdate);
  const onEndedRef = useRef(onEnded);
  const onErrorRef = useRef(onError);
  const autoplayRef = useRef(autoplay);

  volumeRef.current = volume;
  mutedRef.current = muted;
  mutePlaybackEventsRef.current = mutePlaybackEvents;
  onPlayRef.current = onPlay;
  onPauseRef.current = onPause;
  onSeekedRef.current = onSeeked;
  onTimeUpdateRef.current = onTimeUpdate;
  onEndedRef.current = onEnded;
  onErrorRef.current = onError;
  autoplayRef.current = autoplay;

  // Honor stored Sub/Dub when lastServer has not hydrated yet.
  const audio = preferredAudio(lastServer);
  const src = normalizeEmbedUrl(embedUrl, { audio, autoplay });

  useImperativeHandle(ref, () => ({
    play: () => bridgeRef.current?.send("play"),
    pause: () => bridgeRef.current?.send("pause"),
    seek: (time: number) => {
      const t = Math.max(0, time);
      currentTimeRef.current = t;
      bridgeRef.current?.send("seek", { time: t });
      if (!applyingRemote.current && !mutePlaybackEventsRef.current) {
        onSeekedRef.current();
      }
    },
    setVolume: (vol: number) => {
      const v = Math.max(0, Math.min(1, vol));
      volumeRef.current = v;
      bridgeRef.current?.send("set-volume", { volume: v });
    },
    setMuted: (m: boolean) => {
      mutedRef.current = m;
      bridgeRef.current?.send("set-muted", { muted: m });
    },
    getCurrentTime: () => currentTimeRef.current,
    getDuration: () => durationRef.current,
    getVolume: () => volumeRef.current,
    getMuted: () => mutedRef.current,
    isReady: () => ready,
    setPlaybackEventsSuppressed: (suppressed: boolean) => {
      applyingRemote.current = suppressed;
    },
  }));

  useEffect(() => {
    const iframe = iframeRef.current;
    if (!iframe) return;

    setReady(false);
    currentTimeRef.current = 0;
    durationRef.current = 0;
    bridgeRef.current?.destroy();

    const bridge = connectStrmcxHost(iframe, {
      onReady: () => {
        setReady(true);
        if (autoplayRef.current) bridge.send("play");
        bridge.send("set-volume", { volume: volumeRef.current });
        bridge.send("set-muted", { muted: mutedRef.current });
      },
      onEvent: (event, payload) => {
        switch (event) {
          case "strmcx-ready":
            setReady(true);
            break;
          case "strmcx-time-update":
          case "strmcx-time": {
            const t = payload.currentTime;
            const d = payload.duration;
            if (typeof t === "number") currentTimeRef.current = t;
            if (typeof d === "number" && d > 0) durationRef.current = d;
            if (typeof t === "number") {
              const duration =
                typeof d === "number" && d > 0 ? d : durationRef.current;
              onTimeUpdateRef.current?.(t, duration);
            }
            break;
          }
          case "strmcx-duration-change":
          case "strmcx-duration": {
            const d = payload.duration;
            if (typeof d === "number" && d > 0) durationRef.current = d;
            break;
          }
          case "strmcx-state-change": {
            const state = payload.state;
            if (state === "playing") {
              if (!applyingRemote.current && !mutePlaybackEventsRef.current) {
                onPlayRef.current();
              }
            } else if (state === "paused") {
              if (!applyingRemote.current && !mutePlaybackEventsRef.current) {
                onPauseRef.current();
              }
            }
            break;
          }
          case "strmcx-ended":
            if (!applyingRemote.current && !mutePlaybackEventsRef.current) {
              onPauseRef.current();
            }
            onEndedRef.current?.();
            break;
          case "strmcx-error":
            onErrorRef.current?.(
              String(payload.reason || "strm.cx playback error")
            );
            break;
          default:
            break;
        }
      },
    });
    bridgeRef.current = bridge;

    return () => {
      bridge.destroy();
      if (bridgeRef.current === bridge) bridgeRef.current = null;
    };
  }, [src]);

  useEffect(() => {
    if (!ready) return;
    bridgeRef.current?.send("set-volume", {
      volume: Math.max(0, Math.min(1, volume)),
    });
  }, [volume, ready]);

  useEffect(() => {
    if (!ready) return;
    bridgeRef.current?.send("set-muted", { muted });
  }, [muted, ready]);

  return (
    <div
      className={`oxide-embed-host relative h-full w-full overflow-hidden bg-black${
        interactive ? "" : " oxide-embed-host--oxide-chrome"
      }`}
    >
      <iframe
        ref={iframeRef}
        key={`strm-${privacy.privacy ? "priv" : "std"}`}
        src={src}
        title="strm.cx player"
        className={`oxide-embed-frame border-0 bg-black ${
          interactive
            ? "pointer-events-auto h-full w-full"
            : "pointer-events-none oxide-embed-frame--crop"
        }`}
        allow="autoplay; fullscreen; picture-in-picture; encrypted-media; clipboard-write"
        allowFullScreen
        referrerPolicy={streamEmbedReferrerPolicy(src)}
        loading="eager"
      />
    </div>
  );
});
