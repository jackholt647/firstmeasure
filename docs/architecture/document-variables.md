# Document variables

Everything a template prints from the job is a variable: a formula in a text run, an item's setting, a repeated list or
a "show when". People never see the formula. They see "Customer name, from the primary contact on the project", the
steps to it, and what each step could be instead. This page is how that is made.

## The parts

| What | Where |
| --- | --- |
| Reading and writing formulas (the document's own language) | `documents/variables/expression.ts`, over `doc-model/firstmate-doc-model.js` |
| Fields and their plain names | `fields.ts`; what a formula refers to: `references.ts` |
| A value: its field, formats, fallbacks and what prints when empty | `value.ts` |
| The words: title, summary, steps, choices, parts | `describe.ts` |
| Everything that can be filled in, for one person and template | `catalog.ts` |
| Changing one thing | `change.ts` |
| Signed-in questions from the page | `requests.ts`, `POST /organizations/:orgId/template-variables/{describe,list,change}` |
| The assistant's tools | `assistant.ts` |
| Text operations, the same in the browser and on the server | `libraries/doc-fields/variable-blocks.js` (`FMVariableBlocks`) |
| The tray and the search | `libraries/doc-fields/doc-fields.js` (`FirstMateDocFields`) |

No language model takes part in a description. The same formula always gets the same words.

## A value is a chain

`describe` reads a formula into a reference (a contact, the project, the company, the signed agreement, another document
on the project, this document, a calculation, a row of a list) and gives its steps: From, Who or Which one, Shows.
Each step lists only what is valid there. `changeVariable` rebuilds that one value and leaves everything around it, the
format and the "when empty" text included, as it was. A formula that does not break into steps is still described from
its parts ("Original agreement amount plus price of this change"), and each part opens on its own.

A stored template is never rewritten by being described. `print(parse(x))` means the same as `x`, and is only written when
someone changes that value.

### Which agreement

"This change order amends Roof replacement" prints the title of the agreement the document is about. The same agreement
gives the original amount, the total and the balance. So that step does not change the formula: it returns a
`definition_patch` that stores the choice on the template (`params.account.pick`), and `documents/account.ts` reads every
figure from it. With no choice stored, the account is what it always was: everything agreed on the project. A document
made for one agreement (`source_document_id`) keeps it whatever the choice says.

### Other documents on the project

`project.job_documents` (type, title, signed, dates, total) is added to what a document resolves from only when its
template names it, and only the types it names. After a document is sent, later ones are left out, so what the customer
was sent does not change.

## What people may see

Fields come from the person's own permissions: a custom field they cannot read is not listed, its sample is not shown,
and a value that already uses it is described as one they can't see and can't be changed by them. What is the company's
own (notes, costs, work orders, purchase orders) is marked **Company only** wherever it is offered in a document the
customer sees. It is never refused silently and never unmarked.

Samples come from the sample job (`documents/widgets/samples.ts`) and are for the tray and the assistant only. The one
exception is **Plain text**: a value made plain text stops being a variable and becomes the words it shows at that moment
(in a template, the sample job's), as ordinary text with its formatting, selected so it is plain it is now fixed wording.
It is edited in place like any other text, one undo brings the variable back, and it prints as it is. There is no
"words to print instead" field over a variable. The tray button, the words' menu ("Make this plain text") and the
assistant (`document_template_variable_change` with `plain_text`) all do this; the assistant's `to_words` is for words
the person named. A widget setting the document fills in works the same way: "Set by the document" in the tray keeps the
value it shows now, ready to change there, and one undo makes it follow the document again.

## Why this is not the priority-fields picker

[Priority fields](priority-fields.md) read live records with the viewer's permission, through pointers into published
data. A document is drawn for a customer with no sign-in, again in the PDF, and is frozen when it is signed. So a
document keeps its own formulas. What is shared is what a field *is*: custom field definitions and who may read them
(`custom-fields`), the measurement dictionary, the document types and the organization's own words from the terminology
system.

## The page's side

```js
const tray = FirstMateDocFields.mountDetails(host, { orgId, templateId, documentType, context, expr, accepts, canEdit, onChange, onText, onReplace });
const search = FirstMateDocFields.mountPicker(host, { orgId, templateId, documentType, context, accepts: 'text', onPick, onClose });
```

- `context` is `FMVariableBlocks.contextFor(definition, nodeId)`: what the template asks for and works out, and the lists around the node.
- `onChange` and `onPick` give `{ expr, definition_patch, title }`. Apply the patch with `FMVariableBlocks.applyPatch(definition, patch)` in the same undo step as the formula.
- `onText()` is Plain text: the page turns the value into the words it shows now (`editor.valueToText(ref)`). `onReplace` is optional; without it the search opens inside the tray.
- `describe({ ..., exprs })` gives titles for tooltips, remembered per place.
- `insert`, `wrap`, `toText` and `setExpr` return new blocks and keep the formatting.

Both fill their host's width and follow its size (container queries). The host keeps undo and saving.

## The assistant

`document_template_variables_find`, `_variables_read`, `_variable_insert` and `_variable_change` work on the template's draft.
A formula may combine values or do math there; it is refused if it names something the template does not have or the
person may not see. The assistant speaks of variables by name.

## Adding a field

Add it to the list in `fields.ts` with its plain name, and make sure `documents/service.ts` and the sample scope
(`doc-widgets/widget-previews.js`) give it. Mark what is the company's own `internal`. Then run
`tests/document-variables.test.ts`, which reads every value in every library template and takes every step it offers,
and `tests/document-variables-browser.test.ts`.
