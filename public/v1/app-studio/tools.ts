import { z } from "zod";
import type { PlatformAuthContext } from "../platform/auth.js";
import { badRequest, PlatformError } from "../platform/errors.js";
import { describeAction } from "../platform/publication/actions.js";
import { describeDataProvider } from "../platform/publication/providers.js";
import { authorOf, buildCommit, readApp, requireBuilder, updateApp } from "./apps.js";
import { MANIFEST_PATH, isBinaryPath, pathIssue, type CommitAuthor, type FileChange } from "./contracts.js";
import { recentConsole } from "./console.js";
import { runtimeRead, runtimeWrite } from "./gateway.js";
import { currentKitVersion, readKitFile } from "./kit.js";
import { announceHead } from "./live.js";
import { appOperationCatalog, publisherIssues, type OperationInfo } from "./permissions.js";
import { previewApp, previewInputSchema, type PreviewResult } from "./preview.js";
import { commitChanges, diffCommits, listCommits, readFile, readFiles, readTree, restoreCommit } from "./repository.js";

/**
 * What a coding agent can do to one app (docs/architecture/app-studio.md, "The assistant" and "Outside agents").
 * One set of tools serves both the assistant inside App Studio and an outside agent holding an access key: each call
 * runs for a person (`auth`) on one app, and that person's permissions bound everything, exactly as if they had made
 * the change by hand. No tool publishes, changes who has the app, or gives anyone a permission: those stay with people.
 */
export type ToolContext = {
  auth: PlatformAuthContext;
  appId: string;
  author: CommitAuthor;
  threadId?: string;
  turnId?: string;
  /** Called after every tool that changed files, with the new head. */
  onChange?: (head: string, summary: string) => void;
};
export type StudioTool = {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** A tool that only reads. Outside agents and the assistant alike may always call these. */
  readOnly: boolean;
  run: (context: ToolContext, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
};

const text = (value: unknown) => String(value ?? "");
const MAX_READ = 60_000;
const DOC_TOPICS = ["guide", "sdk", "ui", "style", "data", "examples"] as const;

async function head(context: ToolContext) { return (await readApp(context.auth.orgId, context.appId)).head_commit_id; }

async function save(context: ToolContext, changes: FileChange[], message: string) {
  const result = await commitChanges({ organizationId: context.auth.orgId, appId: context.appId, changes, message, author: context.author, ...(context.threadId ? { threadId: context.threadId } : {}), ...(context.turnId ? { turnId: context.turnId } : {}) });
  if (result.commit) {
    await announceHead(context.auth.orgId, context.appId, result.head, context.author.kind === "remote_agent" ? "remote_agent" : context.author.kind === "assistant" ? "assistant" : "user", { paths: result.commit.changes.map((change) => change.path).slice(0, 20) });
    context.onChange?.(result.head, message);
  }
  return result;
}

/** Build the newest files and say what is wrong, including what the person could not publish themself. */
async function check(context: ToolContext) {
  const commit = await head(context);
  const build = await buildCommit(context.auth.orgId, context.appId, commit);
  const publish = build.requirements ? await publisherIssues(context.auth, build.requirements) : [];
  const errors = [...build.diagnostics, ...publish].filter((item) => item.severity === "error");
  const warnings = build.diagnostics.filter((item) => item.severity === "warning");
  return { ok: build.ok && !errors.length, builds: build.ok, commit_id: commit, errors: errors.slice(0, 40), warnings: warnings.slice(0, 20),
    ...(build.bundle ? { bundle_bytes: build.bundle.bytes, places: Object.keys(build.bundle.entries) } : {}),
    ...(build.requirements ? { declares: build.requirements.operations.map((operation) => `${operation.kind}:${operation.id}`) } : {}) };
}

const operationLine = (operation: OperationInfo) => ({ kind: operation.kind, id: operation.id, effect: operation.effect, description: operation.description.slice(0, 240),
  needs: operation.permissions, scopes: operation.scopes, ...(operation.kind === "data" ? { listable: !!operation.listable } : {}) });

function describe(kind: "data" | "action", id: string) {
  if (kind === "action") {
    const action = describeAction(id);
    if (!action) return null;
    return { kind, id: action.id, version: action.version, effect: action.effect, description: action.description, needs: action.policy.permissions, scopes: action.policy.scopes, idempotency: action.idempotency,
      input_schema: action.inputSchema, output_schema: action.outputSchema, use: `fm.actions.run(${JSON.stringify(action.id)}, input${action.policy.scopes.includes("project") ? ", { project: projectId }" : ""})` };
  }
  const at = id.lastIndexOf(".");
  const provider = at > 0 ? describeDataProvider(id.slice(0, at)) : null;
  const exported = provider?.exports[id.slice(at + 1)] as undefined | { schema: unknown; argsSchema: unknown; description: string; units: unknown; listable: boolean; access: { permissions: string[]; scopes: string[] } };
  if (!provider || !exported) return null;
  return { kind, id, description: exported.description, needs: exported.access.permissions, scopes: exported.access.scopes, listable: exported.listable, units: exported.units, args_schema: exported.argsSchema, value_schema: exported.schema,
    use: exported.listable ? `fm.data.list(${JSON.stringify(id)}, { limit: 50 }) or fm.data.select(${JSON.stringify(id)}, { where, orderBy, limit })` : `fm.data.read(${JSON.stringify(id)}${exported.access.scopes.includes("project") ? ", { project: projectId }" : ""})` };
}

function shrink(value: unknown, budget = 6000): unknown {
  const raw = JSON.stringify(value ?? null);
  if (raw.length <= budget) return value;
  if (Array.isArray(value)) return { truncated: true, total: value.length, first: value.slice(0, 3).map((item) => shrink(item, Math.floor(budget / 4))) };
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(value as Record<string, unknown>);
    for (const [key, item] of entries.slice(0, 40)) out[key] = shrink(item, Math.max(200, Math.floor(budget / Math.min(entries.length, 40))));
    if (entries.length > 40) out["…"] = `${entries.length - 40} more keys`;
    return out;
  }
  return typeof value === "string" ? `${value.slice(0, budget)}… (${value.length} characters)` : value;
}

const previewSummary = (result: PreviewResult) => ({ ok: result.ok, started: result.started, preview_id: result.id, surface: result.surface, device: result.device, size: `${result.width}x${result.height}`,
  on_screen: result.text, console: result.console, requests: result.requests, steps: result.steps });

const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });
const str = (description: string) => ({ type: "string", description });

export const STUDIO_TOOLS: StudioTool[] = [
  {
    name: "list_files", readOnly: true,
    description: "List every file in the app with its size in bytes. Start here.",
    parameters: object({}),
    async run(context) {
      const tree = await readTree(context.auth.orgId, context.appId, await head(context));
      return { files: Object.entries(tree).map(([path, entry]) => ({ path, bytes: entry.size })) };
    }
  },
  {
    name: "read_file", readOnly: true,
    description: "Read one file. Text files come back whole (or the line range you ask for) with the total line count. Read a file before you edit it.",
    parameters: object({ path: str("The file's path, for example src/main.js."), start_line: { type: "integer", minimum: 1 }, end_line: { type: "integer", minimum: 1 } }, ["path"]),
    async run(context, args) {
      const path = text(args.path);
      const file = await readFile(context.auth.orgId, context.appId, await head(context), path);
      if (!file) return { error: `${path} is not in the app. Call list_files.` };
      if (file.encoding === "base64") return { path, binary: true, bytes: file.size, note: "A picture. Use it with fm.asset(path) or url() in a stylesheet." };
      const lines = file.content.split("\n");
      const from = Math.max(1, Number(args.start_line) || 1), to = Math.min(lines.length, Number(args.end_line) || lines.length);
      let content = from === 1 && to === lines.length ? file.content : lines.slice(from - 1, to).join("\n");
      const cut = content.length > MAX_READ;
      if (cut) content = content.slice(0, MAX_READ);
      return { path, lines: lines.length, ...(from !== 1 || to !== lines.length ? { start_line: from, end_line: to } : {}), content, ...(cut ? { truncated: true, note: "Ask for a line range to read the rest." } : {}) };
    }
  },
  {
    name: "search_files", readOnly: true,
    description: "Find text in the app's files. Returns matching lines as path, line number and the line.",
    parameters: object({ query: str("Text to find (not a pattern)."), case_sensitive: { type: "boolean" } }, ["query"]),
    async run(context, args) {
      const query = text(args.query);
      if (!query) return { error: "Say what to look for." };
      const needle = args.case_sensitive === true ? query : query.toLowerCase();
      const matches: { path: string; line: number; text: string }[] = [];
      for (const file of await readFiles(context.auth.orgId, context.appId, await head(context))) {
        if (file.encoding !== "utf8") continue;
        file.content.split("\n").forEach((line, index) => { if (matches.length < 80 && (args.case_sensitive === true ? line : line.toLowerCase()).includes(needle)) matches.push({ path: file.path, line: index + 1, text: line.trim().slice(0, 220) }); });
      }
      return { matches, ...(matches.length >= 80 ? { note: "Only the first 80 matches are shown." } : {}) };
    }
  },
  {
    name: "write_file", readOnly: false,
    description: "Create a file or replace all of an existing one. For a small change to an existing file use edit_file instead. Text files only.",
    parameters: object({ path: str("Where the file goes, for example src/views/board.js."), content: str("The whole file.") }, ["path", "content"]),
    async run(context, args) {
      const path = text(args.path);
      const issue = pathIssue(path);
      if (issue) return { error: issue };
      if (isBinaryPath(path)) return { error: "Pictures cannot be written as text. Ask the person to add the picture in App Studio." };
      const result = await save(context, [{ path, content: text(args.content), encoding: "utf8" }], `${path}: write`);
      return { ok: true, path, changed: !!result.commit, ...(path === MANIFEST_PATH ? { note: "app.json changed: call check_app." } : {}) };
    }
  },
  {
    name: "edit_file", readOnly: false,
    description: "Change part of a text file by replacing one exact piece of text with another. `old_text` must appear exactly once unless replace_all is true; include enough surrounding lines to make it unique.",
    parameters: object({ path: str("The file to change."), old_text: str("The exact text to replace, as it is in the file."), new_text: str("What to put in its place."), replace_all: { type: "boolean" } }, ["path", "old_text", "new_text"]),
    async run(context, args) {
      const path = text(args.path), oldText = text(args.old_text), newText = text(args.new_text);
      const file = await readFile(context.auth.orgId, context.appId, await head(context), path);
      if (!file) return { error: `${path} is not in the app. Use write_file to create it.` };
      if (file.encoding !== "utf8") return { error: `${path} is a picture and cannot be edited as text.` };
      if (!oldText) return { error: "old_text is empty. Use write_file to replace a whole file." };
      if (oldText === newText) return { error: "old_text and new_text are the same." };
      const count = file.content.split(oldText).length - 1;
      if (!count) return { error: "old_text was not found. Read the file again: it must match exactly, including spaces and line breaks." };
      if (count > 1 && args.replace_all !== true) return { error: `old_text appears ${count} times. Include more surrounding text to pick one, or set replace_all.` };
      const content = args.replace_all === true ? file.content.split(oldText).join(newText) : file.content.replace(oldText, () => newText);
      await save(context, [{ path, content, encoding: "utf8" }], `${path}: edit`);
      return { ok: true, path, replaced: args.replace_all === true ? count : 1 };
    }
  },
  {
    name: "delete_file", readOnly: false,
    description: "Remove a file from the app.",
    parameters: object({ path: str("The file to remove.") }, ["path"]),
    async run(context, args) {
      const path = text(args.path);
      if (path === MANIFEST_PATH) return { error: "app.json cannot be removed." };
      const result = await save(context, [{ path, delete: true }], `${path}: delete`);
      return result.commit ? { ok: true, path } : { error: `${path} is not in the app.` };
    }
  },
  {
    name: "rename_file", readOnly: false,
    description: "Move or rename a file. Imports that point at it are not rewritten: fix them with edit_file.",
    parameters: object({ from: str("The file's current path."), to: str("Its new path.") }, ["from", "to"]),
    async run(context, args) {
      const from = text(args.from), to = text(args.to);
      const issue = pathIssue(to);
      if (issue) return { error: issue };
      const file = await readFile(context.auth.orgId, context.appId, await head(context), from);
      if (!file) return { error: `${from} is not in the app.` };
      await save(context, [{ path: from, delete: true }, { path: to, content: file.content, encoding: file.encoding }], `${from} → ${to}`);
      return { ok: true, from, to };
    }
  },
  {
    name: "check_app", readOnly: true,
    description: "Build the app as it is now and list every problem with its file and line: syntax errors, bad imports, style rules, an invalid app.json, operations that do not exist, and operations this person could not publish. Call it after you change files and before you say you are done. `ok: true` means it builds and could be published by this person.",
    parameters: object({}),
    run: (context) => check(context)
  },
  {
    name: "find_operations", readOnly: true,
    description: "Search FirstMate's published data and actions: what an app can read and do. Returns ids, what each is, the permission it needs and where it applies. Search by what you want (\"project photos\", \"create to-do\", \"contacts\").",
    parameters: object({ query: str("Words describing the data or action."), kind: { type: "string", enum: ["data", "action", "any"] } }, ["query"]),
    async run(_context, args) {
      const words = text(args.query).toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length > 1);
      const kind = text(args.kind) || "any";
      const scored = appOperationCatalog().filter((operation) => kind === "any" || operation.kind === kind).map((operation) => {
        const id = operation.id.toLowerCase(), description = operation.description.toLowerCase();
        const score = words.reduce((sum, word) => sum + (id.includes(word) ? 3 : 0) + (description.includes(word) ? 1 : 0) + (id.split(/[.\-_]/).includes(word) ? 2 : 0), 0);
        return { operation, score };
      }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score || a.operation.id.localeCompare(b.operation.id));
      return { total: scored.length, operations: scored.slice(0, 25).map((entry) => operationLine(entry.operation)), note: "Call describe_operation for the exact fields before you use one. Add what you use to app.json." };
    }
  },
  {
    name: "describe_operation", readOnly: true,
    description: "The exact contract of one published data export or action: its arguments, the shape of what it returns or takes, the permission it needs, and how to call it from the app.",
    parameters: object({ kind: { type: "string", enum: ["data", "action"] }, id: str("The operation id, for example projects.record or work.todos.create.") }, ["kind", "id"]),
    async run(_context, args) {
      const found = describe(args.kind === "action" ? "action" : "data", text(args.id));
      return found ? shrink(found, 14_000) as Record<string, unknown> : { error: `${text(args.id)} is not a published ${args.kind === "action" ? "action" : "data export"}. Use find_operations.` };
    }
  },
  {
    name: "try_data", readOnly: true,
    description: "Read real data the way the app would, as the person you are working for, to see its actual shape. The operation must already be in app.json \"data\". Large results are shortened. Use it before writing code that depends on field names.",
    parameters: object({ id: str("A data id from app.json, for example contacts.records."), mode: { type: "string", enum: ["read", "list", "select"] }, project_id: str("For data about one project."), args: { type: "object" },
      selection: { type: "object", description: "For mode select: { where, orderBy, period, limit }." }, limit: { type: "integer", minimum: 1, maximum: 20 } }, ["id"]),
    async run(context, args) {
      const id = text(args.id), at = id.lastIndexOf(".");
      if (at <= 0) return { error: "A data id is written provider.export." };
      const source = { provider: id.slice(0, at), export: id.slice(at + 1), target: text(args.project_id) ? { scope: "project", projectId: text(args.project_id) } : { scope: "organization" }, ...(args.args && typeof args.args === "object" ? { args: args.args } : {}) };
      const mode = text(args.mode) || "read";
      try {
        const request = mode === "list" ? { op: "data.list", source, limit: Math.min(20, Number(args.limit) || 5) } : mode === "select" ? { op: "data.select", source, selection: { limit: Math.min(20, Number(args.limit) || 5), ...(args.selection as object || {}) } } : { op: "data.read", source };
        return { result: shrink(await runtimeRead(context.auth, context.appId, "development", request), 8000) };
      } catch (error) {
        return { error: error instanceof PlatformError ? error.message : error instanceof z.ZodError ? error.issues[0]?.message || "Invalid request." : "The read failed.", ...(error instanceof PlatformError ? { code: error.code } : {}) };
      }
    }
  },
  {
    name: "try_action", readOnly: true,
    description: "Check an action call without doing it: the input is validated and the person's permission is checked exactly as a real call would be, and nothing changes. The action must already be in app.json \"actions\".",
    parameters: object({ id: str("An action id from app.json."), input: { type: "object" }, project_id: str("For an action on one project.") }, ["id"]),
    async run(context, args) {
      try {
        return { result: await runtimeWrite(context.auth, context.appId, "development", { op: "actions.invoke", action: text(args.id), input: (args.input as object) || {}, ...(text(args.project_id) ? { target: { scope: "project", projectId: text(args.project_id) } } : {}) }, { dryRun: true }) as Record<string, unknown> };
      } catch (error) {
        return { error: error instanceof PlatformError ? error.message : error instanceof z.ZodError ? error.issues[0]?.message || "Invalid request." : String((error as Error)?.message || "The action is not valid."), ...(error instanceof PlatformError ? { code: error.code } : {}) };
      }
    }
  },
  {
    name: "preview_app", readOnly: true,
    description: "Run the app's development version in a real browser on the server and look at it. Returns a screenshot, the words on screen, what the app asked FirstMate for, and console errors. `steps` lets you use the app first and check the result: [{click: \"css selector\"}, {fill: \"selector\", value: \"text\"}, {select: \"selector\", value: \"option\"}, {press: \"Enter\"}, {wait: 300}, {expect_text: \"words\"}, {expect_no_text: \"words\"}, {expect_visible: \"selector\"}]. Reads are real; every action and stored value is a dry run, so nothing changes. Use it to check your work before you finish.",
    parameters: object({ surface: { type: "string", enum: ["portal_tab", "project_view", "contact_view", "tray"] }, device: { type: "string", enum: ["desktop", "phone"] }, project_id: str("A real project id for a project view."), contact_id: str("A real contact id for a contact view."),
      steps: { type: "array", items: { type: "object" }, maxItems: 30 } }),
    async run(context, args) {
      const input = previewInputSchema.safeParse({ ...(args.surface ? { surface: args.surface } : {}), ...(args.device ? { device: args.device } : {}), ...(text(args.project_id) ? { project_id: text(args.project_id) } : {}), ...(text(args.contact_id) ? { contact_id: text(args.contact_id) } : {}), ...(Array.isArray(args.steps) ? { steps: args.steps } : {}) });
      if (!input.success) return { error: `steps: ${input.error.issues[0]?.message || "not valid"}. Each step is one of click, fill+value, select+value, press, wait, expect_text, expect_no_text, expect_visible.` };
      try {
        const result = await previewApp(context.auth, context.appId, input.data);
        return { ...previewSummary(result), ...(result.image ? { model_images: [result.image] } : {}) };
      } catch (error) { return { error: error instanceof PlatformError ? error.message : "The preview could not run." }; }
    }
  },
  {
    name: "read_console", readOnly: true,
    description: "Errors and log lines from the app's development version where a person has it open right now (their browser), newest last. Use it when someone says something is broken on their screen.",
    parameters: object({}),
    async run(context) { return { entries: recentConsole(context.auth.orgId, context.appId) }; }
  },
  {
    name: "read_docs", readOnly: true,
    description: `The app kit's documentation. Topics: guide (how an app is laid out and app.json), sdk (every fm.* call), ui (every ui.* builder, CSS class and token), style (how a FirstMate app should look and read), data (finding and using data and actions), examples (complete small apps). Read guide first in a new conversation, and the topic you need before using something you have not used yet.`,
    parameters: object({ topic: { type: "string", enum: [...DOC_TOPICS] } }, ["topic"]),
    async run(context, args) {
      const topic = text(args.topic);
      if (!(DOC_TOPICS as readonly string[]).includes(topic)) return { error: `Topics: ${DOC_TOPICS.join(", ")}.` };
      const tree = await readTree(context.auth.orgId, context.appId, await head(context)).catch(() => ({}));
      let kit = currentKitVersion();
      try { const manifest = await readFile(context.auth.orgId, context.appId, await head(context), MANIFEST_PATH); kit = text(JSON.parse(manifest?.content || "{}").kit) || kit; } catch { /* the current kit's docs */ }
      void tree;
      const body = readKitFile(kit, `docs/${topic}.md`) ?? readKitFile(currentKitVersion(), `docs/${topic}.md`);
      return body ? { topic, kit, content: body } : { error: "That document is not available." };
    }
  },
  {
    name: "history", readOnly: true,
    description: "The app's recent saves, newest first, each with what it changed. Use the id with restore_version or show_changes.",
    parameters: object({ limit: { type: "integer", minimum: 1, maximum: 50 } }),
    async run(context, args) {
      const commits = await listCommits(context.auth.orgId, context.appId, { limit: Number(args.limit) || 15 });
      return { saves: commits.map((commit) => ({ id: commit.id, message: commit.message, by: commit.author.kind === "user" ? commit.author.name || "a person" : commit.author.kind, at: new Date(commit.created_at).toISOString(), changed: commit.changes.map((change) => `${change.kind} ${change.path}`) })) };
    }
  },
  {
    name: "show_changes", readOnly: true,
    description: "What changed between two saves (or since one), as a line-by-line difference per file.",
    parameters: object({ from: str("The earlier save id. Empty means from the very start."), to: str("The later save id. Empty means the newest."), path: str("Only this file.") }),
    async run(context, args) {
      const files = await diffCommits(context.auth.orgId, context.appId, text(args.from), text(args.to) || await head(context), text(args.path) ? { paths: [text(args.path)] } : {});
      return { files: files.map((file) => ({ path: file.path, kind: file.kind, added: file.added, removed: file.removed, ...(file.binary ? { binary: true } : {}), ...(file.truncated ? { truncated: true } : {}),
        diff: file.hunks.map((hunk) => `@@ -${hunk.old_start} +${hunk.new_start} @@\n${hunk.lines.map((line) => line.kind + line.text).join("\n")}`).join("\n").slice(0, 12_000) })) };
    }
  },
  {
    name: "restore_version", readOnly: false,
    description: "Put every file back the way it was at an earlier save. Nothing is lost: the restore is itself a new save you can undo the same way.",
    parameters: object({ id: str("The save id from history.") }, ["id"]),
    async run(context, args) {
      const result = await restoreCommit({ organizationId: context.auth.orgId, appId: context.appId, commitId: text(args.id), author: context.author, ...(context.threadId ? { threadId: context.threadId } : {}), ...(context.turnId ? { turnId: context.turnId } : {}) });
      if (result.commit) { await announceHead(context.auth.orgId, context.appId, result.head, context.author.kind === "remote_agent" ? "remote_agent" : "assistant"); context.onChange?.(result.head, "Restore an earlier version"); }
      return { ok: true, changed: !!result.commit, files: Object.keys(result.tree) };
    }
  },
  {
    name: "update_app_details", readOnly: false,
    description: "Change the app's name, one-line description, icon (a Font Awesome 6.0 solid name such as fa-clipboard-list) or colour (#rrggbb) as shown in FirstMate's menus. The places it appears and their titles are in app.json.",
    parameters: object({ title: str("Up to 60 characters."), description: str("Up to 600 characters."), icon: str("fa-…"), color: str("#rrggbb") }),
    async run(context, args) {
      const details = Object.fromEntries(["title", "description", "icon", "color"].filter((key) => text(args[key])).map((key) => [key, text(args[key])]));
      if (!Object.keys(details).length) return { error: "Say what to change." };
      try { const app = await updateApp(context.auth, context.appId, { details }); return { ok: true, title: app.title, description: app.description, icon: app.icon, color: app.color }; }
      catch (error) { return { error: error instanceof z.ZodError ? error.issues[0]?.message || "Not valid." : error instanceof PlatformError ? error.message : "The details could not be saved." }; }
    }
  }
];

export const studioTool = (name: string) => STUDIO_TOOLS.find((tool) => tool.name === name) || null;

/** Run one tool for a person. Every call starts by checking they may still build apps; a tool's own failure is its answer. */
export async function runStudioTool(context: ToolContext, name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const tool = studioTool(name);
  if (!tool) throw badRequest("app_tool_unknown", `There is no tool called ${name}.`);
  await requireBuilder(context.auth);
  await readApp(context.auth.orgId, context.appId);
  try { return await tool.run(context, args || {}); } catch (error) {
    if (error instanceof PlatformError) return { error: error.message, code: error.code, ...(error.details ? { details: error.details as Record<string, unknown> } : {}) };
    if (error instanceof z.ZodError) return { error: error.issues[0]?.message || "That input is not valid." };
    throw error;
  }
}

export const assistantAuthor = (auth: PlatformAuthContext, model: string): CommitAuthor => ({ kind: "assistant", id: auth.userId, name: model || authorOf(auth).name });
