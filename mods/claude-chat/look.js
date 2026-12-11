// The Claude desktop app's look, shared by the sidebar and the chat view: its font, its icons
// and its type sizes. `herdr-claude look` builds the font and icons from the installed app;
// without them the views fall back to the system font and their own icons.
import { fonts, readTextFile, appHome } from "herdr";

// The desktop app draws its CSS sizes at 125%, so these match what you see there.
const Z = 1.25;
export const T = {
  prose: 15 * Z, // conversation text, the message box, tool steps
  body: 14 * Z, // sidebar rows, menus, panels
  foot: 13 * Z, // section headers, the model line, secondary labels
  cap: 12 * Z, // counts, badges, small notes
  code: 13 * Z, // code and terminal text
};

let font = null;
export function uiFont() {
  if (font === null) {
    try { font = fonts().includes("Anthropic Interface") ? "Anthropic Interface" : ".SystemUIFont"; } catch { font = ".SystemUIFont"; }
  }
  return font;
}

// Names used in these views -> the desktop app's icon of the same meaning.
const SAME = {
  "square-pen": "new-session", "panel-left": "sidebar", "user-plus": "user", "chevrons-up-down": "chevron-down",
  "file-text": "file", "git-branch": "branch", "files": "file", "layers": "layers", "circle-check": "check",
  "arrow-right-left": "share", "bot": "bolt",
};
let have = null;
export async function loadIcons() {
  if (have) return;
  try { have = new Set(JSON.parse((await readTextFile(`${appHome()}/claude-icons/manifest.json`)) ?? "[]")); } catch { have = new Set(); }
}
export function icon(name, fallback) {
  const n = SAME[name] ?? name;
  return have?.has(n) ? `claude-icons/${n}.svg` : fallback;
}

// Icon box size. The desktop app's icons are larger than these views' first sizes (its + in the
// message box is 19 px across), so sizes grow with its 125% and a little more for its glyphs.
export const isz = (n) => Math.round(n * (have?.size ? 1.45 : 1.25));
