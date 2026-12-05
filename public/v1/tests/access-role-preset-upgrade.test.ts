/**
 * A preset upgrade of a system role keeps what the organization set (GP-503): the MVP platform sandbox turns the
 * Reports and Map tabs off and My Projects onto the map through role_app_options, and a bump of
 * ACCESS_ROLE_PRESET_REVISION used to replace every role's app settings with the preset's, turning them back on.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { upgradedAppDefaults } from "../workforce/access.js";

const setting = (options: Record<string, boolean> = {}, desktop = true) => ({ visible: { mobile: desktop, desktop }, options, params: {}, layout: {} });

test("a preset upgrade keeps the option values the preset does not set, and apps it does not mention", () => {
  const stored = {
    "project.measurements": setting({ tab: false }),
    "portal.viewer": setting({ map_first: true }),
    "project.map": setting({ tab: false })
  };
  const seed = { "project.measurements": setting({}, false), "portal.viewer": setting({ map_first: false, other: true }) };
  const next = upgradedAppDefaults(seed as never, stored);
  assert.deepEqual(next["project.measurements"].options, { tab: false }, "the organization's option is kept");
  assert.equal(next["project.measurements"].visible.desktop, false, "the preset's visibility wins");
  assert.deepEqual(next["portal.viewer"].options, { map_first: false, other: true }, "an option the preset sets wins");
  assert.deepEqual(next["project.map"].options, { tab: false }, "an app the preset does not mention is kept");
});
