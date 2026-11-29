# Flows, slots and edit mode: decisions

Jack's answers (2026-11-27) to the open questions in [flows](flows.md),
[slots](slots.md) and [edit mode](edit-mode.md). These are settled; build to them.

## Flows

1. **Closeout is a real flow.** It needs two block kinds: a platform widget block
   (`work.completion` and other catalog widgets) and a closeout checks block (the checks
   read through the published data layer, warn and never block). Closeout is our
   `flow_template`; an organization gets its own copy the first time it edits it.
2. **Migration order:** closeout first (the proof, with its injected Ops button), then
   modal/agentic setups, then forms. Document workflows go last because they have
   production data.
3. **Styles:** organizations set parameters on our styles; there are no
   organization-made styles yet.
4. **Going back** keeps effects that already ran and lists them, unless the block
   declares an `undo`. No effect blocks going back.
5. **Pushing an edited flow to open runs** is for people who may edit flows. It never
   reaches document runs that were sent or signed.
6. **Public runs** are stored only when the form is submitted.
7. **Document `when` expressions** exist only in decoded old definitions (`when_expr`).
   New flows use the one condition contract (`work/conditions.ts`).
8. **Signup** reuses its look as a style only; its page sequence does not become a flow yet.
9. **The assistant:** any staff flow whose style has room for an agent may open it.

## Slots

10. **Who sees an injected item** is roles, groups and departments (a `when` in the one
    condition contract) and per-device hiding like App experience, never a permission.
11. **Restyling** covers label, icon, tooltip and emphasis only. No colours.
12. **The New menu becomes a slot.** Its items are slot overlay data only;
    `entry.new_menu` on flows is retired.
13. **Migrations change no visible behaviour.** Items that hide by permission today
    (the New menu for assigned-only users, Order Report) keep that as handler state for
    now and are listed as exceptions to revisit. Keyboard order stays plain Tab order.
14. **Not yet:** an organization-facing slot editor outside dev edit mode, and App
    Studio manifests declaring host-drawn slots.
    - **14a, 2026-11-29:** the shared assistant may build a flow and its button for anyone who may edit flows and
      change company settings (`authoringAccess`), in any environment, through the person's own edit-mode draft
      ("test mode", [edit mode](edit-mode.md#test-mode)). Only they see the button, marked Test; a run from it is a
      test run whose effects are all dry runs; publishing needs their explicit yes in their latest message and writes
      the flow version and the button as one changeset that records who approved. Jack asked for agent authoring; the
      visual editor itself stays edit mode's audience (decision 17).

## Edit mode

15. **Draft, then Publish.** Changes stay private to the editor until Publish.
16. **Presentation** is per flow, and a surface may override it.
17. **The company-facing gate** is deferred (dev and platform administrators only for now).

## Document workflows (phase 4)

18. **The document renderers and the stepper's layout stay in `firstmate-doc-workflow.js`** until phase 5.
    It stays the one file every page loads (eight loaders, the customer portal among them), so the flag-off
    path is byte-identical. `libraries/flows/blocks/documents.js` is the adapter that gives the flow player
    those renderers under the block contract, and the `document_stepper` style plays a decoded flow through
    the same layout. The physical move happens when the old mount is retired (phase 5).
19. **A document's run mirrors the stepper.** Navigation stays in the browser. With `platform.flows_documents`
    on, the run is started and kept in step at the moments the stepper already saves its state
    (`updateDocumentWorkflowState`), in the same save, which records `workflow_state.run_id`. Fills keep the
    existing write path through `saveDocumentInstance`, so document revisions are unchanged. Signature and
    payment stay declared effects with `rollback: never`. A customer-portal token route never creates a run
    before the moment it writes today; today those routes write no workflow state, so they create none.

## Presentation presets

20. **Presets are named by how they look, and new workflows play the Sheet.** The rail's presets are
    "Checklist" (stored id `closeout`: lettered steps in a rail with a status icon each, a titled window,
    a tinted footer with a status note), "Sheet" (stored id `wizard`: the guided setups' look, a sheet
    with a badge, numbered steps, roomy buttons, a bottom sheet on a phone) and "Stepper" (`stepper`:
    numbered steps along the top of a titled window, Back and Next). Ids stay as first stored; only
    labels say the look. A new workflow starts in `NEW_FLOW_STYLE`, the rail's Sheet preset: the flow
    editor's New flow (`FirstMateFlowEditor.blankFlow`, used by the CRM and edit mode) starts with it,
    and the assistant's `flows_save` and `flows_save_draft` add it to a new workflow that names no style
    (`saveFlow`'s `newFlowStyle`). Setup code's own flows and saved flows keep what they have. Call
    scripts keep the call style. `FirstMateFlows.open` opens a flow in the window of the style it
    resolves to. Forms (phase 3) build to the same default. Each preset declares every parameter's value
    (`presets` in `flows/styles.ts`), split by group (`steps`, `window`), so edit mode shows concrete
    values, writes a whole preset when one is chosen and resets one group to its preset; an explicit
    value equal to the preset's draws the same as an unset one.
