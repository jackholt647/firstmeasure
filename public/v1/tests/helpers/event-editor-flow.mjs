// The appointment editor as Scheduling plays it (docs/architecture/flows.md, "The appointment editor"): the library
// flow `schedule_event` from the snapshot, the `event_editor` style and the editor's blocks, for browser tests that run
// the editor's own code from app.js. `installEventEditorFlow(page)` leaves `window.__eventEditorFlow` as
// `eventEditorFlow.ready()` returns it.
import { readFile } from 'node:fs/promises';

const definition = JSON.parse(await readFile(new URL('../../config-library/snapshot/flow_template/schedule_event.json', import.meta.url), 'utf8')).data.definition;
const style = await readFile(new URL('../../../libraries/flows/styles/event-editor.js', import.meta.url), 'utf8');
const blocks = await readFile(new URL('../../../libraries/apps/scheduling/event-blocks.js', import.meta.url), 'utf8');

export async function installEventEditorFlow(page){
  await page.evaluate(async ({ definition, style, blocks }) => {
    const styles = {};
    const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
    window.FirstMateFlows = { util: { esc }, registerStyle(id, def){ styles[id] = def; if (def.css) { const tag = document.createElement('style'); tag.textContent = def.css; document.head.append(tag); } } };
    new Function(style)();
    const module = await import(`data:text/javascript,${encodeURIComponent(blocks)}`);
    window.__eventEditorFlow = { flow: definition, style: styles.event_editor, renderer: () => null, module };
  }, { definition, style, blocks });
}
