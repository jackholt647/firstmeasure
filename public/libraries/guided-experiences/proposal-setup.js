// The proposal setup (GP-221): the questions an organization answers before its first proposal (which kinds of
// proposals, how they are presented, prices, style, wording), wherever that proposal is made: the Docs tab's New
// document and Operations' "Create a proposal". It is the document setup (`documents.setup`, config library data)
// played at its proposal questions; this module is the one place that says so, so a change to that flow shows in both.
const array = (value) => Array.isArray(value) ? value : [];
const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
const clean = (value) => String(value ?? '').trim();

/** The setup played, and its first proposal question. */
export const PROPOSAL_SETUP = 'documents.setup';
export const PROPOSAL_SETUP_START = 'proposal_kinds';

/**
 * The organization's own proposal (GP-98): the setup's, or one it made or edited. Library copies (`metadata.preset`,
 * `metadata.library`), uploads and archived or system templates do not count.
 */
export function isOwnProposal(template){
  const tpl = object(template), meta = object(tpl.metadata);
  return clean(tpl.document_type) === 'proposal' && clean(tpl.status).toLowerCase() !== 'archived' && meta.system !== true
    && meta.preset !== true && !meta.library && clean(meta.intake) !== 'upload';
}
/** Whether the organization has set up its proposals: it has a proposal of its own. */
export const proposalsSetUp = (templates) => array(templates).some(isOwnProposal);

/**
 * Plays the proposal setup with `play`: FirstMateGuides.play from a page, or a setup step's ctx.runGuide to play it in
 * that setup's sheet. A proposal, asked afresh: an earlier run's kinds of proposal (insurance only) are not carried in.
 * `options` adds the player's own (runGuide's `onward`).
 */
export function playProposalSetup(play, options = {}){
  return play(PROPOSAL_SETUP, { ...object(options), replay: true, start: PROPOSAL_SETUP_START, selections: { document_kind: 'proposal', proposal_kinds: undefined } });
}

/**
 * Whether the proposal setup should play before a first proposal here: this person may play it (`guides` lists it)
 * and the organization has no proposal of its own (its templates, read when not given). A failed read says no: the
 * proposal opens as it would without the setup.
 */
export async function proposalSetupNeeded({ guides, orgId, templates } = {}){
  if (!guides?.experience?.(PROPOSAL_SETUP)) return false;
  if (templates) return !proposalsSetUp(templates);
  try {
    let docs = window.DocumentsAPI;
    if (!docs?.templates?.list) { try { docs = window.top.DocumentsAPI; } catch (_) { docs = null; } }
    const res = object(await docs.templates.list(orgId));
    return !proposalsSetUp(array(res.templates || res.items));
  } catch (_) { return false; }
}
