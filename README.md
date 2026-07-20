# VERSUS Data API

The brain behind VERSUS, a dream-match app. Pick any two icons from any field
and get a three-pillar verdict: what the stats say, what the crowd says, and
what X is saying. They rarely agree, and that disagreement is the point.

This repo holds the Data API. The app itself lives on Higgsfield Supercomputer
and calls these endpoints.

## Why the split

The contest app has to live on Higgsfield, but the judge, the sentiment logic,
and the paid API key should not be trapped inside a natural-language builder.
So the scoring engine is a small, tested, versioned service on Vercel, and the
Higgsfield app renders and generates. One outbound POST joins them.

```
User -> VERSUS app (Higgsfield)
            |  POST /api/verdict {category, a, b}
            v
      VERSUS Data API (Vercel)
        |- Data Judge (weighted head-to-head)  -> objective score
        |- Wikimedia Pageviews                 -> relevance, live
        \- X sentiment (cached, budgeted)      -> X Pulse, live
```

## Stack

| Choice | Why |
| --- | --- |
| TypeScript 5.9.3 | Pinned off 7.x deliberately. TS 7 is the Go compiler rewrite, and the Vercel and vitest toolchains are validated against 5. |
| Vercel serverless functions | The app makes one outbound call. Anything heavier than a few stateless functions is overbuilt. |
| zod | Public unauthenticated endpoints, so every input is validated and length-capped at the boundary. |
| vitest | Native TS and ESM, no transpile step to keep in sync. |
| Upstash Redis, optional | The X spend cap needs a counter shared across instances. In-process memory resets on every cold start, which would let the daily budget be blown many times over. |

## Layout

```
data-api/
  api/       verdict.ts  health.ts        HTTP handlers, thin
  lib/       judge.ts    dataset.ts       the scoring engine
             pageviews.ts cache.ts        the relevance backbone
             xsentiment.ts combine.ts     the X pillar and the blend
             verdict.ts  http.ts num.ts
  test/                                   offline by default, live opt-in
  scripts/   gen-dataset.mjs              regenerates dataset.ts from the seed
reference/   versus_judge.py              the tested engine this ports
             versus_seed_dataset.json     the canonical dataset
```

`lib/dataset.ts` is generated. Edit `reference/versus_seed_dataset.json` and run
`npm run gen:dataset`, so no stat can drift during transcription.

## Setup

```bash
cd data-api
npm install
cp .env.example .env.local   # fill in what you have; everything is optional
npm test                     # 113 tests, no network needed
npm run typecheck
```

Nothing in the default suite touches the network. Live checks are opt-in:

```bash
LIVE=1 npx vitest run test/live.verdict.test.ts --disable-console-intercept
```

Vitest swallows console output without `--disable-console-intercept`.

## Endpoints

### `POST /api/verdict`

```json
{ "category": "football", "a": "Lionel Messi", "b": "Cristiano Ronaldo",
  "crowd": { "votesA": 0, "votesB": 0 } }
```

Returns the three pillars separately plus `versusScore`, the blended ranking
points that move leaderboards. Categories are `football`, `crypto`, `music`,
`movies`. Names outside the roster are fine: if Wikipedia knows them, the
matchup scores as subjective and defers to the crowd.

### `GET /api/health`

Liveness plus an honest capability report, so the app knows whether to promise
a third pillar before it renders one. Never echoes the token.

## Degradation

No pillar is a hard dependency except the Data Judge.

| Failure | Behaviour |
| --- | --- |
| No X token, or the daily budget trips | `xPulse.available: false`, weights renormalize to Data plus Crowd |
| Nobody has voted yet | Crowd is omitted, not scored as a 50/50 tie |
| Wikimedia is down or throttling | Retries with backoff, then falls back to seeded values |
| Upstash absent | Per-instance memory cache, budget guard becomes approximate |

An unavailable pillar is dropped and the rest renormalize. It is never scored
as a neutral 50, because "the crowd is split" is a real claim and silence is
not that claim.

## Two traps worth knowing about

Both return a perfectly valid HTTP 200 while being badly wrong, which is why
neither shows up as an error.

**Redirects are counted separately.** The pageviews API reports hits on the
redirect page itself, not the article it points at. `Timothee_Chalamet` returns
796 views; the canonical `Timothée_Chalamet` returns 790,264. Every name is
therefore resolved to its canonical title before any count is read.

**Disambiguation pages are canonical.** Resolving redirects does not save you
from `Drake`, which really is the canonical title of a page about ducks drawing
about 9k views, while Drake the musician draws about 271k. Canonicalisation
cannot detect this, so seeded entities carry an explicit verified title in
`ARTICLE_TITLES`. The live roster test asserts no seeded entity returns under
1000 views, which is the tripwire if Wikipedia renames something.

## Environment

Every variable is optional and degrades its own feature. See `.env.example`.

| Variable | Default | Effect if unset |
| --- | --- | --- |
| `X_BEARER_TOKEN` | none | X Pulse reports `no_token`, verdict uses two pillars |
| `X_DAILY_BUDGET` | 500 | Calls per UTC day before X Pulse switches off |
| `CACHE_TTL_HOURS` | 6 | How long a sentiment result stays warm |
| `PAGEVIEWS_TTL_HOURS` | 24 | How long a pageview lookup stays cached |
| `KV_REST_API_URL` / `KV_REST_API_TOKEN` | none | Falls back to per-instance memory |
| `WEIGHT_DATA_JUDGE` / `WEIGHT_CROWD` / `WEIGHT_X_PULSE` | 0.45 / 0.30 / 0.25 | Blend weights |

Secrets live in env and Vercel project settings only. `.env.example` carries
names and no values, and is the only env file that is tracked.
