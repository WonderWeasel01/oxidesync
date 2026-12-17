"use client";

import type {
  StreamPlugin,
  StreamPluginManifest,
  TitleRef,
} from "@/lib/plugins/types";

import {
  emptySkipSegments,
  fetchIntroDbMedia,
  type SkipSegments,
} from "./api";

export const PLUGIN_ID = "theintrodb";

export const manifest: StreamPluginManifest = {
  id: PLUGIN_ID,
  name: "TheIntroDB",
  version: "1.0.0",
  description:
    "Skip intros and jump past end credits using community timestamps from TheIntroDB.",
  author: "MyOtter02",
  icon: "/plugins/theintrodb.svg",
  headerBg: "/plugins/theintrodb-header.svg",
  homepage: "https://theintrodb.org",
  repository:
    "https://github.com/MyOtter02/oxidesync/tree/main/plugins/catalog/theintrodb",
  license: "MIT",
  capabilities: ["intro-skip"],
  permissions: ["intro-skip-api"],
  introSkipApiBase: "https://api.theintrodb.org",
  builtin: true,
};

export const plugin: StreamPlugin = {
  manifest,
  /** Companion only — never provides a playable stream. */
  async resolvePlay() {
    return null;
  },
  async resolveSkipSegments(title: TitleRef, options) {
    const durationMs =
      options?.durationMs != null && Number.isFinite(options.durationMs)
        ? options.durationMs
        : undefined;
    try {
      const result = await fetchIntroDbMedia({
        media: title.media,
        tmdbId: title.id,
        season: title.season,
        episode: title.episode,
        durationMs,
      });
      return result ?? emptySkipSegments();
    } catch {
      return null;
    }
  },
};

export type { SkipSegments };
export {
  activeSkipAction,
  emptySkipSegments,
  fetchIntroDbMedia,
  parseIntroDbMedia,
} from "./api";
