/**
 * Static import paths for shipped plugin modules (community or core).
 * Bundlers (Next / webpack static export) cannot discover variable-only imports,
 * so each plugin with a `module/` folder needs one entry here — required for the
 * module to load. Docs: plugins/guides/07-builtin.md
 *
 * Keep in sync with `plugins/registry.json` module plugins when applicable.
 * When you add plugins/catalog/<id>/module/, add a loader here (allowed / required).
 */
import type { StreamPlugin, StreamPluginManifest } from "./types";

type LoadedModule = {
  plugin: StreamPlugin;
  manifest: StreamPluginManifest;
};

export const BUNDLED_MODULE_LOADERS: Record<
  string,
  () => Promise<LoadedModule>
> = {
  cinesrc: () =>
    import("@oxidesync-plugins/cinesrc/module") as Promise<LoadedModule>,
  strmcx: () =>
    import("@oxidesync-plugins/strmcx/module") as Promise<LoadedModule>,
  theintrodb: () =>
    import("@oxidesync-plugins/theintrodb/module") as Promise<LoadedModule>,
};
