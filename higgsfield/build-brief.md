# VERSUS — Higgsfield Supercomputer build brief

Paste this into the Supercomputer chat as the opening message. It is written to
be built from directly, not summarized. Iterate afterwards with the prompts in
`iteration-prompts.md`.

---

## What VERSUS is

A dream-match app. Pick any two icons from any field, get a cinematic showdown
clip and a verdict that comes from four places at once. The pitch is one line:

> Settle every debate you have ever had.

The hook is not the video. The hook is that the stats, the crowd, and X rarely
agree, and you get to watch them disagree about something you already have an
opinion on.

## The core loop, in order

1. User picks a mode: **ICONS** or **YOU**.
2. ICONS: pick a category (Football, Crypto, Music, Movies and Heroes), then two
   contenders from the roster, or type any name at all.
   YOU: upload two photos.
3. Pick an arena, or take the default.
4. Tap **FIGHT**.
5. While the clip renders, the loading screen types out trash talk from each
   side, one line each, alternating.
6. Result screen: the 9:16 clip, the VS card, the verdict pillars, and a share
   button.

A first-time user must reach a shareable result with zero settings touched.
Every choice past step 2 has a working default.

## The verdict

Do not compute any of this in the app. One outbound call answers all of it.

```
POST https://versus-data-api.vercel.app/api/verdict
Content-Type: application/json

{ "category": "football", "a": "Lionel Messi", "b": "Cristiano Ronaldo",
  "crowd": { "votesA": 0, "votesB": 0 } }
```

The response carries four things to render:

| Field | What it is | How to show it |
| --- | --- | --- |
| `dataJudge` | Weighted head-to-head on real stats, plus a per-metric `breakdown` | A bar with both scores, and the breakdown rows underneath as "Ballon d'Ors 18.5 to 11.5" |
| `lore` | An AI read on matchups with no hard stats, with a one-line `reason` | Only present when `dataJudge.subjective` is true. Show the reason as a pull quote |
| `xPulse` | What X is saying, with volume, positivity, and a real quote per side | Two mini cards with the quote and handle |
| `crowd` | Spectator votes | A live bar that moves as votes land |
| `versusScore` | The blend that moves leaderboards | One number per side, used for ranking only |

**Every pillar can be absent, and the UI must be honest when it is.** Each one
carries `available: false` and a `reason`. Do not invent a value, do not show a
spinner forever, and do not hide the pillar as though it never existed. Show the
pillar greyed with a short honest line:

| `reason` | Line to show |
| --- | --- |
| `no_token`, `no_key` | "X Pulse warming up" |
| `budget_exceeded` | "X Pulse resting, back tomorrow" |
| `rate_limited` | "X Pulse throttled" |
| `not_subjective` | Hide the lore card entirely. This matchup has real stats, so it is not needed |
| Crowd omitted | "No votes yet. Be the first." |

`versusScore.omitted` lists which pillars were dropped from the blend, so the
result screen can explain the shape of the score rather than leaving it unex-
plained.

If the whole API call fails, still generate and show the clip. A dead verdict
must never block the thing the user came for.

## Generation

**9:16, 6 to 10 seconds.** Structure every clip the same way so the format
becomes recognisable:

1. Push-in on contender A, name card slams in.
2. Push-in on contender B, name card slams in.
3. Clash. One beat, high contrast, arena in frame.
4. Slow-motion winner reveal, VS card resolves over the top.

Dark theme throughout. High contrast. The VS card is the poster frame, because
it is what people see before they press play on a shared link.

**Contender portraits are stylized. This is not negotiable.** Comic, trading
card, or game splash art. Inspired-by, never a photoreal likeness of a real
person. If a generation is blocked by the safety or IP check, push the art
further toward stylized. Do not try to work around the filter. If a marquee name
stays blocked, feature a different matchup rather than shipping something that
scrapes past a check.

YOU mode uses the uploaded photos and is the safe fallback for any matchup the
IP check will not allow.

## Arenas

Four is enough. Neutral coliseum, neon city rooftop, cosmic void, stadium under
floodlights. Default to the one that fits the category so the picker is optional.

## Copy

Two generated lines per battle, plus one fixed:

- **Trash talk**, one line per contender, shown while rendering. In character.
  Short enough to type out in under three seconds.
- **Verdict line**, one sentence, shown under the VS card. It should name the
  disagreement when there is one: "The numbers say Messi. X says otherwise."

House voice for everything the app says in its own name: short declaratives, no
em dashes, no exclamation marks, no emoji in UI text. The trash talk can be as
loud as it likes. The app itself is deadpan.

## Sharing and virality

1. **Challenge link.** Every battle produces a link. Opening it shows the clip
   and a vote button. Voting must not require an account, because the account
   wall is where this funnel dies.
2. **Vote page.** Spectators vote A or B. Votes feed the `crowd` field on the
   next verdict call, so the bar moves in real time and the blend shifts with it.
3. **One-tap X share.** Posts the clip with the VS card as the poster frame, the
   vote link, `#HiggsfieldApp`, and a "made on higgsfield" mark.
4. **Rematch** button on every result.
5. **Rivalry of the Week** on home, one featured matchup, refreshed weekly.

## Leaderboards

One board per category, plus a global board. Rank by accumulated `versusScore`
points. A battle adds points to both contenders proportional to their score, so
losing a close one still moves you and getting blown out barely does.

## Screens

- **Home.** Mode toggle, Rivalry of the Week, leaderboard peek, one big CTA.
- **Pick.** Category, two contender slots, a search field that accepts any typed
  name, arena picker collapsed by default.
- **Rendering.** Trash talk types out. Progress is honest, not a fake bar.
- **Result.** Clip, VS card, four pillars, share, rematch, challenge.
- **Vote.** Clip, two big buttons, live crowd bar. No account wall.
- **Leaderboards.** Category tabs, global tab.

## Definition of done

- A first-time user reaches a shareable clip and a rendered verdict having
  touched nothing but two contenders and the FIGHT button.
- The verdict on screen matches the Data API for the same matchup.
- Killing the Data API still produces a clip.
- A shared link opens, plays, and accepts a vote from someone with no account.
- Each category board and the global board update after a battle.
