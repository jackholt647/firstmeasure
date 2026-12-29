/* Generated from public/v1/flows/decode/form-v1.ts by public/v1/scripts/build-browser-conditions.ts. Do not edit: change the source and run the script. */
(function(root){
  'use strict';
  if (root.FirstMateFormAsFlow) return;
  /**
   * Decoder `form@1` (docs/architecture/flows.md, "The old-definition decoder" and "Forms are public flows"; build plan
   * phase 3): a website form definition (`{ schema_version: 1, presentation, steps, calculation, settings }`: a draft, or
   * the definition of a published version) read as a schema-2 public flow played in the `public_page` style. Published
   * forms are never migrated: they are read through this, every time.
   *
   * - Each step is a step with the same id, `title`, and `description` as `subtitle`; steps go on in order (`next`).
   * - Items are blocks with the same ids: `content` → `say` (`body` → `text`, `image_url` → `image`); `address`, `text`,
   *   `paragraph`, `number`, `select`, `multi_select`, `boolean`, `date` → `ask` with that `input` (`multi`, `yes_no`);
   *   `contact` → `contact_details`; `consent`, `appointment` and `property_measurement` keep their kinds
   *   (`flows/blocks/public.ts`). `param` is `key`; `address_param` is `address_key`; `style` is `display`; an option's
   *   `value` is its id when it is one, else kept as the option's `value`.
   * - `visible_when` (`{ param, op, value }`, all must hold) becomes `when` in the one condition contract over
   *   `answers.<param>`, with the forms matcher's meaning kept exactly (`answered` is "not empty and not false").
   *   A step whose blocks all have a `when` also gets "one of them shows", since a form skips a step with nothing on it.
   * - `maps_to` is `saves_to: project.cf.<field>`.
   * - `presentation` is the `public_page` style's params; the `calculation` is the module the flow `produces` (its
   *   `estimate` export); `settings` stay the form's and are not in the flow.
   *
   * Pure and deterministic: the same stored definition gives the same flow; nothing is written back. A change that would
   * decode a stored form differently is FORM_V1_DECODER + 1.
   */
  const FORM_V1_DECODER = 1;
  const text = (value) => String(value ?? "").trim();
  const object = (value) => value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const OPTION_ID = /^[A-Za-z0-9_.:-]{1,80}$/;
  const SAVES_TO_FIELD = /^[A-Za-z0-9_.-]+$/;
  const ASK_INPUT = { address: "address", text: "text", paragraph: "paragraph", number: "number", select: "select", multi_select: "multi", boolean: "yes_no", date: "date" };
  const NUMERIC = { gt: "greater_than", gte: "greater_or_equal", lt: "less_than", lte: "less_or_equal" };
  /** Never matches (an `any` of nothing): the forms matcher's answer for a rule it cannot satisfy. */
  const NEVER = { match: "any", rules: [] };
  /** One form condition in the one condition contract, matching exactly what `forms/contracts.ts` `conditionMatches` says. */
  function decodeFormCondition(condition) {
      const entry = object(condition);
      const field = `answers.${text(entry.param)}`;
      const op = text(entry.op) || "eq";
      const value = entry.value;
      switch (op) {
          case "answered": return { match: "all", rules: [{ field, operator: "is_present" }, { field, operator: "not_equals", value: false }] };
          case "empty": return { match: "any", rules: [{ field, operator: "is_missing" }, { field, operator: "equals", value: false }] };
          case "in": return Array.isArray(value) ? { field, operator: "in", value } : NEVER;
          // The forms matcher compares a list it is given as its text ("a,c"), never as "any of", and a list answer never
          // equals a list (`answers.<param>.0` is there only when the answer is a list with something in it).
          case "neq": return Array.isArray(value) ? { match: "any", rules: [{ field, operator: "not_equals", value: String(value) }, { field: `${field}.0`, operator: "is_present" }] }
              : { field, operator: "not_equals", value: value ?? "" };
          case "gt":
          case "gte":
          case "lt":
          case "lte":
              return value !== null && value !== "" && Number.isFinite(Number(value)) ? { field, operator: NUMERIC[op], value: Number(value) } : NEVER;
          default: return Array.isArray(value) ? { match: "all", rules: [{ field, operator: "equals", value: String(value) }, { field: `${field}.0`, operator: "is_missing" }] }
              : { field, operator: "equals", value: value ?? "" };
      }
  }
  /** A form's `visible_when` list (a conjunction; empty always matches) as a `when`, or undefined when empty. */
  function decodeFormConditions(conditions) {
      const list = array(conditions);
      if (!list.length)
          return undefined;
      return { match: "all", rules: list.map(decodeFormCondition) };
  }
  function options(item) {
      const used = new Set();
      return array(item.options).map(object).map((option, index) => {
          const value = text(option.value);
          let id = OPTION_ID.test(value) && !used.has(value) ? value : `option_${index + 1}`;
          while (used.has(id))
              id = `${id}_`;
          used.add(id);
          return { id, label: text(option.label), ...(id !== value ? { value } : {}),
              ...(text(option.description) ? { description: text(option.description) } : {}), ...(text(option.image_url) ? { image: text(option.image_url) } : {}) };
      });
  }
  function decodeItem(stored) {
      const item = object(stored);
      const kind = text(item.kind);
      const base = { id: text(item.id), label: text(item.label) };
      if (text(item.description))
          base.description = text(item.description);
      const when = decodeFormConditions(item.visible_when);
      if (when)
          base.when = when;
      const key = text(item.param);
      const mapsTo = text(item.maps_to);
      const savesTo = mapsTo && SAVES_TO_FIELD.test(mapsTo) ? { saves_to: `project.cf.${mapsTo}` } : {};
      if (kind === "content") {
          const { label: _label, ...rest } = base;
          return { ...rest, kind: "say", text: String(item.body ?? "").trim(), ...(text(item.heading) ? { heading: text(item.heading) } : {}), ...(text(item.image_url) ? { image: text(item.image_url) } : {}) };
      }
      if (kind === "contact") {
          return { ...base, kind: "contact_details", key, required: Boolean(item.required), ...(item.fields ? { fields: item.fields } : {}), ...savesTo };
      }
      if (kind === "consent")
          return { ...base, kind: "consent", key, sms_opt_in: item.sms_opt_in === true, required: true, ...savesTo };
      if (kind === "appointment") {
          return { ...base, kind: "appointment", key, required: Boolean(item.required), preset_id: text(item.preset_id),
              ...(item.min_notice_hours !== undefined ? { min_notice_hours: item.min_notice_hours } : {}), ...(item.horizon_days !== undefined ? { horizon_days: item.horizon_days } : {}), ...savesTo };
      }
      if (kind === "property_measurement") {
          return { ...base, kind: "property_measurement", key, source: text(item.source), ...(text(item.address_param) ? { address_key: text(item.address_param) } : {}) };
      }
      const input = ASK_INPUT[kind] || "text";
      const ask = { ...base, kind: "ask", key, input, required: Boolean(item.required), placeholder: text(item.placeholder), ...savesTo };
      if (input === "select" || input === "multi") {
          ask.options = options(item);
          ask.display = text(item.style) || "cards";
      }
      if (input === "number") {
          if (typeof item.min === "number")
              ask.min = item.min;
          if (typeof item.max === "number")
              ask.max = item.max;
          if (text(item.unit))
              ask.unit = text(item.unit);
      }
      return ask;
  }
  /** The `public_page` style's params: a form's presentation, one for one. */
  function formStyleParams(presentation) {
      const value = object(presentation), style = object(value.style), success = object(value.success);
      const pick = (from, keys) => Object.fromEntries(keys.filter((key) => from[key] !== undefined).map((key) => [key, from[key]]));
      return {
          ...pick(value, ["headline", "subheadline", "start_label", "next_label", "back_label", "submit_label", "fine_print", "layout", "progress"]),
          ...pick(style, ["header", "corners", "use_company_colors", "primary_color", "text_color", "background_color", "use_company_font", "font_family", "logo_enabled", "logo_url"]),
          success: pick(success, ["title", "body", "cta_label", "cta_url"])
      };
  }
  function decodeForm(stored, options = {}) {
      const definition = object(stored);
      const storedSteps = array(definition.steps).map(object);
      const steps = storedSteps.map((step, index) => {
          const blocks = array(step.items).map(decodeItem);
          const own = decodeFormConditions(step.visible_when);
          // A form never shows a step with nothing on it: when every block has a condition, one of them must hold.
          const some = blocks.length && blocks.every((block) => block.when) ? { match: "any", rules: blocks.map((block) => block.when) } : blocks.length ? undefined : NEVER;
          const when = own && some ? { match: "all", rules: [own, some] } : own || some;
          return { id: text(step.id), title: text(step.title), ...(text(step.description) ? { subtitle: text(step.description) } : {}), ...(when ? { when } : {}),
              blocks, next: storedSteps[index + 1] ? text(storedSteps[index + 1].id) : null };
      });
      const primary = text(object(object(definition.presentation).style).primary_color);
      return {
          schema_version: 2,
          name: text(options.name) || "Form",
          description: "",
          icon: "fa-file-lines",
          color: /^#[0-9a-fA-F]{6}$/.test(primary) ? primary : "#2563eb",
          kind: "workflow",
          audience: "public",
          style: { id: "public_page", params: formStyleParams(definition.presentation) },
          start: steps[0]?.id || "start",
          steps,
          outcomes: [],
          ...(definition.calculation && options.module?.id ? { produces: { module: { id: options.module.id }, title: "estimate" } } : {}),
          entry: {},
          metadata: { decoded_from: { key: "form", version: 1, decoder: FORM_V1_DECODER },
              ...(text(definition.template) ? { template_id: text(definition.template) } : {}),
              ...(options.module?.id ? { module: { id: options.module.id, ...(options.module.version ? { version: options.module.version } : {}) } } : {}),
              ...(definition.calculation ? { estimate: true } : {}) }
      };
  }
  /**
   * The flow a visitor's browser plays: the decoded flow less what stays on the server (an appointment's type and
   * notice, where answers are saved). The public response never includes project or staff data.
   */
  function publicFlowView(flow) {
      const strip = (block) => {
          const { saves_to: _saves, preset_id: _preset, min_notice_hours: _notice, ...rest } = block;
          return rest;
      };
      const { produces: _produces, metadata, ...rest } = flow;
      const { module: _module, ...meta } = object(metadata);
      return { ...rest, metadata: meta, steps: array(flow.steps).map(object).map((step) => ({ ...step, blocks: array(step.blocks).map(object).map(strip) })) };
  }
  /** A form definition as the flow a visitor's browser plays. */
  root.FirstMateFormAsFlow = Object.freeze({ decode: decodeForm, view: (definition, name) => publicFlowView(decodeForm(definition, { name })) });
})(typeof window !== 'undefined' ? window : globalThis);
