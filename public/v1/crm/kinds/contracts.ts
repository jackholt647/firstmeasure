import type { z } from "zod";
import type { PlatformAuthContext } from "../../platform/auth.js";
import type { CollectionResult, CrmField, CrmRow } from "../records.js";
import type { CrmReads, PageInput, QueryGroup, ViewDefinition } from "../views.js";
import type { CrmTiming } from "../collections.js";

// A **kind of view** (docs/architecture/crm.md, "Kinds"): one thing a view can be about (leads, people, money, photos).
// A kind is one declaration: what it is called, who may see it, its fields, how it can be drawn, and where its rows come
// from. The query, the counts, New view, Edit view, the assistant's tools and the browser all read it from here, so a
// kind is added in one place and never by a branch on its id somewhere else.

/** A word with its terminology key ("" when it has none). */
export type KindWord = { label: string; term?: string };

/** What a card, a tile and a list's first line show of a row: the first key with a value wins. */
export type KindCard = {
  title: string[];
  sub: string[];
  /** Pictures a tile can show, the first its default: the project's cover photo, a person's photo or initials, or an icon. */
  images: ("cover" | "photo" | "initials" | "icon")[];
  /** Fields a tile shows as pills, and as its line of text, until the view chooses. */
  pills: string[];
  text?: string;
};

/** A layout this kind draws by itself (a photo wall, a stream of posts, a crew's day): its browser file registers with
 *  FirstMateViewKinds and reads its own rows. Naming a shared one (`list`, `calendar`) here replaces the CRM's drawing of it. */
export type KindLayout = { id: string; label: string; icon: string;
  /** It follows the tile size slider. */
  sizes?: boolean };

/** One screenful from a kind that pages by itself. */
export type KindPage = {
  /** How many match in all; null when that is not known without reading everything. */
  total: number | null;
  rows: CrmRow[];
  groups?: QueryGroup[];
  value_cents?: number;
  /** Hand it back as `cursor` for the next rows; "" when there are no more. */
  next?: string;
  /** How many are in each one-tap filter, when that is cheap. */
  segments?: Record<string, number>;
};

/** Days a layout is showing (a calendar's month); what a kind does with it is the kind's. */
export type KindRange = { from: string; to: string };
/** One project's or contact's part of a kind, where a view is shown inside a record (a project's Photos tab). */
export type KindScope = { project_id?: string; contact_id?: string };
export type KindContext = { ctx: PlatformAuthContext | null; orgId: string; range?: KindRange; scope?: KindScope };

export type ViewKind = {
  /** Stored on views as `collection`; never reused for something else. */
  id: string;
  /** Its place where kinds are listed. */
  order: number;
  many: KindWord;
  one: KindWord;
  /** What its rows are counted in ("5 records") when `many` is not a word that counts (Money). */
  counted?: KindWord;
  icon: string;
  /** The app and feature it belongs to when that is not the CRM: someone with that app has its views without the CRM. */
  home?: { app: string; capability: string };
  /** Settings of its own a view of it keeps (`definition.options`): checked when a view is saved. */
  options?: z.ZodTypeAny;
  /** Whether this person may have views of it. Money checks a permission and a feature, a person's own things neither. */
  offered(ctx: PlatformAuthContext): boolean | Promise<boolean>;
  /** Every layout it can be drawn in, in the order the switch offers them. */
  layouts: string[];
  /** The ones a view offers until someone chooses. */
  usual_layouts: string[];
  own_layouts?: KindLayout[];
  /** What a new view of it starts as, besides its usual layouts: filter, sort, tiles, options. */
  start?: Record<string, unknown>;
  /** What a board groups by when the view does not say; "" when it has no such field. */
  group_by: string;
  /** Fields offered as one-tap filters until the view chooses its own. */
  quick?: string[];
  card?: KindCard;
  /** The row keys the browser draws besides the ones a view names; left out, whole rows are sent. */
  row_keys?: string[];
  /** It has no rows of its own: such a view holds something else (what goes out, the assistant). */
  rowless?: boolean;
  /** Rows can be dragged between a board's columns: always, or only when grouped by a field that can be written. */
  movable?: "always" | "writable_field" | "own";
  /** What opens when a row is pressed: "record" is the project and contact drawer, "own" is what the kind's browser file
   *  registers (`open` beside `mount`), "" is nothing. */
  opens: string;
  /** What a row is for an action on many rows (docs/architecture/list-actions.md); left out, there are none. */
  subject?: "project" | "contact";
  /** Its browser file, from public/libraries ("view-kinds/photos.js"), loaded with the first view that needs it: it registers
   *  the kind's id with FirstMateViewKinds (libraries/view-kinds/view-kinds.js) to draw its own layouts or open its rows. */
  client?: string;
  /** One sentence for the assistant: what a row is, and what is not here. */
  about: string;

  /** Its rows, built whole and filtered, sorted and paged by the shared query. For what fits in memory. */
  rows?(from: KindContext, options: { withMilestones?: boolean; reads?: CrmReads; timing?: CrmTiming }): Promise<CollectionResult>;
  /** Or its own query, for what does not: it gets the whole filter (one-tap filters included), and a cursor. */
  page?(from: KindContext, input: PageInput & { definition: ViewDefinition; filter: unknown; cursor?: string }): Promise<KindPage>;
  /** Its fields, for a kind with its own query. */
  fields?(from: KindContext): Promise<{ fields: CrmField[]; labels: Record<string, string> }>;
};
