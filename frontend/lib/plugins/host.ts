import {
  BUNDLED_STREAM_MANIFESTS,
  hasBundledModuleFolder,
  importBundledPluginModule,
} from "./bundled";
import { createDeclarativePlugin } from "./declarative";
import {
  getStreamPluginPlayer,
  hasStreamPluginPlayer,
} from "./players";
import {
  BUILTIN_MANIFESTS,
  isOfficialDownloadUrl,
} from "./registry";
import { recordCommunityInstall } from "./communityVotes";
import {
  getRememberedAnimeServer,
  rememberAnimeAudio,
} from "@/lib/playbackPrefs";
import { formatStreamServerLabel } from "./servers";
import {
  fetchPluginsFromProxy,
  pushPluginsToProxy,
  shouldPullPluginsFromHost,
  shouldPushPluginsToHost,
} from "./tvSync";
import type {
  InstalledPluginState,
  PluginHostSnapshot,
  ResolvePlayOptions,
  ResolveSkipOptions,
  SkipSegments,
  StreamCapability,
  StreamPlugin,
  StreamPluginManifest,
  TitleRef,
} from "./types";
import {
  inferTitleContentKind,
  isAnimeFocusedManifest,
  rankStreamPluginsForTitle,
} from "./contentKind";
import {
  CAPABILITY_ALIASES,
  isStreamProviderManifest,
} from "./types";
import { profileStorageKey } from "@/lib/profiles";

function storageKeyInstalled() {
  return profileStorageKey("plugins_v1");
}
function storageKeyActive() {
  return profileStorageKey("active_stream_plugin");
}
/** Set before reload when a module could not load in-session; consumed by boot. */
function storageKeyPending() {
  return profileStorageKey("plugin_pending_activate");
}

/** Modules loaded for this app session (typically those enabled at boot). */
const loadedPlugins: Record<string, StreamPlugin> = {};
const loadedAtBoot = new Set<string>();
let bootPromise: Promise<void> | null = null;
let bootCompleted = false;
/** True while applying desktop host snapshot on TV (skip push). */
let applyingHostSnapshot = false;
let tvPullInterval: number | null = null;
let desktopPushInterval: number | null = null;

type Listener = () => void;
const listeners = new Set<Listener>();

function emit() {
  listeners.forEach((fn) => fn());
}

export function subscribePluginHost(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readInstalled(): InstalledPluginState[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(storageKeyInstalled());
    if (!raw) return [];
    const parsed = JSON.parse(raw) as InstalledPluginState[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function schedulePushToHost() {
  if (applyingHostSnapshot || !shouldPushPluginsToHost()) return;
  void pushPluginsToProxy({
    installed: readInstalled(),
    activeStreamPluginId: readActiveId(),
  });
}

function writeInstalled(list: InstalledPluginState[]) {
  if (typeof window === "undefined") return;
  localStorage.setItem(storageKeyInstalled(), JSON.stringify(list));
  emit();
  schedulePushToHost();
}

function readActiveId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(storageKeyActive());
  } catch {
    return null;
  }
}

function writeActiveId(id: string | null) {
  if (typeof window === "undefined") return;
  if (id) localStorage.setItem(storageKeyActive(), id);
  else localStorage.removeItem(storageKeyActive());
  emit();
  schedulePushToHost();
}

/**
 * Replace local enablement with the desktop host snapshot (TV).
 * Returns true when local storage changed.
 */
function applyHostPluginSnapshot(snapshot: PluginHostSnapshot): boolean {
  const nextInstalled = Array.isArray(snapshot.installed)
    ? snapshot.installed.filter((p) => p && typeof p.id === "string")
    : [];
  let nextActive =
    typeof snapshot.activeStreamPluginId === "string"
      ? snapshot.activeStreamPluginId
      : null;
  if (
    nextActive &&
    !nextInstalled.some((p) => p.id === nextActive && p.enabled)
  ) {
    nextActive = nextInstalled.find((p) => p.enabled)?.id ?? null;
  }

  const prevInstalled = JSON.stringify(readInstalled());
  const nextInstalledJson = JSON.stringify(nextInstalled);
  const prevActive = readActiveId();
  if (prevInstalled === nextInstalledJson && prevActive === nextActive) {
    return false;
  }

  applyingHostSnapshot = true;
  try {
    if (typeof window !== "undefined") {
      localStorage.setItem(storageKeyInstalled(), nextInstalledJson);
      if (nextActive) localStorage.setItem(storageKeyActive(), nextActive);
      else localStorage.removeItem(storageKeyActive());
    }
  } finally {
    applyingHostSnapshot = false;
  }
  emit();
  return true;
}

/** Pull host plugins on TV; no-op elsewhere. */
export async function syncPluginsFromHost(): Promise<boolean> {
  if (!shouldPullPluginsFromHost()) return false;
  const remote = await fetchPluginsFromProxy();
  if (!remote) return false;
  // Uninitialized host store: leave TV alone until desktop pushes.
  if (
    (remote.updatedAt || 0) === 0 &&
    remote.installed.length === 0 &&
    !remote.activeStreamPluginId
  ) {
    return false;
  }
  const changed = applyHostPluginSnapshot(remote);
  if (!changed) return true;

  // Load any newly enabled bundled modules for this session.
  const enabledIds = remote.installed
    .filter((p) => p.enabled && hasBundledModule(p.id))
    .map((p) => p.id);
  await Promise.all(
    enabledIds.map(async (id) => {
      if (loadedPlugins[id]) return;
      try {
        await loadBundledModule(id);
        loadedAtBoot.add(id);
      } catch (err) {
        console.error(`[plugins] failed to sync-load module ${id}`, err);
      }
    })
  );
  return true;
}

function ensureTvPluginPullLoop() {
  if (typeof window === "undefined") return;
  if (!shouldPullPluginsFromHost()) return;
  if (tvPullInterval != null) return;
  tvPullInterval = window.setInterval(() => {
    void syncPluginsFromHost();
  }, 8000);
  window.addEventListener("focus", () => {
    void syncPluginsFromHost();
  });
}

/** Keep Mac `/tv/plugins` seeded even if the proxy starts after desktop boot. */
function ensureDesktopPluginPushLoop() {
  if (typeof window === "undefined") return;
  if (!shouldPushPluginsToHost()) return;
  if (desktopPushInterval != null) return;
  desktopPushInterval = window.setInterval(() => {
    schedulePushToHost();
  }, 10000);
  window.addEventListener("focus", () => {
    schedulePushToHost();
  });
}

export function isPluginHostBooted(): boolean {
  return bootCompleted;
}

export function getPluginHostSnapshot(): PluginHostSnapshot {
  return {
    installed: readInstalled(),
    activeStreamPluginId: getActiveStreamPluginId(),
  };
}

function resolvePluginInstance(
  state: InstalledPluginState
): StreamPlugin | null {
  if (!state.enabled) return null;
  const loaded = loadedPlugins[state.id];
  if (loaded) return loaded;
  // Module plugins (intro-skip companions, Sub/Dub anime streams, sync players)
  // must not fall back to resolve-template stubs — those lack resolveSkipSegments
  // and preferred-server hooks, so Skip Intro / Sub–Dub never appear.
  if (hasBundledModuleFolder(state.id)) return null;
  if (state.manifest) return createDeclarativePlugin(state.manifest);
  return null;
}

export function listInstalledPlugins(): InstalledPluginState[] {
  return readInstalled();
}

export function getActiveStreamPluginId(): string | null {
  const active = readActiveId();
  if (!active) return null;
  const state = readInstalled().find((p) => p.id === active && p.enabled);
  return state ? active : null;
}

export function getActiveStreamPlugin(): StreamPlugin | null {
  const id = getActiveStreamPluginId();
  if (!id) return null;
  const state = readInstalled().find((p) => p.id === id);
  if (!state) return null;
  return resolvePluginInstance(state);
}

function listEnabledPluginInstances(): StreamPlugin[] {
  return readInstalled()
    .filter((p) => p.enabled)
    .map((p) => resolvePluginInstance(p))
    .filter((p): p is StreamPlugin => !!p);
}

/** Enabled plugins that can resolve play / stream embeds. */
export function listEnabledStreamPlugins(): StreamPlugin[] {
  return listEnabledPluginInstances().filter((p) =>
    isStreamProviderManifest(p.manifest)
  );
}

export function hasStreamCapability(cap: StreamCapability): boolean {
  const accepted = CAPABILITY_ALIASES[cap] ?? [cap];
  // Stream + companion surfaces: any enabled plugin may unlock them.
  // (Anime-focused + general providers can both be enabled.)
  return listEnabledPluginInstances().some((plugin) =>
    plugin.manifest.capabilities.some((c) => accepted.includes(c))
  );
}

/** Enabled stream plugin that claims this embed URL (any provider, not only default). */
export function findStreamPluginForEmbedUrl(url: string) {
  for (const plugin of listEnabledStreamPlugins()) {
    if (plugin.isEmbedUrl?.(url)) return plugin;
  }
  return null;
}

/** True when any enabled stream plugin claims this embed URL. */
export function activePluginOwnsEmbedUrl(url: string): boolean {
  return !!findStreamPluginForEmbedUrl(url);
}

/** Sync player for whichever enabled plugin owns the embed URL. */
export function getStreamPluginPlayerForEmbedUrl(
  url: string | null | undefined
) {
  if (!url) return null;
  const plugin = findStreamPluginForEmbedUrl(url);
  return getStreamPluginPlayer(plugin?.manifest.id);
}

export function getStreamPluginIdForEmbedUrl(
  url: string | null | undefined
): string | null {
  if (!url) return null;
  return findStreamPluginForEmbedUrl(url)?.manifest.id ?? null;
}

export function getBuiltinManifest(id: string): StreamPluginManifest | undefined {
  return BUILTIN_MANIFESTS.find((m) => m.id === id);
}

function requirePluginBranding(manifest: StreamPluginManifest): void {
  if (!manifest.icon?.trim() || !manifest.headerBg?.trim()) {
    throw new Error(
      "Plugins must declare icon (logo) and headerBg (header background)"
    );
  }
}

export function hasBundledModule(id: string): boolean {
  return hasBundledModuleFolder(id);
}

export function isBundledModuleLoaded(id: string): boolean {
  return !!loadedPlugins[id];
}

/**
 * True when this module plugin is not loaded yet in this session.
 */
export function pluginNeedsRestartToActivate(id: string): boolean {
  return hasBundledModule(id) && !loadedPlugins[id];
}

function readPendingActivateId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(storageKeyPending());
  } catch {
    return null;
  }
}

function writePendingActivateId(id: string | null) {
  if (typeof window === "undefined") return;
  try {
    if (id) localStorage.setItem(storageKeyPending(), id);
    else localStorage.removeItem(storageKeyPending());
  } catch {
    /* ignore */
  }
}

/**
 * Persist enable + active, then reload so bootPluginHost can load the module.
 * Used when in-session load fails (e.g. stale desktop bundle before rebuild).
 */
export function restartAppToActivatePlugin(id: string): void {
  const list = readInstalled();
  const idx = list.findIndex((p) => p.id === id);
  if (idx >= 0) {
    list[idx] = { ...list[idx], enabled: true };
    writeInstalled(list);
  }
  const manifest =
    getBuiltinManifest(id) ||
    list[idx]?.manifest ||
    resolvePluginInstance(list[idx] || { id, enabled: true, installedAt: "" })
      ?.manifest;
  if (!manifest || isStreamProviderManifest(manifest)) {
    writeActiveId(id);
  }
  writePendingActivateId(id);
  // Soft activate — location.reload() blanks the macOS Tauri webview.
  if (typeof window !== "undefined") {
    void (async () => {
      try {
        await activateBundledPlugin(id);
        writePendingActivateId(null);
        emit();
      } catch (err) {
        console.error(`[plugins] soft activate failed for ${id}`, err);
        emit();
      }
    })();
  }
}

async function loadBundledModule(id: string): Promise<StreamPlugin | null> {
  if (loadedPlugins[id]) return loadedPlugins[id];
  if (!hasBundledModuleFolder(id)) return null;
  const mod = await importBundledPluginModule(id);
  loadedPlugins[id] = mod.plugin;
  emit();
  return mod.plugin;
}

/**
 * Load modules for plugins that are already enabled (call once on app start).
 * After a restart-to-activate, pending + active ids are resolved here.
 * On TV: inherit enablement from the desktop host via Mac `/tv/plugins` first.
 */
export function bootPluginHost(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (bootPromise) return bootPromise;
  bootPromise = (async () => {
    // TV has no Extensions folder — mirror desktop host before loading modules.
    if (shouldPullPluginsFromHost()) {
      await syncPluginsFromHost();
      ensureTvPluginPullLoop();
    }

    const installed = readInstalled();
    const pendingId = readPendingActivateId();
    const enabledIds = installed
      .filter((p) => p.enabled && hasBundledModule(p.id))
      .map((p) => p.id);

    const active = readActiveId();
    for (const id of [pendingId, active]) {
      if (id && hasBundledModule(id) && !enabledIds.includes(id)) {
        enabledIds.push(id);
      }
    }

    await Promise.all(
      enabledIds.map(async (id) => {
        try {
          await loadBundledModule(id);
          loadedAtBoot.add(id);
        } catch (err) {
          console.error(`[plugins] failed to boot module ${id}`, err);
        }
      })
    );

    // After restart: make the pending / first loaded *stream* plugin active.
    // Companion plugins (intro-skip) must not steal the active stream slot.
    const isStreamId = (id: string | null | undefined) => {
      if (!id || !loadedPlugins[id]) return false;
      return isStreamProviderManifest(loadedPlugins[id].manifest);
    };
    const prefer =
      (isStreamId(pendingId) && pendingId) ||
      (isStreamId(active) && active) ||
      enabledIds.find((id) => isStreamId(id)) ||
      null;

    if (prefer && !shouldPullPluginsFromHost()) {
      const state = installed.find((p) => p.id === prefer);
      if (state && !state.enabled) {
        const list = installed.map((p) =>
          p.id === prefer ? { ...p, enabled: true } : p
        );
        writeInstalled(list);
      }
      writeActiveId(prefer);
    } else if (prefer && shouldPullPluginsFromHost() && !readActiveId()) {
      applyingHostSnapshot = true;
      try {
        writeActiveId(prefer);
      } finally {
        applyingHostSnapshot = false;
      }
    }

    writePendingActivateId(null);
    bootCompleted = true;
    emit();

    // Seed Mac proxy so TV / resolve profiles see the same active plugin.
    if (shouldPushPluginsToHost()) {
      schedulePushToHost();
      ensureDesktopPluginPushLoop();
    }
  })();
  return bootPromise;
}

export type EnablePluginResult = {
  /** True only when the module could not be loaded in this session. */
  needsRestart: boolean;
};

/**
 * Try to load a bundled module now (enable / Use). Prefer this over restart.
 */
export async function activateBundledPlugin(id: string): Promise<void> {
  if (!hasBundledModule(id)) return;
  await loadBundledModule(id);
  loadedAtBoot.add(id);
  emit();
}

/**
 * Install (or re-enable) a plugin.
 * Community installs must be declarative; official builds do not load remote JS modules.
 * Callers must show the third-party warning before invoking this for non-builtin plugins.
 */
export async function installPlugin(
  input: StreamPluginManifest
): Promise<EnablePluginResult> {
  let manifest = input;
  requirePluginBranding(manifest);
  if (!manifest.builtin && manifest.downloadUrl) {
    if (!isOfficialDownloadUrl(manifest.downloadUrl)) {
      throw new Error(
        "Plugin manifest must be HTTPS on github.com or raw.githubusercontent.com (author’s repo)"
      );
    }
  }
  const hasModule = hasBundledModule(manifest.id);
  if (!manifest.builtin && !manifest.resolve && !hasModule) {
    throw new Error(
      "Community plugins must be declarative (resolve templates). Custom modules are not installed from remote URLs."
    );
  }
  if (!manifest.builtin && manifest.resolve) {
    const perms = manifest.permissions || [];
    if (perms.length === 0) {
      manifest = {
        ...manifest,
        permissions: ["resolve-https", "embed-frame"],
      };
    }
  }

  const now = new Date().toISOString();
  const list = readInstalled();
  const existing = list.findIndex((p) => p.id === manifest.id);
  const isNewInstall = existing < 0;
  // Prefer the shipped registry/module manifest when present so Marketplace
  // resolve stubs do not overwrite playContent / introSkipApiBase / caps.
  const bundledManifest = hasModule
    ? getBuiltinManifest(manifest.id) ||
      BUNDLED_STREAM_MANIFESTS.find((m) => m.id === manifest.id)
    : undefined;
  const storedManifest =
    manifest.builtin && !hasModule
      ? undefined
      : bundledManifest
        ? {
            ...bundledManifest,
            // Keep Marketplace branding / resolve listing fields when richer.
            icon: manifest.icon || bundledManifest.icon,
            headerBg: manifest.headerBg || bundledManifest.headerBg,
            description: manifest.description || bundledManifest.description,
            resolve: manifest.resolve || bundledManifest.resolve,
            permissions: manifest.permissions || bundledManifest.permissions,
          }
        : manifest;
  const next: InstalledPluginState = {
    id: manifest.id,
    enabled: true,
    installedAt: existing >= 0 ? list[existing].installedAt : now,
    // Keep manifest for community installs so Extensions can show author/branding.
    manifest: storedManifest,
  };
  if (existing >= 0) list[existing] = next;
  else list.push(next);
  writeInstalled(list);
  if (!manifest.builtin) {
    recordCommunityInstall(manifest.id, { isNewInstall });
  }

  // General stream providers become the preferred fallback ("Use").
  // Anime-focused plugins stay additive alongside a general provider.
  if (
    isStreamProviderManifest(manifest) &&
    !isAnimeFocusedManifest(manifest)
  ) {
    writeActiveId(manifest.id);
  } else if (
    isStreamProviderManifest(manifest) &&
    isAnimeFocusedManifest(manifest) &&
    !readActiveId()
  ) {
    // No general provider yet — still record something for TV sync.
    writeActiveId(manifest.id);
  }

  if (hasBundledModule(manifest.id) && !isBundledModuleLoaded(manifest.id)) {
    try {
      await activateBundledPlugin(manifest.id);
      return { needsRestart: false };
    } catch (err) {
      console.error(`[plugins] failed to load module ${manifest.id}`, err);
      writePendingActivateId(manifest.id);
      return { needsRestart: true };
    }
  }

  return { needsRestart: false };
}

export async function setPluginEnabled(
  id: string,
  enabled: boolean
): Promise<EnablePluginResult> {
  const list = readInstalled();
  const idx = list.findIndex((p) => p.id === id);
  if (idx < 0) return { needsRestart: false };
  list[idx] = { ...list[idx], enabled };
  writeInstalled(list);
  if (!enabled && readActiveId() === id) {
    const fallback = list.find((p) => {
      if (!p.enabled) return false;
      const inst = resolvePluginInstance(p);
      return (
        !!inst &&
        isStreamProviderManifest(inst.manifest) &&
        !isAnimeFocusedManifest(inst.manifest)
      );
    });
    writeActiveId(
      fallback?.id ??
        list.find((p) => {
          if (!p.enabled) return false;
          const inst = resolvePluginInstance(p);
          return !!inst && isStreamProviderManifest(inst.manifest);
        })?.id ??
        null
    );
  } else if (enabled) {
    const inst = resolvePluginInstance(list[idx]);
    if (
      inst &&
      isStreamProviderManifest(inst.manifest) &&
      !isAnimeFocusedManifest(inst.manifest)
    ) {
      writeActiveId(id);
    }
  }

  if (!enabled) {
    if (readPendingActivateId() === id) writePendingActivateId(null);
    return { needsRestart: false };
  }

  if (hasBundledModule(id) && !isBundledModuleLoaded(id)) {
    try {
      await activateBundledPlugin(id);
      return { needsRestart: false };
    } catch (err) {
      console.error(`[plugins] failed to load module ${id}`, err);
      writePendingActivateId(id);
      return { needsRestart: true };
    }
  }

  return { needsRestart: false };
}

export function uninstallPlugin(id: string): void {
  const manifest = getBuiltinManifest(id);
  const list = readInstalled().filter((p) => p.id !== id);
  writeInstalled(list);
  if (readActiveId() === id) {
    writeActiveId(list.find((p) => p.enabled)?.id ?? null);
  }
  void manifest;
}

export async function setActiveStreamPlugin(id: string | null): Promise<void> {
  if (!id) {
    writeActiveId(null);
    return;
  }
  const state = readInstalled().find((p) => p.id === id && p.enabled);
  if (!state) throw new Error("Plugin is not installed or not enabled");
  if (hasBundledModule(id) && !isBundledModuleLoaded(id)) {
    await activateBundledPlugin(id);
  }
  if (hasBundledModule(id) && !isBundledModuleLoaded(id)) {
    writePendingActivateId(id);
    throw new Error(
      "This stream plugin could not be loaded. Restart the app and try again"
    );
  }
  writePendingActivateId(null);
  writeActiveId(id);
}

/** First ranked play plugin for this title (anime → anime-focused, etc.). */
export function getPreferredPlayPluginForTitle(
  title: Pick<TitleRef, "contentKind" | "genres" | "originalLanguage" | "title">
) {
  const kind = inferTitleContentKind(title);
  const preferred = getActiveStreamPluginId();
  const ranked = rankStreamPluginsForTitle(
    listEnabledStreamPlugins().filter((p) =>
      p.manifest.capabilities.includes("play")
    ),
    kind,
    preferred
  );
  return ranked[0] ?? null;
}

export async function resolveActivePlay(
  title: TitleRef,
  options?: ResolvePlayOptions
) {
  await bootPluginHost();
  const kind = inferTitleContentKind(title);
  const preferred = getActiveStreamPluginId();
  const candidates = rankStreamPluginsForTitle(
    listEnabledStreamPlugins().filter((p) =>
      p.manifest.capabilities.includes("play")
    ),
    kind,
    preferred
  );
  const lastServer =
    options?.lastServer ||
    getActivePluginPreferredServer() ||
    getRememberedAnimeServer();
  const playOpts = {
    ...options,
    lastServer: lastServer ?? options?.lastServer ?? null,
  };
  for (const plugin of candidates) {
    try {
      const source = await plugin.resolvePlay(title, playOpts);
      if (source?.url) {
        // Only lock Sub/Dub when an anime-focused plugin actually resolved that track.
        const applied =
          playOpts.lastServer === "dub" || playOpts.lastServer === "sub"
            ? playOpts.lastServer
            : null;
        if (applied && isAnimeFocusedManifest(plugin.manifest)) {
          rememberAnimeAudio(applied);
        }
        return source;
      }
    } catch (err) {
      console.warn(
        `[plugins] resolvePlay failed for ${plugin.manifest.id}`,
        err
      );
    }
  }
  return null;
}

/** First enabled plugin that implements intro-skip segments. */
export async function resolveActiveSkipSegments(
  title: TitleRef,
  options?: ResolveSkipOptions
): Promise<SkipSegments | null> {
  await bootPluginHost();
  if (!hasStreamCapability("intro-skip")) return null;
  for (const plugin of listEnabledPluginInstances()) {
    if (!plugin.manifest.capabilities.includes("intro-skip")) continue;
    if (typeof plugin.resolveSkipSegments !== "function") continue;
    try {
      const result = await plugin.resolveSkipSegments(title, options);
      if (result) return result;
    } catch (err) {
      console.warn(`[plugins] skip segments failed for ${plugin.manifest.id}`, err);
    }
  }
  return null;
}

export function isActiveEmbedUrl(url: string): boolean {
  const plugin = getActiveStreamPlugin();
  return !!plugin?.isEmbedUrl?.(url);
}

/** Custom sync player for the active plugin, if registered. */
export function getActiveStreamPluginPlayer() {
  return getStreamPluginPlayer(getActiveStreamPluginId());
}

export function activePluginHasSyncPlayer(): boolean {
  return hasStreamPluginPlayer(getActiveStreamPluginId());
}

function resolveServerPlugin(pluginId?: string | null) {
  if (pluginId) {
    const match = listEnabledStreamPlugins().find(
      (p) => p.manifest.id === pluginId
    );
    if (match) return match;
  }
  return getActiveStreamPlugin();
}

export function activePluginHasServerChoice(pluginId?: string | null): boolean {
  const plugin = resolveServerPlugin(pluginId);
  return (
    typeof plugin?.listPreferredServers === "function" ||
    typeof plugin?.cyclePreferredServer === "function" ||
    typeof plugin?.setPreferredServer === "function"
  );
}

export function getActivePluginPreferredServer(
  pluginId?: string | null
): string | null {
  return resolveServerPlugin(pluginId)?.getPreferredServer?.() ?? null;
}

export function listActivePluginServers(
  pluginId?: string | null
): Array<string | null> {
  const plugin = resolveServerPlugin(pluginId);
  const listed = plugin?.listPreferredServers?.();
  if (Array.isArray(listed) && listed.length) return listed;
  return [];
}

export function setActivePluginPreferredServer(
  server: string | null,
  pluginId?: string | null
): string | null {
  const plugin = resolveServerPlugin(pluginId);
  if (!plugin) return null;
  let applied: string | null = null;
  if (typeof plugin.setPreferredServer === "function") {
    plugin.setPreferredServer(server);
    applied = plugin.getPreferredServer?.() ?? server;
  } else {
    // Legacy: cycle until match (or give up after one full loop).
    const choices = listActivePluginServers(plugin.manifest.id);
    if (!choices.length || typeof plugin.cyclePreferredServer !== "function") {
      applied = plugin.getPreferredServer?.() ?? null;
    } else {
      for (let i = 0; i < choices.length; i++) {
        const next = plugin.cyclePreferredServer();
        if (next === server) {
          applied = next;
          break;
        }
      }
      if (applied == null) applied = plugin.getPreferredServer?.() ?? null;
    }
  }
  // Do not rememberAnimeAudio here — a click/remount before the stream
  // loads must not stick Dub on titles that have no Dub.
  return applied;
}

export function cycleActivePluginServer(
  pluginId?: string | null
): string | null {
  return resolveServerPlugin(pluginId)?.cyclePreferredServer?.() ?? null;
}

export function formatActivePluginServerLabel(
  server: string | null,
  pluginId?: string | null
): string {
  const plugin = resolveServerPlugin(pluginId);
  if (plugin?.formatServerLabel) return plugin.formatServerLabel(server);
  return formatStreamServerLabel(server);
}

export function subscribeActivePluginServer(
  cb: () => void,
  pluginId?: string | null
): () => void {
  const plugin = resolveServerPlugin(pluginId);
  if (plugin?.subscribePreferredServer) {
    return plugin.subscribePreferredServer(cb);
  }
  return () => undefined;
}

/** Manifests discovered from plugins folder (generated). */
export function listBundledManifests(): StreamPluginManifest[] {
  return BUNDLED_STREAM_MANIFESTS;
}
