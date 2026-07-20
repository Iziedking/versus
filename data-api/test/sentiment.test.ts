import { describe, expect, it } from "vitest";
import { aggregate, scoreText } from "../lib/sentiment.js";

const polarity = (t: string) => scoreText(t).polarity;

describe("scoreText", () => {
  it("reads plain praise as positive", () => {
    expect(polarity("Messi is the greatest to ever do it")).toBe("positive");
  });

  it("reads plain criticism as negative", () => {
    expect(polarity("absolutely pathetic performance, total disgrace")).toBe("negative");
  });

  it("reads a bare statement as neutral", () => {
    expect(polarity("the match kicks off at eight")).toBe("neutral");
  });

  it("does not let one weak word decide the polarity", () => {
    // "hard" is mildly positive in this register but not on its own.
    expect(polarity("he plays hard")).toBe("neutral");
  });

  describe("negation", () => {
    it("flips praise", () => {
      expect(polarity("he is not the goat")).toBe("negative");
    });

    it("flips criticism", () => {
      expect(polarity("this is not trash at all")).toBe("positive");
    });

    it("dampens rather than mirroring", () => {
      // "not great" should be milder than an outright insult.
      const negated = Math.abs(scoreText("not great").score);
      const direct = Math.abs(scoreText("terrible").score);
      expect(negated).toBeLessThan(direct);
    });

    it("does not reach across a long gap", () => {
      // The negator is well outside the window, so "brilliant" stands.
      expect(polarity("no one asked me but honestly he was brilliant")).toBe("positive");
    });
  });

  describe("intensifiers", () => {
    it("amplifies", () => {
      expect(scoreText("absolutely brilliant").score).toBeGreaterThan(
        scoreText("brilliant").score,
      );
    });

    it("dampens", () => {
      expect(scoreText("slightly better").score).toBeLessThan(scoreText("better").score);
    });
  });

  describe("register-specific slang", () => {
    it("treats sports and crypto slang as praise, not insult", () => {
      // A naive lexicon reads all of these as negative.
      expect(polarity("that finish was absolutely filthy")).toBe("positive");
      expect(polarity("nasty goal, unreal technique")).toBe("positive");
      expect(polarity("he is goated with the sauce")).toBe("positive");
    });

    it("distinguishes cooking from cooked, which mean opposite things", () => {
      expect(polarity("he is cooking out there")).toBe("positive");
      expect(polarity("that team is absolutely cooked")).toBe("negative");
    });

    it("does not let a bare 'god' cancel out an insult", () => {
      // Scoring "god" as praise would make "god awful" read as neutral.
      expect(polarity("god awful showing")).toBe("negative");
    });

    it("knows crypto sentiment vocabulary", () => {
      expect(polarity("this is a total rug, obvious scam")).toBe("negative");
      expect(polarity("bullish, this gem is mooning")).toBe("positive");
    });
  });

  describe("emoji", () => {
    it("scores emoji-only praise", () => {
      expect(polarity("Messi 🐐🐐🔥")).toBe("positive");
    });

    it("scores emoji-only derision", () => {
      expect(polarity("🤡🤡 what a joke")).toBe("negative");
    });

    it("gives repeated emoji diminishing returns rather than runaway scores", () => {
      const three = scoreText("🔥🔥🔥").score;
      const ten = scoreText("🔥".repeat(10)).score;
      expect(ten).toBeGreaterThanOrEqual(three);
      expect(ten).toBeLessThan(three * 2);
    });
  });

  describe("emphasis", () => {
    it("amplifies shouting", () => {
      expect(scoreText("BRILLIANT").score).toBeGreaterThan(scoreText("brilliant").score);
    });

    it("amplifies repeated punctuation", () => {
      expect(scoreText("brilliant!!!").score).toBeGreaterThan(scoreText("brilliant.").score);
    });

    it("does not treat a short acronym as shouting", () => {
      expect(scoreText("GG").score).toBe(scoreText("gg").score);
    });
  });

  describe("noise", () => {
    it("ignores urls", () => {
      expect(scoreText("https://example.com/best-goat-legend").score).toBe(0);
    });

    it("ignores handles", () => {
      expect(scoreText("@thegoat @legend_king").score).toBe(0);
    });
  });
});

describe("aggregate", () => {
  it("counts each polarity", () => {
    const a = aggregate(["absolutely brilliant", "total garbage", "the match is today"]);
    expect(a).toMatchObject({ positive: 1, negative: 1, neutral: 1 });
  });

  it("reports positivity over non-neutral posts only", () => {
    const a = aggregate([
      "brilliant",
      "brilliant",
      "brilliant",
      "garbage",
      "kickoff is at eight",
      "the stadium is in madrid",
    ]);
    expect(a.positivity).toBe(0.75); // 3 of 4 decided, neutrals excluded
  });

  it("treats all-neutral as no signal rather than negative", () => {
    expect(aggregate(["kickoff at eight", "the stadium is full"]).positivity).toBe(0.5);
  });

  it("treats an empty sample as no signal", () => {
    expect(aggregate([]).positivity).toBe(0.5);
  });
});
