# VERSUS — iteration prompts

Follow-ups for the Supercomputer chat after the build brief lands. Use them one
at a time and check the result before moving on. They are ordered by what tends
to be wrong first.

## Fixing the loop

> The first-run path still asks me to pick an arena. Make every choice after the
> two contenders optional, with a working default, so FIGHT is reachable in two
> taps.

> The rendering screen shows a progress bar that is not tied to anything. Replace
> it with the trash talk typing out, and if you must show progress, show the real
> stage name instead of a fake percentage.

> The result screen hides a pillar when it is unavailable. Show it greyed with
> its honest line instead, using the reason from the API. A missing pillar is
> information, not an error.

## Fixing the verdict rendering

> Render the dataJudge breakdown rows under the score bar, one per metric, as
> "Ballon d'Ors 18.5 to 11.5". Users do not trust a score they cannot see the
> inside of.

> When dataJudge.subjective is true, show the lore card with its reason as a pull
> quote. When it is false, hide the lore card entirely rather than showing it
> empty.

> Lead the verdict line with the disagreement when the pillars disagree. If the
> data winner and the crowd winner differ, say so in the sentence.

## Fixing the generation

> The contender portraits are drifting photoreal. Push them further toward comic
> and trading card art. Stylized, inspired-by, never a likeness.

> The clip is longer than 10 seconds and the winner reveal is rushed. Hold the
> reveal for a full beat and cut time from the intros instead.

> Make the VS card the poster frame so a shared link shows both names before
> anyone presses play.

## Fixing the funnel

> Voting currently asks for an account. Remove that. A spectator must be able to
> open a shared link and vote with no signup.

> Add the rematch button to the result screen and carry both contenders through
> so it is a single tap.

## Fixing the voice

> Rewrite all app copy in short declaratives. No em dashes, no exclamation marks,
> no emoji in UI text. The trash talk can stay loud; the app itself is deadpan.

## Hardening, last

> Handle the Data API being down: still generate and show the clip, and show all
> four pillars in their unavailable state. Never dead-end.

> Debounce the verdict call so a double tap does not fire it twice, and cache the
> verdict per matchup for the session.
