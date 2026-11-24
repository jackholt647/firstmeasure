import type { FileChange, SurfaceKind } from "./contracts.js";

/**
 * The files a new app starts with: a manifest for the places it was asked to appear, one small entry per place that
 * already uses the kit, and an empty stylesheet. They are a starting point for the assistant, not a framework: every
 * line is the app's own and can be replaced.
 */
const ENTRY: Record<SurfaceKind, string> = { portal_tab: "src/main.js", project_view: "src/project.js", contact_view: "src/contact.js", tray: "src/tray.js" };

const main = (title: string) => `import { fm, ui } from "firstmate";

// A global app: it opens from the apps menu or the left column and has the whole page.
export default function start({ root }) {
  root.append(
    ui.page({
      title: ${JSON.stringify(title)},
      body: ui.empty({
        icon: "fa-wand-magic-sparkles",
        title: "Your app starts here",
        text: "Describe what you want in the assistant and it will build it."
      })
    })
  );
}
`;

const project = (title: string) => `import { fm, ui } from "firstmate";

// A project view: a tab inside a project. fm.context.project is the project it is open on.
export default function start({ root }) {
  const project = fm.context.project;
  root.append(
    ui.section({
      title: ${JSON.stringify(title)},
      body: ui.empty({ icon: "fa-folder-open", title: project ? project.name || "This project" : "No project", text: "Show something about this project here." })
    })
  );
}
`;

const contact = (title: string) => `import { fm, ui } from "firstmate";

// A contact view: a tab inside a contact. fm.context.contact is the contact it is open on.
export default function start({ root }) {
  const contact = fm.context.contact;
  root.append(
    ui.section({
      title: ${JSON.stringify(title)},
      body: ui.empty({ icon: "fa-address-card", title: contact ? contact.name || "This contact" : "No contact", text: "Show something about this contact here." })
    })
  );
}
`;

const tray = (title: string) => `import { fm, ui } from "firstmate";

// A tray: a narrow panel opened from the top bar that stays beside whatever else is open.
export default function start({ root }) {
  root.append(
    ui.section({
      title: ${JSON.stringify(title)},
      body: ui.empty({ icon: "fa-inbox", title: "Nothing here yet", text: "A tray is good for a short list or a quick action." })
    })
  );
}
`;

const SOURCES: Record<SurfaceKind, (title: string) => string> = { portal_tab: main, project_view: project, contact_view: contact, tray };

export function starterFiles(input: { title: string; icon: string; surfaces: SurfaceKind[]; kit: string }): FileChange[] {
  const surfaces = Object.fromEntries(input.surfaces.map((kind) => [kind, { entry: ENTRY[kind], title: input.title.slice(0, 40), icon: input.icon }]));
  const manifest = { manifest: 1, kit: input.kit, surfaces, data: [], actions: [], permissions: [], styles: ["styles/app.css"] };
  return [
    { path: "app.json", content: JSON.stringify(manifest, null, 2) + "\n", encoding: "utf8" },
    ...input.surfaces.map((kind): FileChange => ({ path: ENTRY[kind], content: SOURCES[kind](input.title), encoding: "utf8" })),
    { path: "styles/app.css", content: "/* Your app's own styles. FirstMate's fonts, colours and components come from the kit: use its classes and --fm- tokens. */\n", encoding: "utf8" }
  ];
}
