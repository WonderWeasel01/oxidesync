import {
  getRememberedAnimeServer,
  rememberAnimeAudio,
} from "@/lib/playbackPrefs";
import {
  formatStreamServerLabel,
  getPreferredStreamServer,
  setPreferredStreamServer,
  subscribeStreamServer,
} from "@/lib/plugins/servers";

import type { StrmcxAudio } from "./embed";

const PLUGIN_ID = "strmcx";

export const AUDIO_OPTIONS: Array<StrmcxAudio> = ["sub", "dub"];

export function getPreferredServer(): string | null {
  const raw = getPreferredStreamServer(PLUGIN_ID);
  if (raw === "dub" || raw === "sub") return raw;
  const remembered = getRememberedAnimeServer();
  if (remembered) return remembered;
  return "sub";
}

export function setPreferredServer(server: string | null): void {
  const next = server === "dub" ? "dub" : "sub";
  setPreferredStreamServer(PLUGIN_ID, next, AUDIO_OPTIONS);
  // Explicit Settings pick = look for this track first + mirror to TV proxy.
  rememberAnimeAudio(next);
}

export function listPreferredServers(): Array<string | null> {
  return [...AUDIO_OPTIONS];
}

export function cyclePreferredServer(): string | null {
  const current = getPreferredServer();
  const idx = AUDIO_OPTIONS.findIndex((s) => s === current);
  const next = AUDIO_OPTIONS[(idx + 1) % AUDIO_OPTIONS.length] ?? "sub";
  setPreferredServer(next);
  return next;
}

export function subscribeServer(cb: () => void): () => void {
  return subscribeStreamServer(PLUGIN_ID, cb);
}

export function serverLabel(server: string | null): string {
  if (server === "dub") return "Dub";
  if (server === "sub") return "Sub";
  return formatStreamServerLabel(server) || "Sub";
}

export function preferredAudio(lastServer?: string | null): StrmcxAudio {
  if (lastServer === "dub" || lastServer === "sub") return lastServer;
  const stored = getPreferredServer();
  return stored === "dub" ? "dub" : "sub";
}
