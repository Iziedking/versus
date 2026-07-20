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
a pillar before it renders one. It reports **effective** capability, not key
presence: a configured token with the pillar disabled reads `false`, because
anything else would be a lie the UI then repeats. Never echoes the token.
