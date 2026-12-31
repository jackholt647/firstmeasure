// The Scheduling app as text, for tests that read its code or run parts of it: app.js, what it splits off (the event
// editor, placing, the waiting column) and its style sheet. The parts read the app's state as app.<name>; here it is
// the plain name, as inside app.js. Every one-line style rule is there a second time without its spaces.
import { readFile } from 'node:fs/promises';

const read = async (file) => (await readFile(new URL(`../../../libraries/apps/scheduling/${file}`, import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
export const withCompactCss = (source) => `${source}\n${source.split('\n').filter((line) => /^\s*[^{}]+\{.*\}\s*$/.test(line) || /^\s*@(?:container|media)/.test(line)).map((line) => line.trim().replace(/\s*([{};:,>])\s*/g, '$1').replace(/;\}/g, '}')).join('\n')}`;
const parts = await Promise.all(['app.js', 'event-editor.js', 'placement.js', 'waiting-column.js'].map(read));
export const schedulingCode = `${parts[0]}\n${parts.slice(1).join('\n').replace(/\bapp\.(?=[a-zA-Z_])/g, '')}`;
export const schedulingCss = await read('scheduling.css');
export const schedulingSource = withCompactCss(`${schedulingCode}\n${schedulingCss}`);
/** One of its functions, whole. */
export function schedulingFunction(name) {
  const start = schedulingCode.search(new RegExp(`\\n  (?:async )?function ${name}\\(`));
  if (start < 0) throw new Error(`Scheduling has no function ${name}`);
  return schedulingCode.slice(start, schedulingCode.indexOf('\n  }', start + 1) + 4);
}
/** The event editor's small pieces (rows, folds, switches and what is open), which its functions are written with. */
export const editorPieces = schedulingCode.slice(schedulingCode.indexOf("  let editorOpen = {"), schedulingCode.indexOf('\n', schedulingCode.indexOf('  const editorFieldHtml = ')));
