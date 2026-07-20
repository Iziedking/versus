"""
VERSUS Data Judge — seed dataset + scoring engine.

Verdict model per battle:
  - Data Judge: weighted, head-to-head scorecard using real metrics.
  - Universal backbone metric: wiki_views_monthly (Wikipedia pageviews),
    refreshed live in-app via the free Wikimedia Pageviews API.
  - Subjective matchups (fictional characters with no real stats) return
    subjective=True -> the app falls back to Crowd Vote + AI lore arguments.

Numbers verified July 2026 where marked; wiki_views seeded and refreshed live.
"""
import json

# weight tables per category; each metric: (weight, higher_wins)
WEIGHTS = {
    "football": {
        "ballon_dors":       (0.30, True),
        "career_goals":      (0.20, True),
        "major_trophies":    (0.20, True),
        "wiki_views_monthly":(0.30, True),
    },
    "crypto": {
        "market_cap_usd":    (0.45, True),
        "age_years":         (0.15, True),
        "wiki_views_monthly":(0.40, True),
    },
    "music": {
        "monthly_listeners_m":(0.40, True),
        "grammys":            (0.25, True),
        "wiki_views_monthly": (0.35, True),
    },
    "movies": {  # actors/franchises with box office; fictional-only -> subjective
        "box_office_bn":     (0.40, True),
        "wiki_views_monthly":(0.60, True),
    },
}

# seed roster. wiki_views_monthly in thousands/month (seed; refreshed live).
DATA = {
    "football": [
        {"name": "Lionel Messi",     "ballon_dors": 8, "career_goals": 919, "career_assists": 457, "major_trophies": 44, "wiki_views_monthly": 1500},
        {"name": "Cristiano Ronaldo","ballon_dors": 5, "career_goals": 974, "career_assists": 307, "major_trophies": 34, "wiki_views_monthly": 1850},
        {"name": "Kylian Mbappe",    "ballon_dors": 0, "career_goals": 360, "career_assists": 170, "major_trophies": 18, "wiki_views_monthly": 700},
        {"name": "Erling Haaland",   "ballon_dors": 0, "career_goals": 330, "career_assists": 80,  "major_trophies": 12, "wiki_views_monthly": 620},
        {"name": "Pele",             "ballon_dors": 0, "career_goals": 1281,"career_assists": 0,   "major_trophies": 26, "wiki_views_monthly": 500},
        {"name": "Diego Maradona",   "ballon_dors": 0, "career_goals": 350, "career_assists": 0,   "major_trophies": 12, "wiki_views_monthly": 650},
    ],
    "crypto": [
        {"name": "Bitcoin",     "symbol": "BTC",  "market_cap_usd": 1283176950203, "age_years": 17, "wiki_views_monthly": 900},
        {"name": "Ethereum",    "symbol": "ETH",  "market_cap_usd": 224184957740,  "age_years": 11, "wiki_views_monthly": 520},
        {"name": "BNB",         "symbol": "BNB",  "market_cap_usd": 75193584380,   "age_years": 9,  "wiki_views_monthly": 180},
        {"name": "XRP",         "symbol": "XRP",  "market_cap_usd": 67883250880,   "age_years": 14, "wiki_views_monthly": 240},
        {"name": "Solana",      "symbol": "SOL",  "market_cap_usd": 44308634070,   "age_years": 6,  "wiki_views_monthly": 300},
        {"name": "TRON",        "symbol": "TRX",  "market_cap_usd": 30886506777,   "age_years": 9,  "wiki_views_monthly": 120},
        {"name": "Dogecoin",    "symbol": "DOGE", "market_cap_usd": 12252814761,   "age_years": 13, "wiki_views_monthly": 320},
    ],
    "music": [
        {"name": "Taylor Swift", "monthly_listeners_m": 82.0,  "grammys": 14, "wiki_views_monthly": 2000},
        {"name": "Beyonce",      "monthly_listeners_m": 60.0,  "grammys": 35, "wiki_views_monthly": 700},
        {"name": "Drake",        "monthly_listeners_m": 91.9,  "grammys": 5,  "wiki_views_monthly": 600},
        {"name": "The Weeknd",   "monthly_listeners_m": 113.3, "grammys": 4,  "wiki_views_monthly": 500},
        {"name": "Bad Bunny",    "monthly_listeners_m": 98.5,  "grammys": 3,  "wiki_views_monthly": 420},
        {"name": "Bruno Mars",   "monthly_listeners_m": 131.1, "grammys": 8,  "wiki_views_monthly": 400},
        {"name": "Kendrick Lamar","monthly_listeners_m": 78.0, "grammys": 22, "wiki_views_monthly": 520},
        {"name": "Rihanna",      "monthly_listeners_m": 110.9, "grammys": 9,  "wiki_views_monthly": 650},
    ],
    "movies": [
        # actors carry box_office_bn (career gross, USD bn, approx). fictional carry none.
        {"name": "Robert Downey Jr.", "box_office_bn": 14.4, "wiki_views_monthly": 520},
        {"name": "Samuel L. Jackson", "box_office_bn": 27.0, "wiki_views_monthly": 300},
        {"name": "Scarlett Johansson","box_office_bn": 14.3, "wiki_views_monthly": 480},
        {"name": "Tom Cruise",        "box_office_bn": 12.1, "wiki_views_monthly": 560},
        # fictional characters -> no stats -> subjective (crowd + lore)
        {"name": "Batman",     "wiki_views_monthly": 700},
        {"name": "Spider-Man", "wiki_views_monthly": 900},
        {"name": "Goku",       "wiki_views_monthly": 650},
        {"name": "Iron Man",   "wiki_views_monthly": 600},
    ],
}


def _find(category, name):
    for e in DATA.get(category, []):
        if e["name"].lower() == name.lower():
            return e
    return None


def judge(category, name_a, name_b):
    a, b = _find(category, name_a), _find(category, name_b)
    if not a or not b:
        return {"error": f"unknown entity in {category}: {name_a if not a else name_b}"}

    weights = WEIGHTS[category]
    # metrics present for BOTH entities
    usable = [(m, w, hw) for m, (w, hw) in weights.items()
              if isinstance(a.get(m), (int, float)) and isinstance(b.get(m), (int, float))]

    # subjective: real-stat metrics missing (only wiki_views left) -> crowd/lore
    real_metrics = [m for m, w, hw in usable if m != "wiki_views_monthly"]
    subjective = len(real_metrics) == 0

    total_w = sum(w for _, w, _ in usable) or 1.0
    breakdown, score_a, score_b = [], 0.0, 0.0
    for m, w, hw in usable:
        va, vb = float(a[m]), float(b[m])
        if va == vb:
            share_a = 0.5  # equal (incl. both zero) -> split evenly
        else:
            denom = va + vb
            share_a = (va / denom) if hw else (vb / denom)
        share_b = 1.0 - share_a
        pa, pb = (w / total_w) * 100 * share_a, (w / total_w) * 100 * share_b
        score_a += pa
        score_b += pb
        breakdown.append({"metric": m, "a": va, "b": vb,
                          "a_pts": round(pa, 1), "b_pts": round(pb, 1)})

    winner = a["name"] if score_a >= score_b else b["name"]
    margin = round(abs(score_a - score_b), 1)
    confidence = "toss-up" if margin < 8 else "lean" if margin < 20 else "clear" if margin < 40 else "blowout"

    return {
        "category": category, "a": a["name"], "b": b["name"],
        "score_a": round(score_a, 1), "score_b": round(score_b, 1),
        "data_winner": winner, "margin": margin, "confidence": confidence,
        "subjective": subjective, "breakdown": breakdown,
    }


def render(v):
    if "error" in v:
        return v["error"]
    lines = [f"[{v['category'].upper()}]  {v['a']}  vs  {v['b']}"]
    if v["subjective"]:
        lines.append("  No hard stats for this matchup -> CROWD VOTE + AI lore judge decides.")
    for row in v["breakdown"]:
        lines.append(f"  {row['metric']:<20} {v['a']}: {row['a_pts']:>5}   {v['b']}: {row['b_pts']:>5}   (raw {row['a']:g} / {row['b']:g})")
    lines.append(f"  DATA SCORE   {v['a']}: {v['score_a']}   {v['b']}: {v['score_b']}")
    lines.append(f"  VERDICT: {v['data_winner']} wins ({v['confidence']}, margin {v['margin']})")
    return "\n".join(lines)


if __name__ == "__main__":
    with open("versus_seed_dataset.json", "w") as f:
        json.dump({"weights": {k: {m: list(val) for m, val in w.items()} for k, w in WEIGHTS.items()},
                   "entities": DATA}, f, indent=2)

    tests = [
        ("football", "Lionel Messi", "Cristiano Ronaldo"),
        ("football", "Erling Haaland", "Pele"),
        ("crypto", "Bitcoin", "Ethereum"),
        ("crypto", "Solana", "Dogecoin"),
        ("music", "Taylor Swift", "Beyonce"),
        ("music", "The Weeknd", "Kendrick Lamar"),
        ("movies", "Samuel L. Jackson", "Robert Downey Jr."),
        ("movies", "Batman", "Spider-Man"),
    ]
    for cat, x, y in tests:
        print(render(judge(cat, x, y)))
        print("-" * 68)