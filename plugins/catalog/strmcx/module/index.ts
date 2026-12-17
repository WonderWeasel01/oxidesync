"use client";

import type { StreamPlugin, StreamPluginManifest } from "@/lib/plugins/types";
import { registerStreamPluginPlayer } from "@/lib/plugins/players";

import {
  embedTitle,
  isEmbedUrl,
  resolveStrmcxEmbed,
} from "./embed";
import { StrmcxPlayer } from "./Player";
import {
  cyclePreferredServer,
  getPreferredServer,
  listPreferredServers,
  preferredAudio,
  serverLabel,
  setPreferredServer,
  subscribeServer,
} from "./servers";

export const PLUGIN_ID = "strmcx";

registerStreamPluginPlayer(PLUGIN_ID, StrmcxPlayer);

export const manifest: StreamPluginManifest = {
  id: PLUGIN_ID,
  name: "strm.cx",
  version: "1.0.0",
  description:
    "Stream anime via strm.cx embeds (AniList → sub/dub player). Anime titles only.",
  author: "MyOtter02",
  icon: "/plugins/strmcx.svg",
  headerBg: "/plugins/strmcx-header.svg",
  homepage: "https://strm.cx/",
  repository:
    "https://github.com/MyOtter02/oxidesync/tree/main/plugins/catalog/strmcx",
  license: "MIT",
  capabilities: ["play", "tv-proxy", "party-share", "series-next"],
  playContent: "anime",
  upstreamHosts: ["strm.cx", "www.strm.cx"],
  builtin: true,
};

export const plugin: StreamPlugin = {
  manifest,
  async resolvePlay(title, options) {
    const audio = preferredAudio(options?.lastServer);
    const resolved = await resolveStrmcxEmbed({
      title: title.title,
      media: title.media,
      season: title.season,
      episode: title.episode,
      audio,
    });
    if (!resolved) return null;
    return {
      kind: "embed",
      url: resolved.url,
      providerId: PLUGIN_ID,
      title: title.title || embedTitle(resolved.url),
    };
  },
  isEmbedUrl,
  getPreferredServer,
  setPreferredServer,
  listPreferredServers,
  cyclePreferredServer,
  subscribePreferredServer: subscribeServer,
  formatServerLabel: serverLabel,
  async resolveNextEpisode(playing) {
    const audio = preferredAudio(getPreferredServer());
    const resolved = await resolveStrmcxEmbed({
      title: playing.showTitle,
      media: "tv",
      season: playing.season,
      episode: playing.episode,
      audio,
    });
    if (!resolved) return null;
    return {
      kind: "embed",
      url: resolved.url,
      providerId: PLUGIN_ID,
      title: `${playing.showTitle} · S${playing.season}E${playing.episode}`,
    };
  },
};
