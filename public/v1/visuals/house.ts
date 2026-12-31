import { exteriorModelProjection } from "../firstmeasure/exterior_model.js";
import { isCustomerFullHouse } from "../firstmeasure/full_house_workflow.js";
import { readDocument } from "../platform/storage.js";
import { linkedReport, reportHeldForRelease } from "../platform/publication/firstmeasure-datasets.js";
import { reportEdgeTypes } from "../platform/widgets/roof-classifications.js";
import { houseSchema, type HouseModel } from "./schemas.js";

/**
 * A project's own FirstMeasure model in the one house shape every set is laid on (schemas.ts `houseSchema`): the report's
 * faces, its own edge types, and its walls and openings when the whole outside was measured. Feet, x east, y north, z up.
 */
type P3 = [number, number, number];
type Obj = Record<string, unknown>;
type Edge = HouseModel["edges"][number];
const obj = (value: unknown): Obj => value && typeof value === "object" && !Array.isArray(value) ? value as Obj : {};
const FT = 3.28084;
/** Feet to a hundredth: an eighth of an inch, and a small answer. */
const round = (p: P3): P3 => p.map((v) => Math.round(v * 100) / 100) as P3;

const EDGE: Record<string, Edge["type"]> = {
  EAVE: "eave", RAKE: "rake", RIDGE: "ridge", HIP: "hip", VALLEY: "valley", PARAPET: "parapet", TRANS: "transition", TRANSITION: "transition",
  HEAD_WALL: "wall_head", HEADWALL: "wall_head", SIDE_WALL: "wall_side", SIDEWALL: "wall_side", STEPFLASH: "wall_side",
  CHIMNEY_BACK: "chimney", CHIMNEY_EDGE: "chimney", CHIMNEY_FRONT: "chimney", SKYLIGHT: "skylight"
};
const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const list = (value: string | undefined) => (value || "").split(",").map((entry) => entry.trim()).filter(Boolean);

/**
 * A slope is a plane. In reports written before FM-405 a corner of a lower roof could take the height of the roof above it,
 * and the slope rose into a sliver: the corner goes back to the plane the others agree on (roof-viewer.js facePlaneHeights).
 */
export function planeHeights(ring: P3[], pitch: number | null, own: boolean[] = []): number[] | null {
  const n = ring.length, near = .5, off = (plane: P3, p: P3) => plane[0] * p[0] + plane[1] * p[1] + plane[2] - p[2], rise = (plane: P3) => Math.hypot(plane[0], plane[1]) * 12;
  const planes: P3[] = pitch === 0 ? [...new Set(ring.map((p) => p[2]))].map((z) => [0, 0, z]) : [];
  if (n <= 24) for (let i = 0; i < n; i += 1) for (let j = i + 1; j < n; j += 1) for (let k = j + 1; k < n; k += 1) {
    const [a, b, c] = [ring[i]!, ring[j]!, ring[k]!], d = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(d) < 1e-6) continue;
    const x = ((b[2] - a[2]) * (c[1] - a[1]) - (c[2] - a[2]) * (b[1] - a[1])) / d, y = ((b[0] - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (b[2] - a[2])) / d;
    planes.push([x, y, a[2] - x * a[0] - y * a[1]]);
  }
  let best: { plane: P3; count: number; mine: number; moved: number } | null = null;
  for (const plane of planes) {
    if (pitch !== null && Math.abs(rise(plane) - pitch) > 1.5) continue;
    const gaps = ring.map((p) => Math.abs(off(plane, p))), count = gaps.filter((gap) => gap <= near).length, mine = pitch === 0 ? gaps.filter((gap, i) => own[i] && gap <= near).length : 0, moved = gaps.reduce((sum, gap) => sum + (gap > near ? gap : 0), 0);
    if (!best || mine > best.mine || (mine === best.mine && (count > best.count || (count === best.count && moved < best.moved)))) best = { plane, count, mine, moved };
  }
  if (!best || !ring.some((p) => Math.abs(off(best!.plane, p)) > 2) || (best.count * 2 <= n && best.mine < 2)) return null;
  return ring.map((p) => Math.abs(off(best!.plane, p)) > near ? best!.plane[0] * p[0] + best!.plane[1] * p[1] + best!.plane[2] : p[2]);
}

/** model_data.xml's slopes with their holes and edges. `types`: the report's own line types (reportEdgeTypes). */
export function roofFromXml(xml: string, types: Array<{ path: string; type: string }> = []): Pick<HouseModel, "faces" | "edges"> {
  const said = new Map(types.map((edge) => [edge.path.split(",").map((id) => id.trim()).sort().join(","), edge.type]));
  const faces: HouseModel["faces"] = [], edges: Edge[] = [], read: Array<{ id: string; ids: string[]; points: P3[]; pitch: number | null; rings: string[][]; kinds: Map<string, Edge["type"]>; at: Map<string, P3> }> = [];
  for (const [roofIndex, roof] of xml.split(/<ROOF\s/).slice(1).entries()) {
    const at = new Map<string, P3>(), lines = new Map<string, { ids: string[]; type: string }>();
    for (const tag of roof.match(/<POINT\b[^>]*>/g) || []) { const p = list(attribute(tag, "data")).map(Number), id = attribute(tag, "id"); if (id && p.length === 3 && p.every(Number.isFinite)) at.set(id, p as P3); }
    for (const tag of roof.match(/<LINE\b[^>]*>/g) || []) { const ids = list(attribute(tag, "path")), id = attribute(tag, "id"); if (id && ids.length === 2 && ids.every((point) => at.has(point))) lines.set(id, { ids, type: said.get([...ids].sort().join(",")) || String(attribute(tag, "type") || "").toUpperCase() }); }
    const records = [...roof.matchAll(/<FACE\b([^>]*)>\s*<POLYGON\b([^>]*?)\/?>/g)].map((match) => ({ face: ` ${match[1]}`, polygon: ` ${match[2]}` }));
    /** Round the outline, whichever way each line was saved. */
    const walk = (polygon: string) => {
      const sides = list(attribute(polygon, "path")).map((id) => lines.get(id));
      if (sides.length < 3 || sides.some((side) => !side)) return null;
      const left = sides.slice(1) as Array<{ ids: string[] }>, path = [...sides[0]!.ids];
      while (left.length) { const end = path[path.length - 1]!, i = left.findIndex((side) => side.ids.includes(end)); if (i < 0) return null; const [side] = left.splice(i, 1); path.push(side!.ids[0] === end ? side!.ids[1]! : side!.ids[0]!); }
      return path[0] === path[path.length - 1] ? path.slice(0, -1) : null;
    };
    for (const record of records) {
      if ((attribute(record.face, "type") || "ROOF").toUpperCase() !== "ROOF") continue;
      const outline = walk(record.polygon); if (!outline) continue;
      const kinds = new Map<string, Edge["type"]>(), note = (polygon: string, hole: boolean) => { for (const id of list(attribute(polygon, "path"))) { const line = lines.get(id); if (line) kinds.set([...line.ids].sort().join(","), hole && !["SKYLIGHT"].includes(line.type) ? "chimney" : EDGE[line.type] || "other"); } };
      note(record.polygon, false);
      const holes = list(attribute(record.face, "children")).flatMap((child) => {
        const found = records.find((entry) => attribute(entry.face, "id") === child), ring = found && (attribute(found.face, "type") || "").toUpperCase() === "WALLPENETRATION" ? walk(found.polygon) : null;
        if (ring) note(found!.polygon, true);
        return ring ? [ring] : [];
      });
      const pitch = Number(attribute(record.polygon, "pitch"));
      read.push({ id: `r${roofIndex}_${attribute(record.face, "id") || read.length}`, ids: outline, points: outline.map((id) => at.get(id)!), pitch: attribute(record.polygon, "pitch") && Number.isFinite(pitch) ? pitch : null, rings: holes, kinds, at });
    }
  }
  const used = new Map<string, number>(), spot = (p: P3) => p.join();
  for (const face of read) for (const p of new Set(face.points.map(spot))) used.set(p, (used.get(p) || 0) + 1);
  const met = new Map<string, number>(); for (const face of read) face.points.forEach((p, i) => { const side = [spot(p), spot(face.points[(i + 1) % face.points.length]!)].sort().join("|"); met.set(side, (met.get(side) || 0) + 1); });
  const shared = new Set([...met].flatMap(([side, count]) => count > 1 ? [side] : []));
  for (const face of read) {
    const found = planeHeights(face.points, face.pitch, face.points.map((p) => (used.get(spot(p)) || 0) <= 1));
    // A ridge, hip or valley is where two slopes meet: neither leaves it, whatever pitch was written down for one of them.
    const held = found && face.ids.some((id, i) => { const next = (i + 1) % face.ids.length, kind = face.kinds.get([id, face.ids[next]!].sort().join(",")); return ["ridge", "hip", "valley"].includes(kind || "") && [i, next].some((at) => Math.abs(found[at]! - face.points[at]![2]) > .05) && shared.has([spot(face.points[i]!), spot(face.points[next]!)].sort().join("|")); });
    const heights = held ? null : found;
    const ring = face.points.map((p, i) => round(heights ? [p[0], p[1], heights[i]!] : p)), holes = face.rings.map((ids) => ids.map((id) => round(face.at.get(id)!)));
    faces.push({ id: face.id, ring, ...(holes.length ? { holes } : {}) });
    for (const [ids, points] of [[face.ids, ring] as const, ...face.rings.map((ids, i) => [ids, holes[i]!] as const)]) ids.forEach((id, i) => { const next = (i + 1) % ids.length; edges.push({ face: face.id, type: face.kinds.get([id, ids[next]!].sort().join(",")) || "other", a: points[i]!, b: points[next]! }); });
  }
  return { faces, edges };
}

type Exterior = NonNullable<ReturnType<typeof exteriorModelProjection>>;
const OPENING: Record<string, HouseModel["openings"][number]["type"]> = { window: "window", door: "door", garage: "garage", garageDoor: "garage", "garage-door": "garage", vent: "vent", gableVent: "vent", "gable-vent": "vent" };
/** The whole outside was measured: its walls and openings (saved in metres, y to the south) brought to the roof's feet. */
function wallsFromExterior(model: Exterior, roof: Pick<HouseModel, "faces" | "edges">): Pick<HouseModel, "faces" | "edges" | "walls" | "openings"> {
  const surfaces = model.roof.flatMap((face) => face!.points), source = surfaces.length ? surfaces : model.walls.flatMap((wall) => wall.points), known = roof.faces.flatMap((face) => face.ring);
  const box = (points: P3[]) => [0, 1, 2].map((i) => [Math.min(...points.map((p) => p[i]!)), Math.max(...points.map((p) => p[i]!))] as const), m = box(source), mid = (side: readonly [number, number]) => (side[0] + side[1]) / 2;
  const frame = (origin: P3, sign: number) => (p: P3): P3 => [(p[0] - mid(m[0]!)) * FT + origin[0], sign * (p[1] - mid(m[1]!)) * FT + origin[1], (p[2] - m[2]![0]) * FT + origin[2]];
  let place = frame([0, 0, 0], -1), same = false;
  if (known.length && surfaces.length) {
    const x = box(known), origin: P3 = [mid(x[0]!), mid(x[1]!), x[2]![0]], sample = surfaces.filter((_, i) => i % Math.max(1, Math.floor(surfaces.length / 40)) === 0);
    for (const sign of [-1, 1]) { const next = frame(origin, sign), gap = sample.reduce((sum, p) => { const q = next(p); return sum + Math.min(...known.map((r) => Math.hypot(r[0] - q[0], r[1] - q[1], r[2] - q[2]))); }, 0) / sample.length; if (gap < .5) { place = next; same = true; break; } }
  }
  const at = (ring: P3[]) => ring.map((p) => round(place(p))), openings: HouseModel["openings"] = [];
  const walls = model.walls.map((wall, index) => {
    const id = `w${index}`;
    wall.openings.forEach((opening, i) => openings.push({ id: `${id}_${i}`, wall: id, type: OPENING[opening.type] || "other", ring: at(opening.points) }));
    return { id, ring: at(wall.points), ...(wall.holes.length ? { holes: wall.holes.map(at) } : {}), ...(wall.chimney ? { label: "chimney" } : {}) };
  });
  if (same || !model.roof.length) return { ...roof, walls, openings };
  // Another roof than the XML's: the exterior report's own, with the kinds its lines were saved under.
  const faces = model.roof.map((face, index) => ({ id: `f${index}`, ring: at(face!.points), ...(face!.holes.length ? { holes: face!.holes.map(at) } : {}) }));
  const lines = (model.sourceRoof?.connections || []).flatMap((line) => { const type = EDGE[line.type.toUpperCase().replace(/[\s-]+/g, "_")]; return type ? [{ type, a: place(model.sourceRoof!.points[line.startIdx]!), b: place(model.sourceRoof!.points[line.endIdx]!) }] : []; });
  const close = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < .3;
  const edges = !lines.length ? [] : faces.flatMap((face) => face.ring.map((a, i): Edge => { const b = face.ring[(i + 1) % face.ring.length]!; return { face: face.id, type: lines.find((line) => (close(line.a, a) && close(line.b, b)) || (close(line.a, b) && close(line.b, a)))?.type || "other", a, b }; }));
  return { faces, edges, walls, openings };
}

/** How far a slope's corners are from lying in one plane, in feet. */
export function bent(ring: P3[]): number {
  const n = [0, 0, 0], mid = [0, 1, 2].map((i) => ring.reduce((sum, p) => sum + p[i]!, 0) / ring.length);
  ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]!; n[0]! += (a[1] - b[1]) * (a[2] + b[2]); n[1]! += (a[2] - b[2]) * (a[0] + b[0]); n[2]! += (a[0] - b[0]) * (a[1] + b[1]); });
  const long = Math.hypot(...n) || 1;
  return Math.max(...ring.map((p) => Math.abs(p.reduce((sum, v, i) => sum + (v - mid[i]!) * n[i]!, 0) / long)));
}

/** A finished report as a house. Null when it holds no roof to draw. */
export function houseFromReport(report: { xml: string; pdfState: unknown; metadata?: unknown; exterior?: boolean }): HouseModel | null {
  const roof = report.xml ? roofFromXml(report.xml, reportEdgeTypes(report.pdfState, report.xml)) : { faces: [], edges: [] };
  const model = report.exterior ? exteriorModelProjection(obj(obj(report.pdfState).exteriorReport), report.metadata) : null;
  const whole = model ? wallsFromExterior(model, roof) : { ...roof, walls: [], openings: [] };
  // Some old reports hold corners at heights no roof has. No picture is better than a broken one.
  if (!whole.faces.length || whole.faces.some((face) => bent(face.ring) > 5)) return null;
  // Heights from the ground, and the house in the middle, so a view saved on one home suits another.
  const points = whole.faces.flatMap((face) => face.ring), low = whole.walls.length ? Math.min(...whole.walls.flatMap((wall) => wall.ring.map((p) => p[2]))) : Math.min(...points.map((p) => p[2])) - 9.5;
  const x = (Math.min(...points.map((p) => p[0])) + Math.max(...points.map((p) => p[0]))) / 2, y = (Math.min(...points.map((p) => p[1])) + Math.max(...points.map((p) => p[1]))) / 2, move = (p: P3): P3 => round([p[0] - x, p[1] - y, p[2] - low]);
  const moved = <T extends { ring: P3[]; holes?: P3[][] }>(item: T): T => ({ ...item, ring: item.ring.map(move), ...(item.holes ? { holes: item.holes.map((hole) => hole.map(move)) } : {}) });
  const parsed = houseSchema.safeParse({ faces: whole.faces.map(moved), edges: whole.edges.map((edge) => ({ ...edge, a: move(edge.a), b: move(edge.b) })), walls: whole.walls.map(moved), openings: whole.openings.map(moved), ground: 0 });
  return parsed.success ? parsed.data : null;
}

const kept = new Map<string, HouseModel | null>();
/**
 * Null when the project has no finished report, or one that belongs to another organization. The caller has checked that
 * whoever asks may see the project; a presentation's customer sees the model through the presentation only.
 */
export async function projectHouse(orgId: string, projectId: string): Promise<HouseModel | null> {
  const project = await readDocument(orgId, "projects", projectId), reportId = linkedReport(obj(project.data));
  if (!reportId) return null;
  const storage = await import("../firstmeasure/storage.js"), manifest = await storage.readManifest(reportId);
  if (String(obj(manifest.organization_ref).id || "") !== orgId || String(manifest.status || "").toLowerCase() !== "completed" || reportHeldForRelease(manifest)) return null;
  const key = `${orgId}:${reportId}:${String(manifest.updated_at || manifest.completed_at || "")}`;
  if (kept.has(key)) return kept.get(key)!;
  const exterior = isCustomerFullHouse(manifest as unknown as Obj);
  const [pdfState, xml, metadata] = await Promise.all([storage.readPdfState(reportId), storage.readStoredXml(reportId).then((file) => file.content.toString("utf8"), () => ""), exterior ? storage.readAppMetadata(reportId).catch(() => ({})) : {}]);
  const house = houseFromReport({ xml, pdfState, metadata, exterior });
  if (kept.size > 200) kept.delete(kept.keys().next().value!);
  kept.set(key, house);
  return house;
}
