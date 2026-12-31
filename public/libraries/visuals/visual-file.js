/**
 * FMVisualFile: a 3D file (.glb) as a scene (docs/architecture/presentation-visuals.md, "3D files").
 *
 * The scene names its parts by the meshes they are made of. A part a layer lies on is drawn in the layer's material, at
 * its real size; everything else keeps the look the file came with. The file holds all it needs: one that asks for another
 * address is refused, here as well as where it is uploaded.
 */
(function (root) {
  'use strict';
  const T = root.THREE;
  const arr = (value) => (Array.isArray(value) ? value : []);
  const files = new Map();
  /** The description at the front of a .glb. */
  function describe(buffer) {
    const view = new DataView(buffer); if (buffer.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(16, true) !== 0x4e4f534a) throw new Error('This is not a .glb file.');
    return JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 20, view.getUint32(12, true))));
  }
  const outside = (json) => [...arr(json.buffers), ...arr(json.images)].some((entry) => typeof entry.uri === 'string' && !entry.uri.startsWith('data:'));
  function read(address) {
    if (!files.has(address)) {
      const asked = (async () => {
        const answer = await fetch(address, { credentials: 'same-origin' }); if (!answer.ok) throw new Error('The 3D file is no longer there.');
        const buffer = await answer.arrayBuffer(); if (outside(describe(buffer))) throw new Error('This 3D file needs other files.');
        return new Promise((resolve, reject) => new T.GLTFLoader().parse(buffer, '', resolve, () => reject(new Error('This 3D file could not be read.'))));
      })();
      asked.catch(() => files.delete(address)); files.set(address, asked);
    }
    return files.get(address);
  }
  async function open(shape, { Pile, mirror }) {
    const file = await read(shape.file), scale = new T.Matrix4().makeScale(shape.scale || 1, shape.scale || 1, shape.scale || 1), partOf = new Map(), pieces = [], made = [];
    Object.entries(shape.parts || {}).forEach(([part, names]) => names.forEach((name) => partOf.set(name, part)));
    file.scene.updateMatrixWorld(true);
    file.scene.traverse((mesh) => {
      if (!mesh.isMesh) return;
      // A mesh answers to its own name or to that of anything it stands in. The loader takes spaces and dots out of names.
      let part = ''; for (let node = mesh; node && !part; node = node.parent) part = partOf.get(node.userData?.name) || partOf.get(node.name) || [...partOf].find(([name]) => T.PropertyBinding.sanitizeNodeName(name) === node.name)?.[1] || '';
      const geometry = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone(); if (!geometry.attributes.normal) geometry.computeVertexNormals();
      geometry.applyMatrix4(new T.Matrix4().multiplyMatrices(scale, mesh.matrixWorld)); pieces.push({ part, geometry, material: mesh.material });
    });
    return {
      box: () => pieces.reduce((box, { geometry }) => { geometry.computeBoundingBox(); return box.union(geometry.boundingBox); }, new T.Box3()),
      parts: () => [...new Set(pieces.map((piece) => piece.part).filter(Boolean))],
      /** These parts as one pile, laid with a material at its real size: seen from above, the front or the side, whichever faces it most. */
      pile(wanted) {
        const pile = new Pile(); pile.up = 'y'; const ys = [];
        for (const { part, geometry } of pieces.filter((piece) => wanted.includes(piece.part))) {
          const at = geometry.attributes.position, n = geometry.attributes.normal; pile.mark({ part });
          for (let t = 0; t + 2 < at.count; t += 3) {
            const N = [0, 0, 0]; for (let c = 0; c < 3; c += 1) { N[0] += n.getX(t + c); N[1] += n.getY(t + c); N[2] += n.getZ(t + c); } const [x, y, z] = N.map(Math.abs);
            for (let v = t; v < t + 3; v += 1) { const p = [at.getX(v), at.getY(v), at.getZ(v)]; pile.at.push(...p); pile.n.push(n.getX(v), n.getY(v), n.getZ(v)); pile.uv.push(...(y >= x && y >= z ? [p[0], -p[2]] : x >= z ? [p[2] * -Math.sign(N[0] || 1), p[1]] : [p[0], p[1]])); pile.rise.push(0, 0, 0); pile.thick.push(0); pile.face.push(-1); ys.push(p[1]); }
          }
        }
        let low = Infinity, high = -Infinity; for (const y of ys) { low = Math.min(low, y); high = Math.max(high, y); } for (const y of ys) pile.lay.push((y - low) / (high - low || 1), (y - low) / (high - low || 1));
        return pile;
      },
      /** Everything no layer lies on, one mesh per look. */
      rest(covered) {
        return pieces.filter((piece) => !covered.has(piece.part)).map(({ part, geometry, material }) => {
          const look = (Array.isArray(material) ? material[0] : material).clone(); look.side = T.DoubleSide; if (look.metalness > .15 || look.roughness < .5) { look.envMap = mirror(); look.userData.mirror = true; look.envMapIntensity = .7; }
          const mesh = new T.Mesh(geometry.clone(), look); mesh.userData = { marks: [{ from: 0, data: part ? { part } : {} }] }; made.push(mesh); return mesh;
        });
      },
      close() { pieces.forEach((piece) => piece.geometry.dispose()); }
    };
  }
  root.FMVisualFile = { open, describe, outside };
})(typeof globalThis !== 'undefined' ? globalThis : this);
