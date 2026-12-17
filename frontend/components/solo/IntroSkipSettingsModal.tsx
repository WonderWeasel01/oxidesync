"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import {
  getAnimePlaybackPrefs,
  setAnimePlaybackPrefs,
  subscribeAnimePlaybackPrefs,
  type AnimePlaybackPrefs,
} from "@/lib/animePlaybackPrefs";

type IntroSkipSettingsModalProps = {
  open: boolean;
  onClose: () => void;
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

/** Auto-skip prefs for intro-skip companion plugins (e.g. TheIntroDB). */
export function IntroSkipSettingsModal({
  open,
  onClose,
  pluginName,
}: IntroSkipSettingsModalProps) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [prefs, setPrefs] = useState<AnimePlaybackPrefs>(() =>
    getAnimePlaybackPrefs()
  );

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
              {pluginName?.trim() || "Intro skip"}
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
          <p className="solo-anime-playback-settings-label">Auto skip</p>
          <ToggleRow
            label="Skip intro"
            checked={prefs.skipIntro}
            onChange={(skipIntro) => patch({ skipIntro })}
          />
          <ToggleRow
            label="Skip outro"
            checked={prefs.skipOutro}
            onChange={(skipOutro) => patch({ skipOutro })}
          />
          <p className="solo-anime-playback-settings-hint">
            When marks are available, jump past intros and end credits
            automatically.
          </p>
        </div>
      </div>
    </div>,
    document.body
  );
}
