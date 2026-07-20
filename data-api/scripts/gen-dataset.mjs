/**
 * Generates lib/dataset.ts from reference/versus_seed_dataset.json.
 *
 * The JSON is the canonical record produced by reference/versus_judge.py.
 * Generating rather than hand-copying means no weight or stat can drift
 * during the port. Re-run with `npm run gen:dataset` if the seed changes.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const seedPath = resolve(here, "../../reference/versus_seed_dataset.json");
const outPath = resolve(here, "../lib/dataset.ts");

const seed = JSON.parse(readFileSync(seedPath, "utf8"));

const categories = Object.keys(seed.weights);
const catUnion = categories.map((c) => JSON.stringify(c)).join(" | ");

// weights arrive as [weight, higherWins] pairs; widen them into named fields
// so call sites read as prose instead of tuple indexing.
const weightsBody = categories
  .map((cat) => {
    const metrics = Object.entries(seed.weights[cat])
      .map(([metric, [weight, higherWins]]) => `      ${JSON.stringify(metric)}: { weight: ${weight}, higherWins: ${higherWins} },`)
      .join("\n");
    return `    ${JSON.stringify(cat)}: {\n${metrics}\n    },`;
  })
  .join("\n");

const entitiesBody = categories
  .map((cat) => {
    const rows = seed.entities[cat]
      .map((e) => `      ${JSON.stringify(e)},`)
      .join("\n");
    return `    ${JSON.stringify(cat)}: [\n${rows}\n    ],`;
  })
  .join("\n");

const out = `// GENERATED FILE. Do not edit by hand.
// Source: reference/versus_seed_dataset.json
// Regenerate: npm run gen:dataset

/** Categories the Data Judge scores with a real weight table. */
export type Category = ${catUnion};

export const CATEGORIES: readonly Category[] = [${categories.map((c) => JSON.stringify(c)).join(", ")}] as const;

/** One scoring metric: how much it counts, and which direction wins. */
export interface MetricWeight {
  readonly weight: number;
  readonly higherWins: boolean;
}

/**
 * An entity in the seed roster. Every entity has a name; every other field is
 * an optional numeric stat. An entity carrying no real stat beyond
 * wiki_views_monthly scores as subjective (crowd vote plus lore).
 *
 * wiki_views_monthly is in THOUSANDS of Wikipedia pageviews per month. Live
 * pageview overrides must be divided by 1000 before they are applied.
 */
export interface Entity {
  readonly name: string;
  readonly symbol?: string;
  readonly [metric: string]: string | number | undefined;
}

export const WEIGHTS: Readonly<Record<Category, Readonly<Record<string, MetricWeight>>>> = {
${weightsBody}
} as const;

export const ENTITIES: Readonly<Record<Category, readonly Entity[]>> = {
${entitiesBody}
} as const;

/** The universal backbone metric, present on every entity and refreshed live. */
export const BACKBONE_METRIC = "wiki_views_monthly";

export function isCategory(value: string): value is Category {
  return (CATEGORIES as readonly string[]).includes(value);
}

/** Case-insensitive roster lookup. Returns undefined for an unseeded entity. */
export function findEntity(category: Category, name: string): Entity | undefined {
  const needle = name.trim().toLowerCase();
  return ENTITIES[category].find((e) => e.name.toLowerCase() === needle);
}
`;

writeFileSync(outPath, out, "utf8");
const count = categories.reduce((n, c) => n + seed.entities[c].length, 0);
console.log(`wrote ${outPath} (${categories.length} categories, ${count} entities)`);
