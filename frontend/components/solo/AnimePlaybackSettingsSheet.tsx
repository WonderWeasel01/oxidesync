"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  formatActivePluginServerLabel,
  listActivePluginServers,
  setActivePluginPreferredServer,
} from "@/lib/plugins";
import {
  getAnimePlaybackPrefs,
  setAnimePlaybackPrefs,
  subscribeAnimePlaybackPrefs,
  type AnimePlaybackPrefs,
} from "@/lib/animePlaybackPrefs";

type AnimePlaybackSettingsSheetProps = {
  open: boolean;
  audio: string | null;
  /** Stream plugin currently driving playback (anime-focused). */
  pluginId?: string | null;
  onClose: () => void;
  onAudioChange: (server: string | null) => void;
  /** Briefly unlock the embed so the user can use its subtitle menu. */
  onOpenEmbedSettings?: () => void;
};

function ToggleRow({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      className="solo-anime-playback-toggle"
      onClick={() => onChange(!checked)}
    >
      <span>{label}</span>
      <span
        className={`solo-anime-playback-toggle-track${checked ? " is-on" : ""}`}
        aria-hidden
      >
        <span className="solo-anime-playback-toggle-thumb" />
      </span>
    </button>
  );
}

/** Settings sheet for anime playback (audio + subtitles). */
export function AnimePlaybackSettingsSheet({
  open,
  audio,
  pluginId = null,
  onClose,
  onAudioChange,
  onOpenEmbedSettings,
}: AnimePlaybackSettingsSheetProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [surface, setSurface] = useState<Element | null>(null);
  const [prefs, setPrefs] = useState<AnimePlaybackPrefs>(() =>
    getAnimePlaybackPrefs()
  );
  const listed = listActivePluginServers(pluginId);
  // Anime Sub/Dub plugins should always expose Prefer first even if the
  // module is mid-load or the host briefly has an empty server list.
  const audioChoices = listed.length ? listed : ["sub", "dub"];

  useEffect(() => {
    if (!open) {
      setSurface(null);
      return;
    }
    setSurface(
      document.querySelector("[data-oxide-player-surface]") ??
        document.querySelector(".solo-watch-stage-player")
    );
  }, [open]);

  useEffect(() => subscribeAnimePlaybackPrefs(setPrefs), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    panelRef.current
      ?.querySelector<HTMLElement>("button, [href], input")
      ?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open || typeof document === "undefined" || !surface) return null;

  const patch = (next: Partial<AnimePlaybackPrefs>) => {
    setPrefs(setAnimePlaybackPrefs(next));
  };

  const node = (
    <div
      className="solo-server-picker-backdrop is-sheet"
      data-oxide-server-picker=""
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        ref={panelRef}
        className="solo-server-picker is-sheet solo-anime-playback-settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <header className="solo-server-picker-head">
          <h2 id={titleId} className="solo-server-picker-title">
            Settings
          </h2>
          <button
            type="button"
            className="solo-server-picker-close"
            aria-label="Close"
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="solo-anime-playback-settings-body">
          <p className="solo-anime-playback-settings-label">Prefer first</p>
          <div
            className="solo-anime-playback-audio-row"
            role="listbox"
            aria-label="Prefer Sub or Dub first"
          >
            {audioChoices.map((choice) => {
              const selected =
                choice === audio ||
                (choice == null && (audio == null || audio === ""));
              const key = choice ?? "__auto__";
              return (
                <button
                  key={key}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  className={`solo-anime-playback-chip${selected ? " is-active" : ""}`}
                  onClick={() => {
                    const applied = setActivePluginPreferredServer(
                      choice,
                      pluginId
                    );
                    onAudioChange(applied);
                  }}
                >
                  {formatActivePluginServerLabel(choice, pluginId)}
                </button>
              );
            })}
          </div>
          <p className="solo-anime-playback-settings-hint">
            Remembered for desktop and the TV proxy.
          </p>

          <p className="solo-anime-playback-settings-label">Subtitles</p>
          <ToggleRow
            label="Subtitles"
            checked={prefs.subtitles}
            onChange={(subtitles) => patch({ subtitles })}
          />
          {onOpenEmbedSettings ? (
            <button
              type="button"
              className="solo-anime-playback-linkish"
              onClick={() => {
                onOpenEmbedSettings();
                onClose();
              }}
            >
              Change subtitle track…
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );

  return createPortal(node, surface);
}
