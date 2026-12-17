"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  formatActivePluginServerLabel,
  getActivePluginPreferredServer,
  listActivePluginServers,
  setActivePluginPreferredServer,
  subscribeActivePluginServer,
} from "@/lib/plugins";
import {
  getAnimePlaybackPrefs,
  setAnimePlaybackPrefs,
  subscribeAnimePlaybackPrefs,
  type AnimePlaybackPrefs,
} from "@/lib/animePlaybackPrefs";

type AnimePlaybackSettingsModalProps = {
  open: boolean;
  onClose: () => void;
  /** Anime-focused stream plugin these settings apply to. */
  pluginId: string;
  pluginName?: string;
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

/** Anime playback settings from Extensions (Sub/Dub + subtitles). */
export function AnimePlaybackSettingsModal({
  open,
  onClose,
  pluginId,
  pluginName,
}: AnimePlaybackSettingsModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [audio, setAudio] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<AnimePlaybackPrefs>(() =>
    getAnimePlaybackPrefs()
  );
  const audioChoices = listActivePluginServers(pluginId);

  useEffect(() => {
    if (!open) return;
    const sync = () => setAudio(getActivePluginPreferredServer(pluginId));
    sync();
    return subscribeActivePluginServer(sync, pluginId);
  }, [open, pluginId]);

  useEffect(() => subscribeAnimePlaybackPrefs(setPrefs), []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    panelRef.current
      ?.querySelector<HTMLElement>("button, [href], input")
      ?.focus();
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  if (!open || typeof document === "undefined") return null;

  const patch = (next: Partial<AnimePlaybackPrefs>) => {
    setPrefs(setAnimePlaybackPrefs(next));
  };

  return createPortal(
    <div
      className="solo-plugin-prefs-overlay"
      role="presentation"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        className="solo-plugin-prefs-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="solo-plugin-prefs-head">
          <div>
            <p className="solo-plugin-prefs-kicker">
              {pluginName?.trim() || "Anime playback"}
            </p>
            <h2 id={titleId} className="solo-plugin-prefs-title">
              Settings
            </h2>
          </div>
          <button
            type="button"
            className="solo-btn-secondary"
            onClick={onClose}
          >
            Close
          </button>
        </header>

        <div className="solo-plugin-prefs-body">
          <p className="solo-anime-playback-settings-label">Prefer first</p>
          <div
            className="solo-anime-playback-audio-row"
            role="listbox"
            aria-label="Prefer Sub or Dub first"
          >
            {(audioChoices.length ? audioChoices : ["sub", "dub"]).map(
              (choice) => {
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
                      setAudio(
                        setActivePluginPreferredServer(choice, pluginId)
                      );
                    }}
                  >
                    {formatActivePluginServerLabel(choice, pluginId)}
                  </button>
                );
              }
            )}
          </div>
          <p className="solo-anime-playback-settings-hint">
            Look for this track first. Remembered for desktop and the TV proxy.
          </p>

          <p className="solo-anime-playback-settings-label">Subtitles</p>
          <ToggleRow
            label="Subtitles"
            checked={prefs.subtitles}
            onChange={(subtitles) => patch({ subtitles })}
          />
        </div>
      </div>
    </div>,
    document.body
  );
}
