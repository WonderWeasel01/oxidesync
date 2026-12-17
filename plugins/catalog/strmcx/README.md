# strm.cx

Anime stream plugin using [strm.cx](https://strm.cx/) embeds.

## Resolve

1. Search AniList by title (season in query when needed)
2. Build embed:

```text
https://strm.cx/stream/anilist/{anilistId}/{episode}/sub?color=b5a8ff
https://strm.cx/stream/anilist/{anilistId}/{episode}/dub?color=b5a8ff
```

Catalog ids supported by strm.cx: `anilist`, `mal`, `imdb`, `tvdb`. This plugin uses AniList.

## Surfaces

- Desktop Play: iframe (`strmcx-player` / Vidstack)
- TV: `mode=embed` (working player, unlike FlixCloud on webOS)
- Sub / Dub via preferred server

## Rate limits

strm.cx documents ~10 player opens per second per IP. Embeds work on any domain.
