/**
 * Wording for where imported health data (sleep, watch workouts, the Health month notes) comes from.
 * In Obsidian it is the Google Health import, and these defaults are the exact texts the plugin always showed.
 * A host that embeds the plugin and reads the phone's own health store (the Momentum Life mobile app:
 * Apple Health on iPhone, Health Connect on Android) replaces them once at startup with setHealthSource().
 */
export interface HealthSourceText {
  /** Source tag on an imported workout: "⌚ from <label>". */
  label: string;
  /** Header line of the generated Health month notes: "Imported from <noteLabel> (read-only)…". */
  noteLabel: string;
  /** Where a deleted imported workout still lives: "…while it's still in <origin>." */
  origin: string;
  /** Empty sleep card: how to start importing. */
  connectHint: string;
}

export const healthSource: HealthSourceText = {
  label: "Google health",
  noteLabel: "Google Health",
  origin: "Google",
  connectHint: "Connect Google health in settings to import it from your watch.",
};

export function setHealthSource(text: Partial<HealthSourceText>): void {
  Object.assign(healthSource, text);
}
