# polygon-clipping

`polygon-clipping.umd.min.js` is the pinned browser bundle of [polygon-clipping](https://github.com/mfogel/polygon-clipping)
0.15.7 (npm `polygon-clipping`, `dist/polygon-clipping.umd.min.js`, with splaytree bundled), distributed under the
accompanying MIT license. It defines the global `polygonClipping` (`union`, `intersection`, `difference`, `xor`).

Canvassing loads it in its manifest bundles: a territory outline being drawn leaves out the area other territories of
its kind already cover unless "Allow overlap" is on (`apps/canvassing/map-layer.js`, `clipOutline`, GP-640).

Bundle SHA-256: `7f8619e84a86ce8dd400c9b50430e9c8cf8f26027b19eeb479f109f5c1a9d688`.
