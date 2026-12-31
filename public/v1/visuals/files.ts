/**
 * 3D files (.glb) a scene can be. One file holds everything it needs: anything that would make a page ask another address,
 * or needs a reader we do not have, is refused before it is kept. `parts` names a scene's parts by these meshes.
 */
export const GLB_TYPE = "model/gltf-binary";
const MAX_CORNERS = 1_500_000;
/** What the reader on the page understands (libraries/visuals/vendor/three-r128-gltf.min.js). */
const KNOWN = new Set(["KHR_materials_unlit", "KHR_materials_clearcoat", "KHR_materials_transmission", "KHR_materials_pbrSpecularGlossiness", "KHR_texture_transform", "KHR_mesh_quantization", "KHR_lights_punctual"]);
type Json = Record<string, unknown>;
const list = (value: unknown): Json[] => Array.isArray(value) ? value.filter((entry): entry is Json => !!entry && typeof entry === "object") : [];

export const isGlb = (bytes: Buffer) => bytes.length >= 20 && bytes.readUInt32LE(0) === 0x46546c67;
/** What is in it, or in one sentence why it cannot be used. */
export function readGlb(bytes: Buffer): { problem: string } | { problem: ""; names: string[] } {
  const no = (problem: string) => ({ problem });
  if (!isGlb(bytes) || bytes.readUInt32LE(4) !== 2) return no("This is not a .glb file.");
  const length = bytes.readUInt32LE(12);
  if (bytes.readUInt32LE(8) !== bytes.length || bytes.readUInt32LE(16) !== 0x4e4f534a || 20 + length > bytes.length) return no("This .glb file is not complete.");
  let json: Json;
  try { json = JSON.parse(bytes.subarray(20, 20 + length).toString("utf8")) as Json; } catch { return no("This .glb file is not complete."); }
  if ([...list(json.buffers), ...list(json.images)].some((entry) => entry.uri !== undefined && !/^data:(image\/(png|jpeg|webp)|application\/octet-stream|application\/gltf-buffer);base64,/.test(String(entry.uri)))) return no("This 3D file needs other files. Save it as one .glb with its pictures inside.");
  if (list(json.images).some((image) => image.mimeType !== undefined && !["image/png", "image/jpeg", "image/webp"].includes(String(image.mimeType)))) return no("The pictures in a 3D file have to be PNG, JPEG or WebP.");
  const needs = (Array.isArray(json.extensionsRequired) ? json.extensionsRequired : []).map(String).filter((name) => !KNOWN.has(name));
  if (needs.length) return no("Save this 3D file without compression.");
  const accessors = list(json.accessors), corners = list(json.meshes).flatMap((mesh) => list(mesh.primitives)).reduce((sum, primitive) => sum + (Number(accessors[Number(primitive.indices ?? (primitive.attributes as Json | undefined)?.POSITION)]?.count) || 0), 0);
  if (!corners) return no("There is nothing in this 3D file.");
  if (corners > MAX_CORNERS) return no("This 3D file is too detailed to turn on a phone.");
  return { problem: "", names: [...new Set([...list(json.nodes), ...list(json.meshes)].map((entry) => String(entry.name || "")).filter(Boolean))].slice(0, 2000) };
}
