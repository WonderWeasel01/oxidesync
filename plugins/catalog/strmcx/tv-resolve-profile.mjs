/**
 * TV Mac-resolve profile for strm.cx.
 * Title → AniList (Kitsu fallback) → https://strm.cx/stream/{anilist|mal}/{id}/{ep}/sub|dub
 * Prefer iframe on webOS (working embed); HLS sniff is best-effort.
 */

const STRMCX_ORIGIN = "https://strm.cx";
const ANILIST_API = "https://graphql.anilist.co";
const KITSU_API = "https://kitsu.io/api/edge";
const ACCENT = "b5a8ff";

/** @type {Map<string, { catalog: string, id: number, title?: string }>} */
const idCache = new Map();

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

function seasonOrdinal(n) {
  const s = Math.max(1, Math.floor(Number(n) || 1));
  const v = s % 100;
  if (v >= 11 && v <= 13) return `${s}th`;
  switch (s % 10) {
    case 1:
      return `${s}st`;
    case 2:
      return `${s}nd`;
    case 3:
      return `${s}rd`;
    default:
      return `${s}th`;
  }
}

function stripSeasonTokens(title) {
  return String(title || "")
    .replace(
      /\s*(?:[:\-–—]?\s*)?(?:season\s*\d+|\d+(?:st|nd|rd|th)\s*season|s\s*\d+)\s*$/i,
      ""
    )
    .trim();
}

function buildSearchQuery(title, season) {
  const base = stripSeasonTokens(title);
  if (!base) return "";
  const s = Number(season) || 1;
  if (s > 1) return `${base} Season ${s}`;
  return base;
}

function seasonQueries(title, season) {
  const base = stripSeasonTokens(title);
  if (!base) return [];
  const s = Number(season) || 1;
  if (s <= 1) return [base];
  return [
    `${base} Season ${s}`,
    `${base} ${seasonOrdinal(s)} Season`,
    `${base} ${s}`,
  ];
}

function normTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/['’`]/g, "'")
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function hitSeasonNumbers(text) {
  const t = String(text || "").toLowerCase();
  const found = new Set();
  let m;
  const reSeason = /\bseason\s*(\d+)\b/g;
  while ((m = reSeason.exec(t))) found.add(Number(m[1]));
  const reOrd = /\b(\d+)(?:st|nd|rd|th)\s*season\b/g;
  while ((m = reOrd.exec(t))) found.add(Number(m[1]));
  if (/\b2nd\b|\bii\b/.test(t)) found.add(2);
  if (/\b3rd\b|\biii\b/.test(t)) found.add(3);
  if (/\b4th\b|\biv\b/.test(t)) found.add(4);
  m = t.match(/(?:^|[\s\-])(\d{1,2})$/);
  if (m) found.add(Number(m[1]));
  return [...found];
}

function scoreTitles(titles, query, wantedSeason = 1) {
  const q = normTitle(query);
  const list = (titles || []).filter(Boolean).map((t) => normTitle(t));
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

function scoreHit(hit, query, wantedSeason = 1) {
  const english = hit?.title?.english ? normTitle(hit.title.english) : "";
  let score = scoreTitles(
    [hit?.title?.english, hit?.title?.romaji, hit?.title?.native],
    query,
    wantedSeason
  );
  if (english && english === normTitle(query)) score += 50;
  if (hit?.id) score += 5;
  return score;
}

/**
 * @returns {Promise<{ id: number, title?: object } | null>}
 */
async function searchAniList(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  let res;
  try {
    res = await fetch(ANILIST_API, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: SEARCH_QUERY,
        variables: { search: q },
      }),
    });
  } catch {
    return null;
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    return null;
  }
  if (!res.ok || data?.errors?.length) {
    // AniList is often briefly disabled (403). Caller falls back to Kitsu.
    return null;
  }
  const results = Array.isArray(data?.data?.Page?.media)
    ? data.data.Page.media
    : [];
  if (!results.length) return null;
  let best = null;
  let bestScore = -1;
  // Infer wanted season from query text (e.g. "… Season 2").
  const wantedMatch = q.match(/\bseason\s*(\d+)\b/i) ||
    q.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  const wantedSeason = wantedMatch ? Number(wantedMatch[1]) : 1;
  for (const hit of results) {
    const s = scoreHit(hit, q, wantedSeason);
    if (s > bestScore) {
      best = hit;
      bestScore = s;
    }
  }
  return best?.id ? { hit: best, score: bestScore } : null;
}

/**
 * Kitsu search → AniList or MAL external id (works while AniList GraphQL is down).
 * @returns {Promise<{ catalog: 'anilist'|'mal', id: number, title?: string } | null>}
 */
async function searchKitsu(query) {
  const q = String(query || "").trim();
  if (!q) return null;
  const url = new URL(`${KITSU_API}/anime`);
  url.searchParams.set("filter[text]", q);
  url.searchParams.set("page[limit]", "8");
  url.searchParams.set("include", "mappings");
  let res;
  try {
    res = await fetch(url.toString(), {
      headers: { Accept: "application/vnd.api+json" },
    });
  } catch {
    return null;
  }
  if (!res.ok) return null;
  let json = null;
  try {
    json = await res.json();
  } catch {
    return null;
  }
  const rows = Array.isArray(json?.data) ? json.data : [];
  const included = Array.isArray(json?.included) ? json.included : [];
  if (!rows.length) return null;

  const wantedMatch =
    q.match(/\bseason\s*(\d+)\b/i) ||
    q.match(/\b(\d+)(?:st|nd|rd|th)\s*season\b/i);
  const wantedSeason = wantedMatch ? Number(wantedMatch[1]) : 1;
  let best = null;
  let bestScore = -1;
  for (const row of rows) {
    const attrs = row?.attributes || {};
    const titles = [
      attrs.canonicalTitle,
      attrs.titles?.en,
      attrs.titles?.en_jp,
      attrs.titles?.ja_jp,
    ];
    const s = scoreTitles(titles, q, wantedSeason) + 5;
    if (s > bestScore) {
      best = row;
      bestScore = s;
    }
  }
  if (!best) return null;

  const mapIds = new Set(
    (best.relationships?.mappings?.data || []).map((r) => String(r.id))
  );
  const maps = included.filter(
    (i) => i.type === "mappings" && mapIds.has(String(i.id))
  );
  const anilist = maps.find((m) => m.attributes?.externalSite === "anilist/anime");
  const mal = maps.find((m) => m.attributes?.externalSite === "myanimelist/anime");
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
}

/**
 * @returns {Promise<{ catalog: 'anilist'|'mal', id: number, title?: string, score?: number }>}
 */
async function resolveCatalogId(query) {
  const key = normTitle(query);
  const cached = idCache.get(key);
  if (cached) return { ...cached, score: 0 };

  const ani = await searchAniList(query);
  if (ani?.hit?.id) {
    const hit = {
      catalog: "anilist",
      id: Number(ani.hit.id),
      title: query,
      score: ani.score,
    };
    idCache.set(key, { catalog: hit.catalog, id: hit.id, title: hit.title });
    return hit;
  }

  const kitsu = await searchKitsu(query);
  if (kitsu) {
    idCache.set(key, kitsu);
    return { ...kitsu, score: 0 };
  }

  return null;
}

async function resolveCatalogIdBest(title, season) {
  const wanted = Math.max(1, Math.floor(Number(season) || 1));
  let best = null;
  let bestScore = -1;
  let bestQuery = "";
  for (const q of seasonQueries(title, wanted)) {
    const hit = await resolveCatalogId(q);
    if (!hit) continue;
    const s = typeof hit.score === "number" ? hit.score : 0;
    if (s > bestScore) {
      best = hit;
      bestScore = s;
      bestQuery = q;
    }
  }
  if (!best) {
    throw new Error(
      `strm.cx: no anime id for "${buildSearchQuery(title, season)}" (AniList unavailable / no Kitsu match)`
    );
  }
  return { ...best, query: bestQuery };
}

function resolveAudioPref(args) {
  const fromServer =
    args?.server === "dub" || args?.server === "sub" ? args.server : null;
  if (fromServer) return fromServer;
  if (args?.audio === "dub") return "dub";
  return "sub";
}

function buildUrl(catalog, catalogId, episode, audio) {
  const ep = Math.max(1, Math.floor(Number(episode) || 1));
  const track = audio === "dub" ? "dub" : "sub";
  const cat = catalog === "mal" ? "mal" : "anilist";
  const url = new URL(
    `${STRMCX_ORIGIN}/stream/${cat}/${catalogId}/${ep}/${track}`
  );
  url.searchParams.set("color", ACCENT);
  // Presence flag — skips idle title/play overlay and auto-starts.
  url.searchParams.set("autoplay", "");
  return url.toString();
}

/**
 * @param {{ media: string, id: number|string, season?: number, episode?: number, audio?: string, server?: string|null, title?: string }} args
 */
async function resolveEmbedUrl(args) {
  const media = args?.media === "movie" ? "movie" : "tv";
  const season = Number(args?.season) || 1;
  const episode =
    media === "movie" ? 1 : Math.max(1, Number(args?.episode) || 1);
  const audio = resolveAudioPref(args);
  const title =
    (args?.title && String(args.title).trim()) ||
    (args?.id ? `id ${args.id}` : "");
  const query = buildSearchQuery(title, media === "tv" ? season : undefined);
  if (!query || /^id \d+$/i.test(query)) {
    throw new Error(
      "strm.cx TV resolve needs a title (AniList lookup). Pass title in resolve opts."
    );
  }
  const hit = await resolveCatalogIdBest(title, media === "tv" ? season : 1);
  console.log(
    `[strmcx] ${hit.query || query} → ${hit.catalog}/${hit.id}${hit.title ? ` (${hit.title})` : ""}`
  );
  return buildUrl(hit.catalog, hit.id, episode, audio);
}

/** @type {import('../../webos/scripts/resolve-stream-embed.mjs').StreamResolveProfile} */
const profile = {
  id: "strmcx",
  label: "strm.cx",
  playContent: "anime",
  origin: STRMCX_ORIGIN,
  messageOriginIncludes: "strm.cx",
  /** Working iframe player on webOS (unlike FlixCloud). */
  embedMode: "iframe",
  messagePrefix: "",
  serverStorageKey: "oxidesync_stream_server_strmcx",
  serverMode: "audio",
  servers: ["sub", "dub"],
  playerGlobals: [],
  playSelectors: ["button", "[role='button']", ".play", "#play", "video", "strmcx-player"],
  preferUrlSubstrings: [
    "strm.cx",
    ".m3u8",
    "/m3u8",
    "/playlist",
    "/stream/",
    "application/vnd.apple.mpegurl",
  ],
  deprioritizeUrlSubstrings: ["ads", "analytics"],
  buildEmbedUrl({ media, id, season = 1, episode = 1, audio }) {
    const ep = media === "movie" ? 1 : episode;
    // Placeholder — real URL from resolveEmbedUrl (needs AniList/MAL id).
    return `${STRMCX_ORIGIN}/stream/anilist/${id}/${ep}/${audio === "dub" ? "dub" : "sub"}?color=${ACCENT}&autoplay`;
  },
  resolveEmbedUrl,
};

export default profile;
