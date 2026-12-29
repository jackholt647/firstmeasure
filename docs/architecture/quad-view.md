# FirstMeasure quad view

Start at `/v1/firstmeasure/quad` after signing in. Search your organization by address or open a project ID directly. Each row checks `?availability=1` on the protected project endpoint for a saved capture manifest.

Open `/v1/firstmeasure/projects/{projectId}/quad` with a signed-in FirstMeasure session that can read the project. Photography opens first. Select a direction label to enlarge that map. Switch to 3D tiles to open the saved render and its JPEGs. Both sources keep the selected building.

| GET query | Response |
| --- | --- |
| none or `?source=photo` | Four Google Maps satellite views using the editor’s pinned v3.64 |
| `?source=photo&image=north` | One interactive photograph in an HTML page. South, east and west work too. |
| `?source=tiles` | Full-window Google 3D viewer |
| `?image=all` | 2560 × 1920 JPEG with north and south above east and west |
| `?image=north`, `?image=south`, `?image=east`, `?image=west` | Corresponding 1280 × 960 JPEG |
| `?building=2&image=north` | The same side, aimed at the second pin of the project |
| `?show=2` | Viewer that starts on the second building |

The labels describe where the camera is. North looks south. Photography uses the project coordinates and the internal browser Maps key independently of saved tiles. It checks for Maps 3.64 and verifies tilt and direction before revealing each map. Coverage varies and Google may retire this version. The viewer never substitutes an overhead map or a mesh for missing photography.

The JPEG endpoints remain 45° renders from the existing Google 3D capture, centered on the surface under the capture anchor. The frame spans 64 meters horizontally. Opening the page never orders imagery or changes a report.

A project with several pins opens a viewer with a button for each building, numbered as the pins are, and one for the middle of the property. A building that the capture does not reach returns 404, an unknown number 400.

Use the same authenticated session for direct requests. Responses are private and marked no-store. Invalid image selectors return 400. Missing captures or a missing surface at the anchor return 404 on image requests. A renderer failure returns 502 and a busy renderer returns 503. Concurrent requests share work per project within one server process.

The server needs the same Chromium executable as PDF generation (FIRSTMEASURE_PDF_BROWSER) with WebGL support. Three.js and the Draco decoder load from the installed three package. Run `node --import tsx --test tests/quad.test.ts tests/route-access.test.ts` from public/v1.
