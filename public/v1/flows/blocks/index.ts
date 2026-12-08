/**
 * Every flow block family, registered once at load (docs/architecture/flows.md, "The block registry"). One import per
 * family file; a new kind goes in its family's file, a new family adds one line here and one renderer file in
 * `libraries/flows/blocks/`.
 */
import "./core.js";
import "./records.js";
import "./actions.js";
import "./widget.js";
import "./check.js";
import "./module.js";
import "./documents.js";
import "./public.js";
export { blockKind, blockUnion, describeBlockKinds, listBlockKinds, registerBlockKind, AUDIENCES, type Audience, type AnyBlock, type BlockKind } from "./registry.js";
