// The visit workflow a visit with no board workflow got before the defaults became config library data (crew_api.ts
// resolveVisitWorkflow up to 2026-12-07), kept verbatim so tests can check the library entries give exactly the same.
type JsonObject = Record<string, any>;
const cleanText = (value: unknown) => String(value ?? "").trim();
const asObject = (value: unknown): JsonObject => value && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : {};
export function beforeDefaultVisitWorkflow(event: JsonObject): JsonObject {
  const eventType = cleanText(event.event_type_default_id || event.type_id || event.kind).toLowerCase();
  const salesVisit = ["sales", "estimate", "consultation"].some((token) => eventType.includes(token));
  const texts = asObject(asObject(event.appointment_configuration).customer_texts);
  const onMyWayText = texts.on_my_way !== false;
  const commonSteps: JsonObject[] = [
    {
      id: "en_route",
      title: "On my way",
      navigation_title: "En route",
      kind: "status",
      description: "Let the customer know you are headed to the appointment.",
      action: {
        label: "I'm on my way",
        transition: "en_route",
        ...(onMyWayText ? { notify: { channel: "sms", message: "Hi {{customer.name}}, {{technician.name}} is on the way to your appointment at {{project.address}}." } } : {})
      }
    },
    {
      id: "arrived",
      title: "Arrive",
      navigation_title: "Arrived",
      kind: "status",
      description: "Confirm that you have arrived and are ready to begin.",
      action: { label: "I've arrived", transition: "arrived" }
    }
  ];
  const steps = salesVisit
    ? [
        ...commonSteps,
        { id: "proposal", title: "Prepare the customer workflow", navigation_title: "Proposal", kind: "workflow", description: "Build or open the proposal, selections, payment, and authorization for this visit.", target_tab: "crew_signatures" },
        {
          id: "outcome", title: "Record the visit outcome", navigation_title: "Outcome", kind: "outcome", description: "Choose what needs to happen after this appointment.",
          actions: [
            { id: "sold", label: "Sold — work authorized", transition: "sold", icon: "fa-circle-check", tone: "success" },
            { id: "follow_up", label: "Follow-up needed", transition: "follow_up", icon: "fa-phone", tone: "warning" },
            { id: "no_sale", label: "No sale", transition: "no_sale", icon: "fa-circle-xmark", tone: "neutral" }
          ]
        },
        { id: "follow_up", title: "Customer follow-up", navigation_title: "Follow-up", kind: "follow_up", description: "This follow-up stays here until it is completed from your assigned to-do list.", when: { step_id: "outcome", action_ids: ["follow_up"] } },
        { id: "finish", title: "Finish the visit", navigation_title: "Done", kind: "complete", description: "Close the appointment after its customer workflow and next steps are recorded.", action: { label: "Complete visit", transition: "completed" } }
      ]
    : [
        ...commonSteps,
        { id: "work", title: "Complete the on-site work", navigation_title: "Work", kind: "status", description: "Complete the work planned for this visit.", action: { label: "Work complete", transition: "work_completed" } },
        { id: "payment", title: "Collect payment", navigation_title: "Payment", kind: "payment", description: "Collect any balance due for this visit.", target_tab: "crew_payments", requires: "payment_due" },
        { id: "signoff", title: "Customer sign-off", navigation_title: "Sign", kind: "workflow", description: "Complete any required customer signature or closeout workflow.", target_tab: "crew_signatures", requires: "workflows" },
        { id: "finish", title: "Finish the visit", navigation_title: "Done", kind: "complete", description: "Close the visit after all required work is finished.", action: { label: "Complete visit", transition: "completed" } }
      ];
  return {
    id: salesVisit ? "default_sales_visit" : "default_field_visit",
    title: salesVisit ? "Sales Visit" : "Project Visit",
    generated_default: true,
    event_types: eventType ? [eventType] : [],
    steps
  };
}
