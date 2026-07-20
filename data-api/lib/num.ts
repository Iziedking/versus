/**
 * Rounding shared by the judge and the blend.
 *
 * Round to one decimal the way Python's round() does: half to EVEN, not half
 * up. This is not pedantry. Batman vs Spider-Man scores 700/1600 and 900/1600,
 * both exact binary fractions, so the halves land on precisely 43.75 and 56.25.
 * Half-up gives Spider-Man 56.3; the reference engine gives 56.2. Any matchup
 * whose split is a clean binary fraction hits this same edge, and the blend
 * inherits it because pillar scores feed straight into it.
 */
export function round1(n: number): number {
  const scaled = n * 10;
  const floor = Math.floor(scaled);
  const remainder = scaled - floor;
  if (remainder > 0.5) return (floor + 1) / 10;
  if (remainder < 0.5) return floor / 10;
  // Exactly half: pick whichever neighbour is even.
  return (floor % 2 === 0 ? floor : floor + 1) / 10;
}

/** Clamp into a closed range. */
export function clamp(n: number, min: number, max: number): number {
  return Math.min(Math.max(n, min), max);
}
