/**
 * Chart accent colours. Each one is a CSS variable with the plugin's own colour as the fallback, so Obsidian
 * looks exactly as before, while a host that embeds the plugin (the Momentum Life mobile app) can re-theme the
 * charts by defining the variables. Safe anywhere a colour is set: SVG attributes, inline styles, CSS.
 */
export const ACCENT = "var(--pa-chart-accent, #7c3aed)";
export const ACCENT_ALT = "var(--pa-chart-accent-alt, #8b5cf6)";
