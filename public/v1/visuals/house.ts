import type { HouseModel } from "./schemas.js";

/**
 * A project's own FirstMeasure model in the one house shape every set is laid on (schemas.ts `houseSchema`): the report's
 * faces, its own edge types, and its walls and openings when the whole outside was measured. Null when the project has no
 * finished report. The caller has checked that whoever asks may see the project; a presentation's customer sees the
 * model through the presentation only.
 */
export async function projectHouse(_orgId: string, _projectId: string): Promise<HouseModel | null> {
  // GP-801, "3D and layers": read model_data.xml with roof-lines' edge types, and the exterior model.
  return null;
}
