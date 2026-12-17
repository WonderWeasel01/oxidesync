# TheIntroDB

Companion plugin for Oxidesync. Uses [TheIntroDB](https://theintrodb.org/docs) (`https://api.theintrodb.org/v4/media`) to show **Skip Intro** and **Skip Credits** while you watch.

Works **alongside** the active stream provider (e.g. CineSrc). Enable it under Settings → Extensions.

## Surfaces

- `intro-skip` only (no Play / TV proxy / party catalog)

## Behaviour

| Moment | API segment | UI |
|--------|-------------|-----|
| Opening sequence | `intro` | Skip Intro → seek to `end_ms` |
| Previously on… | `recap` | Skip Recap |
| End credits / title done | `credits` | Skip Credits → seek to end (marks progress finished) |

Lookups use TMDB id (+ season/episode for TV) and optional `duration_ms` so TheIntroDB can pick the right release version.
