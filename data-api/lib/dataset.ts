// GENERATED FILE. Do not edit by hand.
// Source: reference/versus_seed_dataset.json
// Regenerate: npm run gen:dataset

/** Categories the Data Judge scores with a real weight table. */
export type Category = "football" | "crypto" | "music" | "movies";

export const CATEGORIES: readonly Category[] = ["football", "crypto", "music", "movies"] as const;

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
    "football": {
      "ballon_dors": { weight: 0.3, higherWins: true },
      "career_goals": { weight: 0.2, higherWins: true },
      "major_trophies": { weight: 0.2, higherWins: true },
      "wiki_views_monthly": { weight: 0.3, higherWins: true },
    },
    "crypto": {
      "market_cap_usd": { weight: 0.45, higherWins: true },
      "age_years": { weight: 0.15, higherWins: true },
      "wiki_views_monthly": { weight: 0.4, higherWins: true },
    },
    "music": {
      "monthly_listeners_m": { weight: 0.4, higherWins: true },
      "grammys": { weight: 0.25, higherWins: true },
      "wiki_views_monthly": { weight: 0.35, higherWins: true },
    },
    "movies": {
      "box_office_bn": { weight: 0.4, higherWins: true },
      "wiki_views_monthly": { weight: 0.6, higherWins: true },
    },
} as const;

export const ENTITIES: Readonly<Record<Category, readonly Entity[]>> = {
    "football": [
      {"name":"Lionel Messi","ballon_dors":8,"career_goals":919,"career_assists":457,"major_trophies":44,"wiki_views_monthly":1500},
      {"name":"Cristiano Ronaldo","ballon_dors":5,"career_goals":974,"career_assists":307,"major_trophies":34,"wiki_views_monthly":1850},
      {"name":"Kylian Mbappe","ballon_dors":0,"career_goals":360,"career_assists":170,"major_trophies":18,"wiki_views_monthly":700},
      {"name":"Erling Haaland","ballon_dors":0,"career_goals":330,"career_assists":80,"major_trophies":12,"wiki_views_monthly":620},
      {"name":"Pele","ballon_dors":0,"career_goals":1281,"career_assists":0,"major_trophies":26,"wiki_views_monthly":500},
      {"name":"Diego Maradona","ballon_dors":0,"career_goals":350,"career_assists":0,"major_trophies":12,"wiki_views_monthly":650},
    ],
    "crypto": [
      {"name":"Bitcoin","symbol":"BTC","market_cap_usd":1283176950203,"age_years":17,"wiki_views_monthly":900},
      {"name":"Ethereum","symbol":"ETH","market_cap_usd":224184957740,"age_years":11,"wiki_views_monthly":520},
      {"name":"BNB","symbol":"BNB","market_cap_usd":75193584380,"age_years":9,"wiki_views_monthly":180},
      {"name":"XRP","symbol":"XRP","market_cap_usd":67883250880,"age_years":14,"wiki_views_monthly":240},
      {"name":"Solana","symbol":"SOL","market_cap_usd":44308634070,"age_years":6,"wiki_views_monthly":300},
      {"name":"TRON","symbol":"TRX","market_cap_usd":30886506777,"age_years":9,"wiki_views_monthly":120},
      {"name":"Dogecoin","symbol":"DOGE","market_cap_usd":12252814761,"age_years":13,"wiki_views_monthly":320},
    ],
    "music": [
      {"name":"Taylor Swift","monthly_listeners_m":82,"grammys":14,"wiki_views_monthly":2000},
      {"name":"Beyonce","monthly_listeners_m":60,"grammys":35,"wiki_views_monthly":700},
      {"name":"Drake","monthly_listeners_m":91.9,"grammys":5,"wiki_views_monthly":600},
      {"name":"The Weeknd","monthly_listeners_m":113.3,"grammys":4,"wiki_views_monthly":500},
      {"name":"Bad Bunny","monthly_listeners_m":98.5,"grammys":3,"wiki_views_monthly":420},
      {"name":"Bruno Mars","monthly_listeners_m":131.1,"grammys":8,"wiki_views_monthly":400},
      {"name":"Kendrick Lamar","monthly_listeners_m":78,"grammys":22,"wiki_views_monthly":520},
      {"name":"Rihanna","monthly_listeners_m":110.9,"grammys":9,"wiki_views_monthly":650},
    ],
    "movies": [
      {"name":"Robert Downey Jr.","box_office_bn":14.4,"wiki_views_monthly":520},
      {"name":"Samuel L. Jackson","box_office_bn":27,"wiki_views_monthly":300},
      {"name":"Scarlett Johansson","box_office_bn":14.3,"wiki_views_monthly":480},
      {"name":"Tom Cruise","box_office_bn":12.1,"wiki_views_monthly":560},
      {"name":"Batman","wiki_views_monthly":700},
      {"name":"Spider-Man","wiki_views_monthly":900},
      {"name":"Goku","wiki_views_monthly":650},
      {"name":"Iron Man","wiki_views_monthly":600},
    ],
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
