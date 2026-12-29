import test from "node:test";
import assert from "node:assert/strict";
import { assistantViewContext, inAssistantView } from "../assistant/page-view.js";
import { parseUiContext } from "../assistant/api.js";

// The assistant's own view (GP-770): how it answers there follows ui_context.assistant_view, and nowhere else.
test("the assistant answers for its own view only when the page says it is that view", () => {
  const parsed = parseUiContext({ surface: "global", app: "portal.crm", tab: "crm", subtab: "assistant", assistant_view: true });
  assert.ok(parsed.success);
  const run = { input: { ui_context: parsed.data } };
  assert.equal(inAssistantView(run), true);
  assert.match(assistantViewContext(run), /platform_show_widget[\s\S]*suggest_replies/);
  assert.doesNotMatch(assistantViewContext(run), /### Widgets you can show/);
  assert.match(assistantViewContext({ ...run, scratch: { widgetMenu: "- todos.list v1, organization: To-do list." } }), /### Widgets you can show[\s\S]*todos\.list v1/);
  for (const ui_context of [undefined, {}, { surface: "global", subtab: "assistant" }, { assistant_view: "yes" }]) assert.equal(assistantViewContext({ input: { ui_context } as any }), "");
});
