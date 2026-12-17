"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

import type { CatalogMediaType } from "@/lib/catalog";
import type { PlayContentKind } from "@/lib/plugins/contentKind";
import {
  formatActivePluginServerLabel,
  getActivePluginPreferredServer,
  getBuiltinManifest,
  getActiveStreamPlugin,
  isAnimeFocusedManifest,
  listActivePluginServers,
  setActivePluginPreferredServer,
  subscribeActivePluginServer,
  subscribePluginHost,
} from "@/lib/plugins";
import { useTvPlayRequest } from "@/hooks/useTvPlayRequest";
import { getTvCastSession } from "@/lib/tvCastSession";
import { isPlayOnTvError } from "@/lib/tvPlay";
import { sendTvRemote } from "@/lib/tvRemote";

import { AnimePlaybackSettingsSheet } from "./AnimePlaybackSettingsSheet";
import { SoloServerPickerModal } from "./SoloServerPickerModal";
import { SoloTvReadyPrompt } from "./SoloTvReadyPrompt";

/** Extra room-style buttons for solo desktop (server / audio + send to TV). */
export function SoloWatchExtras({
  currentTime,
  media = null,
  id = null,
  season = 1,
  episode = 1,
  title,
  posterUrl = null,
  contentKind = null,
  pluginId = null,
  onServerChange,
  onPickerOpenChange,
  onOpenEmbedSettings,
  onTvTargetChosen,
  onSentToTv,
}: {
  /** @deprecated Kept for call-site compatibility; unused after Send to TV. */
  playing?: boolean;
  currentTime: number;
  media?: CatalogMediaType | null;
  id?: number | null;
  season?: number;
  episode?: number;
  title?: string;
  posterUrl?: string | null;
  contentKind?: PlayContentKind | null;
  /** Stream provider currently playing (anime may differ from Use default). */
  pluginId?: string | null;
  onServerChange?: (server: string | null) => void;
  onPickerOpenChange?: (open: boolean) => void;
  /** Unlock iframe so the user can use the embed player's own settings. */
  onOpenEmbedSettings?: () => void;
  /** TV target locked in (picker select or single TV) — pause desktop immediately. */
  onTvTargetChosen?: () => void;
  /** Called after a successful cast (e.g. leave the desktop player). */
  onSentToTv?: () => void;
}) {
  const [server, setServer] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [choices, setChoices] = useState<Array<string | null>>([]);
  const [tvBusy, setTvBusy] = useState(false);
  const [tvHint, setTvHint] = useState<string | null>(null);
  const [tvError, setTvError] = useState<Error | null>(null);
  const { requestPlay, picker: tvTargetPicker } = useTvPlayRequest();
  const canSend =
    Boolean(media && id && Number.isFinite(id) && (id as number) > 0) && !tvBusy;

  useEffect(() => {
    const sync = () => {
      setServer(getActivePluginPreferredServer(pluginId));
      setChoices(listActivePluginServers(pluginId));
    };
    sync();
    const unsubServer = subscribeActivePluginServer(sync, pluginId);
    const unsubHost = subscribePluginHost(sync);
    return () => {
      unsubServer();
      unsubHost();
    };
  }, [pluginId]);

  const activePlugin = getActiveStreamPlugin();
  const pluginManifest =
    (pluginId ? getBuiltinManifest(pluginId) : null) ||
    (pluginId && activePlugin?.manifest.id === pluginId
      ? activePlugin.manifest
      : null) ||
    (!pluginId ? activePlugin?.manifest : null) ||
    null;
  const isSubDub =
    choices.length === 2 &&
    choices.includes("sub") &&
    choices.includes("dub");
  const useAnimePlaybackUi =
    contentKind === "anime" ||
    (!!pluginManifest && isAnimeFocusedManifest(pluginManifest)) ||
    isSubDub;
  const pickerTitle = useAnimePlaybackUi ? "Settings" : "Server";

  const setOpen = (open: boolean) => {
    setPickerOpen(open);
    onPickerOpenChange?.(open);
  };

  const applyServer = (next: string | null) => {
    const applied = setActivePluginPreferredServer(next, pluginId);
    setServer(applied);
    onServerChange?.(applied);
    // Only remount an active cast — queuing reserver with no TV caused
    // Send-to-TV to flash-loop when the player later drained the backlog.
    if (getTvCastSession()) {
      void sendTvRemote({ action: "reserver", server: applied });
    }
  };

  const sendToTv = async () => {
    if (!media || !id || tvBusy) return;
    setTvBusy(true);
    setTvHint(null);
    setTvError(null);
    try {
      await requestPlay(
        media,
        id,
        season,
        episode,
        currentTime,
        {
          title,
          poster_url: posterUrl,
          contentKind,
          pluginId,
          server: getActivePluginPreferredServer(pluginId),
        },
        { onTargetChosen: onTvTargetChosen }
      );
      onSentToTv?.();
      setTvHint("Sent");
      window.setTimeout(() => setTvHint(null), 2000);
    } catch (err) {
      if (isPlayOnTvError(err) && err.message === "Cancelled") {
        // User closed the multi-TV picker.
      } else if (isPlayOnTvError(err)) {
        setTvError(err);
        setTvHint(err.issue === "update_needed" ? "Update TV" : "TV not ready");
      } else {
        const msg =
          err instanceof Error ? err.message : "Could not send to TV";
        setTvHint(msg);
        setTvError(err instanceof Error ? err : new Error(msg));
      }
      window.setTimeout(() => setTvHint(null), 4000);
    } finally {
      setTvBusy(false);
    }
  };

  // Match SoloTvCastBar: Sub/Dub plugins expose the language switch on the
  // player chrome (not only buried under anime Settings).
  const isAudioSwitch = isSubDub;
  const audioValue = server === "dub" ? "dub" : "sub";
  const hasChoices = choices.length > 0 || useAnimePlaybackUi;

  return (
    <>
      {isAudioSwitch ? (
        <div
          className="solo-cast-lang relative z-30 shrink-0"
          role="group"
          aria-label="Audio language"
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className={`solo-cast-lang-btn ${audioValue === "sub" ? "is-active" : ""}`}
            aria-pressed={audioValue === "sub"}
            onClick={(e) => {
              e.stopPropagation();
              applyServer("sub");
            }}
          >
            Sub
          </button>
          <button
            type="button"
            className={`solo-cast-lang-btn ${audioValue === "dub" ? "is-active" : ""}`}
            aria-pressed={audioValue === "dub"}
            onClick={(e) => {
              e.stopPropagation();
              applyServer("dub");
            }}
          >
            Dub
          </button>
        </div>
      ) : hasChoices ? (
        <button
          type="button"
          className={`solo-watch-chip relative z-30 ${pickerOpen ? "is-active" : ""}`}
          title={
            useAnimePlaybackUi
              ? "Audio & subtitles"
              : `Change ${pickerTitle.toLowerCase()}`
          }
          aria-haspopup="dialog"
          aria-expanded={pickerOpen}
          onClick={(e) => {
            e.stopPropagation();
            setOpen(!pickerOpen);
          }}
        >
          {useAnimePlaybackUi
            ? "Settings"
            : formatActivePluginServerLabel(server, pluginId)}
        </button>
      ) : null}
      <button
        type="button"
        className={`solo-watch-chip relative z-30 ${
          tvHint === "Sent" ? "is-active" : ""
        }`}
        data-oxide="play-tv"
        disabled={!canSend}
        title={tvHint || "Send this title to the paired TV"}
        onClick={(e) => {
          e.stopPropagation();
          void sendToTv();
        }}
      >
        {tvBusy ? "Sending…" : tvHint === "Sent" ? "Sent" : "Send to TV"}
      </button>
      {useAnimePlaybackUi ? (
        <AnimePlaybackSettingsSheet
          open={pickerOpen}
          audio={server}
          pluginId={pluginId}
          onClose={() => setOpen(false)}
          onAudioChange={applyServer}
          onOpenEmbedSettings={onOpenEmbedSettings}
        />
      ) : !isAudioSwitch ? (
        <SoloServerPickerModal
          open={pickerOpen}
          value={server}
          title={pickerTitle}
          pluginId={pluginId}
          choices={choices}
          placement="sheet"
          onClose={() => setOpen(false)}
          onSelect={applyServer}
        />
      ) : null}
      {tvError &&
        typeof document !== "undefined" &&
        createPortal(
          <div className="pointer-events-auto fixed inset-x-4 bottom-24 z-[60] mx-auto max-w-md">
            <SoloTvReadyPrompt
              error={tvError}
              onProxyStarted={() => setTvError(null)}
            />
          </div>,
          document.body
        )}
      {tvTargetPicker}
    </>
  );
}

/** @deprecated Prefer PlayerOverlay + SoloWatchExtras on desktop. */
export const SoloWatchControls = SoloWatchExtras;
