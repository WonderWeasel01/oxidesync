"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { AnimePlaybackSettingsModal } from "@/components/solo/AnimePlaybackSettingsModal";
import { IntroSkipSettingsModal } from "@/components/solo/IntroSkipSettingsModal";
import { ProgressActionButton } from "@/components/solo/ProgressActionButton";
import { WarpSecureNetworkPrompt } from "@/components/solo/WarpSecureNetworkPrompt";
import {
  DEFAULT_COMMUNITY_DISCLAIMER,
  fetchCommunityDirectory,
  getActiveStreamPluginId,
  getCommunityInstallCount,
  getCommunityVoteCounts,
  installPlugin,
  isAnimeFocusedManifest,
  listInstalledPlugins,
  listManifestSurfaces,
  previewFromListing,
  restartAppToActivatePlugin,
  isStreamProviderManifest,
  setActiveStreamPlugin,
  setCommunityVote,
  setPluginEnabled,
  subscribeCommunityVotes,
  subscribePluginHost,
  uninstallPlugin,
  type CommunityListing,
  type StreamPluginManifest,
} from "@/lib/plugins";
import { openExternal } from "@/lib/openExternal";
import { shouldShowWarpSecurePrompt } from "@/lib/warpSecurePrompt";

const THIRD_PARTY_CONFIRM =
  "This is third-party code from the plugin author — not reviewed or endorsed by Oxidesync. You install and use it at your own risk.";

type PendingThirdParty =
  | { kind: "install"; listing: CommunityListing }
  | { kind: "enable"; manifest: StreamPluginManifest };

type PendingRestartPrompt = {
  id: string;
  name: string;
  message: string;
};

/** In-app confirm — works on desktop, TV, and web (no native window.confirm). */
function AppConfirmModal({
  open,
  kicker,
  title,
  body,
  cancelLabel = "Not now",
  actionLabel,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  kicker: string;
  title: string;
  body: string;
  cancelLabel?: string;
  actionLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    const t = window.setTimeout(() => {
      panelRef.current
        ?.querySelector<HTMLButtonElement>("button.solo-btn-primary")
        ?.focus();
    }, 40);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.clearTimeout(t);
    };
  }, [open, onCancel]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      className="solo-plugin-prefs-overlay"
      role="presentation"
      onClick={onCancel}
    >
      <div
        ref={panelRef}
        className="solo-plugin-prefs-modal solo-plugin-confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="solo-plugin-prefs-head">
          <div>
            <p className="solo-plugin-prefs-kicker">{kicker}</p>
            <h2 id={titleId} className="solo-plugin-prefs-title">
              {title}
            </h2>
          </div>
          <button
            type="button"
            className="solo-btn-secondary"
            onClick={onCancel}
          >
            Cancel
          </button>
        </header>
        <div className="solo-plugin-prefs-body">
          <p className="solo-plugin-confirm-copy">{body}</p>
          <div className="solo-plugin-confirm-actions">
            <button
              type="button"
              className="solo-btn-secondary"
              onClick={onCancel}
            >
              {cancelLabel}
            </button>
            <button
              type="button"
              className="solo-btn-primary"
              onClick={onConfirm}
            >
              {actionLabel}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
}

/** Card data from plugins/catalog/<id>/plugin.json (via marketplace index). */
function listingToCardManifest(listing: CommunityListing): StreamPluginManifest {
  const preview = previewFromListing(listing);
  return {
    ...listing.manifest,
    id: listing.id,
    name: listing.name,
    version: preview.version || listing.manifest.version || "—",
    description: preview.description || listing.description || "",
    author: listing.author,
    icon: preview.icon,
    headerBg: preview.headerBg,
    homepage: listing.homepage || listing.manifest.homepage,
    repository: listing.repository || listing.manifest.repository,
    license: listing.license || listing.manifest.license,
    capabilities: preview.capabilities || listing.manifest.capabilities || [],
    builtin: false,
  };
}

function PluginCommunityVotes({ pluginId }: { pluginId: string }) {
  const [, setTick] = useState(0);
  useEffect(() => subscribeCommunityVotes(() => setTick((n) => n + 1)), []);
  const { up, down, score, mine } = getCommunityVoteCounts(pluginId);
  const installs = getCommunityInstallCount(pluginId);

  return (
    <div
      className="solo-plugin-votes"
      role="group"
      aria-label="Community stats on this device"
    >
      <button
        type="button"
        className={`solo-plugin-vote${mine === "up" ? " is-active is-up" : ""}`}
        aria-pressed={mine === "up"}
        aria-label="Upvote"
        title="Upvote (this device)"
        onClick={() => setCommunityVote(pluginId, "up")}
      >
        <span aria-hidden>▲</span>
        <span className="solo-plugin-vote-count">{up}</span>
      </button>
      <span className="solo-plugin-vote-score" title="Score on this device">
        {score > 0 ? `+${score}` : String(score)}
      </span>
      <button
        type="button"
        className={`solo-plugin-vote${mine === "down" ? " is-active is-down" : ""}`}
        aria-pressed={mine === "down"}
        aria-label="Downvote"
        title="Downvote (this device)"
        onClick={() => setCommunityVote(pluginId, "down")}
      >
        <span aria-hidden>▼</span>
        <span className="solo-plugin-vote-count">{down}</span>
      </button>
      <span
        className="solo-plugin-install-count"
        title="Installs on this device (not a global total)"
      >
        {installs === 1 ? "1 install" : `${installs} installs`}
      </span>
    </div>
  );
}

function PluginCardHeader({
  manifest,
}: {
  manifest: StreamPluginManifest;
}) {
  const [iconFailed, setIconFailed] = useState(false);
  const [headerFailed, setHeaderFailed] = useState(false);
  const letter = (manifest.name.trim()[0] || "?").toUpperCase();

  useEffect(() => {
    setIconFailed(false);
  }, [manifest.icon]);

  useEffect(() => {
    setHeaderFailed(false);
  }, [manifest.headerBg]);

  return (
    <div className="solo-plugin-card-banner">
      {manifest.headerBg && !headerFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote author branding
        <img
          src={manifest.headerBg}
          alt=""
          className="solo-plugin-header-bg"
          referrerPolicy="no-referrer"
          onError={() => setHeaderFailed(true)}
        />
      ) : (
        <span className="solo-plugin-header-bg is-fallback" aria-hidden />
      )}
      {manifest.icon && !iconFailed ? (
        // eslint-disable-next-line @next/next/no-img-element -- remote author branding
        <img
          src={manifest.icon}
          alt=""
          className="solo-plugin-icon"
          width={72}
          height={72}
          referrerPolicy="no-referrer"
          onError={() => setIconFailed(true)}
        />
      ) : (
        <span className="solo-plugin-icon is-fallback" aria-hidden>
          {letter}
        </span>
      )}
    </div>
  );
}

type MarketplaceCardProps = {
  manifest: StreamPluginManifest;
  busy: boolean;
  /** Available from community directory — not installed yet. */
  available?: boolean;
  enabled?: boolean;
  isActive?: boolean;
  animeFocused?: boolean;
  introSkip?: boolean;
  isStream?: boolean;
  installProgress?: number;
  installElapsed?: number;
  installDone?: boolean;
  actionError?: string | null;
  onInstall?: () => void;
  onEnable?: () => void;
  onDisable?: () => void;
  onRemove?: () => void;
  onMakeActive?: () => void;
  onSettings?: () => void;
};

function MarketplacePluginCard({
  manifest,
  busy,
  available,
  enabled,
  isActive,
  animeFocused,
  introSkip,
  isStream,
  installProgress = 0,
  installElapsed = 0,
  installDone = false,
  actionError = null,
  onInstall,
  onEnable,
  onDisable,
  onRemove,
  onMakeActive,
  onSettings,
}: MarketplaceCardProps) {
  const sourceUrl = manifest.repository || manifest.homepage || "#";
  const surfaces = listManifestSurfaces(manifest.capabilities);
  const installing = available && busy;

  return (
    <li
      className={`solo-plugin-card${installing ? " is-installing" : ""}${
        installDone ? " is-install-done" : ""
      }`}
    >
      <PluginCardHeader manifest={manifest} />

      <div className="solo-plugin-card-main">
        <div className="solo-plugin-card-head">
          <h3 className="solo-plugin-name">{manifest.name}</h3>
          {manifest.version && manifest.version !== "—" ? (
            <span className="solo-plugin-version">v{manifest.version}</span>
          ) : null}
          {available ? (
            <span className="solo-plugin-badge">Community</span>
          ) : null}
          {isActive && (
            <span className="solo-plugin-badge is-active">Default</span>
          )}
          {animeFocused && enabled && (
            <span className="solo-plugin-badge is-active">Anime</span>
          )}
          {!available && !isStream && enabled && (
            <span className="solo-plugin-badge is-active">On</span>
          )}
          {!manifest.builtin && (
            <span className="solo-plugin-badge">Third-party</span>
          )}
        </div>

        {!manifest.builtin ? (
          <PluginCommunityVotes pluginId={manifest.id} />
        ) : null}

        {manifest.author ? (
          <p className="solo-plugin-meta">by {manifest.author}</p>
        ) : null}

        {manifest.description ? (
          <p className="solo-plugin-desc">{manifest.description}</p>
        ) : null}

        {surfaces.length > 0 ? (
          <ul className="solo-plugin-caps" aria-label="Supported surfaces">
            {surfaces.map((s) => (
              <li key={s.id} className="solo-plugin-cap">
                <span className="solo-plugin-cap-mark" aria-hidden>
                  ✓
                </span>
                {s.label}
              </li>
            ))}
          </ul>
        ) : null}

        <button
          type="button"
          className="solo-plugin-source"
          onClick={() => void openExternal(sourceUrl)}
        >
          <span className="solo-plugin-source-icon" aria-hidden>
            <svg
              viewBox="0 0 16 16"
              width="14"
              height="14"
              fill="currentColor"
            >
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.65 7.65 0 0 1 8 3.65c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
            </svg>
          </span>
          View source
        </button>

        {actionError ? (
          <p className="solo-plugin-card-error" role="alert">
            {actionError}
          </p>
        ) : null}
      </div>

      <div className="solo-plugin-card-actions">
        {available ? (
          installDone ? (
            <button
              type="button"
              className="solo-btn-primary solo-plugin-install-done"
              disabled
            >
              Installed
            </button>
          ) : (
            <ProgressActionButton
              className="solo-plugin-install-btn"
              mode={installing ? "running" : "idle"}
              progress={installProgress}
              elapsedSec={installElapsed}
              label="Install"
              runningLabel="Installing"
              onClick={() => onInstall?.()}
              blocked={busy && !installing}
            />
          )
        ) : !enabled ? (
          <button
            type="button"
            className="solo-btn-primary"
            disabled={busy}
            onClick={() => onEnable?.()}
          >
            {busy ? "…" : "Enable"}
          </button>
        ) : (
          <>
            {animeFocused || introSkip ? (
              <button
                type="button"
                className="solo-btn-secondary"
                onClick={() => onSettings?.()}
              >
                Settings
              </button>
            ) : null}
            {isStream && !animeFocused && !isActive && (
              <button
                type="button"
                className="solo-btn-secondary"
                disabled={busy}
                onClick={() => onMakeActive?.()}
              >
                Use as default
              </button>
            )}
            <button
              type="button"
              className="solo-btn-secondary"
              disabled={busy}
              onClick={() => onDisable?.()}
            >
              Disable
            </button>
            {!manifest.builtin && (
              <button
                type="button"
                className="solo-btn-secondary"
                disabled={busy}
                onClick={() => onRemove?.()}
              >
                Remove
              </button>
            )}
          </>
        )}
      </div>
    </li>
  );
}

/** Community marketplace — listings from plugins/catalog/<id>/plugin.json. */
export function PluginManager() {
  const [installed, setInstalled] = useState(listInstalledPlugins);
  const [activeId, setActiveId] = useState(getActiveStreamPluginId);
  const [listings, setListings] = useState<CommunityListing[]>([]);
  const [disclaimer, setDisclaimer] = useState(DEFAULT_COMMUNITY_DISCLAIMER);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cardError, setCardError] = useState<{
    id: string;
    message: string;
  } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [installProgress, setInstallProgress] = useState(0);
  const [installElapsed, setInstallElapsed] = useState(0);
  const [installDoneId, setInstallDoneId] = useState<string | null>(null);
  const [pendingThirdParty, setPendingThirdParty] =
    useState<PendingThirdParty | null>(null);
  const [restartPrompt, setRestartPrompt] =
    useState<PendingRestartPrompt | null>(null);
  const [warpPromptOpen, setWarpPromptOpen] = useState(false);
  const [warpPromptPlugin, setWarpPromptPlugin] = useState<string | null>(
    null
  );
  const [animeSettingsPlugin, setAnimeSettingsPlugin] =
    useState<StreamPluginManifest | null>(null);
  const [introSettingsPlugin, setIntroSettingsPlugin] =
    useState<StreamPluginManifest | null>(null);
  const [pendingRestart, setPendingRestart] = useState<{
    id: string;
    name: string;
  } | null>(null);

  const refreshLocal = useCallback(() => {
    setInstalled(listInstalledPlugins());
    setActiveId(getActiveStreamPluginId());
  }, []);

  const askRestart = useCallback((plugin: { id: string; name: string }) => {
    setRestartPrompt({
      id: plugin.id,
      name: plugin.name,
      message: `${plugin.name} was enabled. Restart now so its surfaces can load?`,
    });
  }, []);

  const maybeOfferWarp = useCallback(
    async (
      manifest: StreamPluginManifest,
      opts?: { afterCloseRestart?: { id: string; name: string } }
    ) => {
      if (!isStreamProviderManifest(manifest)) {
        if (opts?.afterCloseRestart) askRestart(opts.afterCloseRestart);
        return;
      }
      const show = await shouldShowWarpSecurePrompt();
      if (!show) {
        if (opts?.afterCloseRestart) askRestart(opts.afterCloseRestart);
        return;
      }
      setWarpPromptPlugin(manifest.name);
      setPendingRestart(opts?.afterCloseRestart ?? null);
      setWarpPromptOpen(true);
    },
    [askRestart]
  );

  useEffect(() => subscribePluginHost(refreshLocal), [refreshLocal]);

  useEffect(() => {
    const ctrl = new AbortController();
    setDirectoryLoading(true);
    void fetchCommunityDirectory(ctrl.signal)
      .then((dir) => {
        if (ctrl.signal.aborted) return;
        setListings(dir.listings || []);
        setDisclaimer(dir.disclaimer || DEFAULT_COMMUNITY_DISCLAIMER);
      })
      .catch(() => {
        if (ctrl.signal.aborted) return;
        setListings([]);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setDirectoryLoading(false);
      });
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    if (!busyId) {
      setInstallProgress(0);
      setInstallElapsed(0);
      return;
    }
    const started = Date.now();
    setInstallProgress(8);
    setInstallElapsed(0);
    const tick = window.setInterval(() => {
      const elapsed = Date.now() - started;
      setInstallElapsed(Math.floor(elapsed / 1000));
      setInstallProgress(
        Math.min(92, 8 + 88 * (1 - Math.exp(-elapsed / 1800)))
      );
    }, 80);
    return () => window.clearInterval(tick);
  }, [busyId]);

  const afterInstall = async (
    full: StreamPluginManifest,
    needsRestart: boolean
  ) => {
    refreshLocal();
    if (needsRestart) {
      void maybeOfferWarp(full, {
        afterCloseRestart: { id: full.id, name: full.name },
      });
      return;
    }
    if (isStreamProviderManifest(full) && !isAnimeFocusedManifest(full)) {
      await setActiveStreamPlugin(full.id);
    }
    refreshLocal();
    void maybeOfferWarp(full);
  };

  const runInstallFromListing = async (listing: CommunityListing) => {
    setBusyId(listing.id);
    setError(null);
    setCardError(null);
    try {
      const full = listing.manifest;
      if (!full?.resolve?.movie || !full?.resolve?.tv) {
        throw new Error(
          "Catalog plugin must declare resolve.movie and resolve.tv"
        );
      }
      const { needsRestart } = await installPlugin(full);
      setInstallProgress(100);
      setInstallDoneId(listing.id);
      // Keep the marketplace card mounted briefly so the install animation finishes.
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      setBusyId(null);
      setInstallDoneId(null);
      await afterInstall(full, needsRestart);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not install";
      setError(message);
      setCardError({ id: listing.id, message });
      setBusyId(null);
      setInstallDoneId(null);
    }
  };

  const runEnable = async (manifest: StreamPluginManifest) => {
    setBusyId(manifest.id);
    setError(null);
    setCardError(null);
    try {
      const { needsRestart } = await installPlugin(manifest);
      await afterInstall(manifest, needsRestart);
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not enable";
      setError(message);
      setCardError({ id: manifest.id, message });
    } finally {
      setBusyId(null);
    }
  };

  const requestInstall = (listing: CommunityListing) => {
    if (busyId) return;
    setError(null);
    setCardError(null);
    setPendingThirdParty({ kind: "install", listing });
  };

  const requestEnable = (manifest: StreamPluginManifest) => {
    if (busyId) return;
    setError(null);
    setCardError(null);
    if (manifest.builtin) {
      void runEnable(manifest);
      return;
    }
    setPendingThirdParty({ kind: "enable", manifest });
  };

  const confirmPendingThirdParty = () => {
    const pending = pendingThirdParty;
    setPendingThirdParty(null);
    if (!pending) return;
    if (pending.kind === "install") {
      void runInstallFromListing(pending.listing);
      return;
    }
    void runEnable(pending.manifest);
  };

  const disable = async (id: string) => {
    setBusyId(id);
    setError(null);
    setCardError(null);
    try {
      await setPluginEnabled(id, false);
      refreshLocal();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not disable");
    } finally {
      setBusyId(null);
    }
  };

  const remove = (id: string) => {
    setBusyId(id);
    setError(null);
    setCardError(null);
    try {
      uninstallPlugin(id);
      refreshLocal();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not remove");
    } finally {
      setBusyId(null);
    }
  };

  const makeActive = async (id: string) => {
    setBusyId(id);
    setError(null);
    setCardError(null);
    try {
      await setActiveStreamPlugin(id);
      refreshLocal();
    } catch (e) {
      const message = e instanceof Error ? e.message : "Could not activate";
      setError(message);
      setCardError({ id, message });
      if (/restart|could not be loaded/i.test(message)) {
        const plugin = installed.find((p) => p.id === id);
        setRestartPrompt({
          id,
          name: plugin?.manifest?.name || id,
          message: `${message}. Restart the app now to finish activation?`,
        });
      }
    } finally {
      setBusyId(null);
    }
  };

  // Only hide marketplace rows that are actually manageable under Installed
  // (ghost id-only installs after the decentralized cutover still need Install).
  const installedWithManifest = new Set(
    installed.filter((p) => p.manifest?.id).map((p) => p.id)
  );
  const marketplaceListings = listings.filter(
    (l) =>
      !installedWithManifest.has(l.id) ||
      busyId === l.id ||
      installDoneId === l.id
  );
  const installedCards = installed
    .map((state) => state.manifest)
    .filter((m): m is StreamPluginManifest => !!m?.id);

  const pendingName =
    pendingThirdParty?.kind === "install"
      ? pendingThirdParty.listing.name
      : pendingThirdParty?.manifest.name || "";
  const pendingActionLabel =
    pendingThirdParty?.kind === "install" ? "Install anyway" : "Enable anyway";

  return (
    <div className="solo-settings-section solo-settings-plugins">
      <AppConfirmModal
        open={!!pendingThirdParty}
        kicker="Third-party extension"
        title={pendingName}
        body={THIRD_PARTY_CONFIRM}
        actionLabel={pendingActionLabel}
        onCancel={() => setPendingThirdParty(null)}
        onConfirm={confirmPendingThirdParty}
      />
      <AppConfirmModal
        open={!!restartPrompt}
        kicker="Restart required"
        title={restartPrompt?.name || ""}
        body={restartPrompt?.message || ""}
        cancelLabel="Later"
        actionLabel="Restart now"
        onCancel={() => {
          if (restartPrompt) {
            setError(
              `${restartPrompt.name} is enabled. Restart the app to activate its surfaces.`
            );
          }
          setRestartPrompt(null);
        }}
        onConfirm={() => {
          const next = restartPrompt;
          setRestartPrompt(null);
          if (next) restartAppToActivatePlugin(next.id);
        }}
      />
      <WarpSecureNetworkPrompt
        open={warpPromptOpen}
        pluginName={warpPromptPlugin}
        onClose={() => {
          setWarpPromptOpen(false);
          setWarpPromptPlugin(null);
          const restart = pendingRestart;
          setPendingRestart(null);
          if (restart) askRestart(restart);
        }}
      />
      <AnimePlaybackSettingsModal
        open={!!animeSettingsPlugin}
        pluginId={animeSettingsPlugin?.id || ""}
        pluginName={animeSettingsPlugin?.name}
        onClose={() => setAnimeSettingsPlugin(null)}
      />
      <IntroSkipSettingsModal
        open={!!introSettingsPlugin}
        pluginName={introSettingsPlugin?.name}
        onClose={() => setIntroSettingsPlugin(null)}
      />

      <div className="solo-plugin-risk-banner" role="note">
        <strong>Third-party extensions</strong>
        <p>{disclaimer}</p>
        <p>
          Marketplace entries come from{" "}
          <code>plugins/catalog/&lt;id&gt;/plugin.json</code> merged into this
          project — not an endorsement.
        </p>
      </div>

      <p className="solo-settings-lead">
        Browse community plugins from the catalog folder. Install enables the
        bundled <code>plugin.json</code> at your own risk. Enable several
        providers; anime-focused ones are preferred for anime; Use picks the
        default for movies/TV.
      </p>

      {error && <p className="solo-error mt-2">{error}</p>}

      <div className="solo-plugin-marketplace">
        <h3 className="solo-plugin-community-title">Marketplace</h3>
        {directoryLoading ? (
          <p className="solo-muted text-sm">Loading community directory…</p>
        ) : marketplaceListings.length > 0 ? (
          <ul className="solo-plugin-list">
            {marketplaceListings.map((listing) => (
              <MarketplacePluginCard
                key={listing.id}
                manifest={listingToCardManifest(listing)}
                available
                busy={busyId === listing.id}
                installProgress={
                  busyId === listing.id || installDoneId === listing.id
                    ? installProgress
                    : 0
                }
                installElapsed={
                  busyId === listing.id ? installElapsed : 0
                }
                installDone={installDoneId === listing.id}
                actionError={
                  cardError?.id === listing.id ? cardError.message : null
                }
                onInstall={() => requestInstall(listing)}
              />
            ))}
          </ul>
        ) : listings.length > 0 ? (
          <p className="solo-muted text-sm">
            All community listings are already installed.
          </p>
        ) : (
          <p className="solo-muted text-sm">
            No community listings yet. Authors can PR{" "}
            <code>plugins/catalog/&lt;id&gt;/plugin.json</code>.
          </p>
        )}
      </div>

      {installedCards.length > 0 ? (
        <>
          <h3 className="solo-plugin-community-title">Installed &amp; ready</h3>
          <ul className="solo-plugin-list">
            {installedCards.map((manifest) => {
              const state = installed.find((p) => p.id === manifest.id);
              const enabled = !!state?.enabled;
              const isStream = isStreamProviderManifest(manifest);
              const animeFocused = isAnimeFocusedManifest(manifest);
              const introSkip =
                manifest.capabilities?.includes("intro-skip") ?? false;
              const isActive =
                isStream && !animeFocused && activeId === manifest.id;
              return (
                <MarketplacePluginCard
                  key={manifest.id}
                  manifest={manifest}
                  busy={busyId === manifest.id}
                  enabled={enabled}
                  isActive={isActive}
                  animeFocused={animeFocused}
                  introSkip={introSkip}
                  isStream={isStream}
                  actionError={
                    cardError?.id === manifest.id ? cardError.message : null
                  }
                  onEnable={() => requestEnable(manifest)}
                  onDisable={() => void disable(manifest.id)}
                  onRemove={() => remove(manifest.id)}
                  onMakeActive={() => void makeActive(manifest.id)}
                  onSettings={() => {
                    if (introSkip) setIntroSettingsPlugin(manifest);
                    else setAnimeSettingsPlugin(manifest);
                  }}
                />
              );
            })}
          </ul>
        </>
      ) : null}
    </div>
  );
}
