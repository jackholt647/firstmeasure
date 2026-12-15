/**
 * Settings of a person's whole app experience rather than of one app (GP-563, docs/architecture/app-experience.md,
 * "Experience options"): whether they arrange their own apps, which top-right buttons the project window shows
 * them by default, and whether the New button is their time clock (GP-565).
 *
 * They are not apps and not permissions. Every layer (role, group, department, person) stores them where it stores its
 * app settings, as the options of the entry `experience` (`{ experience: { options: { arrange_apps: false } } }`), and
 * they resolve exactly like an app's options: the default, then roles (any role turning one on is enough), then groups
 * and departments, then the person.
 */

/** The key the options are stored under in every layer's app settings. It is not an app id. */
export const EXPERIENCE_SETTINGS_ID = "experience";

/**
 * GP-641: the home app on each device, stored in the same entry's params: `{ experience: { params: { home: { mobile:
 * "portal.canvassing" } } } }`. Device type -> a portal tab app id; `""` says "no home: the first app in the left
 * column". It resolves person, then groups and departments, then roles (`resolveHomeApps` in workforce/access.ts) and
 * counts only for an app the person has on that device. It is not a permission.
 */
export const HOME_APP_PARAM = "home";

export type ExperienceOptionDefinition = {
  key: string;
  label: string;
  description: string;
  default: boolean;
};

/** The project window's built-in top-right buttons (`project-trays.js`), in the order they are drawn. */
export const PROJECT_WINDOW_BUTTONS = [
  { id: "notes", label: "Notes" },
  { id: "todo", label: "To Do" },
  { id: "messages", label: "Messages" },
  { id: "activity", label: "Activity" },
  { id: "agent", label: "Agent" }
] as const;

/** The option that says whether a project window button is shown by default. */
export const projectWindowButtonOption = (buttonId: string) => `project_button_${buttonId}`;

const EXPERIENCE_OPTIONS: ExperienceOptionDefinition[] = [
  {
    key: "arrange_apps",
    label: "Arrange own apps",
    description: "More apps in the left column and Edit view (+) in project and contact windows. Off, the person keeps the apps and buttons they are given, where they are given.",
    default: true
  },
  {
    // GP-565: only for someone whose Today time clock is on (`portal.crew_overview` option `time_clock`); with the
    // time clock off they keep New. Drawn by libraries/time-clock-button over the portal's New button.
    key: "new_button_time_clock",
    label: "New button: Clock in",
    description: "The New button is the time clock instead: Clock in, or Clock out with the shift's length and Take a break under it. Only for people whose Today time clock is on; everyone else keeps New.",
    default: false
  },
  ...PROJECT_WINDOW_BUTTONS.map(({ id, label }) => ({
    key: projectWindowButtonOption(id),
    label: `Project window: ${label}`,
    description: `Shows the ${label} button at the top right of the project window. Off, the button is not drawn unless the person turns it on in Edit view; its panel still opens when something asks for it.`,
    default: true
  }))
];

export function experienceOptionDefinitions(): ExperienceOptionDefinition[] {
  return EXPERIENCE_OPTIONS.map((option) => ({ ...option }));
}

/** The experience as the People › App experience grid lists it: one tile with no devices, only options. */
export function experienceCatalogEntry() {
  return {
    id: EXPERIENCE_SETTINGS_ID,
    title: "Experience",
    description: "Settings of the whole experience rather than of one app.",
    icon: "fa-sliders",
    surface: EXPERIENCE_SETTINGS_ID,
    order: 0,
    devices: [] as string[],
    default_visible: true,
    options: experienceOptionDefinitions()
  };
}
