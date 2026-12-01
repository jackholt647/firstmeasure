// Hidden documents do no work (GP-441). Every project window, and the spare one, is a whole portal document on the
// page's one main thread, so a poll in browser code runs on PlatformAttention.every (platform-api.js): it waits while
// nobody sees its document (hidden tab, spare frame, minimized or covered window, portal under a full-screen window)
// and catches up once when it is seen. A raw setInterval keeps running in all of them.
//
// This is a ratchet: the counts below are the setInterval calls that were there when it was written (clocks while
// recording, short-lived waits, pollers not moved yet). A file may only go down. A new poll uses
// PlatformAttention.every; a timer that must run while unseen (offline replay) or only while something is on screen
// (a recording clock) may go here with a reason. Lines that mention PlatformAttention (its fallback) are not counted.
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const ALLOWED = {
  "libraries/app-runtime/app-welcome.js": 1,
  "libraries/apps/app-studio/studio.js": 2,
  "libraries/apps/comms/calling-runtime.js": 3,
  "libraries/apps/comms/phone-modal.js": 1,
  "libraries/apps/comms/phone-tray.js": 2,
  "libraries/apps/comms/workspace.js": 1,
  "libraries/apps/crew/app.js": 1,
  "libraries/apps/documents/program-panel.js": 1,
  "libraries/apps/financials/app.js": 1,
  "libraries/apps/firstmeasure/order/exteriors.js": 2,
  "libraries/apps/materials/calculations-editor.js": 1,
  "libraries/apps/partners/app.js": 1,
  "libraries/apps/photos/feed.js": 2,
  "libraries/apps/promo-inject/app.js": 1,
  "libraries/apps/proposals/project.js": 1,
  "libraries/apps/settings/company.js": 1,
  "libraries/apps/settings/domains.js": 1,
  "libraries/apps/settings/money-overlay-enforcer.js": 1,
  "libraries/apps/settings/sms-registration.js": 1,
  "libraries/audio-notes/audio-notes.js": 2,
  "libraries/camera-capture/camera-capture.js": 2,
  "libraries/channels-ui/channels-ui.js": 6,
  "libraries/dev-console/quick-tray.js": 1,
  "libraries/dev-console/sections/test-run.js": 1,
  "libraries/doc-widgets/firstmate-doc-widgets.js": 1,
  "libraries/document-scanner/document-scanner.js": 1,
  "libraries/edit-mode/edit-mode.js": 1,
  "libraries/flows/agentic-flow-chat.js": 1,
  "libraries/payment-intake/payment-intake.js": 1,
  "libraries/platform-assistant/platform-assistant.js": 3,
  "libraries/platform-banners/platform-banners.js": 1,
  "libraries/platform-offline/offline-ui.js": 1,
  "libraries/platform-offline/platform-offline.js": 3,
  "libraries/platform-schedule-view/platform-schedule-view.js": 1,
  "libraries/platform-widgets/payroll-widgets.js": 1,
  "libraries/project-trays/project-trays.js": 1,
  "libraries/session-replay/session-replay-recorder.js": 1,
  "libraries/session-replay/session-replay-viewer.js": 2,
  "libraries/video-editor/firstmate-video-editor.js": 2,
  "libraries/visual-editor/firstmate-visual-editor.js": 1,
  "portal/scripts/topbar.js": 1,
  "portal/signup-sandbox/devbar.js": 2,
};

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return /node_modules|vendor/.test(entry.name) ? [] : files(full);
    return /\.(js|mjs)$/.test(entry.name) && !/\.min\.js$|livekit|giphy-sdk/.test(entry.name) ? [full] : [];
  });
}
const rawIntervals = (source) => source.split("\n").filter((line) => !/PlatformAttention/.test(line)).reduce((count, line) => count + (line.match(/\bsetInterval\s*\(/g) || []).length, 0);

test("browser code adds no setInterval poll that keeps running in hidden documents", () => {
  const over = [];
  for (const root of ["libraries", "portal"]) {
    for (const file of files(path.join(publicRoot, root))) {
      const name = path.relative(publicRoot, file).replaceAll("\\", "/");
      const count = rawIntervals(readFileSync(file, "utf8"));
      if (count > (ALLOWED[name] || 0)) over.push(`${name}: ${count} (allowed ${ALLOWED[name] || 0})`);
    }
  }
  assert.deepEqual(over, [], "Poll with PlatformAttention.every(ms, fn) (public/libraries/platform-api/platform-api.js), not setInterval.");
});

test("the pollers every portal document runs wait while it is not seen", () => {
  const uses = {
    "libraries/platform-action-items/todo-tray.js": "PlatformAttention.every(30000",
    "libraries/apps/scheduling/app.js": "PlatformAttention.every(30000",
    "portal/scripts/topbar.js": "PlatformAttention.every(POLL_MS",
    "libraries/platform-banners/platform-banners.js": "PlatformAttention.every(POLL_MS",
    "libraries/apps/project-request/app.js": "PlatformAttention.every(10000",
    "libraries/apps/referrals/app.js": "PlatformAttention.every(60000",
    "libraries/apps/materials/project.js": "PlatformAttention.every(20000",
    "libraries/apps/projects/viewer.js": "PlatformAttention.every(120000",
    "portal/scripts/core.js": "PlatformAttention.every(240000",
    "libraries/platform-offline/offline-ui.js": "PlatformAttention.every(5000",
  };
  for (const [file, needle] of Object.entries(uses)) assert.ok(readFileSync(path.join(publicRoot, file), "utf8").includes(needle), `${file} polls with ${needle}`);
  // The spare project frame is marked unseen before it boots, and only starts once the thread has settled.
  const windows = readFileSync(path.join(publicRoot, "libraries/window-manager/project-windows.js"), "utf8");
  assert.match(windows, /frame\.dataset\.fmUnseen='true'/);
  assert.match(windows, /whenSettled\(/);
});
