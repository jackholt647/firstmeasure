// The agent how-to index. One file per entry under ./entries; list each one
// here. Bodies are served by platform_how_to_search / platform_how_to_read in
// ../platform_tools.ts and never placed in a system prompt.

import { isCapabilityEnabled } from "../../platform/capabilities.js";
import type { HowToEntry, HowToStep } from "./types.js";
import { payForProjectRole } from "./entries/pay_for_project_role.js";
import { improveGenerationFromHistory } from "./entries/improve_generation_from_history.js";
import { setCompanyProfile } from "./entries/set_company_profile.js";
import { buildWorkflowWithButton } from "./entries/build_workflow_with_button.js";
import { takePersonSomewhere } from "./entries/take_person_somewhere.js";
import { quickbooksRecords } from "./entries/quickbooks_records.js";
import { makeListToWork } from "./entries/make_list_to_work.js";
import { arrangeProjectOverview } from "./entries/arrange_project_overview.js";
import { arrangeCrewJob } from "./entries/arrange_crew_job.js";
import { arrangeVisitStages } from "./entries/arrange_visit_stages.js";
import { showFlowAnswers } from "./entries/show_flow_answers.js";
import { setItemCalculation } from "./entries/set_item_calculation.js";
import { setUpSalesVisits } from "./entries/set_up_sales_visits.js";
import { addAccessRole } from "./entries/add_access_role.js";
import { fileReceiptsFromChat } from "./entries/file_receipts_from_chat.js";
import { connectOutsideAgent } from "./entries/connect_outside_agent.js";
import { makeMarketing } from "./entries/make_marketing.js";
import { presentationThatOpensUp } from "./entries/presentation_that_opens_up.js";
import { marketingDesignLooks } from "./entries/marketing_design_looks.js";
import { workCanvassing } from "./entries/work_canvassing.js";
import { workHailStorm } from "./entries/work_hail_storm.js";
import { checkTheForecast } from "./entries/check_the_forecast.js";
import { setAvailability } from "./entries/set_availability.js";
import { payrollRun } from "./entries/payroll_run.js";
import { getPaid } from "./entries/get_paid.js";
import { getPaidAfterLoan } from "./entries/get_paid_after_loan.js";
import { payBills } from "./entries/pay_bills.js";
import { giveMoneyBack } from "./entries/give_money_back.js";
import { moneyQuestions } from "./entries/money_questions.js";
import { approveTimeSheets } from "./entries/approve_time_sheets.js";
import { recordPaymentAlreadyMade } from "./entries/record_payment_already_made.js";
import { chartOrTableOnAPage } from "./entries/chart_or_table_on_a_page.js";
import { themeFromAPhoto } from "./entries/theme_from_a_photo.js";
import { formThatBranches } from "./entries/form_that_branches.js";
import { changeSomeonesPay } from "./entries/change_someones_pay.js";
import { workUnansweredMessages } from "./entries/work_unanswered_messages.js";
import { workCallList } from "./entries/work_call_list.js";
import { replanTheSchedule } from "./entries/replan_the_schedule.js";
import { sendFirstmateARequest } from "./entries/send_firstmate_a_request.js";

export type { HowToEntry, HowToRefs, HowToStep } from "./types.js";

export const HOW_TO_ENTRIES: HowToEntry[] = [
  payForProjectRole,
  improveGenerationFromHistory,
  setCompanyProfile,
  buildWorkflowWithButton,
  takePersonSomewhere,
  quickbooksRecords,
  makeListToWork,
  arrangeProjectOverview,
  arrangeCrewJob,
  arrangeVisitStages,
  showFlowAnswers,
  setItemCalculation,
  setUpSalesVisits,
  addAccessRole,
  fileReceiptsFromChat,
  connectOutsideAgent,
  workCanvassing,
  workHailStorm,
  checkTheForecast,
  makeMarketing,
  marketingDesignLooks,
  presentationThatOpensUp,
  setAvailability,
  payrollRun,
  approveTimeSheets,
  changeSomeonesPay,
  recordPaymentAlreadyMade,
  getPaid,
  getPaidAfterLoan,
  payBills,
  giveMoneyBack,
  moneyQuestions,
  chartOrTableOnAPage,
  themeFromAPhoto,
  formThatBranches,
  workUnansweredMessages,
  workCallList,
  replanTheSchedule,
  sendFirstmateARequest
];

const PLANNED_WARNING = "NOT BUILT YET. Do not attempt this step, do not substitute another feature for it, and tell the user it is not available yet.";

/** The entries for one organization: without those of features it has off. */
export async function howTosFor(orgId: string, entries: HowToEntry[] = HOW_TO_ENTRIES) {
  const on = await Promise.all(entries.map((entry) => !entry.capability || isCapabilityEnabled(orgId, entry.capability).catch(() => false)));
  return entries.filter((_entry, index) => on[index]);
}

const searchText = (entry: HowToEntry) => [entry.id, entry.title, entry.use_when, ...(entry.keywords || []), ...entry.steps.map((step) => step.title)].join(" ").toLowerCase();

/** Entries whose id, title, use-when line, keywords or step titles contain every word of the query. */
export function searchHowTos(query = "", entries: HowToEntry[] = HOW_TO_ENTRIES) {
  const words = String(query || "").toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => words.every((word) => searchText(entry).includes(word)));
}

export function howToEntry(id: string, entries: HowToEntry[] = HOW_TO_ENTRIES) {
  return entries.find((entry) => entry.id === String(id || "").trim()) || null;
}

export function howToSummary(entry: HowToEntry) {
  const planned = entry.steps.filter((step) => step.planned).length;
  return { id: entry.id, title: entry.title, use_when: entry.use_when, steps: entry.steps.length, ...(planned ? { planned_steps: planned } : {}) };
}

/** A step as an agent sees it: numbered, with a planned step labelled unavailable ahead of its text. */
export function presentHowToStep(step: HowToStep, index: number) {
  return {
    step: index + 1,
    title: step.title,
    ...(step.planned ? { status: "planned", unavailable: true, warning: PLANNED_WARNING, missing: step.planned } : { status: "available" }),
    detail: step.detail,
    ...(step.refs ? { refs: step.refs } : {})
  };
}

/** The only how-to text that belongs in a system prompt: one instruction and a line per entry. */
export function howToPromptIndex(entries: HowToEntry[] = HOW_TO_ENTRIES) {
  if (!entries.length) return "";
  return [
    "## How-to index",
    "These business tasks have a checked recipe. Before attempting one, call platform_how_to_read with its id and follow the steps; call platform_how_to_search when a request might match one. A step marked planned is not built: say so instead of improvising.",
    ...entries.map((entry) => `- ${entry.id}: ${entry.title}`)
  ].join("\n");
}
