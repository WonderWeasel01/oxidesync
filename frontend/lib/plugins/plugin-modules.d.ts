/**
 * Ambient typing for plugin module imports.
 * Keeps provider sources out of the TypeScript project graph (see tsconfig exclude).
 * When a plugin needs module/ to work, add a concrete declare module for that id
 * (allowed / required). See plugins/guides/07-builtin.md.
 */
declare module "@oxidesync-plugins/*/module" {
  import type { StreamPlugin, StreamPluginManifest } from "./types";
  export const plugin: StreamPlugin;
  export const manifest: StreamPluginManifest;
}

declare module "@oxidesync-plugins/cinesrc/module" {
  import type { StreamPlugin, StreamPluginManifest } from "./types";
  export const plugin: StreamPlugin;
  export const manifest: StreamPluginManifest;
  export const PLUGIN_ID: string;
}

declare module "@oxidesync-plugins/strmcx/module" {
  import type { StreamPlugin, StreamPluginManifest } from "./types";
  export const plugin: StreamPlugin;
  export const manifest: StreamPluginManifest;
  export const PLUGIN_ID: string;
}

declare module "@oxidesync-plugins/theintrodb/module" {
  import type { StreamPlugin, StreamPluginManifest } from "./types";
  export const plugin: StreamPlugin;
  export const manifest: StreamPluginManifest;
  export const PLUGIN_ID: string;
}
