/**
 * The views companies were given before the defaults were library entries (GP-774): what each was called and the
 * fingerprint of what it listed (crm/defaults.ts viewFingerprint). A company's copy that still matches was never changed
 * by anyone, so it goes, or follows its entry when one of that key is still shipped; any other copy is that company's
 * own view and stays. `pipeline_*` are the boards made one per pipeline. Nothing is ever added here.
 */
export const RETIRED_VIEWS: Record<string, { names: string[]; as: string[] }> = {
  new_leads: { names: ["New leads"], as: ["d47d72fbd3a6"] },
  pipeline: { names: ["Pipeline"], as: ["f3f78ef71556"] },
  lead_pipeline: { names: ["Lead pipeline"], as: ["f3f78ef71556"] },
  dashboard: { names: ["Dashboard"], as: ["4a7d1c707005"] },
  follow_ups_due: { names: ["Follow-ups due", "To-dos due"], as: ["7abb962c87ca"] },
  upcoming_appointments: { names: ["Upcoming appointments"], as: ["3d2331ed8323"] },
  unconfirmed_soon: { names: ["Unconfirmed in the next 2 days"], as: ["5f624c3a23ff"] },
  stale_leads: { names: ["Gone quiet"], as: ["757547f69588"] },
  won_recently: { names: ["Won in the last 30 days"], as: ["e9ee57d32236"] },
  lost_recently: { names: ["Lost in the last 30 days"], as: ["c8180a9cf48d"] },
  all_contacts: { names: ["All contacts"], as: ["913eae2b32aa"] },
  customers: { names: ["Customers"], as: ["ffee16623250"] },
  referral_partners: { names: ["Referral partners", "Who sent you leads"], as: ["04d077e4d54f"] },
  referral_partner_board: { names: ["Referral partners"], as: ["9f6f4631621e"] },
  projects_map: { names: ["Projects map", "Project map"], as: ["14518ea807f9"] },
  project_stages: { names: ["Project stages"], as: ["14518ea807f9"] },
  project_tiles: { names: ["Project tiles"], as: ["9bb7bdf9959f"] },
  contact_list: { names: ["Contact list"], as: ["6b0f9e6bf54c"] },
  contact_tiles: { names: ["Contact tiles"], as: ["6b0f9e6bf54c"] },
  my_projects: { names: ["My Projects"], as: ["14518ea807f9"] },
  my_contacts: { names: ["My Contacts"], as: ["6b0f9e6bf54c"] },
  roofing_claims_open: { names: ["Open claims"], as: ["f8ffdff2b4c2"] },
  assistant: { names: ["Assistant"], as: ["6118b280cd00"] },
  "pipeline_*": { names: [], as: ["d4ad1c470712"] }
};

/** A default that takes the place of a retired one: a company that kept its own copy of that one is not given a second. */
export const TAKES_PLACE_OF: Record<string, string> = { company_dashboard: "dashboard" };
