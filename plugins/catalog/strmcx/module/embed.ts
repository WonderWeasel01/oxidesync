/** strm.cx host helpers (AniList → embed URL). */

export const STRMCX_ORIGIN = "https://strm.cx";
/** Accent from strm.cx docs / brand. */
export const STRMCX_ACCENT = "b5a8ff";

export type StrmcxAudio = "sub" | "dub";
export type StrmcxCatalog = "anilist" | "mal" | "imdb" | "tvdb";

type AniTitle = {
  english?: string | null;
  romaji?: string | null;
  native?: string | null;
};

type AniMedia = {
  id?: number;
  title?: AniTitle | null;
};

const ANILIST_API = "https://graphql.anilist.co";
const KITSU_API = "https://kitsu.io/api/edge";

const SEARCH_QUERY = `
query ($search: String) {
  Page(page: 1, perPage: 10) {
    media(search: $search, type: ANIME, sort: SEARCH_MATCH) {
      id
      title { romaji english native }
    }
  }
}
`;

type CatalogHit = {
  catalog: StrmcxCatalog;
  id: number;
  title?: string;
};

const catalogCache = new Map<string, CatalogHit>();

async function anilistGraphql(
  variables: Record<string, unknown>
): Promise<unknown | null> {
  try {
    const res = await fetch(ANILIST_API, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ query: SEARCH_QUERY, variables }),
      cache: "no-store",
    });
    let json: unknown = null;
    try {
      json = await res.json();
    } catch {
      return null;
    }
    if (!res.ok) return null;
    const errors = (json as { errors?: unknown[] } | null)?.errors;
    if (Array.isArray(errors) && errors.length) return null;
    return json;
  } catch {
    return null;
  }
}

function hitSeasonNumbers(text: string): number[] {
  const t = text.toLowerCase();
  const found = new Set<number>();
  let m: RegExpExecArray | null;
  const reSeason = /\bseason\s*(\d+)\b/g;
  while ((m = reSeason.exec(t))) found.add(Number(m[1]));
  const reOrd = /\b(\d+)(?:st|nd|rd|th)\s*season\b/g;
  while ((m = reOrd.exec(t))) found.add(Number(m[1]));
  if (/\b2nd\b|\bii\b/.test(t)) found.add(2);
  if (/\b3rd\b|\biii\b/.test(t)) found.add(3);
  const trail = t.match(/(?:^|[\s\-])(\d{1,2})$/);
  if (trail) found.add(Number(trail[1]));
  return [...found];
}

function scoreTitles(
  titles: Array<string | null | undefined>,
  query: string,
  wantedSeason = 1
): number {
  const q = normTitle(query);
  const list = titles.filter(Boolean).map((t) => normTitle(String(t)));
  const blob = list.join(" · ");
  const seasons = hitSeasonNumbers(blob);
  let score = 0;
  for (const t of list) {
    if (t === q) score += 100;
    else if (t.includes(q)) score += 40;
    else if (q.includes(t)) score += wantedSeason > 1 ? 10 : 40;
  }
  if (wantedSeason > 1) {
    if (seasons.includes(wantedSeason)) score += 90;
    else if (!seasons.length) score -= 55;
    else score -= 70;
  } else if (seasons.some((n) => n > 1)) {
    score -= 35;
  }
  if (/movie|ova|ona|special/i.test(blob)) score -= 25;
  return score;
}

/** Kitsu → AniList/MAL ids when AniList GraphQL is down. */
async function searchKitsu(query: string): Promise<CatalogHit | null> {
  const q = query.trim();
  if (!q) return null;
  try {
    const url = new URL(`${KITSU_API}/anime`);
    url.searchParams.set("filter[text]", q);
    url.searchParams.set("page[limit]", "8");
    url.searchParams.set("include", "mappings");
    const res = await fetch(url.toString(), {
      headers: { Accept: "application/vnd.api+json" },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: Array<{
        id?: string;
        attributes?: {
          canonicalTitle?: string;
          titles?: Record<string, string>;
        };
        relationships?: { mappings?: { data?: Array<{ id: string }> } };
      }>;
      included?: Array<{
        id?: string;
        type?: string;
        attributes?: { externalSite?: string; externalId?: string };
      }>;
    };
    const rows = Array.isArray(json.data) ? json.data : [];
    const included = Array.isArray(json.included) ? json.included : [];
    if (!rows.length) return null;

    let best = rows[0];
    let bestScore = -1;
    for (const row of rows) {
      const attrs = row.attributes || {};
      const s =
        scoreTitles(
          [
            attrs.canonicalTitle,
            attrs.titles?.en,
            attrs.titles?.en_jp,
            attrs.titles?.ja_jp,
          ],
          q
        ) + 5;
      if (s > bestScore) {
        best = row;
        bestScore = s;
      }
    }
    const mapIds = new Set(
      (best.relationships?.mappings?.data || []).map((r) => String(r.id))
    );
    const maps = included.filter(
      (i) => i.type === "mappings" && i.id && mapIds.has(String(i.id))
    );
    const anilist = maps.find(
      (m) => m.attributes?.externalSite === "anilist/anime"
    );
    const mal = maps.find(
      (m) => m.attributes?.externalSite === "myanimelist/anime"
    );
    const anilistId = Number(anilist?.attributes?.externalId);
    const malId = Number(mal?.attributes?.externalId);
    const title =
      best.attributes?.canonicalTitle ||
      best.attributes?.titles?.en ||
      best.attributes?.titles?.en_jp ||
      q;
    if (Number.isFinite(anilistId) && anilistId > 0) {
      return { catalog: "anilist", id: anilistId, title };
    }
    if (Number.isFinite(malId) && malId > 0) {
      return { catalog: "mal", id: malId, title };
    }
    return null;
  } catch {
    return null;
  }
}

export function isEmbedUrl(url: string): boolean {
  return /strm\.cx\/stream\/(anilist|mal|imdb|tvdb)\//i.test(url);
}

export function buildSearchQuery(
  title: string | undefined,
  season?: number
): string {
  const base = (title || "")
    .trim()
    .replace(
      /\s*(?:[:\-–—]?\s*)?(?:season\s*\d+|\d+(?:st|nd|rd|th)\s*season|s\s*\d+)\s*$/i,
      ""
    )
    .trim();
  if (!base) return "";
  if (season && season > 1) return `${base} Season ${season}`;
  return base;
}

function normTitle(s: string): string {
  return s
    .toLowerCase()
    .replace(/['’`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreHit(hit: AniMedia, query: string): number {
  const q = normTitle(query);
  const wantedMatch =
    q.match(/\bseason\s*(\d+)\b/) ||
    q.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/);
  const wantedSeason = wantedMatch ? Number(wantedMatch[1]) : 1;
  const english = hit.title?.english ? normTitle(hit.title.english) : "";
  const titles = [
    hit.title?.english,
    hit.title?.romaji,
    hit.title?.native,
  ]
    .filter(Boolean)
    .map((t) => normTitle(String(t)));
  let score = scoreTitles(titles, query, wantedSeason);
  if (english && english === q) score += 50;
  if (hit.id) score += 5;
  return score;
}

export async function searchAniList(
  query: string
): Promise<AniMedia | null> {
  const q = query.trim();
  if (!q) return null;
  const data = (await anilistGraphql({ search: q })) as {
    data?: { Page?: { media?: AniMedia[] } };
  } | null;
  const results = Array.isArray(data?.data?.Page?.media)
    ? data!.data!.Page!.media!
    : [];
  if (!results.length) return null;
  let best: AniMedia | null = null;
  let bestScore = -1;
  for (const hit of results) {
    const s = scoreHit(hit, q);
    if (s > bestScore) {
      best = hit;
      bestScore = s;
    }
  }
  return best?.id ? best : results.find((h) => h.id) || null;
}

/** AniList first, then Kitsu (AniList/MAL external ids). */
export async function resolveAnimeCatalogId(
  query: string
): Promise<CatalogHit | null> {
  const q = query.trim();
  if (!q) return null;
  const key = normTitle(q);
  const cached = catalogCache.get(key);
  if (cached) return cached;

  const ani = await searchAniList(q);
  const anilistId = Number(ani?.id);
  if (Number.isFinite(anilistId) && anilistId > 0) {
    const hit: CatalogHit = { catalog: "anilist", id: anilistId, title: q };
    catalogCache.set(key, hit);
    return hit;
  }

  const kitsu = await searchKitsu(q);
  if (kitsu) {
    catalogCache.set(key, kitsu);
    return kitsu;
  }
  return null;
}

export function buildEmbedUrl(opts: {
  catalog?: StrmcxCatalog;
  id: number | string;
  episode?: number;
  audio?: StrmcxAudio;
  color?: string;
  /** Skip idle title/play overlay and start playback. */
  autoplay?: boolean;
}): string {
  const catalog = opts.catalog || "anilist";
  const ep = Math.max(1, Math.floor(Number(opts.episode) || 1));
  const track = opts.audio === "dub" ? "dub" : "sub";
  const url = new URL(
    `${STRMCX_ORIGIN}/stream/${catalog}/${opts.id}/${ep}/${track}`
  );
  url.searchParams.set("color", opts.color || STRMCX_ACCENT);
  // strm.cx reads presence of ?autoplay (empty value) via URLSearchParams.has.
  if (opts.autoplay !== false) {
    url.searchParams.set("autoplay", "");
  } else {
    url.searchParams.delete("autoplay");
  }
  return url.toString();
}

export function normalizeEmbedUrl(
  url: string,
  options?: { audio?: StrmcxAudio; color?: string; autoplay?: boolean }
): string {
  try {
    const parsed = new URL(url);
    if (!/strm\.cx$/i.test(parsed.hostname)) return url;
    const parts = parsed.pathname.split("/").filter(Boolean);
    // /stream/{catalog}/{id}/{ep}/{track}
    if (parts[0] === "stream" && parts.length >= 5) {
      if (options?.audio === "dub") parts[4] = "dub";
      else if (options?.audio === "sub") parts[4] = "sub";
      parsed.pathname = "/" + parts.join("/");
    }
    parsed.searchParams.set("color", options?.color || STRMCX_ACCENT);
    if (options?.autoplay !== false) {
      parsed.searchParams.set("autoplay", "");
    } else {
      parsed.searchParams.delete("autoplay");
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Title + season/episode → strm.cx embed. */
export async function resolveStrmcxEmbed(opts: {
  title?: string;
  media: "movie" | "tv";
  season?: number;
  episode?: number;
  audio?: StrmcxAudio;
}): Promise<{ url: string; anilistId: number; catalog?: StrmcxCatalog } | null> {
  const query = buildSearchQuery(
    opts.title,
    opts.media === "tv" ? opts.season : undefined
  );
  if (!query) return null;
  try {
    const hit = await resolveAnimeCatalogId(query);
    if (!hit) return null;
    const episode =
      opts.media === "movie" ? 1 : Math.max(1, Math.floor(opts.episode || 1));
    const url = buildEmbedUrl({
      catalog: hit.catalog,
      id: hit.id,
      episode,
      audio: opts.audio === "dub" ? "dub" : "sub",
      autoplay: true,
    });
    return {
      url,
      anilistId: hit.catalog === "anilist" ? hit.id : hit.id,
      catalog: hit.catalog,
    };
  } catch {
    return null;
  }
}

export function embedTitle(url: string, fallback?: string): string {
  if (fallback?.trim()) return fallback.trim();
  const m = url.match(
    /strm\.cx\/stream\/(anilist|mal|imdb|tvdb)\/([^/]+)\/(\d+)\/(sub|dub)/i
  );
  if (m) return `Anime ${m[2]} · E${m[3]}`;
  return "Anime stream";
}

/**
 * strm.cx host API (strmcx/v1):
 * 1) Parent → iframe: { protocol, type:'connect' } + MessagePort
 * 2) Commands/events only on that port ({ type:'command'|'event', … })
 * Plain window.postMessage commands are ignored.
 */
export type StrmcxHostHandlers = {
  onEvent?: (event: string, payload: Record<string, unknown>) => void;
  onReady?: () => void;
};

export type StrmcxHostBridge = {
  send: (command: string, payload?: Record<string, unknown>) => void;
  destroy: () => void;
  isReady: () => boolean;
};

export function connectStrmcxHost(
  iframe: HTMLIFrameElement,
  handlers: StrmcxHostHandlers = {}
): StrmcxHostBridge {
  let port: MessagePort | null = null;
  let destroyed = false;
  let ready = false;
  let connected = false;
  /** Port handed to iframe; waiting for first event before retrying. */
  let awaiting = false;
  let lastHandshakeAt = 0;
  const pending: Array<{
    command: string;
    payload?: Record<string, unknown>;
  }> = [];
  const timers: number[] = [];

  const clearTimers = () => {
    for (const id of timers) window.clearTimeout(id);
    timers.length = 0;
  };

  const flush = () => {
    if (!port) return;
    const queue = pending.splice(0, pending.length);
    for (const item of queue) {
      post(item.command, item.payload);
    }
  };

  const post = (
    command: string,
    payload?: Record<string, unknown>
  ): void => {
    if (!port || !connected) {
      pending.push({ command, payload });
      return;
    }
    const message: Record<string, unknown> = {
      protocol: "strmcx/v1",
      type: "command",
      command,
    };
    if (payload !== undefined) message.payload = payload;
    try {
      port.postMessage(message);
    } catch {
      /* ignore */
    }
  };

  const onPortMessage = (event: MessageEvent) => {
    const data = event.data as {
      protocol?: string;
      type?: string;
      event?: string;
      payload?: Record<string, unknown>;
    } | null;
    if (!data || data.protocol !== "strmcx/v1" || data.type !== "event") {
      return;
    }
    // First event proves the MessagePort handshake worked.
    if (!connected) {
      connected = true;
      awaiting = false;
      clearTimers();
      flush();
    }
    const name = String(data.event || "");
    const payload =
      data.payload && typeof data.payload === "object" ? data.payload : {};
    if (name === "strmcx-ready") {
      ready = true;
      handlers.onReady?.();
      flush();
    }
    handlers.onEvent?.(name, payload);
  };

  const handshake = () => {
    if (destroyed || connected) return;
    // Keep the open port while waiting for strmcx-ready (don't tear it down).
    if (awaiting && Date.now() - lastHandshakeAt < 2500) return;
    const win = iframe.contentWindow;
    if (!win) return;
    try {
      port?.close();
    } catch {
      /* ignore */
    }
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = onPortMessage;
    try {
      port.start();
    } catch {
      /* ignore */
    }
    awaiting = true;
    lastHandshakeAt = Date.now();
    try {
      win.postMessage(
        { protocol: "strmcx/v1", type: "connect" },
        STRMCX_ORIGIN,
        [channel.port2]
      );
    } catch {
      try {
        win.postMessage(
          { protocol: "strmcx/v1", type: "connect" },
          "*",
          [channel.port2]
        );
      } catch {
        awaiting = false;
      }
    }
  };

  const onLoad = () => {
    if (connected) return;
    awaiting = false;
    timers.push(window.setTimeout(handshake, 40));
  };
  iframe.addEventListener("load", onLoad);
  // Player script may not be listening on first load tick — retry until connected.
  for (const ms of [200, 800, 2000, 4000, 7000]) {
    timers.push(window.setTimeout(handshake, ms));
  }

  return {
    send: post,
    isReady: () => ready,
    destroy() {
      destroyed = true;
      iframe.removeEventListener("load", onLoad);
      clearTimers();
      try {
        port?.close();
      } catch {
        /* ignore */
      }
      port = null;
      pending.length = 0;
    },
  };
}

/** @deprecated Prefer connectStrmcxHost — direct postMessage is ignored by strm.cx. */
export function sendStrmcxCommand(
  iframe: HTMLIFrameElement | null,
  command: string,
  payload?: Record<string, unknown>
): void {
  const win = iframe?.contentWindow;
  if (!win) return;
  // Best-effort: open a one-shot channel (no event replies).
  try {
    const channel = new MessageChannel();
    const message: Record<string, unknown> = {
      protocol: "strmcx/v1",
      type: "command",
      command,
    };
    if (payload !== undefined) message.payload = payload;
    channel.port1.onmessage = () => undefined;
    channel.port1.start();
    win.postMessage(
      { protocol: "strmcx/v1", type: "connect" },
      STRMCX_ORIGIN,
      [channel.port2]
    );
    window.setTimeout(() => {
      try {
        channel.port1.postMessage(message);
      } catch {
        /* ignore */
      }
    }, 30);
  } catch {
    /* ignore */
  }
}
