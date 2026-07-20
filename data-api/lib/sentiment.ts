/**
 * Lexicon sentiment scoring for short social text.
 *
 * Deliberately a heuristic, not a model. The plan floats a batched LLM
 * classification pass as the preferred route, but that means another paid
 * dependency and another unconfigured secret on the critical path of a pillar
 * that is already optional. A lexicon is deterministic, free, instant, and
 * testable, which matters more here than the last few points of accuracy.
 *
 * It is tuned for the register these posts actually use: short, emoji-heavy,
 * profane-as-praise, and full of sports and crypto slang where "insane" and
 * "sick" are compliments. It handles negation, intensifiers, and the fact that
 * ALL CAPS and repeated punctuation amplify whatever sentiment is present.
 *
 * The honest limitation: sarcasm is invisible to it, and so is context. Treat
 * positivity as a rough signal, which is why it carries less weight than raw
 * buzz in the X Pulse blend.
 */

/** Words that read positive in this register, weighted by strength. */
const POSITIVE: Readonly<Record<string, number>> = {
  goat: 2.5, best: 2, greatest: 2.5, king: 2, legend: 2.5, legendary: 2.5,
  elite: 2, insane: 1.8, unreal: 2, sick: 1.5, nasty: 1.2, filthy: 1.2,
  // "cooking" is doing well; "cooked" is the opposite and lives in NEGATIVE.
  clutch: 2, cooking: 1.5, magic: 2, magical: 2, class: 1.5,
  classy: 1.5, brilliant: 2.2, genius: 2.2, masterclass: 2.5, perfect: 2.2,
  perfection: 2.5, incredible: 2.2, amazing: 2.2, unstoppable: 2.3,
  dominant: 2, dominating: 2, generational: 2.4, godlike: 2.5,
  // "god" alone is omitted: "god awful" would cancel out to neutral. Only
  // the unambiguous compound is scored.
  love: 2, loved: 1.8, loving: 1.8, beautiful: 2, gorgeous: 2, superb: 2.2,
  fantastic: 2.2, excellent: 2.2, outstanding: 2.3, phenomenal: 2.4,
  wins: 1.2, winner: 1.5, winning: 1.5, won: 1.2, champion: 2, champ: 1.8,
  respect: 1.5, deserved: 1.5, underrated: 1.2, carried: 1.2, carry: 1,
  bullish: 2, moon: 1.8, mooning: 2, pumping: 1.5, gem: 1.8, solid: 1.2,
  strong: 1.5, based: 1.5, goated: 2.5, cracked: 1.8, fire: 2,
  banger: 2, masterpiece: 2.4, iconic: 2.2, unbeatable: 2.3, smooth: 1.2,
  good: 1.2, great: 1.8, better: 1, top: 1.2, quality: 1.4, worth: 1,
};

/** Words that read negative. */
const NEGATIVE: Readonly<Record<string, number>> = {
  worst: 2.5, trash: 2.2, garbage: 2.2, mid: 1.5, overrated: 2, washed: 2,
  finished: 1.5, done: 1, cooked: 1.8, flop: 2, bust: 2, choke: 2.2, choked: 2.2,
  choker: 2.4, bottled: 2.2, bottler: 2.4, awful: 2.3, terrible: 2.3,
  horrible: 2.3, pathetic: 2.4, embarrassing: 2.3, embarrassment: 2.3,
  disgrace: 2.4, disappointing: 2, disappointment: 2, useless: 2.2,
  clown: 2, joke: 1.8, fraud: 2.4, overhyped: 2, cheat: 2.2, cheater: 2.4,
  hate: 2.2, hated: 2, boring: 1.8, lazy: 1.8, weak: 1.8, soft: 1.5,
  slow: 1.2, injured: 1, injury: 1, declining: 1.8, decline: 1.5,
  bearish: 2, dump: 1.8, dumping: 2, rug: 2.4, rugged: 2.4, scam: 2.5,
  dead: 1.8, dying: 1.8, crash: 2, crashing: 2.2, dumped: 2, rekt: 2,
  ponzi: 2.5, worthless: 2.4, bad: 1.5, worse: 1.5, poor: 1.5, lost: 1,
  loser: 2, losing: 1.5, lose: 1.2, ridiculous: 1.5, nonsense: 1.8,
};

/** Emoji carry a lot of the signal in this register. */
const EMOJI: Readonly<Record<string, number>> = {
  "🐐": 2.5, "🔥": 1.8, "👑": 2, "💪": 1.5, "🙌": 1.5, "❤️": 2, "😍": 2,
  "🤩": 2, "👏": 1.5, "✅": 1, "🚀": 2, "💎": 1.8, "📈": 1.5, "🥇": 2,
  "🏆": 2, "⭐": 1.5, "😂": 0.8, "💀": -0.5, "🤡": -2.2, "🗑️": -2.2,
  "👎": -2, "😡": -2, "🤮": -2.4, "📉": -1.5, "❌": -1.5, "😭": -0.8,
  "🙄": -1.5, "😴": -1.5, "🚩": -1.8,
};

/** Flip the sentiment of what follows. */
const NEGATORS = new Set([
  "not", "no", "never", "aint", "isnt", "isn't", "wasnt", "wasn't",
  "dont", "don't", "doesnt", "doesn't", "didnt", "didn't", "cant", "can't",
  "cannot", "wont", "won't", "nothing", "none", "nobody", "neither", "nor",
]);

/** Scale the sentiment of what follows. */
const INTENSIFIERS: Readonly<Record<string, number>> = {
  very: 1.4, really: 1.35, so: 1.3, absolutely: 1.5, completely: 1.4,
  totally: 1.4, utterly: 1.5, incredibly: 1.5, insanely: 1.5, super: 1.35,
  extremely: 1.5, genuinely: 1.3, truly: 1.35, actually: 1.15, literally: 1.2,
  slightly: 0.6, somewhat: 0.7, kinda: 0.7, kind: 0.8, barely: 0.5,
  hardly: 0.5, bit: 0.6, little: 0.7,
};

/** How far a negator or intensifier reaches. */
const MODIFIER_WINDOW = 3;

export type Polarity = "positive" | "negative" | "neutral";

export interface SentimentScore {
  /** Net compound score. Positive means positive. */
  score: number;
  polarity: Polarity;
}

/**
 * Anything at or below this magnitude is treated as neutral. Set above zero
 * so that a single weak word does not decide a post's polarity.
 */
const NEUTRAL_BAND = 0.6;

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    // Strip urls and handles: they carry no sentiment and pollute the lexicon.
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/@\w+/g, " ")
    .replace(/[^\p{L}\p{N}'\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function emojiScore(text: string): number {
  let total = 0;
  for (const [emoji, weight] of Object.entries(EMOJI)) {
    // Repeated emoji amplify, but with diminishing returns.
    const count = text.split(emoji).length - 1;
    if (count > 0) total += weight * Math.min(count, 3) ** 0.6;
  }
  return total;
}

/** ALL CAPS and repeated punctuation amplify whatever is already there. */
function emphasisMultiplier(text: string): number {
  let multiplier = 1;

  const letters = text.replace(/[^\p{L}]/gu, "");
  if (letters.length >= 4) {
    const upper = text.replace(/[^\p{Lu}]/gu, "").length;
    if (upper / letters.length > 0.6) multiplier *= 1.3;
  }

  if (/[!?]{2,}/.test(text)) multiplier *= 1.2;

  return multiplier;
}

/** Score one piece of text. */
export function scoreText(text: string): SentimentScore {
  const tokens = tokenize(text);
  let total = 0;

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const base = POSITIVE[token] ?? (NEGATIVE[token] !== undefined ? -NEGATIVE[token]! : 0);
    if (base === 0) continue;

    let value = base;

    // Look back a short window for negators and intensifiers.
    for (let back = 1; back <= MODIFIER_WINDOW && i - back >= 0; back++) {
      const prior = tokens[i - back]!;
      if (NEGATORS.has(prior)) {
        // Negation flips and dampens: "not great" is milder than "terrible".
        value *= -0.75;
        break;
      }
      const intensity = INTENSIFIERS[prior];
      if (intensity !== undefined) value *= intensity;
    }

    total += value;
  }

  total += emojiScore(text);
  total *= emphasisMultiplier(text);

  const polarity: Polarity =
    total > NEUTRAL_BAND ? "positive" : total < -NEUTRAL_BAND ? "negative" : "neutral";

  return { score: total, polarity };
}

export interface AggregateSentiment {
  positive: number;
  negative: number;
  neutral: number;
  /**
   * Share of non-neutral texts that read positive, 0 to 1. Defaults to 0.5
   * when everything is neutral, since that is genuinely no signal rather than
   * a negative one.
   */
  positivity: number;
}

export function aggregate(texts: readonly string[]): AggregateSentiment {
  let positive = 0;
  let negative = 0;
  let neutral = 0;

  for (const text of texts) {
    const { polarity } = scoreText(text);
    if (polarity === "positive") positive++;
    else if (polarity === "negative") negative++;
    else neutral++;
  }

  const decided = positive + negative;
  return {
    positive,
    negative,
    neutral,
    positivity: decided === 0 ? 0.5 : positive / decided,
  };
}
