import { describe, it, expect, afterEach } from "vitest";
import { healthSource, setHealthSource } from "../src/healthSource";

const defaults = { ...healthSource };

describe("health source wording", () => {
  afterEach(() => setHealthSource(defaults));

  it("defaults to the Google Health import texts Obsidian always showed", () => {
    expect(healthSource).toEqual({
      label: "Google health",
      noteLabel: "Google Health",
      origin: "Google",
      connectHint: "Connect Google health in settings to import it from your watch.",
    });
  });

  it("lets a host rename the source, keeping what it does not set", () => {
    setHealthSource({ label: "Apple Health", noteLabel: "Apple Health" });
    expect(healthSource.label).toBe("Apple Health");
    expect(healthSource.noteLabel).toBe("Apple Health");
    expect(healthSource.origin).toBe("Google");
  });
});
