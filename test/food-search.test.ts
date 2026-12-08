import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { setRequestUrl, resetRequestUrl, type StubRequest } from "./stubs/obsidian";
import { searchFoods, lookupBarcode, firstBrand } from "../src/foodapi";

// =====================================================================================
// Nutrition food search (Open Food Facts).
//
// The old text search, world.openfoodfacts.org/cgi/search.pl, answers 503 to anonymous clients ("heavy abuse
// by LLMs and scrapers"). Text search goes to search.openfoodfacts.org, whose results come in `hits`, with
// brands as taxonomy tags ("xx:Chiquita"). The barcode lookup stays on world.openfoodfacts.org/api/v2.
// =====================================================================================

afterEach(() => resetRequestUrl());

const capture = (json: unknown): StubRequest[] => {
  const calls: StubRequest[] = [];
  setRequestUrl(async (opts) => {
    calls.push(opts);
    return { status: 200, text: JSON.stringify(json), json };
  });
  return calls;
};

describe("searchFoods", () => {
  it("asks the new search service, never the blocked search.pl", async () => {
    const calls = capture({ hits: [] });
    await searchFoods("feijão preto", 5);
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe("https://search.openfoodfacts.org/search");
    expect(url.searchParams.get("q")).toBe("feijão preto");
    expect(url.searchParams.get("page_size")).toBe("5");
    expect(url.searchParams.get("fields")).toBe("product_name,brands,nutriments,serving_size");
    expect(calls[0].url).not.toContain("search.pl");
  });

  it("reads `hits`, strips the brand's language prefix and skips duplicates and foods without calories", async () => {
    capture({
      hits: [
        { product_name: "Banana", brands: ["xx:Chiquita", "xx:Other"], serving_size: "126 gram", nutriments: { "energy-kcal_100g": 89, proteins_100g: 1.09, carbohydrates_100g: 22.84, fat_100g: 0.33 } },
        { product_name: "banana", brands: ["xx:chiquita"], nutriments: { "energy-kcal_100g": 90 } },
        { product_name: "Feijão", _score: 13.6 },
        { product_name: "Feijão manteiga", brands: ["xx:Meps"], nutriments: { "energy-kcal_100g": 101 } },
        { product_name: "Sem marca", nutriments: { "energy-kcal_100g": 50 } },
      ],
    });
    const out = await searchFoods("banana");
    expect(out.map((f) => [f.name, f.brand])).toEqual([["Banana", "Chiquita"], ["Feijão manteiga", "Meps"], ["Sem marca", ""]]);
    expect(out[0]).toMatchObject({ kcal100: 89, protein100: 1.1, carbs100: 22.8, fat100: 0.3, servingSize: "126 gram" });
  });

  it("returns nothing for a blank query without calling the network", async () => {
    const calls = capture({ hits: [] });
    expect(await searchFoods("   ")).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe("firstBrand", () => {
  it("turns the search's brand slugs into readable names and leaves real names alone", () => {
    expect(firstBrand(["xx:doces-sao-lourenco"])).toBe("Doces Sao Lourenco");
    expect(firstBrand(["xx:moca"])).toBe("Moca");
    expect(firstBrand(["xx:campo-largo", "xx:other"])).toBe("Campo Largo");
    expect(firstBrand(["xx:Cemil"])).toBe("Cemil");
    expect(firstBrand(["xx:McDonald's"])).toBe("McDonald's");
    expect(firstBrand("Itambé, Outra")).toBe("Itambé");
    expect(firstBrand("coca-cola")).toBe("Coca Cola");
    expect(firstBrand("nestlé brasil")).toBe("nestlé brasil");
    expect(firstBrand([])).toBe("");
    expect(firstBrand(undefined)).toBe("");
  });
});

describe("lookupBarcode", () => {
  it("still uses the product API, where brands is a comma-separated string", async () => {
    const calls = capture({ status: 1, product: { product_name: "Leite", brands: "Itambé, Outra", nutriments: { "energy-kcal_100g": 61 } } });
    const food = await lookupBarcode("789-1000-100103");
    expect(calls[0].url.startsWith("https://world.openfoodfacts.org/api/v2/product/7891000100103.json")).toBe(true);
    expect(food).toMatchObject({ name: "Leite", brand: "Itambé", kcal100: 61 });
  });
});

// =====================================================================================
// Dates in the UI go through src/locale.ts.
//
// "default" or no locale formats with whatever the runtime says: on a phone set to Portuguese the UI showed
// "Apply to dezembro" and "seg., 7 de dez." inside English text. Numeric dates follow the device's region and
// dates with words follow the texts' language; both live in src/locale.ts, and nowhere else formats a date.
// =====================================================================================

describe("date formatting locale", () => {
  const files = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = join(dir, n);
      return statSync(p).isDirectory() ? files(p) : p.endsWith(".ts") ? [p] : [];
    });

  it("no date is formatted outside src/locale.ts", () => {
    const bad: string[] = [];
    for (const f of files(join(__dirname, "..", "src"))) {
      if (f.endsWith("locale.ts")) continue;
      readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => {
        if (/toLocale(Date|Time)String\(|Date\([^)]*\)\.toLocaleString\(|d\.toLocaleString\(/.test(line)) bad.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(bad).toEqual([]);
  });
});
