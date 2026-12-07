import type { HowToEntry } from "../types.js";

// Roles are People › Roles (workforce/access.ts); adding one and giving it to people are published actions
// (workforce/role-publication.ts, GP-590), exercised in tests/workforce-role-publication.test.ts.
export const addAccessRole: HowToEntry = {
  id: "add_access_role",
  title: "Give work to a role, or add the role when there is none",
  use_when: "Work (a to-do, an assignment, an automation) should go to a kind of person (\"the manager\", \"whoever does warranty\") and you need to know which roles exist, or the role they name is not in the organization",
  keywords: ["role", "roles", "manager", "general manager", "who should", "assign", "owner", "responsible", "add a role", "new role", "team", "person"],
  steps: [
    {
      title: "Read the roles and people there are",
      detail: "platform_invoke workforce.departments.read {} returns roles [{ id, name }], users [{ id, name, role_ids }], resource_groups and departments. Offer only these when you ask who should do something (suggest_replies with real role or people names, plus \"A specific person\"). Never offer a role, team or field that is not in the list. No roles in the answer means the person cannot manage People: offer people or departments they named, or leave it unassigned.",
      refs: { actions: ["workforce.departments.read"], tools: ["platform_invoke"] }
    },
    {
      title: "Match what they named",
      detail: "Match by meaning, not spelling: \"manager\" may be Manager, Office Manager or Sales Manager. One clear match: use it. Several: ask which (suggest_replies with those names). A person's name: use their user id."
    },
    {
      title: "None fits: say so and offer both ways",
      detail: "Say there is no such role yet, e.g. \"I don't see a Manager role in your company. I can add one, or tell me who your manager is and I'll give it to them directly.\" suggest_replies [\"Add a Manager role\", \"Give it to a person\"]. Adding a role needs permission to manage people's permissions; without it, offer only the person."
    },
    {
      title: "Add the role",
      detail: "Ask what the role may do: start like an existing role (offer two or three close ones from the list) or only receive work (no permissions). Then platform_invoke workforce.roles.add { name, description?, like_role_id? }. A role of that name already there comes back with existed: true; use it. It is refused if it would grant a permission the person lacks.",
      refs: { actions: ["workforce.roles.add"], tools: ["platform_invoke"] }
    },
    {
      title: "Give the role to people",
      detail: "Ask who holds it (\"Who are your managers?\"), find them in users, and platform_invoke workforce.users.roles.add { role_id, user_ids }. Their other roles stay. Nobody can give themselves a role: if they name themselves, say they can do it in People or ask another administrator. Someone not in the company yet is added first with workforce.users.add.",
      refs: { actions: ["workforce.users.roles.add", "workforce.users.add"], tools: ["platform_invoke"] }
    },
    {
      title: "Finish the work you were doing",
      detail: "Give the work to the role or person you settled on: a one-off to-do with create_task (assigned_user_ids, people only), or in an automation work.createTodo.v1 with assigned_role_ids [role id] or assigned_user_ids. A role reaches whoever holds it now and later; a person reaches only them.",
      refs: { automations: ["work.createTodo.v1"] }
    }
  ],
  notes: [
    "Never invent a role, team or \"project owner\" as a choice: a project has no owner a to-do can go to. Choices come from step 1.",
    "Which apps a role shows is App experience (People › App experience), not the role's permissions; like_role_id copies its app defaults too."
  ]
};
