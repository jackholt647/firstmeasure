import { z } from "zod";

/**
 * App Studio contracts (docs/architecture/app-studio.md). A custom app is an organization's own code: files in a
 * small repository, a manifest (`app.json`) that declares where the app appears and every published data export and
 * action it uses, and versions built from a commit. Nothing here grants anything: the manifest only narrows what the
 * viewer could already do (app-studio/permissions.ts).
 */

export const APP_ID_PATTERN = /^capp_[a-z0-9]{12}$/;
export const COMMIT_ID_PATTERN = /^c_[a-f0-9]{24}$/;
export const MANIFEST_PATH = "app.json";

/** Where a custom app can appear. The portal words are: Global app, Project view, Contact view, Tray. */
export const SURFACE_KINDS = ["portal_tab", "project_view", "contact_view", "tray"] as const;
export type SurfaceKind = typeof SURFACE_KINDS[number];

export const LIMITS = {
  files: 300,
  fileBytes: 400_000,
  assetBytes: 600_000,
  treeBytes: 6_000_000,
  bundleBytes: 4_000_000,
  commitMessage: 400,
  operations: 80,
  customPermissions: 24,
  storageValueBytes: 64_000,
  storageKeysPerScope: 500,
  storageBytesPerScope: 1_500_000,
  appsPerOrganization: 200
} as const;

export const TEXT_EXTENSIONS = ["js", "mjs", "ts", "css", "json", "md", "txt", "svg"] as const;
export const BINARY_EXTENSIONS = ["png", "jpg", "jpeg", "webp", "gif"] as const;
export const SCRIPT_EXTENSIONS = ["js", "mjs", "ts"] as const;

export const extensionOf = (path: string) => (/\.([a-z0-9]+)$/i.exec(path)?.[1] || "").toLowerCase();
export const isBinaryPath = (path: string) => (BINARY_EXTENSIONS as readonly string[]).includes(extensionOf(path));
export const isScriptPath = (path: string) => (SCRIPT_EXTENSIONS as readonly string[]).includes(extensionOf(path));

/** A repository path: forward slashes, no dot segments, a known extension. The same rule everywhere a path is taken. */
export function pathIssue(path: string): string | null {
  if (typeof path !== "string" || !path || path.length > 160) return "A file path is 1 to 160 characters.";
  if (!/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/.test(path)) return "A file path uses letters, digits, '.', '_', '-' and '/' only.";
  const parts = path.split("/");
  if (parts.some((part) => !part || part === "." || part === ".." || part.startsWith("."))) return "A file path has no empty, '.', '..' or hidden segments.";
  if (parts.length > 8) return "A file path is at most 8 folders deep.";
  const extension = extensionOf(path);
  if (![...TEXT_EXTENSIONS, ...BINARY_EXTENSIONS].includes(extension as never)) return `Files of type .${extension || "?"} are not supported. Use ${[...TEXT_EXTENSIONS, ...BINARY_EXTENSIONS].map((item) => "." + item).join(", ")}.`;
  return null;
}

const pathSchema = z.string().superRefine((value, ctx) => { const issue = pathIssue(value); if (issue) ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue }); });
const scriptPath = pathSchema.refine((value) => isScriptPath(value), "An entry is a .js, .mjs or .ts file.");
const icon = z.string().regex(/^fa-[a-z0-9-]{1,40}$/, "An icon is a Font Awesome name such as fa-chart-line.");
/** A published operation id: `provider.export` for data, the action id for actions. */
export const operationId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{1,119}$/, "An operation is a published id such as projects.record.");

const surfaceSchema = z.object({
  entry: scriptPath,
  title: z.string().trim().min(1).max(40).optional(),
  icon: icon.optional()
}).strict();

const customPermissionSchema = z.object({
  key: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/, "A permission key is lowercase letters, digits and underscores."),
  label: z.string().trim().min(1).max(60),
  description: z.string().trim().max(240).default(""),
  /** Whether people have it unless someone turns it off. Anything sensitive should be false. */
  default: z.boolean().default(false)
}).strict();

export const manifestSchema = z.object({
  manifest: z.literal(1),
  /** The UI kit and SDK version the app was written against. It never changes under a published version. */
  kit: z.string().regex(/^[1-9][0-9]{0,2}$/, "kit is a version number such as \"1\"."),
  surfaces: z.object({
    portal_tab: surfaceSchema.optional(),
    project_view: surfaceSchema.optional(),
    contact_view: surfaceSchema.optional(),
    tray: surfaceSchema.extend({ width: z.number().int().min(280).max(720).optional() }).strict().optional()
  }).strict().refine((value) => Object.values(value).some(Boolean), "An app appears in at least one place: portal_tab, project_view, contact_view or tray."),
  /** Published data exports the app reads (`provider.export`). A read of anything else is refused. */
  data: z.array(operationId).max(LIMITS.operations).default([]),
  /** Published actions the app runs. An action that is not listed is refused. */
  actions: z.array(operationId).max(LIMITS.operations).default([]),
  /** Permissions of the app's own, checked by the app with `fm.permissions.has(key)`. */
  permissions: z.array(customPermissionSchema).max(LIMITS.customPermissions).default([]),
  /** Stylesheets in the order they apply. Without it, every .css file in path order. */
  styles: z.array(pathSchema.refine((value) => extensionOf(value) === "css", "A stylesheet is a .css file.")).max(40).optional(),
  /** Whether the app asks for project and contact pictures through `fm.media`. */
  media: z.boolean().default(false)
}).strict().superRefine((value, ctx) => {
  for (const key of ["data", "actions"] as const) {
    const seen = new Set<string>();
    value[key].forEach((id, index) => { if (seen.has(id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [key, index], message: `${id} is listed twice.` }); seen.add(id); });
  }
  const keys = new Set<string>();
  value.permissions.forEach((permission, index) => { if (keys.has(permission.key)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["permissions", index, "key"], message: `${permission.key} is declared twice.` }); keys.add(permission.key); });
});
export type AppManifest = z.infer<typeof manifestSchema>;
export type AppSurfaceDeclaration = z.infer<typeof surfaceSchema> & { width?: number };

export type Diagnostic = { severity: "error" | "warning"; file: string; line?: number; column?: number; code: string; message: string };

export function parseManifest(text: string): { manifest: AppManifest | null; diagnostics: Diagnostic[] } {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (error) {
    return { manifest: null, diagnostics: [{ severity: "error", file: MANIFEST_PATH, code: "manifest_json", message: `app.json is not valid JSON: ${error instanceof Error ? error.message : "parse error"}` }] };
  }
  const parsed = manifestSchema.safeParse(raw);
  if (parsed.success) return { manifest: parsed.data, diagnostics: [] };
  return { manifest: null, diagnostics: parsed.error.issues.slice(0, 20).map((issue) => ({ severity: "error" as const, file: MANIFEST_PATH, code: "manifest_invalid", message: `${issue.path.join(".") || "app.json"}: ${issue.message}` })) };
}

export const appDetailsSchema = z.object({
  title: z.string().trim().min(1).max(60),
  description: z.string().trim().max(600).default(""),
  icon: icon.default("fa-cube"),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#4f46e5")
}).strict();
export type AppDetails = z.infer<typeof appDetailsSchema>;

export type AuthorKind = "user" | "assistant" | "remote_agent" | "system";
export type CommitAuthor = { kind: AuthorKind; id: string; name: string };

export const fileChangeSchema = z.union([
  z.object({ path: pathSchema, content: z.string(), encoding: z.enum(["utf8", "base64"]).default("utf8") }).strict(),
  z.object({ path: pathSchema, delete: z.literal(true) }).strict()
]);
export type FileChange = z.infer<typeof fileChangeSchema>;

/**
 * What a person accepts, by typing their name, before their first app. The version names these exact words: a
 * reworded text gets a new version and is asked again. Kept here, not in the page, so what was accepted is on record.
 */
export const DISCLOSURE_VERSION = "2026-11-24";
export const DISCLOSURE = {
  version: DISCLOSURE_VERSION,
  title: "Before you build",
  paragraphs: [
    "App Studio lets your organization write and run its own apps inside FirstMate. These apps are code, usually written by an AI assistant or by a coding tool you connect.",
    "An app you build is yours. FirstMate does not review, test or approve custom apps, and does not promise that code written by its assistant, by any other AI model or tool, or by anyone else is correct, secure or fit for any purpose.",
    "You are responsible for what your apps do: for checking them before you publish, for what they show to the people you share them with, and for any change they make to your organization's records. Any loss, corruption or disclosure of data, or other harm, caused by a custom app is your organization's responsibility and not FirstMate's.",
    "FirstMate limits every app to the permissions of the person using it, and you can take an app down at any time. Those limits reduce risk. They do not remove your responsibility.",
    "Custom apps are used at your own risk. By typing your name below you accept this for yourself and, where you have the authority, for your organization."
  ],
  accept: "I have read this and accept it."
} as const;
