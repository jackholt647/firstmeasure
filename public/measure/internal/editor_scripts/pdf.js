// Unit conversion is presentation-only; the US branch returns the original text verbatim.
function pdfMeasure(value, kind, legacy, withUnit = true) {
    const units = window.ReportUnits?.current();
    return units?.metric ? (withUnit ? units.quantity(value, kind) : units.number(value, kind)) : (units?.formatLegacy(legacy) ?? legacy);
}
function pdfAreaHeading(legacy) { return pdfLabel(window.ReportUnits?.current().metric ? legacy.replace(/Total Squares|Squares/gi, "Area (m²)") : legacy); }
function pdfUnit(kind, legacy) { return window.ReportUnits?.current().metric ? window.ReportUnits.current().unit(kind) : pdfLabel(legacy); }
function pdfMaterialKind(unit) { return ({SQ:'sq',SF:'sf',LF:'ft',FT:'ft',GAL:'gallon'})[String(unit).toUpperCase()]; }
function pdfMaterialUnit(unit) { const kind=pdfMaterialKind(unit); return kind ? pdfUnit(kind,unit) : unit; }
function pdfMaterialAmount(n,unit,legacy) { const kind=pdfMaterialKind(unit); return kind ? pdfMeasure(n,kind,legacy,false) : legacy; }
/** A roof pitch in the project's notation (1M8-255): 6/12, or 26.6° for degree projects; other text is unchanged. */
function pdfPitch(pitch, digits = 1) { return window.ReportUnits?.current?.()?.pitch?.(pitch, digits) ?? pitch; }
/* Montserrat has no Greek letters, and jsPDF prints nothing for a glyph its font lacks, so a Greek report lost its
   legend, page titles and most labels (FM-632). A report in Greek, or whose address is written in Greek, is set in
   Noto Sans (Latin, Greek and Cyrillic) instead; it is registered as the report's "Montserrat" family, so every
   setFont('Montserrat', ...) here and in exterior_pdf.js draws with it. */
function pdfReportFontFiles(language, texts = []) {
    const greek = /^el\b/i.test(String(language || '')) || texts.some(text => /[\u0370-\u03ff\u1f00-\u1fff]/.test(String(text || '')));
    return greek
        ? { regular: 'NotoSans-Regular.ttf', bold: 'NotoSans-Bold.ttf' }
        : { regular: 'Montserrat-Regular.ttf', bold: 'Montserrat-Bold.ttf' };
}
// Capitals in the report language: Greek capitals drop their accents (ΑΝΑΛΥΣΗ, not ΑΝΆΛΥΣΗ).
function pdfUpper(text) { return String(text).toLocaleUpperCase(window.ReportUnits?.current?.().language || 'en-US'); }
function pdfLabel(text, values = {}) { return window.ReportUnits?.current().label(text, values) ?? text.replace(/\{(\w+)\}/g, (all, key) => Object.hasOwn(values, key) ? String(values[key]) : all); }
// A line type's name in the report language. Look the name up itself: passed as a {value} it stays English (FM-390).
function pdfLineTypeLabel(typeId) { return pdfLabel(formatLineType(typeId)); }

/* pdf.js - Complete PDF Generation Logic & Helpers (DROP-IN REPLACEMENT)
   - Uses a single "Roof Diagram (Labels & Pitch)" page.
   - Supports editable label positions + leader lines via state.customLabels.
   - Cover page uses manualWastePct + manualTotalFacets.
   - Layer pages allow facet overrides and previews.
   - HYBRID: Uses improved Raycast Geometry + Original Text Label display.
   - STYLE: "X-Ray" View (Gray lines for hidden/all, Black lines for visible).
*/

window.PDF_DIAGRAM_FONT_SCALE = 1.0;
window.PDF_MEASUREMENT_FONT_SCALE = 1.0;

const PDF_FALLBACK_LINE_TYPES = {
  RIDGE:        { id: 'ridge',          color: '#FF0000', label: 'Ridge' },
  HIP:          { id: 'hip',            color: '#E67300', label: 'Hip' },
  VALLEY:       { id: 'valley',         color: '#800080', label: 'Valley' },
  RAKE:         { id: 'rake',           color: '#006400', label: 'Rake' },
  EAVE:         { id: 'eave',           color: '#FFD400', label: 'Eave' },
  HEAD_WALL:    { id: 'head_wall',      color: '#A0522D', label: 'Headwall Flashing' },
  SIDE_WALL:    { id: 'side_wall',      color: '#FF00FF', label: 'Sidewall Flashing' },
  TRANSITION:   { id: 'trans',          color: '#808080', label: 'Transition' },
  PARAPET:      { id: 'parapet',        color: '#5C2E0C', label: 'Parapet Wall' },
  PROTRUSION:   { id: 'protrusion',     color: '#589BA6', label: 'Protrusion' },
  CHIMNEY_BACK: { id: 'chimney_back',   color: '#00008B', label: 'Chimney Back Pan' },
  CHIMNEY_EDGE: { id: 'chimney_edge',   color: '#007bff', label: 'Chimney Step' },
  CHIMNEY_FRONT:{ id: 'chimney_front',  color: '#ADD8E6', label: 'Chimney Apron' },
  SKYLIGHT:     { id: 'skylight',       color: '#00FFFF', label: 'Skylight' },
  UNKNOWN:      { id: 'unknown',        color: '#000000', label: 'Unknown' }
};

// The Exterior Images pages (elevation photos) are off in every report: assigned photos were
// unreliable (a video-only job has none). Set to true to bring them back; their layout code and
// tests stay in exterior_pdf.js.
const SHOW_EXTERIOR_IMAGE_PAGES = false;
const PDF_GUTTER_DIRECTIONS = ['north', 'south', 'east', 'west'];
const PDF_GUTTER_DIRECTION_LABELS = {
    north: 'North',
    south: 'South',
    east: 'East',
    west: 'West'
};
const PDF_GUTTER_MITER_COLORS = {
    outside90: '#2e7d32',
    inside90: '#d93025',
    non90: '#f9ab00',
    off: '#b8bfc7'
};
const PDF_GUTTER_HEIGHT_EPSILON = 0.05;
const PDF_GUTTER_DEFAULT_DOWNSPOUT_SPACING_FT = 25;

function getPdfLineTypes() {
    if (typeof LINE_TYPES !== 'undefined' && LINE_TYPES) return LINE_TYPES;
    if (typeof window !== 'undefined' && window.LINE_TYPES) return window.LINE_TYPES;
    return PDF_FALLBACK_LINE_TYPES;
}

function getPdfVentilationViewId(imageSettings) {
    return imageSettings && imageSettings.mainViewId === 'apple' ? 'apple' : 'solar';
}

function shouldHidePdfLineMeasurementLabel(line) {
    return String(line?.type || '').toLowerCase() === 'protrusion';
}

function firstReportLogoValue(...sources) {
    const defaultLogoPath = '/images/logo_red.png';
    for (const source of sources) {
        const record = (source && typeof source === 'object') ? source : {};
        const nestedBranding = (record.branding && typeof record.branding === 'object') ? record.branding : null;
        const candidates = [
            record.logo,
            record.logo_node_url,
            record.logo_url,
            record.logoDataUrl,
            record.logo_data_url,
            nestedBranding && nestedBranding.logo,
            nestedBranding && nestedBranding.logo_node_url,
            nestedBranding && nestedBranding.logo_url,
            nestedBranding && nestedBranding.logoDataUrl,
            nestedBranding && nestedBranding.logo_data_url
        ];
        for (const candidate of candidates) {
            const logo = String(candidate || '').trim();
            if (logo && logo !== defaultLogoPath) return logo;
        }
    }
    return '';
}

// --- Image size debugger (keep until target size is hit, then remove) ---
function _logImageSize(label, dataUrl) {
    if (!dataUrl) return;
    const b64 = dataUrl.split(',')[1] || dataUrl;
    const kb = Math.round(b64.length * 3 / 4 / 1024);
    console.log(`[IMG] ${label}: ${kb} KB`);
}

function colorizePngBase64(base64, color) {
    return new Promise((resolve, reject) => {
        const raw = String(base64 || '').trim();
        if (!raw) {
            resolve('');
            return;
        }
        const img = new Image();
        img.onload = () => {
            try {
                const cvs = document.createElement('canvas');
                cvs.width = Math.max(1, img.naturalWidth || img.width || 1);
                cvs.height = Math.max(1, img.naturalHeight || img.height || 1);
                const ctx = cvs.getContext('2d');
                ctx.clearRect(0, 0, cvs.width, cvs.height);
                ctx.drawImage(img, 0, 0, cvs.width, cvs.height);
                ctx.globalCompositeOperation = 'source-in';
                ctx.fillStyle = `rgb(${color.r || 0}, ${color.g || 0}, ${color.b || 0})`;
                ctx.fillRect(0, 0, cvs.width, cvs.height);
                resolve(cvs.toDataURL('image/png').split(',')[1] || raw);
            } catch (error) {
                reject(error);
            }
        };
        img.onerror = () => reject(new Error('Could not colorize logo image.'));
        img.src = raw.startsWith('data:') ? raw : `data:image/png;base64,${raw}`;
    });
}


// =============================================================================
// 2. REPLACE the _downscaleCanvasToJpeg function with this version
//    (adds logging + safety clamp for retina displays)
// =============================================================================

function _downscaleCanvasToJpeg(sourceCanvas, targetWidth, quality) {
    if (!sourceCanvas || !sourceCanvas.width) return null;

    // SAFETY: Clamp absurdly large canvases (retina displays can be 4000px+)
    const MAX_ALLOWED = Math.max(targetWidth, 1200);
    const effectiveTarget = Math.min(targetWidth, MAX_ALLOWED);

    const aspect = sourceCanvas.height / sourceCanvas.width;
    if (sourceCanvas.width <= effectiveTarget) {
        const result = sourceCanvas.toDataURL('image/jpeg', quality);
        return result;
    }
    const tmp = document.createElement('canvas');
    tmp.width = effectiveTarget;
    tmp.height = Math.round(effectiveTarget * aspect);
    const ctx = tmp.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, tmp.width, tmp.height);
    return tmp.toDataURL('image/jpeg', quality);
}





// ==========================================
// --- 1. CORE HANDLERS & STATE CAPTURE ---
// ==========================================


function inferPdfMetersPerPxFromReport(state) {
  const lines = state && state.report && Array.isArray(state.report.lines)
    ? state.report.lines
    : [];
  const candidates = [];

  lines.forEach((line) => {
    const p1 = line?.conn?.start || line?.points?.[0];
    const p2 = line?.conn?.end || line?.points?.[1];
    const lengthFt = Number(line?.length_ft ?? line?.lengthFt ?? line?.feet ?? line?.ft ?? line?.length);
    if (!p1 || !p2 || !Number.isFinite(lengthFt) || lengthFt <= 0) return;

    const dxPx = Number(p2.x) - Number(p1.x);
    const dyPx = Number(p2.y) - Number(p1.y);
    const lengthPx = Math.hypot(dxPx, dyPx);
    if (!Number.isFinite(lengthPx) || lengthPx <= 1e-6) return;

    const z1 = Number.isFinite(Number(p1.z)) ? Number(p1.z) : 0;
    const z2 = Number.isFinite(Number(p2.z)) ? Number(p2.z) : 0;
    const lengthMeters = lengthFt / 3.28084;
    const horizontalMetersSq = (lengthMeters * lengthMeters) - ((z2 - z1) * (z2 - z1));
    if (!(horizontalMetersSq > 0)) return;

    const inferred = Math.sqrt(horizontalMetersSq) / lengthPx;
    if (Number.isFinite(inferred) && inferred > 0 && inferred < 10) candidates.push(inferred);
  });

  if (!candidates.length) return null;
  candidates.sort((a, b) => a - b);
  const middle = Math.floor(candidates.length / 2);
  return candidates.length % 2
    ? candidates[middle]
    : (candidates[middle - 1] + candidates[middle]) / 2;
}

function getPdfMetersPerPx(state) {
  const explicit = Number(state && state.imageMetersPerPx);
  if (Number.isFinite(explicit) && explicit > 0) return explicit;

  // Snapshot v1 omitted imageMetersPerPx. Recover it from the line lengths and
  // their captured pixel coordinates before falling back to project radius.
  const inferred = inferPdfMetersPerPxFromReport(state);
  if (Number.isFinite(inferred) && inferred > 0) return inferred;

  const w = (state && state.dims && state.dims.w) ? state.dims.w : 0;
  if (!w) return (20 * 2) / 1000;

  // Prefer the captured snapshot/project radius over ambient editor globals.
  // The shared PDF runtime loads editor.php as a bootstrap page, and those
  // globals can belong to a different/default radius than the snapshot being
  // rendered. Using the saved state radius keeps PDF math deterministic.
  let rad = null;

  // 1) From captured state / snapshot
  if (rad == null && state && state.radiusMeters) {
    const r3 = Number(state.radiusMeters);
    if (Number.isFinite(r3) && r3 > 0) rad = r3;
  }

  // 2) Persisted in layer_config.__radius.scale
  try {
    const lr = (typeof LAYER_CONFIG !== 'undefined' && LAYER_CONFIG && LAYER_CONFIG.__radius)
      ? Number(LAYER_CONFIG.__radius.scale)
      : NaN;
    if (rad == null && Number.isFinite(lr) && lr > 0) rad = lr;
  } catch (e) {}

  // 3) From runtime global
  if (rad == null) {
    const r2 = Number(window.RADIUS_METERS);
    if (Number.isFinite(r2) && r2 > 0) rad = r2;
  }

  // 4) Fallback
  if (rad == null) rad = 20;

  return (rad * 2) / w;
}


// --- NEW HELPERS: Prefer planeNormal for pitch ---
// planeNormal is in mixed units: x,y in px, z in meters.
// Plane equation: nx(x-x0)+ny(y-y0)+nz(z-z0)=0  => z = -(nx/nz)x -(ny/nz)y + ...
// So: a = -(nx/nz), b = -(ny/nz)  (meters per pixel)
// realSlope (rise/run) = sqrt(a^2+b^2) * (1/metersPerPx)
function pitchRiseFromPlaneNormal(normal, metersPerPx) {
  if (!normal) return null;

  const nx = Number(normal.x), ny = Number(normal.y), nz = Number(normal.z);
  if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return null;
  if (Math.abs(nz) < 1e-9) return null;

  const a = -nx / nz;
  const b = -ny / nz;

  const rawSlope = Math.sqrt(a * a + b * b);          // meters per pixel
  const realSlope = rawSlope * (1 / metersPerPx);     // meters per meter (unitless)

  if (!Number.isFinite(realSlope)) return null;

  // rise per 12" run (1 ft run) == (rise/run)*12
  return realSlope * 12;
}

function getFacePitchRise12(face, metersPerPx) {
  // 1) BEST: face.planeNormal from plane-sweep
  const r1 = pitchRiseFromPlaneNormal(face?.planeNormal, metersPerPx);
  if (r1 != null) return r1;

  // 2) Also accept face.plane.normal if you ever store it that way
  const r2 = pitchRiseFromPlaneNormal(face?.plane?.normal, metersPerPx);
  if (r2 != null) return r2;

  // 3) Fallback: fit from points (requires meaningful z's)
  try {
    const plane = localFitPlane(face.points);
    const rawSlope = Math.sqrt(plane.a * plane.a + plane.b * plane.b);
    const realSlope = rawSlope * (1 / metersPerPx);
    return realSlope * 12;
  } catch (e) {
    return 0;
  }
}

// --- Helper: Downscale any canvas to a target width, return JPEG dataURL ---
function _downscaleCanvasToJpeg(sourceCanvas, targetWidth, quality) {
    if (!sourceCanvas || !sourceCanvas.width) return null;
    const aspect = sourceCanvas.height / sourceCanvas.width;
    // Skip downscale if source is already smaller
    if (sourceCanvas.width <= targetWidth) {
        return sourceCanvas.toDataURL('image/jpeg', quality);
    }
    const tmp = document.createElement('canvas');
    tmp.width = targetWidth;
    tmp.height = Math.round(targetWidth * aspect);
    const ctx = tmp.getContext('2d');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(sourceCanvas, 0, 0, tmp.width, tmp.height);
    return tmp.toDataURL('image/jpeg', quality);
}

function getReportCanvasNonWhiteBounds(sourceCanvas) {
    if (!sourceCanvas || !sourceCanvas.width || !sourceCanvas.height) return null;
    const w = Math.max(1, Number(sourceCanvas.width) || 1);
    const h = Math.max(1, Number(sourceCanvas.height) || 1);
    const ctx = sourceCanvas.getContext ? sourceCanvas.getContext('2d', { willReadFrequently: true }) : null;
    if (!ctx) return null;

    const step = Math.max(1, Math.floor(Math.max(w, h) / 420));
    let minX = w, minY = h, maxX = -1, maxY = -1;

    try {
        const data = ctx.getImageData(0, 0, w, h).data;
        for (let y = 0; y < h; y += step) {
            for (let x = 0; x < w; x += step) {
                const idx = ((y * w) + x) * 4;
                const a = data[idx + 3];
                if (a < 8) continue;
                const r = data[idx];
                const g = data[idx + 1];
                const b = data[idx + 2];
                if (r > 248 && g > 248 && b > 248) continue;
                minX = Math.min(minX, x);
                minY = Math.min(minY, y);
                maxX = Math.max(maxX, x);
                maxY = Math.max(maxY, y);
            }
        }
    } catch (e) {
        return null;
    }

    if (maxX < minX || maxY < minY) return null;

    const pad = step * 2;
    minX = Math.max(0, minX - pad);
    minY = Math.max(0, minY - pad);
    maxX = Math.min(w, maxX + pad);
    maxY = Math.min(h, maxY + pad);

    const width = maxX - minX;
    const height = maxY - minY;
    if (width < w * 0.15 || height < h * 0.15) return null;
    if (width >= w * 0.98 && height >= h * 0.98) return null;

    return { minX, minY, maxX, maxY, width, height };
}
window.getReportCanvasNonWhiteBounds = getReportCanvasNonWhiteBounds;

function calculateReportTopViewCrop(baseCrop, sourceWidth, sourceHeight, options = {}) {
    const imageW = Math.max(1, Number(sourceWidth) || 1);
    const imageH = Math.max(1, Number(sourceHeight) || 1);
    const crop = baseCrop || { minX: 0, minY: 0, width: imageW, height: imageH };
    const modelFillRatio = Math.max(0.1, Math.min(1, Number(options.modelFillRatio) || 0.5));
    const zoom = Math.max(0.25, Math.min(4, Number(options.zoom) || 1));
    const maxModelDim = Math.max(1, Number(crop.width) || 1, Number(crop.height) || 1);
    const desiredSquareSize = (maxModelDim / modelFillRatio) / zoom;
    const contentBounds = options.avoidWhiteEdges
        ? (options.contentBounds || getReportCanvasNonWhiteBounds(options.sourceCanvas))
        : null;
    const validBounds = contentBounds && Number.isFinite(contentBounds.width) && Number.isFinite(contentBounds.height)
        ? {
            minX: Math.max(0, Math.min(imageW - 1, Number(contentBounds.minX) || 0)),
            minY: Math.max(0, Math.min(imageH - 1, Number(contentBounds.minY) || 0)),
            maxX: Math.max(1, Math.min(imageW, Number(contentBounds.maxX) || imageW)),
            maxY: Math.max(1, Math.min(imageH, Number(contentBounds.maxY) || imageH))
        }
        : { minX: 0, minY: 0, maxX: imageW, maxY: imageH };
    validBounds.width = Math.max(1, validBounds.maxX - validBounds.minX);
    validBounds.height = Math.max(1, validBounds.maxY - validBounds.minY);

    const maxSquareSize = Math.max(1, Math.min(validBounds.width, validBounds.height));
    const squareSize = Math.round(Math.max(1, Math.min(desiredSquareSize, maxSquareSize)));
    const cx = (Number(crop.minX) || 0) + ((Number(crop.width) || 0) / 2);
    const cy = (Number(crop.minY) || 0) + ((Number(crop.height) || 0) / 2);
    const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

    return {
        minX: clamp(cx - (squareSize / 2), validBounds.minX, Math.max(validBounds.minX, validBounds.maxX - squareSize)),
        minY: clamp(cy - (squareSize / 2), validBounds.minY, Math.max(validBounds.minY, validBounds.maxY - squareSize)),
        width: squareSize,
        height: squareSize,
        modelFillRatio,
        zoom,
        desiredSquareSize,
        cappedBySource: squareSize < desiredSquareSize - 0.5,
        contentBoundsApplied: !!contentBounds
    };
}
window.calculateReportTopViewCrop = calculateReportTopViewCrop;

// --- Helper: Downscale a dataURL image string ---
function _downscaleDataUrlToJpeg(dataUrl, targetWidth, quality) {
    return new Promise((resolve) => {
        if (!dataUrl) { resolve(null); return; }
        const img = new Image();
        img.onload = () => {
            const aspect = img.height / img.width;
            // Skip if already small enough
            if (img.width <= targetWidth) {
                const c = document.createElement('canvas');
                c.width = img.width;
                c.height = img.height;
                c.getContext('2d').drawImage(img, 0, 0);
                resolve(c.toDataURL('image/jpeg', quality));
                return;
            }
            const c = document.createElement('canvas');
            c.width = targetWidth;
            c.height = Math.round(targetWidth * aspect);
            const ctx = c.getContext('2d');
            ctx.imageSmoothingEnabled = true;
            ctx.imageSmoothingQuality = 'high';
            ctx.drawImage(img, 0, 0, c.width, c.height);
            resolve(c.toDataURL('image/jpeg', quality));
        };
        img.onerror = () => resolve(dataUrl); // fallback to original on error
        img.src = dataUrl;
    });
}

const PDF_SNAPSHOT_VERSION = 2;

function pdfMeasurementNumbersMatch(a, b) {
    const left = Number(a);
    const right = Number(b);
    if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
    return Math.abs(left - right) <= Math.max(1e-9, Math.abs(right) * 1e-9);
}

function isMeasurementReportFreshForPdf() {
    const reportLines = (lastRoofReport && Array.isArray(lastRoofReport.lines)) ? lastRoofReport.lines : [];
    const resolvedFaces = Array.isArray(window.lastResolvedFacesCache) ? window.lastResolvedFacesCache : [];
    const currentMetersPerPx = (typeof window.getMetersPerPx === 'function')
        ? Number(window.getMetersPerPx())
        : NaN;

    return Array.isArray(activeGeometry.points) &&
        reportLines.length > 0 &&
        resolvedFaces.length > 0 &&
        window.__lastRoofReportGeoStamp === (window.__geoMutStamp || 0) &&
        window.__lastRoofReportPointCount === activeGeometry.points.length &&
        window.__lastRoofReportConnectionCount === activeGeometry.connections.length &&
        window.__lastRoofReportFaceCount === resolvedFaces.length &&
        Number(window.__lastRoofReportImageWidth) === Number(imageWidth) &&
        Number(window.__lastRoofReportImageHeight) === Number(imageHeight) &&
        pdfMeasurementNumbersMatch(window.__lastRoofReportMetersPerPx, currentMetersPerPx);
}

function rebuildMeasurementReportForPdf() {
    try {
        let rebuiltFaces = null;
        if (window.altFaceResolver && typeof window.altFaceResolver.rebuildForMeasurement === 'function') {
            rebuiltFaces = window.altFaceResolver.rebuildForMeasurement();
        } else {
            if (typeof window.invalidateFaceCache === 'function') window.invalidateFaceCache();
            if (typeof window.renderFinalPass === 'function') window.renderFinalPass(false);
            rebuiltFaces = window.lastResolvedFacesCache;
        }

        if (!Array.isArray(rebuiltFaces) || rebuiltFaces.length === 0) {
            console.error('[PDF] Unable to rebuild resolved faces for the current image context.');
            return false;
        }
        if (typeof recalculateMeasurementData !== 'function') {
            console.error('[PDF] recalculateMeasurementData is unavailable.');
            return false;
        }

        lastRoofReport = null;
        recalculateMeasurementData();
        return isMeasurementReportFreshForPdf();
    } catch (err) {
        console.error('[PDF] Failed to rebuild a fresh measurement snapshot.', err);
        return false;
    }
}

function ensureFreshMeasurementReportForPdf() {
    if (typeof window.withAllStructuresEnabled === 'function' && !window.__structureModeForceAll) {
        return window.withAllStructuresEnabled(() => ensureFreshMeasurementReportForPdf());
    }
    if (!activeGeometry || !activeGeometry.connections || activeGeometry.connections.length === 0) {
        return false;
    }

    if (isMeasurementReportFreshForPdf()) return true;

    console.warn('[PDF] Measurement data is stale or belongs to a different image context; rebuilding before capture.');
    return rebuildMeasurementReportForPdf();
}
window.ensureFreshMeasurementReportForPdf = ensureFreshMeasurementReportForPdf;

function getLocalFaceSignatureReportInternal(points) {
    const safePoints = Array.isArray(points) ? points : [];
    const coords = safePoints.map(p => ({
        x: Math.round((Number(p?.x) || 0) * 10),
        y: Math.round((Number(p?.y) || 0) * 10)
    }));
    coords.sort((a, b) => (a.x - b.x) || (a.y - b.y));
    return coords.map(p => `${p.x},${p.y}`).join('|');
}

if (typeof window.getLocalFaceSignatureReport !== 'function') {
    window.getLocalFaceSignatureReport = getLocalFaceSignatureReportInternal;
}

function cloneJsonSafe(value, fallback = null) {
    try {
        return JSON.parse(JSON.stringify(value));
    } catch (e) {
        return fallback;
    }
}

function getReportExcludedSignatureArray(sourceState = null) {
    const raw = [];

    if (sourceState && Array.isArray(sourceState.excludedSignatures)) {
        raw.push(...sourceState.excludedSignatures);
    }

    if (typeof window !== 'undefined' && window.reportExcludedSignatures instanceof Set) {
        raw.push(...Array.from(window.reportExcludedSignatures));
    }

    return Array.from(new Set(raw.filter(sig => typeof sig === 'string' && sig.trim() !== ''))).sort();
}

function getReportExcludedSignatureSet(sourceState = null) {
    return new Set(getReportExcludedSignatureArray(sourceState));
}

function syncReportExcludedSignatures(sourceState = null) {
    const list = getReportExcludedSignatureArray(sourceState);
    if (sourceState && typeof sourceState === 'object') {
        sourceState.excludedSignatures = list.slice();
    }
    if (typeof window !== 'undefined') {
        window.reportExcludedSignatures = new Set(list);
    }
    return list;
}

function getReportAutoExcludedFaceIndexArray(sourceState = null) {
    const raw = Array.isArray(sourceState && sourceState.autoExcludedFacetIndexes)
        ? sourceState.autoExcludedFacetIndexes
        : [];
    return Array.from(new Set(raw
        .map((idx) => Number(idx))
        .filter((idx) => Number.isInteger(idx) && idx >= 0)
    )).sort((a, b) => a - b);
}

function getReportAutoExcludedFaceIndexSet(sourceState = null) {
    return new Set(getReportAutoExcludedFaceIndexArray(sourceState));
}

window.getReportAutoExcludedFaceIndexArray = getReportAutoExcludedFaceIndexArray;
window.getReportAutoExcludedFaceIndexSet = getReportAutoExcludedFaceIndexSet;

function sumReportSquaresByPitch(materials) {
    const squares = materials && typeof materials === 'object' ? materials.squares : null;
    if (!squares || typeof squares !== 'object') return null;

    let total = 0;
    let hasNumericValue = false;
    Object.keys(squares).forEach((key) => {
        const value = Number(squares[key]);
        if (!Number.isFinite(value)) return;
        total += value;
        hasNumericValue = true;
    });

    return hasNumericValue ? total : null;
}

function normalizeReportMaterialTotals(report, reason = '') {
    if (!report || typeof report !== 'object') return report;
    if (!report.materials || typeof report.materials !== 'object') {
        report.materials = {};
    }

    const summedSquares = sumReportSquaresByPitch(report.materials);
    if (summedSquares == null) return report;

    const previousTotal = Number(report.materials.totalSquares);
    const totalsDiffer = Number.isFinite(previousTotal)
        ? Math.abs(previousTotal - summedSquares) > 0.01
        : true;

    if (totalsDiffer) {
        if (Number.isFinite(previousTotal) && typeof console !== 'undefined' && typeof console.warn === 'function') {
            console.warn('[PDF] Normalized stale totalSquares from pitch breakdown.', {
                reason,
                previousTotalSquares: previousTotal,
                normalizedTotalSquares: summedSquares
            });
        }
        report.materials.totalSquares = summedSquares;
    }

    return report;
}

const FIRSTMEASURE_PDF_DEBUG = false;

function roundPdfDebugValue(value, digits = 4) {
    const num = Number(value);
    if (!Number.isFinite(num)) return null;
    const factor = Math.pow(10, digits);
    return Math.round(num * factor) / factor;
}

function buildPdfPitchDebugBreakdown(squaresData) {
    const rows = [];
    const source = (squaresData && typeof squaresData === 'object') ? squaresData : {};
    Object.keys(source)
        .sort((a, b) => parseFloat(a) - parseFloat(b))
        .forEach((pitch) => {
            const squares = Number(source[pitch]);
            if (!Number.isFinite(squares)) return;
            rows.push({
                pitch,
                squares: roundPdfDebugValue(squares),
                sq_ft: roundPdfDebugValue(squares * 100, 2)
            });
        });
    return rows;
}

function getPdfLabelRise12(label) {
    if (!label || typeof label !== 'object') return null;

    // The rendered pitch diagram uses pitchText/text. Treat those as the
    // authoritative override, because pitchExact is the original detected pitch.
    const candidates = [label.pitchText, label.text, label.pitchExactText];
    for (let i = 0; i < candidates.length; i++) {
        const candidate = String(candidates[i] || '').replace(/\/12$/, '').trim();
        if (!candidate) continue;
        const parsed = parseFloat(candidate);
        if (Number.isFinite(parsed)) return parsed;
    }

    const exactNumeric = Number(label.pitchExact);
    if (Number.isFinite(exactNumeric)) return exactNumeric;

    return null;
}

function collectPdfFaceDebugRows(state, reportOverride = null) {
    const safeState = state && typeof state === 'object' ? state : {};
    const report = (reportOverride && typeof reportOverride === 'object')
        ? reportOverride
        : (safeState.report && typeof safeState.report === 'object' ? safeState.report : { lines: [] });
    const labelMap = new Map();
    if (Array.isArray(safeState.customLabels)) {
        safeState.customLabels.forEach((label) => {
            if (label && label.faceSignature) labelMap.set(label.faceSignature, label);
        });
    }

    const excluded = getReportExcludedSignatureSet(safeState);
    const autoExcluded = getReportAutoExcludedFaceIndexSet(safeState);
    const metersPerPx = getPdfMetersPerPx(safeState);
    const rows = [];

    (safeState.facesData || []).forEach((face, index) => {
        if (!face || !Array.isArray(face.points) || face.points.length < 3) return;
        if (isObstacleFace(face, report)) return;
        if (autoExcluded.has(index)) return;

        const signature = (typeof getLocalFaceSignatureReport === 'function')
            ? getLocalFaceSignatureReport(face.points)
            : window.getLocalFaceSignatureReport(face.points);
        if (excluded.has(signature)) return;

        const label = labelMap.get(signature) || null;
        const areaPx = getPdfFaceNetAreaPx(face);
        const areaM2 = areaPx * (metersPerPx * metersPerPx);
        const footprintSqFt = areaM2 * 10.7639;

        let rise12 = 0;
        let pitchSource = 'geometry';
        const labelPitch = getPdfLabelRise12(label);
        if (Number.isFinite(labelPitch)) {
            rise12 = labelPitch;
            pitchSource = 'label';
        } else {
            const derivedPitch = getFacePitchRise12(face, metersPerPx);
            rise12 = Number.isFinite(derivedPitch) ? Math.abs(derivedPitch) : 0;
        }

        const pitchDeg = Math.atan((rise12 || 0) / 12) * (180 / Math.PI);
        const areaSqFt = (areaM2 / Math.cos(pitchDeg * (Math.PI / 180))) * 10.7639;

        rows.push({
            face_index: index,
            signature,
            layer: face.layer || 1,
            pitch_label: `${Math.round(rise12)}/12`,
            pitch_exact: roundPdfDebugValue(rise12),
            pitch_source: pitchSource,
            sq_ft: roundPdfDebugValue(areaSqFt, 2),
            squares: roundPdfDebugValue(areaSqFt / 100),
            footprint_sq_ft: roundPdfDebugValue(footprintSqFt, 2),
            label_sq_ft: Number.isFinite(Number(label?.areaText)) ? roundPdfDebugValue(Number(label.areaText), 2) : null,
            raw_face_area: roundPdfDebugValue(face.area, 2)
        });
    });

    return rows;
}

function buildPdfDebugSummary(state, reportOverride = null, options = {}) {
    const safeState = state && typeof state === 'object' ? state : {};
    const report = (reportOverride && typeof reportOverride === 'object')
        ? reportOverride
        : (safeState.report && typeof safeState.report === 'object' ? safeState.report : {});
    const materials = (report.materials && typeof report.materials === 'object') ? report.materials : {};
    const faceRows = collectPdfFaceDebugRows(safeState, report);
    const facePitchSquares = {};

    let totalFaceSqFt = 0;
    let totalLabelSqFt = 0;
    let totalRawFaceArea = 0;
    faceRows.forEach((row) => {
        totalFaceSqFt += Number(row.sq_ft) || 0;
        totalLabelSqFt += Number(row.label_sq_ft) || 0;
        totalRawFaceArea += Number(row.raw_face_area) || 0;
        if (!facePitchSquares[row.pitch_label]) facePitchSquares[row.pitch_label] = 0;
        facePitchSquares[row.pitch_label] += (Number(row.sq_ft) || 0) / 100;
    });

    const summary = {
        folderId: safeState.folderId || null,
        address: safeState.address || null,
        radiusMeters: roundPdfDebugValue(safeState.radiusMeters, 4),
        dims: safeState.dims || null,
        metersPerPx: roundPdfDebugValue(getPdfMetersPerPx(safeState), 6),
        manualWastePct: Number.isFinite(Number(safeState.manualWastePct)) ? Number(safeState.manualWastePct) : null,
        manualTotalFacets: Number.isFinite(Number(safeState.manualTotalFacets)) ? Number(safeState.manualTotalFacets) : null,
        report_total_squares: roundPdfDebugValue(materials.totalSquares),
        report_total_sq_ft: roundPdfDebugValue((Number(materials.totalSquares) || 0) * 100, 2),
        report_footprint_sq_ft: roundPdfDebugValue(materials.totalFootprintSqFt, 2),
        report_attic_area_sq_ft: roundPdfDebugValue(materials.atticAreaSqFt, 2),
        report_pitch_breakdown: buildPdfPitchDebugBreakdown(materials.squares || {}),
        face_total_sq_ft: roundPdfDebugValue(totalFaceSqFt, 2),
        face_total_squares: roundPdfDebugValue(totalFaceSqFt / 100),
        face_pitch_breakdown: buildPdfPitchDebugBreakdown(facePitchSquares),
        label_total_sq_ft: roundPdfDebugValue(totalLabelSqFt, 2),
        raw_face_area_total: roundPdfDebugValue(totalRawFaceArea, 2),
        active_faces: faceRows.length
    };

    if (options.includeFaces) {
        summary.faces = faceRows;
    }

    return summary;
}

function emitPdfDebug(stage, payload = {}) {
    if (!FIRSTMEASURE_PDF_DEBUG || typeof console === 'undefined' || typeof console.info !== 'function') {
        return null;
    }

    const entry = {
        ts: new Date().toISOString(),
        stage,
        ...payload
    };

    if (typeof window !== 'undefined') {
        if (!Array.isArray(window.__pdfDebugHistory)) window.__pdfDebugHistory = [];
        window.__pdfDebugHistory.push(entry);
    }

    try {
        console.info(`[PDF DEBUG] ${JSON.stringify(entry)}`);
    } catch (e) {
        console.info(`[PDF DEBUG] ${stage}`);
    }

    return entry;
}

// Saved through PHP, an empty settings object comes back as []; named settings set on an array
// are dropped by the next JSON copy, so the front bearing and photo slots never reached the PDF (FM-320).
function exteriorSettingsObject(value) {
    return (value && typeof value === 'object' && !Array.isArray(value)) ? value : {};
}

function serializePdfConfigForSave(sourceState) {
    if (!sourceState || typeof sourceState !== 'object') return null;

    const config = {
        exteriorSettings: cloneJsonSafe(exteriorSettingsObject(sourceState.exteriorSettings), {}),
        customLabels: cloneJsonSafe(sourceState.customLabels, []),
        manualWastePct: (typeof sourceState.manualWastePct === 'number') ? sourceState.manualWastePct : undefined,
        manualTotalFacets: (typeof sourceState.manualTotalFacets === 'number') ? sourceState.manualTotalFacets : undefined,
        manualLayerFacets: cloneJsonSafe(sourceState.manualLayerFacets, {}),
        gutterSettings: cloneJsonSafe(sourceState.gutterSettings, null),
        ventSettings: cloneJsonSafe(sourceState.ventSettings, null),
        structureSettings: cloneJsonSafe(sourceState.structureSettings, null),
        elevationSettings: cloneJsonSafe(sourceState.elevationSettings, null),
        brandingOverrides: cloneJsonSafe(sourceState.brandingOverrides, null),
        imageSettings: cloneJsonSafe(sourceState.imageSettings, null),
        diagramFontScale: (typeof sourceState.diagramFontScale === 'number') ? sourceState.diagramFontScale : undefined,
        measurementFontScale: (typeof sourceState.measurementFontScale === 'number') ? sourceState.measurementFontScale : undefined,
        editorCropPadding: (typeof sourceState.editorCropPadding === 'number') ? sourceState.editorCropPadding : undefined,
        labelAutomation: cloneJsonSafe(sourceState.labelAutomation, null),
        excludedSignatures: getReportExcludedSignatureArray(sourceState),
        autoExcludedFacetIndexes: getReportAutoExcludedFaceIndexArray(sourceState),
        facetOverlapWarnings: cloneJsonSafe(sourceState.facetOverlapWarnings, [])
    };

    Object.keys(config).forEach(key => {
        if (config[key] === undefined || config[key] === null) delete config[key];
    });

    return config;
}
window.serializePdfConfigForSave = serializePdfConfigForSave;

// Quad views are retired (1M8-233). The Elevations page drew whatever screenshot the technician
// uploaded with the Quad tool: sometimes broken, sometimes one view four times, sometimes another
// property. Roof reports no longer have that page, and nothing turns it back on: not an
// organization's report settings, a global switch, or a saved pdf_state that still has a quadImage.
function firstMeasurePdfQuadViewsDisabled() {
    return true;
}
window.firstMeasurePdfQuadViewsDisabled = firstMeasurePdfQuadViewsDisabled;

function getUniqueSortedWasteOptions(values) {
    return Array.from(new Set(values.map(v => Math.max(0, Math.round(Number(v) || 0))))).sort((a, b) => a - b);
}

function calculateReportHipLengthFt(report) {
    if (!report || typeof report !== 'object') return 0;

    const linear = report.materials && typeof report.materials === 'object' && report.materials.linear
        ? report.materials.linear
        : null;
    if (linear && Number(linear.hip) > 0) {
        return Number(linear.hip);
    }

    if (Array.isArray(report.lines)) {
        return report.lines.reduce((total, line) => {
            if (!line || typeof line !== 'object') return total;
            const type = String(line.type || line.label || line.name || '').toLowerCase();
            if (!type.includes('hip')) return total;
            const len = Number(line.length_ft ?? line.lengthFt ?? line.feet ?? line.ft ?? line.length);
            return total + (Number.isFinite(len) && len > 0 ? len : 0);
        }, 0);
    }

    return 0;
}

function calculateGafSuggestedWaste(facetCount, hipsFt = 0) {
    const facets = Math.max(0, Math.round(Number(facetCount) || 0));
    const hasHips = Number(hipsFt) > 0;
    const base = Math.floor((facets + 1) / 3) + 5;
    return Math.min(25, base + (hasHips ? 3 : 0));
}

function calculateSuggestedWasteFromFacetCount(facetCount, hipsFt = 0) {
    return calculateGafSuggestedWaste(facetCount, hipsFt);
}

function getGafSummaryWasteOptions(suggestedWaste) {
    const s = Math.max(0, Math.round(Number(suggestedWaste) || 0));
    return getUniqueSortedWasteOptions([0, s - 5, s - 2, s, s + 2, s + 5, s + 10]);
}

function getGafMaterialWasteOptions(suggestedWaste) {
    const s = Math.max(0, Math.round(Number(suggestedWaste) || 0));
    return getUniqueSortedWasteOptions([0, s - 5, s, s + 5]);
}

window.calculateReportHipLengthFt = calculateReportHipLengthFt;
window.calculateGafSuggestedWaste = calculateGafSuggestedWaste;
window.calculateSuggestedWasteFromFacetCount = calculateSuggestedWasteFromFacetCount;
window.getGafSummaryWasteOptions = getGafSummaryWasteOptions;
window.getGafMaterialWasteOptions = getGafMaterialWasteOptions;

function createStandalonePdfSnapshot(sourceState) {
    if (!sourceState || !sourceState.geometry || !sourceState.report) return null;

    const snapshotReport = cloneJsonSafe(sourceState.report, null);
    normalizeReportMaterialTotals(snapshotReport, 'createStandalonePdfSnapshot');
    const resolvedRadiusMeters = Number.isFinite(Number(sourceState.radiusMeters))
        ? Number(sourceState.radiusMeters)
        : (
            typeof window.getRadiusMeters === 'function'
                ? Number(window.getRadiusMeters())
                : (Number.isFinite(Number(window.RADIUS_METERS)) ? Number(window.RADIUS_METERS) : null)
        );
    const resolvedImageMetersPerPx = Number.isFinite(Number(sourceState.imageMetersPerPx)) && Number(sourceState.imageMetersPerPx) > 0
        ? Number(sourceState.imageMetersPerPx)
        : (
            typeof window.getMetersPerPx === 'function' && Number.isFinite(Number(window.getMetersPerPx()))
                ? Number(window.getMetersPerPx())
                : null
        );

    const snapshot = {
        exteriorReport: cloneJsonSafe(sourceState.exteriorReport, null),
        exteriorSettings: cloneJsonSafe(exteriorSettingsObject(sourceState.exteriorSettings), {}),
        snapshotVersion: PDF_SNAPSHOT_VERSION,
        savedAt: new Date().toISOString(),
        pdfSyncRevision: sourceState.pdfSyncRevision || sourceState.pdf_sync_revision || null,
        pdfRenderDateLabel: sourceState.pdfRenderDateLabel || sourceState.pdf_render_date_label || new Date().toLocaleDateString(window.ReportUnits?.current().language || 'en-US'),
        folderId: sourceState.folderId || window.currentProjectId || null,
        address: sourceState.address || (document.getElementById('addressInput')?.value || 'Project'),
        center: cloneJsonSafe(sourceState.center, null),
        dims: cloneJsonSafe(sourceState.dims, null),
        radiusMeters: Number.isFinite(resolvedRadiusMeters) && resolvedRadiusMeters > 0
            ? resolvedRadiusMeters
            : (Number.isFinite(Number(window.currentProjectManifest?.radius_meters))
                ? Number(window.currentProjectManifest.radius_meters)
                : null),
        imageMetersPerPx: Number.isFinite(resolvedImageMetersPerPx) && resolvedImageMetersPerPx > 0
            ? resolvedImageMetersPerPx
            : null,
        geometry: cloneJsonSafe(sourceState.geometry, null),
        report: snapshotReport,
        facesData: cloneJsonSafe(sourceState.facesData, []),
        cropRegion: cloneJsonSafe(sourceState.cropRegion, null),
        displayCrop: cloneJsonSafe(sourceState.displayCrop, null),
        solarImg: sourceState.solarImg || null,
        ventImg: sourceState.ventImg || null,
        wireframes: cloneJsonSafe(sourceState.wireframes, []),
        quadImage: firstMeasurePdfQuadViewsDisabled() ? null : (sourceState.quadImage || null),
        structures: cloneJsonSafe(sourceState.structures, []),
        customLabels: cloneJsonSafe(sourceState.customLabels, []),
        manualTotalFacets: (typeof sourceState.manualTotalFacets === 'number') ? sourceState.manualTotalFacets : null,
        manualWastePct: (typeof sourceState.manualWastePct === 'number') ? sourceState.manualWastePct : null,
        manualLayerFacets: cloneJsonSafe(sourceState.manualLayerFacets, {}),
        gutterSettings: cloneJsonSafe(sourceState.gutterSettings, null),
        // The server render has no XML generator: the Holiday Lights roof model travels with the snapshot.
        holidayLightsModel: shouldIncludePdfHolidayLights(sourceState) ? cloneJsonSafe(resolvePdfHolidayLightsModel(sourceState), null) : null,
        ventSettings: cloneJsonSafe(sourceState.ventSettings, null),
        structureSettings: cloneJsonSafe(sourceState.structureSettings, null),
        elevationSettings: firstMeasurePdfQuadViewsDisabled()
            ? { ...cloneJsonSafe(sourceState.elevationSettings, {}), include: false }
            : cloneJsonSafe(sourceState.elevationSettings, null),
        brandingOverrides: cloneJsonSafe(sourceState.brandingOverrides, null),
        imageSettings: cloneJsonSafe(sourceState.imageSettings, null),
        diagramFontScale: (typeof sourceState.diagramFontScale === 'number') ? sourceState.diagramFontScale : 1,
        measurementFontScale: (typeof sourceState.measurementFontScale === 'number') ? sourceState.measurementFontScale : 1,
        editorCropPadding: (typeof sourceState.editorCropPadding === 'number') ? sourceState.editorCropPadding : 0,
        labelAutomation: cloneJsonSafe(sourceState.labelAutomation, null),
        excludedSignatures: getReportExcludedSignatureArray(sourceState),
        autoExcludedFacetIndexes: getReportAutoExcludedFaceIndexArray(sourceState),
        facetOverlapWarnings: cloneJsonSafe(sourceState.facetOverlapWarnings, []),
        finalizeChecklist: cloneJsonSafe(sourceState.finalizeChecklist, {}),
        finalizeSources: cloneJsonSafe(sourceState.finalizeSources, null),
        finalizeSourcesConfirmed: !!sourceState.finalizeSourcesConfirmed
    };

    if (sourceState.report && sourceState.report.resident) {
        snapshot.report.resident = cloneJsonSafe(sourceState.report.resident, { name: '', email: '', phone: '' });
    }

    return snapshot;
}
window.createStandalonePdfSnapshot = createStandalonePdfSnapshot;

async function saveStandalonePdfState(sourceState = null, options = {}) {
    const {
        refreshImages = true,
        skipCaptureIfMissing = false,
        captureWireframes = false
    } = options || {};

    let state = sourceState;
    let usedLiveState = !!sourceState;
    if (!state) {
        if (window.reportConfigState) {
            state = window.reportConfigState;
            usedLiveState = true;
        } else {
            const canCapture = (typeof activeGeometry !== 'undefined' && activeGeometry) &&
                (typeof lastRoofReport !== 'undefined' && lastRoofReport);
            if (!canCapture && skipCaptureIfMissing) return false;
            state = await captureStateForPDF({ captureWireframes });
        }
    }

    if (!state) return false;

    if (refreshImages && usedLiveState && typeof window.updateStateImages === 'function') {
        await window.updateStateImages(state, { captureWireframes });
    }

    if (typeof window.syncReportDiagramLabels === 'function') {
        window.syncReportDiagramLabels(state);
    }
    syncReportExcludedSignatures(state);
    const snapshot = createStandalonePdfSnapshot(state);
    if (!snapshot) return false;

    const formData = new FormData();
    formData.append(
        'pdf_state',
        new Blob([JSON.stringify(snapshot)], { type: 'application/json' }),
        'pdf_state.json'
    );

    const resp = await fetch(
        window.firstMeasureBuildUrl(`/projects/${encodeURIComponent(snapshot.folderId)}/editor/save`),
        { method: 'POST', body: formData }
    );
    const result = await resp.json().catch(() => ({ success: resp.ok }));
    if (!resp.ok || result.success === false) {
        throw new Error(result.error || 'Failed to save PDF snapshot.');
    }

    window.lastSavedStandalonePdfSnapshot = snapshot;
    await syncSubmittedModelXml(state, snapshot.folderId);
    return true;
}
window.saveStandalonePdfState = saveStandalonePdfState;

// model_data.xml is written from the same state as the PDF. Submit always wrote it, but a QA correction or a later
// update only saved the PDF state, so the customer's XML and the portal's totals kept the first submitted model.
// Once a report has been submitted, every PDF state save rewrites the XML too; a draft gets its first one on submit.
function projectHasSubmittedModel() {
    const manifest = window.currentProjectManifest || {};
    const status = String(manifest.status || '').trim().toLowerCase();
    return status === 'completed' || status === 'awaiting_review' || !!manifest.artifacts?.has_model_data;
}

async function syncSubmittedModelXml(state, folderId) {
    if (!folderId || !projectHasSubmittedModel()) return;
    if (typeof generateRoofXML !== 'function' || typeof window.firstMeasureUploadArtifact !== 'function') return;
    try {
        const xmlString = generateRoofXML(state);
        if (!xmlString) return;
        await window.firstMeasureUploadArtifact(folderId, new Blob([xmlString], { type: 'text/xml' }), 'model_data.xml');
    } catch (error) {
        console.warn('[XML] The PDF state was saved, but model_data.xml could not be updated:', error);
    }
}

const PDF_GEOMETRY_MAX_LINE_FT = 999;
const PDF_GEOMETRY_MAX_FACE_EDGE_FT = 999;
const PDF_GEOMETRY_MAX_FACE_AREA_SQFT = 99999;

function getPdfValidationMetersPerPx() {
    const radius = (
        window.getRadiusMeters
            ? window.getRadiusMeters()
            : (window.RADIUS_METERS || (typeof RADIUS_METERS !== 'undefined' ? RADIUS_METERS : 20))
    );
    const width = Number(imageWidth) || 1;
    return ((Number(radius) || 20) * 2) / width;
}

function getPdfValidationSignedArea(points) {
    if (!Array.isArray(points) || points.length < 3) return 0;
    let area = 0;
    for (let i = 0; i < points.length; i += 1) {
        const p1 = points[i] || {};
        const p2 = points[(i + 1) % points.length] || {};
        area += ((Number(p1.x) || 0) * (Number(p2.y) || 0)) - ((Number(p2.x) || 0) * (Number(p1.y) || 0));
    }
    return area / 2;
}

function getPdfValidationPointDistanceFt(a, b, metersPerPx) {
    if (!a || !b) return 0;
    const dx = ((Number(b.x) || 0) - (Number(a.x) || 0)) * metersPerPx;
    const dy = ((Number(b.y) || 0) - (Number(a.y) || 0)) * metersPerPx;
    const dz = (Number(a.z) || 0) - (Number(b.z) || 0);
    return Math.sqrt((dx * dx) + (dy * dy) + (dz * dz)) * 3.28084;
}

function getPdfValidationFaceAreaSqFt(face, metersPerPx) {
    if (!face || !Array.isArray(face.points) || face.points.length < 3) return 0;
    let areaPx = Math.abs(getPdfValidationSignedArea(face.points));
    if (Array.isArray(face.holes)) {
        face.holes.forEach((hole) => {
            areaPx -= Math.abs(getPdfValidationSignedArea(hole));
        });
    }
    areaPx = Math.max(0, areaPx);
    const areaM2Flat = areaPx * metersPerPx * metersPerPx;
    let pitchDeg = 0;
    try {
        if (typeof fitPlaneLinearInternal === 'function') {
            const plane = fitPlaneLinearInternal(face.points);
            const rawSlope = Math.sqrt((plane.a * plane.a) + (plane.b * plane.b));
            pitchDeg = Math.atan(rawSlope * (1 / metersPerPx)) * (180 / Math.PI);
        }
    } catch (e) {
        pitchDeg = 0;
    }
    const cos = Math.cos(pitchDeg * (Math.PI / 180));
    if (!Number.isFinite(cos) || Math.abs(cos) < 0.001) return Infinity;
    return (areaM2Flat / cos) * 10.7639;
}

function findUnrealisticPdfGeometry(report, facesData) {
    const metersPerPx = getPdfValidationMetersPerPx();
    const issues = [];

    (Array.isArray(report && report.lines) ? report.lines : []).forEach((line, idx) => {
        const length = Number(line && line.length);
        if (!Number.isFinite(length) || length > PDF_GEOMETRY_MAX_LINE_FT) {
            issues.push({
                type: 'line',
                index: idx + 1,
                value: length,
                limit: PDF_GEOMETRY_MAX_LINE_FT
            });
        }
    });

    (Array.isArray(facesData) ? facesData : []).forEach((face, faceIdx) => {
        const rings = [face && face.points, ...(Array.isArray(face && face.holes) ? face.holes : [])]
            .filter((ring) => Array.isArray(ring) && ring.length >= 2);
        rings.forEach((ring) => {
            for (let i = 0; i < ring.length; i += 1) {
                const edgeFt = getPdfValidationPointDistanceFt(ring[i], ring[(i + 1) % ring.length], metersPerPx);
                if (!Number.isFinite(edgeFt) || edgeFt > PDF_GEOMETRY_MAX_FACE_EDGE_FT) {
                    issues.push({
                        type: 'face_edge',
                        index: faceIdx + 1,
                        value: edgeFt,
                        limit: PDF_GEOMETRY_MAX_FACE_EDGE_FT
                    });
                    return;
                }
            }
        });

        const areaSqFt = getPdfValidationFaceAreaSqFt(face, metersPerPx);
        if (!Number.isFinite(areaSqFt) || areaSqFt > PDF_GEOMETRY_MAX_FACE_AREA_SQFT) {
            issues.push({
                type: 'face_area',
                index: faceIdx + 1,
                value: areaSqFt,
                limit: PDF_GEOMETRY_MAX_FACE_AREA_SQFT
            });
        }
    });

    return issues;
}

function blockUnrealisticPdfGeometryIfNeeded(report, facesData) {
    const issues = findUnrealisticPdfGeometry(report, facesData);
    if (!issues.length) return false;
    console.warn('[PDF Geometry Guard] Unrealistic geometry detected:', issues);
    const invalidIssues = issues.filter((issue) => !Number.isFinite(Number(issue && issue.value)));
    if (invalidIssues.length) {
        alert(
            'One of the faces has an invalid value and should be corrected before submitting.\n\n' +
            'A line, face edge, or face area could not be calculated. This is usually caused by the extreme pitch/height bug.'
        );
        return true;
    }

    const issueSummary = issues
        .slice(0, 4)
        .map((issue) => {
            const value = Math.round(Number(issue.value)).toLocaleString('en-US');
            const limit = Math.round(Number(issue.limit)).toLocaleString('en-US');
            if (issue.type === 'line') return `Line ${issue.index}: ${pdfMeasure(issue.value, 'ft', `${value} ft`)} (limit ${pdfMeasure(issue.limit, 'ft', `${limit} ft`)})`;
            if (issue.type === 'face_edge') return `Face ${issue.index} edge: ${pdfMeasure(issue.value, 'ft', `${value} ft`)} (limit ${pdfMeasure(issue.limit, 'ft', `${limit} ft`)})`;
            if (issue.type === 'face_area') return `Face ${issue.index} area: ${pdfMeasure(issue.value, 'sf', `${value} sq ft`)} (limit ${pdfMeasure(issue.limit, 'sf', `${limit} sq ft`)})`;
            return `Issue ${issue.index || ''}: ${value} (limit ${limit})`;
        })
        .join('\n');
    const moreText = issues.length > 4 ? `\n...and ${issues.length - 4} more.` : '';
    const confirmed = confirm(
        'One of the faces has an unusually large value.\n\n' +
        `${issueSummary}${moreText}\n\n` +
        'Please confirm that these are accurate values and that your scale is correct.\n\n' +
        'Press OK to submit anyway, or Cancel to go back and correct the geometry.'
    );
    return !confirmed;
}


async function captureStateForPDF(options = {}) {
    const captureWireframesForState = options.captureWireframes === true;
    if (typeof window.withGlobalImageContextForProjectSave === 'function'
        && window.__structureLocalImageryActive
        && !window.__pdfCaptureGlobalImageContextActive) {
        window.__pdfCaptureGlobalImageContextActive = true;
        try {
            return await window.withGlobalImageContextForProjectSave(() => captureStateForPDF(options));
        } finally {
            window.__pdfCaptureGlobalImageContextActive = false;
        }
    }
    if (typeof window.withAllStructuresEnabled === 'function' && !window.__structureModeForceAll) {
        return window.withAllStructuresEnabled(() => captureStateForPDF(options));
    }
    console.log("Capturing PDF State (v4 Square Crop)...");
    const hasFreshReport = ensureFreshMeasurementReportForPdf();
    if (!activeGeometry || !hasFreshReport || !lastRoofReport) {
        alert("Please run 'Measurements' first to generate the data required for the report.");
        return null;
    }

    // --- Configuration / Defaults ---
    const currentConfig = (window.reportConfigState) ? window.reportConfigState : (window.loadedPdfConfig || {});
    const configuredExcluded = Array.isArray(currentConfig.excludedSignatures)
        ? currentConfig.excludedSignatures
        : [];
    window.reportExcludedSignatures = new Set(configuredExcluded);
    
    // Default Image Settings
    const imgSettings = currentConfig.imageSettings || {
        mainViewId: 'solar',
        ventViewId: 'solar',
        cropPadding: 50
    };

    let mainViewId = imgSettings.mainViewId;
    let ventViewId = getPdfVentilationViewId(imgSettings);
    imgSettings.ventViewId = ventViewId;

    // --- Image Size Budget ---
    const IMG_TARGET_WIDTH = 800;
    const IMG_JPEG_QUALITY = 0.55;
    const TOP_VIEW_JPEG_QUALITY = 0.85;
    const QUAD_TARGET_WIDTH = 900;
    const QUAD_JPEG_QUALITY = 0.85;

    const btn = document.getElementById('btnPdf');
    const originalText = btn ? btn.textContent : "PDF";
    if (btn) { btn.textContent = "Capturing..."; btn.disabled = true; }

    try {
        const dims = { w: imageWidth, h: imageHeight };
        const report = lastRoofReport ? JSON.parse(JSON.stringify(lastRoofReport)) : null;
        
        // --- 1. Calculate Base Region (Geometry Bounds) ---
        let baseCrop = getGlobalCropRegion(report ? report.lines : [], dims.w, dims.h);
        
        // --- 2. Capture Top View with an auto-fit square crop ---
        let solarImg = null; 
        let mainCvs = ensureViewCanvas(mainViewId);
        const shouldFallbackToSolar =
            mainViewId !== 'solar'
            && (
                !mainCvs
                || (
                    typeof window.isReportTopViewSourceUsable === 'function'
                    && !window.isReportTopViewSourceUsable({ cropRegion: baseCrop, imageSettings: imgSettings }, mainViewId, mainCvs)
                )
            );
        if (shouldFallbackToSolar) {
            mainViewId = 'solar';
            imgSettings.mainViewId = 'solar';
            ventViewId = getPdfVentilationViewId(imgSettings);
            imgSettings.ventViewId = ventViewId;
            mainCvs = ensureViewCanvas(mainViewId);
        }
        const expandedCrop = calculateReportTopViewCrop(
            baseCrop,
            mainCvs ? mainCvs.width : dims.w,
            mainCvs ? mainCvs.height : dims.h,
            {
                modelFillRatio: 0.5,
                zoom: imgSettings.cropZoom || 1,
                sourceCanvas: mainCvs,
                avoidWhiteEdges: !!imgSettings.topViewAutoSelection || !imgSettings.topViewManualOverride
            }
        );
        
        if (mainCvs) {
            const tempCvs = document.createElement('canvas');
            tempCvs.width = expandedCrop.width;
            tempCvs.height = expandedCrop.height;
            const tCtx = tempCvs.getContext('2d');
            
            tCtx.fillStyle = '#FFFFFF';
            tCtx.fillRect(0, 0, tempCvs.width, tempCvs.height);

            tCtx.drawImage(
                mainCvs, 
                expandedCrop.minX, expandedCrop.minY, expandedCrop.width, expandedCrop.height,
                0, 0, expandedCrop.width, expandedCrop.height
            );
            
            solarImg = _downscaleCanvasToJpeg(tempCvs, IMG_TARGET_WIDTH, TOP_VIEW_JPEG_QUALITY);
            _logImageSize(`Main View (${mainViewId})`, solarImg);
        }

        // --- 4. Capture Vent View (Full Area) ---
        let ventImg = null;
        const ventCvs = ensureViewCanvas(ventViewId);
        if (ventCvs) {
            ventImg = _downscaleCanvasToJpeg(ventCvs, IMG_TARGET_WIDTH, IMG_JPEG_QUALITY);
            _logImageSize(`Vent View (${ventViewId})`, ventImg);
        }

        // --- Standard Data Capture ---
        const geometry = activeGeometry ? JSON.parse(JSON.stringify(activeGeometry)) : null;
        
        if (report && window.currentProjectManifest && window.currentProjectManifest.resident) {
            report.resident = window.currentProjectManifest.resident;
        } else if (report) {
            report.resident = { name: '', email: '', phone: '' };
        }
        normalizeReportMaterialTotals(report, 'captureStateForPDF');

        const address = document.getElementById('addressInput').value || "Project";
        const center = { lat: mapCenterLat, lng: mapCenterLng };
        
        let wireframes = [];
        if (captureWireframesForState && typeof captureWireframeViews === 'function') wireframes = await captureWireframeViews();
        if (captureWireframesForState && (!Array.isArray(wireframes) || wireframes.length !== 4)) {
            console.warn('[PDF 3D] Wireframe capture did not return all four facet views.', wireframes);
        }

        let facesData = [];
        let rawSource = null;
        if (window.lastResolvedFacesCache && Array.isArray(window.lastResolvedFacesCache)) {
            rawSource = window.lastResolvedFacesCache;
        } else if (typeof facesGroup !== 'undefined' && facesGroup) {
            rawSource = facesGroup.children
                .filter(mesh => mesh.userData && mesh.userData.faceDef)
                .map(mesh => mesh.userData.faceDef);
        }
        if (rawSource) {
            const candidates = JSON.parse(JSON.stringify(rawSource));
            facesData = candidates.filter(f => {
                if (!f.points || f.points.length < 3) return false;
                let area = 0;
                for (let i = 0; i < f.points.length; i++) {
                    const p1 = f.points[i];
                    const p2 = f.points[(i + 1) % f.points.length];
                    area += (p1.x * p2.y - p2.x * p1.y);
                }
                return Math.abs(area * 0.5) > 2.0;
            });
        }

        let structures = [];
        if (typeof detectStructures === 'function') {
            structures = detectStructures(geometry.points, geometry.connections, facesData);
        }

        const facetCount = facesData.filter(f => !isObstacleFace(f, report)).length;
        const hipLengthFt = calculateReportHipLengthFt(report);

        let manualLayerFacets = currentConfig.manualLayerFacets || {};
        let customLabels = currentConfig.customLabels || null;
        let gutterSettings = currentConfig.gutterSettings || null;
        let ventSettings = currentConfig.ventSettings || { include: true, excludedRidges: [] };
        let structureSettings = currentConfig.structureSettings || {};
        let elevationSettings = currentConfig.elevationSettings || { include: true };
        if (firstMeasurePdfQuadViewsDisabled()) {
            elevationSettings = { ...elevationSettings, include: false };
        }
        let manualTotalFacets = (typeof currentConfig.manualTotalFacets === 'number') ? currentConfig.manualTotalFacets : facetCount;
        const suggestedWaste = calculateSuggestedWasteFromFacetCount(manualTotalFacets, hipLengthFt);
        let manualWastePct = (typeof currentConfig.manualWastePct === 'number') ? currentConfig.manualWastePct : suggestedWaste;
        let brandingOverrides = currentConfig.brandingOverrides || null;

        try {
            if (!customLabels && window.buildDefaultDiagramLabels) {
                customLabels = window.buildDefaultDiagramLabels({
                    report,
                    facesData,
                    cropRegion: baseCrop,
                    dims,
                    radiusMeters: (typeof window.getRadiusMeters === 'function' && Number.isFinite(Number(window.getRadiusMeters())))
                        ? Number(window.getRadiusMeters())
                        : (
                            Number.isFinite(Number(window.RADIUS_METERS))
                                ? Number(window.RADIUS_METERS)
                                : (Number.isFinite(Number(window.currentProjectManifest?.radius_meters))
                                    ? Number(window.currentProjectManifest.radius_meters)
                                    : null)
                        ),
                    autoExcludedFacetIndexes: currentConfig.autoExcludedFacetIndexes || []
                });
            }
        } catch (e) {}

        let quadImage = null;
        if (!firstMeasurePdfQuadViewsDisabled() && window.quadViewCroppedImage) {
            quadImage = await _downscaleDataUrlToJpeg(window.quadViewCroppedImage, QUAD_TARGET_WIDTH, QUAD_JPEG_QUALITY);
        }

        const includeGutterMeasurements =
            (typeof currentConfig.includeGutterMeasurements === 'boolean')
                ? currentConfig.includeGutterMeasurements
                : (typeof window.currentProjectManifest?.include_gutter_measurements === 'boolean'
                    ? window.currentProjectManifest.include_gutter_measurements
                    : !!window.currentProjectManifest?.gutter_profile?.enabled);
        const excludedSignatures = syncReportExcludedSignatures(currentConfig);
        const capturedRadiusMeters = (
            typeof window.getRadiusMeters === 'function'
                ? Number(window.getRadiusMeters())
                : (Number.isFinite(Number(window.RADIUS_METERS)) ? Number(window.RADIUS_METERS) : Number(window.currentProjectManifest?.radius_meters))
        );

        const state = {
            exteriorReport: window.WallMode?.reportSnapshot?.() || null,
            exteriorSettings: cloneJsonSafe(exteriorSettingsObject(currentConfig.exteriorSettings), {}),
            folderId: window.currentProjectId,
            geometry, report, address, center, dims,
            radiusMeters: Number.isFinite(capturedRadiusMeters) && capturedRadiusMeters > 0 ? capturedRadiusMeters : null,
            imageMetersPerPx: (typeof window.getMetersPerPx === 'function' && Number.isFinite(Number(window.getMetersPerPx())))
                ? Number(window.getMetersPerPx())
                : null,
            solarImg, 
            ventImg, 
            wireframes, facesData, 
            cropRegion: baseCrop, 
            displayCrop: expandedCrop,
            quadImage,
            structures, structureSettings,
            manualTotalFacets, manualWastePct,
            manualLayerFacets, customLabels: customLabels || [],
            labelAutomation: cloneJsonSafe(currentConfig.labelAutomation, null),
            gutterSettings,
            includeGutterMeasurements,
            ventSettings,
            elevationSettings,
            brandingOverrides,
            imageSettings: imgSettings,
            editorCropPadding: (typeof currentConfig.editorCropPadding === 'number') ? currentConfig.editorCropPadding : 0,
            excludedSignatures
        };

        // The cover's textured render waits for its materials, then travels with the snapshot.
        if (window.ExteriorCover?.attach) await window.ExteriorCover.attach(state);

        if (captureWireframesForState && typeof ensurePdfWireframesForState === 'function') {
            await ensurePdfWireframesForState(state);
        }

        return state;

    } catch (e) {
        console.error("State Capture Failed:", e);
        alert("Error capturing report data: " + (e?.message || "Unknown error"));
        return null;
    } finally {
        if (btn) { btn.textContent = originalText; btn.disabled = false; }
    }
}
window.captureStateForPDF = captureStateForPDF;

function isCustomerFullHousePdf(state) {
    return /^exteriors_[a-f0-9]{32}$/.test(String(state?.folderId || window.currentProjectManifest?.id || window.currentProjectId || ''));
}

function shouldIncludePdfGutters(state) {
    if (isCustomerFullHousePdf(state)) return true;
    if (typeof state?.includeGutterMeasurements === 'boolean') {
        return state.includeGutterMeasurements;
    }
    if (typeof window.currentProjectManifest?.include_gutter_measurements === 'boolean') {
        return window.currentProjectManifest.include_gutter_measurements;
    }
    return !!window.currentProjectManifest?.gutter_profile?.enabled;
}

function isObstacleFace(face, report) {
    if (!face || !face.points || !face.points.length || !report || !report.lines) return false;
    const key = (p) => `${Number(p.x).toFixed(4)},${Number(p.y).toFixed(4)}`;
    const obstaclePointKeys = new Set();
    for (const line of report.lines) {
        const t = (line.type || '').toLowerCase();
        if (t === 'skylight' || t === 'chimney_edge' || t === 'chimney_back' || t === 'chimney_front') {
            if (line.points && line.points[0]) obstaclePointKeys.add(key(line.points[0]));
            if (line.points && line.points[1]) obstaclePointKeys.add(key(line.points[1]));
        }
    }
    return face.points.every(p => obstaclePointKeys.has(key(p)));
}

function ensurePdfGutterSettings(state) {
    if (!state || typeof state !== 'object') {
        return {
            downspoutSpacingFt: PDF_GUTTER_DEFAULT_DOWNSPOUT_SPACING_FT,
            miterAngleToleranceDeg: 2,
            stories: { north: '', south: '', east: '', west: '' },
            lineOverrides: {},
            miterOverrides: {}
        };
    }

    if (!state.gutterSettings || typeof state.gutterSettings !== 'object') {
        state.gutterSettings = {};
    }

    const settings = state.gutterSettings;
    const spacing = Number(settings.downspoutSpacingFt);
    const tolerance = Number(settings.miterAngleToleranceDeg);

    settings.downspoutSpacingFt = Number.isFinite(spacing) && spacing > 0 ? spacing : PDF_GUTTER_DEFAULT_DOWNSPOUT_SPACING_FT;
    settings.miterAngleToleranceDeg = Number.isFinite(tolerance) && tolerance > 0 ? tolerance : 2;

    if (!settings.stories || typeof settings.stories !== 'object') {
        settings.stories = {};
    }
    if (!settings.lineOverrides || typeof settings.lineOverrides !== 'object') {
        settings.lineOverrides = {};
    }
    if (!settings.miterOverrides || typeof settings.miterOverrides !== 'object') {
        settings.miterOverrides = {};
    }

    PDF_GUTTER_DIRECTIONS.forEach((dir) => {
        const raw = settings.stories[dir];
        settings.stories[dir] = raw == null ? '' : String(raw);
        if (settings.stories[dir] === '0') settings.stories[dir] = '';
    });

    return settings;
}

function roundPdfGutterCoord(value, factor = 10) {
    return Math.round((Number(value) || 0) * factor);
}

function getPdfGutterPointKey(point) {
    return `${roundPdfGutterCoord(point?.x)},${roundPdfGutterCoord(point?.y)}`;
}

function getPdfGutterCardinalDirection(x, y) {
    if (Math.abs(x) >= Math.abs(y)) {
        return x >= 0 ? 'east' : 'west';
    }
    return y >= 0 ? 'south' : 'north';
}

function getPdfRoofFacesForGutters(state) {
    return (state?.facesData || []).filter((face) => !isObstacleFace(face, state.report));
}

function isPointInsidePolygonPdf(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = Number(poly[i]?.x) || 0;
        const yi = Number(poly[i]?.y) || 0;
        const xj = Number(poly[j]?.x) || 0;
        const yj = Number(poly[j]?.y) || 0;
        const intersects = ((yi > y) !== (yj > y)) &&
            (x < ((xj - xi) * (y - yi)) / ((yj - yi) || 1e-9) + xi);
        if (intersects) inside = !inside;
    }
    return inside;
}

function isPointInsidePdfRoofFace(x, y, face) {
    if (!Array.isArray(face?.points) || face.points.length < 3) return false;
    if (!isPointInsidePolygonPdf(x, y, face.points)) return false;
    if (Array.isArray(face.holes)) {
        for (const hole of face.holes) {
            if (Array.isArray(hole) && hole.length >= 3 && isPointInsidePolygonPdf(x, y, hole)) {
                return false;
            }
        }
    }
    return true;
}

function arePdfReportPointsEqual(a, b, tolerance = 0.05) {
    return Math.abs((Number(a?.x) || 0) - (Number(b?.x) || 0)) <= tolerance &&
        Math.abs((Number(a?.y) || 0) - (Number(b?.y) || 0)) <= tolerance;
}

function findPdfOwningFaceForEave(line, faces) {
    const p1 = line?.points?.[0];
    const p2 = line?.points?.[1];
    if (!p1 || !p2) return null;

    for (const face of (faces || [])) {
        const ring = Array.isArray(face?.points) ? face.points : [];
        for (let i = 0; i < ring.length; i++) {
            const a = ring[i];
            const b = ring[(i + 1) % ring.length];
            if (
                (arePdfReportPointsEqual(p1, a) && arePdfReportPointsEqual(p2, b)) ||
                (arePdfReportPointsEqual(p1, b) && arePdfReportPointsEqual(p2, a))
            ) {
                return face;
            }
        }
    }

    return null;
}

function fitPdfPlaneLinear(points) {
    const valid = (points || []).filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y) && Number.isFinite(pt.z));
    const n = valid.length;
    if (!n) return null;

    let sX = 0;
    let sY = 0;
    let sZ = 0;
    let sXX = 0;
    let sYY = 0;
    let sXY = 0;
    let sXZ = 0;
    let sYZ = 0;

    for (let i = 0; i < n; i++) {
        const pt = valid[i];
        sX += pt.x;
        sY += pt.y;
        sZ += pt.z;
        sXX += pt.x * pt.x;
        sYY += pt.y * pt.y;
        sXY += pt.x * pt.y;
        sXZ += pt.x * pt.z;
        sYZ += pt.y * pt.z;
    }

    const det = n * sXX * sYY + 2 * sXY * sX * sY - sX * sX * sYY - sY * sY * sXX - n * sXY * sXY;
    if (Math.abs(det) < 1e-9) {
        return { a: 0, b: 0, c: sZ / n };
    }

    const invDet = 1 / det;
    const m00 = sXX;
    const m01 = sXY;
    const m02 = sX;
    const m10 = sXY;
    const m11 = sYY;
    const m12 = sY;
    const m20 = sX;
    const m21 = sY;
    const m22 = n;
    const r0 = sXZ;
    const r1 = sYZ;
    const r2 = sZ;

    const a = invDet * ((m11 * m22 - m12 * m21) * r0 + (m02 * m21 - m01 * m22) * r1 + (m01 * m12 - m02 * m11) * r2);
    const b = invDet * ((m12 * m20 - m10 * m22) * r0 + (m00 * m22 - m02 * m20) * r1 + (m02 * m10 - m00 * m12) * r2);
    const c = invDet * ((m10 * m21 - m11 * m20) * r0 + (m01 * m20 - m00 * m21) * r1 + (m00 * m11 - m01 * m10) * r2);
    return { a, b, c };
}

function getPdfFacePlane(face) {
    if (!face || typeof face !== 'object') return null;

    const cached = face.__pdfGutterPlaneCache;
    if (cached && Number.isFinite(cached.a) && Number.isFinite(cached.b) && Number.isFinite(cached.c)) {
        return cached;
    }

    let plane = face.plane;
    if (!(plane && Number.isFinite(plane.a) && Number.isFinite(plane.b) && Number.isFinite(plane.c))) {
        plane = fitPdfPlaneLinear(face.points);
    }

    face.__pdfGutterPlaneCache = plane && Number.isFinite(plane.a) && Number.isFinite(plane.b) && Number.isFinite(plane.c)
        ? plane
        : null;

    return face.__pdfGutterPlaneCache;
}

function getPdfFaceHeightAtPoint(face, x, y) {
    const plane = getPdfFacePlane(face);
    if (plane) return (plane.a * x) + (plane.b * y) + plane.c;

    const validZ = (Array.isArray(face?.points) ? face.points : [])
        .map((pt) => Number(pt?.z))
        .filter((value) => Number.isFinite(value));
    if (!validZ.length) return null;
    return validZ.reduce((sum, value) => sum + value, 0) / validZ.length;
}

function getPdfMaxRoofHeightAtPoint(x, y, faces) {
    let maxHeight = null;
    for (const face of (faces || [])) {
        if (!isPointInsidePdfRoofFace(x, y, face)) continue;
        const height = getPdfFaceHeightAtPoint(face, x, y);
        if (!Number.isFinite(height)) continue;
        if (maxHeight == null || height > maxHeight) {
            maxHeight = height;
        }
    }
    return maxHeight;
}

function getPdfGutterVertexHeight(vertex, items) {
    const pointHeights = (items || [])
        .map((item) => Number(item?.point?.z))
        .filter((value) => Number.isFinite(value));
    if (pointHeights.length) return Math.max(...pointHeights);

    const vertexHeight = Number(vertex?.z);
    if (Number.isFinite(vertexHeight)) return vertexHeight;

    const faceHeights = (items || [])
        .map((item) => getPdfFaceHeightAtPoint(item?.ownerFace, Number(vertex?.x) || 0, Number(vertex?.y) || 0))
        .filter((value) => Number.isFinite(value));
    if (faceHeights.length) return Math.max(...faceHeights);

    return null;
}

function isPdfPointInsideRoofAboveVertex(x, y, faces, vertexHeight) {
    const roofHeight = getPdfMaxRoofHeightAtPoint(x, y, faces);
    if (!Number.isFinite(roofHeight)) return false;
    if (!Number.isFinite(vertexHeight)) return true;
    return roofHeight >= (vertexHeight - PDF_GUTTER_HEIGHT_EPSILON);
}

function estimatePdfGutterDownspoutTotal(lengthFt, spacingFt) {
    const totalLength = Number(lengthFt) || 0;
    const spacing = Number(spacingFt) || PDF_GUTTER_DEFAULT_DOWNSPOUT_SPACING_FT;
    if (totalLength <= 0 || spacing <= 0) return 0;

    // EagleView does not publish the exact rule; their sample reports line up much
    // more closely with nearest-whole allocation off total eave length than with
    // per-side ceiling logic.
    return Math.max(1, Math.round(totalLength / spacing));
}

function distributePdfDirectionalDownspouts(directional, totalEstimatedDownspouts) {
    const activeDirections = PDF_GUTTER_DIRECTIONS
        .map((dir) => ({
            dir,
            lengthFt: Number(directional?.[dir]?.lengthFt) || 0
        }))
        .filter((entry) => entry.lengthFt > 0);

    PDF_GUTTER_DIRECTIONS.forEach((dir) => {
        if (directional?.[dir]) directional[dir].estimatedDownspouts = 0;
    });

    if (!activeDirections.length || totalEstimatedDownspouts <= 0) return;

    const totalLengthFt = activeDirections.reduce((sum, entry) => sum + entry.lengthFt, 0);
    let assigned = 0;
    const ranked = activeDirections.map((entry) => {
        const exact = totalLengthFt > 0
            ? (entry.lengthFt / totalLengthFt) * totalEstimatedDownspouts
            : 0;
        const base = Math.floor(exact);
        assigned += base;
        directional[entry.dir].estimatedDownspouts = base;
        return {
            dir: entry.dir,
            remainder: exact - base,
            lengthFt: entry.lengthFt
        };
    });

    let remaining = totalEstimatedDownspouts - assigned;
    ranked.sort((a, b) => {
        if (b.remainder !== a.remainder) return b.remainder - a.remainder;
        if (b.lengthFt !== a.lengthFt) return b.lengthFt - a.lengthFt;
        return a.dir.localeCompare(b.dir);
    });

    for (let i = 0; i < ranked.length && remaining > 0; i += 1) {
        directional[ranked[i].dir].estimatedDownspouts += 1;
        remaining -= 1;
        if (i === ranked.length - 1 && remaining > 0) i = -1;
    }
}

function buildPdfGutterMetrics(state) {
    const settings = ensurePdfGutterSettings(state);
    const faces = getPdfRoofFacesForGutters(state);
    const lines = Array.isArray(state?.report?.lines) ? state.report.lines : [];
    const eaveLines = lines
        .filter((line) => (line?.type || '').toLowerCase() === 'eave' && Array.isArray(line.points) && line.points.length >= 2)
        .map((line, index) => {
            const start = line.points[0];
            const end = line.points[1];
            const midpoint = {
                x: ((Number(start?.x) || 0) + (Number(end?.x) || 0)) / 2,
                y: ((Number(start?.y) || 0) + (Number(end?.y) || 0)) / 2
            };
            const ownerFace = findPdfOwningFaceForEave(line, faces);
            const centroid = ownerFace
                ? {
                    x: ownerFace.points.reduce((sum, pt) => sum + (Number(pt?.x) || 0), 0) / ownerFace.points.length,
                    y: ownerFace.points.reduce((sum, pt) => sum + (Number(pt?.y) || 0), 0) / ownerFace.points.length
                }
                : midpoint;
            const dx = (Number(end?.x) || 0) - (Number(start?.x) || 0);
            const dy = (Number(end?.y) || 0) - (Number(start?.y) || 0);
            const len = Math.sqrt(dx * dx + dy * dy) || 1;
            const normalA = { x: -dy / len, y: dx / len };
            const normalB = { x: dy / len, y: -dx / len };
            const toCentroid = { x: centroid.x - midpoint.x, y: centroid.y - midpoint.y };
            const dotA = normalA.x * toCentroid.x + normalA.y * toCentroid.y;
            const inward = dotA >= 0 ? normalA : normalB;
            const outward = { x: -inward.x, y: -inward.y };

            return {
                id: `gutter-eave-${index}`,
                line,
                start,
                end,
                midpoint,
                lengthFt: Number(line.length) || 0,
                direction: getPdfGutterCardinalDirection(outward.x, outward.y),
                ownerFace,
                disabled: !!settings.lineOverrides[`gutter-eave-${index}`]?.disabled
            };
        });

    const directional = {};
    PDF_GUTTER_DIRECTIONS.forEach((dir) => {
        directional[dir] = {
            lengthFt: 0,
            estimatedDownspouts: 0,
            stories: settings.stories[dir] || ''
        };
    });

    eaveLines.forEach((entry) => {
        if (entry.disabled) return;
        directional[entry.direction].lengthFt += entry.lengthFt;
    });

    const totalLengthFt = eaveLines.reduce((sum, entry) => entry.disabled ? sum : sum + entry.lengthFt, 0);
    const estimatedDownspouts = estimatePdfGutterDownspoutTotal(totalLengthFt, settings.downspoutSpacingFt);
    distributePdfDirectionalDownspouts(directional, estimatedDownspouts);

    const endpointMap = new Map();
    eaveLines.forEach((entry) => {
        [
            { point: entry.start, other: entry.end },
            { point: entry.end, other: entry.start }
        ].forEach((item) => {
            const key = getPdfGutterPointKey(item.point);
            if (!endpointMap.has(key)) endpointMap.set(key, []);
            endpointMap.get(key).push({
                point: item.point,
                other: item.other,
                ownerFace: entry.ownerFace
            });
        });
    });

    const miterCounts = { inside90: 0, outside90: 0, non90: 0 };
    const miters = [];

    endpointMap.forEach((items) => {
        if (!Array.isArray(items) || items.length !== 2) return;

        const vertex = items[0].point;
        const v1 = {
            x: (Number(items[0].other?.x) || 0) - (Number(vertex?.x) || 0),
            y: (Number(items[0].other?.y) || 0) - (Number(vertex?.y) || 0)
        };
        const v2 = {
            x: (Number(items[1].other?.x) || 0) - (Number(vertex?.x) || 0),
            y: (Number(items[1].other?.y) || 0) - (Number(vertex?.y) || 0)
        };

        const len1 = Math.sqrt(v1.x * v1.x + v1.y * v1.y);
        const len2 = Math.sqrt(v2.x * v2.x + v2.y * v2.y);
        if (len1 < 1e-6 || len2 < 1e-6) return;

        const u1 = { x: v1.x / len1, y: v1.y / len1 };
        const u2 = { x: v2.x / len2, y: v2.y / len2 };
        const dot = Math.max(-1, Math.min(1, (u1.x * u2.x) + (u1.y * u2.y)));
        const angleDeg = Math.acos(dot) * (180 / Math.PI);
        if (angleDeg < 10 || angleDeg > 170) return;

        let bisector = { x: u1.x + u2.x, y: u1.y + u2.y };
        const bisectorLen = Math.sqrt((bisector.x * bisector.x) + (bisector.y * bisector.y));
        if (bisectorLen < 1e-6) {
            bisector = { x: u1.y, y: -u1.x };
        } else {
            bisector.x /= bisectorLen;
            bisector.y /= bisectorLen;
        }

        const samplePoint = {
            x: (Number(vertex?.x) || 0) + (bisector.x * 6),
            y: (Number(vertex?.y) || 0) + (bisector.y * 6)
        };
        const vertexHeight = getPdfGutterVertexHeight(vertex, items);
        const smallerWedgeInsideRoof = isPdfPointInsideRoofAboveVertex(samplePoint.x, samplePoint.y, faces, vertexHeight);
        const isNear90 = Math.abs(angleDeg - 90) <= settings.miterAngleToleranceDeg;

        let autoType = 'non90';
        if (isNear90) autoType = smallerWedgeInsideRoof ? 'outside90' : 'inside90';

        const miterId = getPdfGutterPointKey(vertex);
        const overrideType = settings.miterOverrides[miterId];
        const effectiveType = overrideType || autoType;
        const isOff = effectiveType === 'off';
        const isOverridden = !!overrideType && overrideType !== autoType;

        if (!isOff) {
            if (effectiveType === 'inside90') miterCounts.inside90 += 1;
            else if (effectiveType === 'outside90') miterCounts.outside90 += 1;
            else miterCounts.non90 += 1;
        }

        miters.push({
            id: miterId,
            x: Number(vertex?.x) || 0,
            y: Number(vertex?.y) || 0,
            angleDeg,
            type: effectiveType,
            autoType,
            isOff,
            isOverridden
        });
    });

    const missingStories = PDF_GUTTER_DIRECTIONS.filter((dir) => String(settings.stories[dir] || '').trim() === '');

    return {
        settings,
        eaveLines,
        directional,
        miterCounts,
        miters,
        totalLengthFt,
        estimatedDownspouts,
        missingStories
    };
}

function formatPdfGutterRunLabel(value) {
    const num = Number(value) || 0;
    return pdfMeasure(num, "ft", Math.round(num).toLocaleString('en-US'));
}

console.log("RUNNING UPDATED VERSION")

function countRealFacets(state, layerNum = null) {
  const excluded = getReportExcludedSignatureSet(state);
  const autoExcluded = getReportAutoExcludedFaceIndexSet(state);
  const faces = (state.facesData || []).filter((f, idx) => {
      if (!f || !Array.isArray(f.points)) return false;
      if (autoExcluded.has(idx)) return false;
      if (isObstacleFace(f, state.report)) return false;
      const sig = getLocalFaceSignatureReport(f.points);
      return !excluded.has(sig);
  });
  return layerNum == null
    ? faces.length
    : faces.filter(f => (f.layer || 1) === layerNum).length;
}

function getPdfProjectType(state) {
    const manifestType = window.currentProjectManifest?.project_type;
    if (typeof manifestType === 'string' && manifestType.trim()) {
        return manifestType.trim().toLowerCase();
    }

    const stateType = state?.projectType || state?.project_type || state?.report?.project_type;
    if (typeof stateType === 'string' && stateType.trim()) {
        return stateType.trim().toLowerCase();
    }

    return '';
}


// ==========================================
// --- 2. PDF GENERATION ---
// ===============================================================================


/* editor_scripts/pdf.js */

// A report with Full Exterior pages: a customer full-house order, or a report whose exterior pages are on.
function isFullExteriorPdf(state) {
    return isCustomerFullHousePdf(state) || !!(state?.exteriorReport?.walls?.length && state?.exteriorSettings?.include !== false);
}
// Page orientation of the whole PDF is an organization setting (Company > Reports > Layout), one for
// roof reports (report_settings.general.report_orientation, default portrait) and one for Full Exterior
// reports (general.exterior_report_orientation, default landscape). A render override
// (pageConfigOverride.report_orientation) still wins; a report no longer carries its own orientation.
function resolvePdfOrientation(state, orgSettings, pageConfigOverride) {
    const pick = (value) => (value === 'landscape' || value === 'portrait') ? value : null;
    const general = (orgSettings && orgSettings.general) || {};
    return pick(pageConfigOverride && pageConfigOverride.report_orientation)
        || (isFullExteriorPdf(state)
            ? pick(general.exterior_report_orientation) || 'landscape'
            : pick(general.report_orientation) || 'portrait');
}
window.resolvePdfOrientation = resolvePdfOrientation;
// The Full Exterior pages a customer PDF carries (Company > Reports > Full Exterior pages, report_settings.customer
// ext_page_*). By default only the Exterior Summary, as before these settings existed.
const CUSTOMER_EXTERIOR_PAGE_DEFAULTS = { ext_page_summary: true, ext_page_elevations: false, ext_page_dimensions: false, ext_page_openings: false, ext_page_quantities: false, ext_page_allowances: false, ext_page_notes: false };
// The exterior report for drawExteriorReportPages: with more than one roof structure (merges applied; a hidden
// structure keeps its own pages, as its walls are still in the report), each goes along as its roof outlines in the
// walls' metric plan (wall_mode.js toMetric then inWallFrame), so the elevation pages are drawn per structure (FM-641).
function exteriorReportForPdf(state) {
    const report = state?.exteriorReport, ref = report?.context;
    if (!report || !ref || !Array.isArray(state.structures) || state.structures.length < 2) return report;
    const settings = Object.fromEntries(Object.entries(state.structureSettings || {}).map(([id, cfg]) => [id, { ...(cfg || {}), hidden: false }]));
    const structures = getEffectiveStructures(state.structures, settings);
    if (structures.length < 2) return report;
    const width = Number(state.dims?.w) || Number(ref.width), height = Number(state.dims?.h) || Number(ref.height), mpp = Number(state.imageMetersPerPx) || Number(ref.mpp);
    const lat = Number(state.center?.lat ?? ref.lat), lng = Number(state.center?.lng ?? ref.lng);
    if (!(width > 0 && height > 0 && mpp > 0 && Number.isFinite(lat) && Number.isFinite(lng))) return report;
    const dx = (Number(ref.lng) - lng) * 111132 * Math.cos(lat * Math.PI / 180) || 0, dy = (lat - Number(ref.lat)) * 111132 || 0;
    const plan = p => ({ x: (Number(p.x) - width / 2) * mpp - dx, y: (Number(p.y) - height / 2) * mpp - dy });
    const outlines = s => [...(s.faces || []).filter(f => f?.points?.length > 2).map(f => f.points.map(plan)), ...(s.lines || []).filter(l => l?.start && l?.end).map(l => [plan(l.start), plan(l.end)])];
    return { ...report, structures: structures.map(s => ({ id: s.id, outlines: outlines(s) })) };
}

function customerExteriorPages(settings) {
    const s = { ...CUSTOMER_EXTERIOR_PAGE_DEFAULTS, ...(settings || {}) };
    return { summary: !!s.ext_page_summary, elevations: !!s.ext_page_elevations, dimensions: !!s.ext_page_dimensions, openings: !!s.ext_page_openings, quantities: !!s.ext_page_quantities, allowances: !!s.ext_page_allowances, notes: !!s.ext_page_notes };
}
window.customerExteriorPages = customerExteriorPages;
function isPdfLandscape(doc) { return doc.internal.pageSize.getWidth() > doc.internal.pageSize.getHeight(); }

async function generatePDFFromState(state, mode = 'full', updateStatusCallback, runtimeOptions = {}) {
    if (!state || !state.geometry || !state.report) throw new Error("Missing measurement data.");
    const previousDiagramFontScale = window.PDF_DIAGRAM_FONT_SCALE;
    const previousMeasurementFontScale = window.PDF_MEASUREMENT_FONT_SCALE;
    window.PDF_DIAGRAM_FONT_SCALE = Number(state.diagramFontScale) || previousDiagramFontScale || 1.0;
    window.PDF_MEASUREMENT_FONT_SCALE = Number(state.measurementFontScale) || previousMeasurementFontScale || 1.0;
    syncReportExcludedSignatures(state);
    normalizeReportMaterialTotals(state.report, 'generatePDFFromState:precalc');
    emitPdfDebug('generate:start', {
        mode,
        summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
    });

    // --- CONFIGURATION ---
    const org = window.projectOrganization || {};
    const orgSettings = org.report_settings || {};
    const savedPdfConfig = (state.pdfConfig && typeof state.pdfConfig === 'object') ? state.pdfConfig : {};
    const savedFullPdfConfig = (savedPdfConfig.full && typeof savedPdfConfig.full === 'object')
        ? savedPdfConfig.full
        : savedPdfConfig;
    const savedSummaryPdfConfig = (savedPdfConfig.summary && typeof savedPdfConfig.summary === 'object')
        ? savedPdfConfig.summary
        : {};
    const pageConfigOverride = (runtimeOptions.pageConfigOverride && typeof runtimeOptions.pageConfigOverride === 'object')
        ? runtimeOptions.pageConfigOverride
        : {};
    const isCommercialReport = getPdfProjectType(state) === 'commercial';
    
    const guttersEnabled = shouldIncludePdfGutters(state);
    const defaults = {
        cover_show_customer: true,
        cover_show_squares: true,
        cover_show_waste: true,
        cover_show_breakdown: true,
        cover_show_pitch: true,
        cover_show_facets: true,
        page_top_view: true,
        page_elevations: true,
        page_3d: true,
        page_pitch: true,
        page_area: true,
        page_layers: true,
        page_summary: true,
        page_materials: true,
        page_ventilation: true,
        page_gutters: guttersEnabled,
        page_notes: true        // ← NEW: Notes / field page (summary only)
    };

    const fullSettings = (orgSettings.general && typeof orgSettings.general === 'object')
        ? orgSettings.general
        : {};

    let s = { ...defaults, ...fullSettings, ...savedFullPdfConfig };
    if (mode === 'summary') {
        const customerSettings = orgSettings.customer || orgSettings;
        const normalizedCustomerSettings = { ...(customerSettings || {}) };
        if (!Object.prototype.hasOwnProperty.call(normalizedCustomerSettings, 'page_gutters')) {
            normalizedCustomerSettings.page_gutters = false;
        }
        s = { ...defaults, ...normalizedCustomerSettings, ...savedSummaryPdfConfig };
    }
    s = { ...s, ...pageConfigOverride };
    // Material and ventilation estimates are only supported in imperial units.
    // Enforce this after saved settings and overrides, including summary exports.
    if (window.ReportUnits?.current().metric) {
        s.page_materials = false;
        s.page_ventilation = false;
    }
    s.page_gutters = guttersEnabled && (isCustomerFullHousePdf(state) || !!s.page_gutters);
    s.page_ventilation = !isCommercialReport && !!s.page_ventilation;
    if (firstMeasurePdfQuadViewsDisabled()) {
        s.page_elevations = false;
        if (state.elevationSettings && typeof state.elevationSettings === 'object') {
            state.elevationSettings.include = false;
        }
        state.quadImage = null;
    }

    // --- STEP 1: RECALCULATE MATH ---
    const calcResult = window.recalculateReportMaterials(state);
    state.report = calcResult.updatedReport;
    normalizeReportMaterialTotals(state.report, 'generatePDFFromState:postcalc');
    emitPdfDebug('generate:postcalc', {
        mode,
        calcResult: {
            facetCount: calcResult.facetCount,
            totalSquares: roundPdfDebugValue(calcResult.totalSquares),
            totalFootprintSqFt: roundPdfDebugValue(calcResult.totalFootprintSqFt, 2),
            atticAreaSqFt: roundPdfDebugValue(calcResult.atticAreaSqFt, 2)
        },
        summary: buildPdfDebugSummary(state, state.report, { includeFaces: true })
    });

    const { jsPDF } = window.jspdf;
    const pdfOrientation = resolvePdfOrientation(state, orgSettings, pageConfigOverride);
    const doc = new jsPDF(pdfOrientation === 'landscape' ? 'l' : 'p', 'mm', 'letter');
    const hasExterior = mode === 'full' && state.exteriorReport?.walls?.length && (isCustomerFullHousePdf(state) || state.exteriorSettings?.include !== false);
    // A report with Full Exterior pages, and a full-house customer summary, is titled Full Exterior Report
    // on its cover and in the PDF's title.
    const exteriorCover = hasExterior || (mode === 'summary' && isCustomerFullHousePdf(state) && !!state.exteriorReport?.walls?.length);
    const metadataAddress = String(state.address || '').replace(/\s+/g, ' ').trim();
    const metadataTitle = (exteriorCover ? pdfLabel('Full Exterior Report') + (metadataAddress ? ` - ${metadataAddress}` : '') : '')
        || runtimeOptions.coverTitle
        || `${mode === 'summary' ? 'FirstMate FirstMeasure Summary' : 'FirstMate FirstMeasure Report'}${metadataAddress ? ` - ${metadataAddress}` : ''}`;
    if (typeof doc.setDocumentProperties === 'function') {
        doc.setDocumentProperties({
            title: metadataTitle,
            author: 'FirstMate',
            creator: 'FirstMate',
            subject: mode === 'summary'
                ? 'FirstMate FirstMeasure roof measurement summary'
                : 'FirstMate FirstMeasure roof measurement report',
            keywords: 'FirstMate, FirstMeasure, roof measurement, report'
        });
    }
    const deterministicSeed = `${state.pdfSyncRevision || state.pdf_sync_revision || state.savedAt || state.folderId || 'firstmeasure'}:${mode}`;
    let deterministicFileId = '';
    try {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(deterministicSeed));
        deterministicFileId = Array.from(new Uint8Array(digest)).slice(0, 16).map((value) => value.toString(16).padStart(2, '0')).join('').toUpperCase();
    } catch (e) {
        deterministicFileId = Array.from(deterministicSeed).reduce((value, char) => ((value * 31) + char.charCodeAt(0)) >>> 0, 2166136261).toString(16).padStart(32, '0').slice(-32).toUpperCase();
    }
    if (typeof doc.setFileId === 'function') doc.setFileId(deterministicFileId);
    if (typeof doc.setCreationDate === 'function') {
        const requestedCreationDate = new Date(state.pdfGeneratedAt || state.savedAt || Date.now());
        const creationDate = Number.isFinite(requestedCreationDate.getTime()) ? requestedCreationDate : new Date();
        const padDatePart = (value) => String(value).padStart(2, '0');
        const pdfCreationDate = `D:${creationDate.getUTCFullYear()}${padDatePart(creationDate.getUTCMonth() + 1)}${padDatePart(creationDate.getUTCDate())}${padDatePart(creationDate.getUTCHours())}${padDatePart(creationDate.getUTCMinutes())}${padDatePart(creationDate.getUTCSeconds())}+00'00'`;
        doc.setCreationDate(pdfCreationDate);
    }
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();

    // --- BRANDING LOGIC ---
    const applyBrandingToFull = !!(runtimeOptions.applyBrandingToFull || state.applyBrandingToFull);
    const hasOrgBranding = !!(org.branding);
    const hasOverrides = !!(state.brandingOverrides &&
        (state.brandingOverrides.primaryColor || state.brandingOverrides.secondaryColor || state.brandingOverrides.logoDataUrl));
    const useBranding = ((mode === 'summary') || applyBrandingToFull) && (hasOrgBranding || hasOverrides);

    const branding = hasOrgBranding ? org.branding : {};

    let primaryColor   = { r: 200, g: 40, b: 40 };
    let secondaryColor = { r: 150, g: 0, b: 0 };
    const defaultLogoUrl = '/images/logo_red.png';
    let logoUrl = defaultLogoUrl;
    let resolvedCustomerLogoUrl = '';

    if (useBranding && hasOrgBranding) {
        if (branding.colors?.primary)   primaryColor   = hexToRgbReport(branding.colors.primary);
        if (branding.colors?.secondary) secondaryColor = hexToRgbReport(branding.colors.secondary);
        resolvedCustomerLogoUrl = firstReportLogoValue(branding, org);
        logoUrl = resolvedCustomerLogoUrl || logoUrl;
    }

    const hasOverrideLogo = !!(useBranding && state.brandingOverrides && state.brandingOverrides.logoDataUrl);
    const logoColorizedFallback = !!(useBranding && !hasOverrideLogo && !resolvedCustomerLogoUrl && logoUrl === defaultLogoUrl);

    if (useBranding && state.brandingOverrides) {
        const bo = state.brandingOverrides;
        if (bo.primaryColor)   primaryColor   = hexToRgbReport(bo.primaryColor);
        if (bo.secondaryColor) secondaryColor = hexToRgbReport(bo.secondaryColor);
    }

    const brandingColors = { primary: primaryColor, secondary: secondaryColor };
    const forceDefaultBoxes = (mode === 'full') && !applyBrandingToFull;
    window.__pdfForceDefaultBoxes = forceDefaultBoxes;
    window.__pdfBrandingColorOverride = useBranding ? primaryColor : null;

    emitPdfDebug('generate:branding', {
        mode,
        branding: {
            applyBrandingToFull,
            hasOrgBranding,
            hasOverrides,
            useBranding,
            orgPrimary: branding?.colors?.primary || null,
            orgSecondary: branding?.colors?.secondary || null,
            orgLogo: branding?.logo || null,
            orgLogoNodeUrl: branding?.logo_node_url || null,
            orgLogoUrl: branding?.logo_url || null,
            overridePrimary: state?.brandingOverrides?.primaryColor || null,
            overrideSecondary: state?.brandingOverrides?.secondaryColor || null,
            overrideLogo: state?.brandingOverrides?.logoDataUrl
                ? (String(state.brandingOverrides.logoDataUrl).startsWith('data:') ? '[data-url]' : state.brandingOverrides.logoDataUrl)
                : null,
            resolvedPrimary: primaryColor,
            resolvedSecondary: secondaryColor,
            resolvedLogoUrl: logoUrl,
            logoColorizedFallback,
            forceDefaultBoxes
        }
    });


    // --- ASSETS ---
    if (updateStatusCallback) updateStatusCallback(`Loading Assets (${mode})...`);
    
    let logoDataPromise;
    if (useBranding && state.brandingOverrides && state.brandingOverrides.logoDataUrl) {
        logoDataPromise = new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                const MAX_W = 400, MAX_H = 200;
                let w = img.width, h = img.height;
                if (w > MAX_W) { h = Math.round(h * (MAX_W / w)); w = MAX_W; }
                if (h > MAX_H) { w = Math.round(w * (MAX_H / h)); h = MAX_H; }
                const cvs = document.createElement('canvas');
                cvs.width = w; cvs.height = h;
                const ctx = cvs.getContext('2d');
                ctx.imageSmoothingEnabled = true;
                ctx.imageSmoothingQuality = 'high';
                ctx.drawImage(img, 0, 0, w, h);
                resolve(cvs.toDataURL('image/png').split(',')[1]);
            };
            img.onerror = () => resolve(state.brandingOverrides.logoDataUrl.split(',')[1] || '');
            img.src = state.brandingOverrides.logoDataUrl;
        });
    } else {
        logoDataPromise = fetchImageAssetAsPngBase64(logoUrl)
            .catch(() => fetchImageAssetAsPngBase64(defaultLogoUrl))
            .then((logoData) => logoColorizedFallback
                ? colorizePngBase64(logoData, primaryColor).catch(() => logoData)
                : logoData);
    }

    const fontFiles = pdfReportFontFiles(window.ReportUnits?.current?.().language, [state.address]);
    const fetchFonts = files => Promise.all([fetchAssetAsBase64('/fonts/' + files.regular), fetchAssetAsBase64('/fonts/' + files.bold)]);
    const [[fontRegular, fontBold], logoData] = await Promise.all([
        // A host that cannot serve the Greek font yet still renders the report, as before.
        fetchFonts(fontFiles).catch(error => {
            if (fontFiles.regular === 'Montserrat-Regular.ttf') throw error;
            console.warn('[PDF] Report font unavailable, using Montserrat', error);
            return fetchFonts(pdfReportFontFiles('en-US'));
        }),
        logoDataPromise
    ]);

    emitPdfDebug('generate:branding-assets', {
        mode,
        logoLoaded: !!logoData,
        logoBytesApprox: logoData ? Math.round((String(logoData).length * 3) / 4) : 0
    });

    doc.addFileToVFS("Montserrat-Regular.ttf", fontRegular);
    doc.addFont("Montserrat-Regular.ttf", "Montserrat", "normal");
    doc.addFileToVFS("Montserrat-Bold.ttf", fontBold);
    doc.addFont("Montserrat-Bold.ttf", "Montserrat", "bold");
    doc.setFont("Montserrat", "normal");

    // --- LAYOUT CONSTANTS ---
    const SIDEBAR_W = 10;
    const PADDING_X = 15;
    const marginLeft = SIDEBAR_W + PADDING_X;
    const availableW = pageWidth - marginLeft - PADDING_X;
    
    const bottomMargin = 18;
    const boxHeight = 58;
    const boxTopY = pageHeight - bottomMargin - boxHeight;
    // Landscape pages put the drawing on the left (mainW) and tables, legends and totals in a side panel.
    const landscape = pdfOrientation === 'landscape';
    const sideW = landscape ? Math.round(availableW * 0.36) : availableW;
    const mainW = landscape ? availableW - sideW - 8 : availableW;
    const sideX = landscape ? marginLeft + mainW + 8 : marginLeft;
    const imgRatio = state.cropRegion.width / state.cropRegion.height;
    if (!Number.isFinite(Number(state.manualTotalFacets))) {
        state.manualTotalFacets = countRealFacets(state);
    }
    let outlineImg = null;
    // Roof-only reports keep the original section titles and page order. The Full House layout (roof-prefixed
    // titles, summary and materials ahead of the diagrams) applies only to a report with Full House pages.
    // Other report languages keep the translated Full House titles: those reports never had the original ones.
    const fullHouseLayout = isCustomerFullHousePdf(state) || !!(state.exteriorReport?.walls?.length && state.exteriorSettings?.include !== false);
    const originalRoofTitles = !fullHouseLayout && /^en\b/i.test(String(window.ReportUnits?.current?.().language || 'en-US'));
    const roofTitle = (fullHouseTitle, originalTitle) => originalRoofTitles ? originalTitle : fullHouseTitle;

    let pageCount = 0;
    const beginReportPage = (title, isCover = false) => {
        pageCount++;
        if (pageCount > 1) doc.addPage();
        drawReportTemplate(doc, pageCount, logoData, isCover, title, state.address, brandingColors, state.pdfRenderDateLabel);
    };

    // ==========================================
    // PAGE 1: COVER
    // ==========================================
    if (updateStatusCallback) updateStatusCallback(`Generating Cover (${mode})...`);

    const coverTitle = runtimeOptions.coverTitle || (mode === 'summary' ? "Roof Summary" : "Project Overview");
    beginReportPage(coverTitle, true);
    // A Full Exterior report opens with the house on its cover in the customer PDF too; the customer cover's
    // boxes stay the customer ones (drawDynamicCoverPage, Company > Reports > Cover).
    if (exteriorCover) {
        doc.setFont('Montserrat', 'bold');
        doc.setFontSize(14);
        doc.setTextColor(44, 51, 60);
        doc.text(pdfLabel('Full Exterior Report'), marginLeft, 32);
    }

    // Portrait: the drawing above two summary boxes side by side. Landscape: the drawing on the
    // left at full height and the two boxes stacked in the side panel.
    const mapTopY = 40;
    const mapBottomY = landscape ? pageHeight - bottomMargin : boxTopY - 10;
    const mapH = mapBottomY - mapTopY;
    const mapX = marginLeft, mapW = mainW;
    const coverBoxW = landscape ? sideW : (availableW / 2) - 3;
    const coverBoxH = landscape ? (mapH - 6) / 2 : boxHeight;
    const coverBoxes = landscape
        ? [{ x: sideX, y: mapTopY }, { x: sideX, y: mapTopY + coverBoxH + 6 }]
        : [{ x: marginLeft, y: boxTopY }, { x: marginLeft + coverBoxW + 6, y: boxTopY }];

    drawPdfCard(doc, mapX, mapTopY, mapW, mapH, 3);

    const outlineCanvas = await createFacetCanvasFromState(state, 'OUTLINE');
    outlineImg = outlineCanvas.toDataURL('image/jpeg', 0.40);

    const inset = 2;
    if (exteriorCover) {
        window.drawExteriorCover(doc, state.exteriorReport, { x: mapX + inset, y: mapTopY + inset, w: mapW - inset * 2, h: mapH - inset * 2 }, state.exteriorSettings || {});
    } else placeImageCentered(
        doc,
        outlineImg,
        imgRatio,
        mapX + inset,
        mapTopY + inset,
        mapTopY + mapH - inset,
        mapW - inset * 2
    );

    if (!exteriorCover) drawPDFCompass(doc, mapX + 10, mapTopY + 12, 3);

    if (mode === 'full') {
        const boxWidth = coverBoxW;
        const pad = 8;

        drawSummaryBox(doc, coverBoxes[0].x, coverBoxes[0].y, boxWidth, coverBoxH, roofTitle("Roof Summary", "Project Summary"), {
            forceDefault: forceDefaultBoxes,
            colors: brandingColors,
            pad
        });

        let yCursor = coverBoxes[0].y + 16;

        const netSquares = state.report.materials.totalSquares || 0;
        const wastePct = (typeof state.manualWastePct === 'number') ? state.manualWastePct : 10;
        const wasteSquares = netSquares * (1 + (wastePct / 100));

        let domPitch = "N/A";
        let maxArea = -1;
        const squaresData = state.report.materials.squares || {};
        Object.keys(squaresData).forEach(p => {
            const val = squaresData[p];
            if (typeof val === 'number' && val > maxArea) { maxArea = val; domPitch = p; }
        });

        emitPdfDebug('page:cover', {
            mode,
            page: pageCount,
            cover: {
                netSquares: roundPdfDebugValue(netSquares),
                netSqFt: roundPdfDebugValue(netSquares * 100, 2),
                wastePct,
                wasteSquares: roundPdfDebugValue(wasteSquares),
                wasteSqFt: roundPdfDebugValue(wasteSquares * 100, 2),
                dominantPitch: domPitch,
                totalFacets: state.manualTotalFacets
            },
            summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
        });

        doc.setFontSize(9);
        doc.setFont("Montserrat", "normal");

        const coverFacetText = pdfLabel("Total Facets: {value1}", {value1: state.manualTotalFacets});
        const coverPitchText = pdfLabel("Predominant Pitch: {value1}", {value1: pdfPitch(domPitch)});
        const coverNetSquaresText = pdfLabel("{value1} (Net): {value2}", {value1: pdfAreaHeading("Total Squares"), value2: pdfMeasure(netSquares, "sq", Math.round(netSquares * 100) / 100, false)});
        const coverWasteSquaresText = pdfLabel("{value1} ({value2}% Waste): {value3}", {value1: pdfAreaHeading("Total Squares"), value2: wastePct, value3: pdfMeasure(wasteSquares, "sq", Math.round(wasteSquares * 100) / 100, false)});
        emitPdfDebug('page:cover:text', {
            mode,
            page: pageCount,
            text: {
                coverFacetText,
                coverPitchText,
                coverNetSquaresText,
                coverWasteSquaresText
            }
        });

        const box1X = coverBoxes[0].x;
        doc.text(coverFacetText, box1X + pad, yCursor); yCursor += 5;
        doc.text(coverPitchText, box1X + pad, yCursor); yCursor += 5;
        yCursor += 5;
        doc.text(coverNetSquaresText, box1X + pad, yCursor); yCursor += 5;
        doc.text(coverWasteSquaresText, box1X + pad, yCursor);

        const box2X = coverBoxes[1].x, box2Y = coverBoxes[1].y;
        drawSummaryBox(doc, box2X, box2Y, boxWidth, coverBoxH, hasExterior ? "Exterior Summary" : roofTitle("Roof Measurements", "Measurement Breakdown"), {
            forceDefault: forceDefaultBoxes,
            colors: brandingColors,
            pad
        });

        yCursor = box2Y + 16;

        if (hasExterior) {
            const exterior = state.exteriorReport;
            const rows = [
                ['Net wall area', `${pdfMeasure(exterior.totals.net, 'sf', `${Math.round(exterior.totals.net)} sq ft`)}`],
                ['Gross wall area', `${pdfMeasure(exterior.totals.gross, 'sf', `${Math.round(exterior.totals.gross)} sq ft`)}`],
                ['Wall regions', String(exterior.walls.length)],
                ['Openings', String(exterior.openings.length)],
                ['Opening area', `${pdfMeasure(exterior.totals.openingArea, 'sf', `${Math.round(exterior.totals.openingArea)} sq ft`)}`]
            ];
            rows.forEach(([label, value]) => {
                yCursor += 6 + drawPdfLabelValueRow(doc, pdfLabel(label) + ':', value, box2X + pad, box2X + boxWidth - pad, yCursor).height;
            });
        } else {
            // A label too long to stop short of its value wraps (FM-518: "Babero de encuentro con paramento" ran into
            // its length). Rows are 5 apart; when a label wraps they close up (down to 4.2) so the extra line does not push
            // a row out of the box. Rows that would still leave it are not drawn, as before.
            const left = box2X + pad, right = box2X + boxWidth - pad, lastY = box2Y + coverBoxH - 5;
            const rows = Object.keys(state.report.materials.linear || {}).filter(key => !['unknown', 'skylight back', 'skylight sides'].includes(key.toLowerCase())).map(key => {
                const val = Math.round(state.report.materials.linear[key]);
                const label = pdfLineTypeLabel(key) + ':';
                const value = pdfLabel("{value1}", {value1: pdfMeasure(state.report.materials.linear[key], 'ft', `${val}'`)});
                return { label, value, height: drawPdfLabelValueRow(doc, label, value, left, right, 0, { draw: false }).height };
            });
            const wrapped = rows.reduce((sum, r) => sum + r.height, 0);
            const step = wrapped > 0 && rows.length > 1 ? Math.max(4.2, Math.min(5, (lastY - yCursor - wrapped) / (rows.length - 1))) : 5;
            for (const row of rows) {
                if (yCursor + row.height > lastY) break;
                drawPdfLabelValueRow(doc, row.label, row.value, left, right, yCursor);
                yCursor += step + row.height;
            }
        }
    } else {
        if (landscape) drawDynamicCoverPage(doc, state, s, sideX, mapTopY, sideW, mapH, { stacked: true });
        else drawDynamicCoverPage(doc, state, s, marginLeft, boxTopY, availableW, boxHeight);
    }

    // ==========================================
    // REMAINING PAGES
    // ==========================================

    // Imagery precedes the roof and exterior measurement sections.
    if (hasExterior && s.page_top_view) {
        beginReportPage(pdfLabel('Top-Down Roof View'));
        placeImageCentered(doc, outlineImg, imgRatio, marginLeft, 35, pageHeight - 30, availableW);
        drawPDFCompass(doc, marginLeft + 10, 47, 3);
    }
    // Top View
    if (state.solarImg && s.page_top_view) {
        beginReportPage(roofTitle(pdfLabel("Roof Imagery"), "Top View"));
        const tvTopY = 35;
        const tvSize = Math.min(availableW, pageHeight - tvTopY - 30);
        const tvX = marginLeft + (availableW - tvSize) / 2;
        const tvR = 3;

        doc.setFillColor(230, 230, 230);
        doc.roundedRect(tvX + 1.5, tvTopY + 1.5, tvSize, tvSize, tvR, tvR, 'F');

        const k = tvR * 0.55228;
        doc.internal.write('q');
        const f = 72 / 25.4;
        const pH = doc.internal.pageSize.getHeight();
        const px = tvX * f, py = (pH - tvTopY) * f;
        const ps = tvSize * f, pr = tvR * f, pk = k * f;
        doc.internal.write(
            (px + pr).toFixed(2) + ' ' + py.toFixed(2) + ' m ' +
            (px + ps - pr).toFixed(2) + ' ' + py.toFixed(2) + ' l ' +
            (px + ps - pr + pk).toFixed(2) + ' ' + py.toFixed(2) + ' ' +
            (px + ps).toFixed(2) + ' ' + (py - pr + pk).toFixed(2) + ' ' +
            (px + ps).toFixed(2) + ' ' + (py - pr).toFixed(2) + ' c ' +
            (px + ps).toFixed(2) + ' ' + (py - ps + pr).toFixed(2) + ' l ' +
            (px + ps).toFixed(2) + ' ' + (py - ps + pr - pk).toFixed(2) + ' ' +
            (px + ps - pr + pk).toFixed(2) + ' ' + (py - ps).toFixed(2) + ' ' +
            (px + ps - pr).toFixed(2) + ' ' + (py - ps).toFixed(2) + ' c ' +
            (px + pr).toFixed(2) + ' ' + (py - ps).toFixed(2) + ' l ' +
            (px + pr - pk).toFixed(2) + ' ' + (py - ps).toFixed(2) + ' ' +
            px.toFixed(2) + ' ' + (py - ps + pr - pk).toFixed(2) + ' ' +
            px.toFixed(2) + ' ' + (py - ps + pr).toFixed(2) + ' c ' +
            px.toFixed(2) + ' ' + (py - pr).toFixed(2) + ' l ' +
            px.toFixed(2) + ' ' + (py - pr + pk).toFixed(2) + ' ' +
            (px + pr - pk).toFixed(2) + ' ' + py.toFixed(2) + ' ' +
            (px + pr).toFixed(2) + ' ' + py.toFixed(2) + ' c ' +
            'W n'
        );
        const bleed = 1.0;
        doc.addImage(state.solarImg, 'JPEG', tvX - bleed, tvTopY - bleed, tvSize + bleed * 2, tvSize + bleed * 2);
        doc.internal.write('Q');

        doc.setDrawColor(220, 220, 220);
        doc.setLineWidth(0.4);
        doc.roundedRect(tvX, tvTopY, tvSize, tvSize, tvR, tvR, 'S');
    }

    if (SHOW_EXTERIOR_IMAGE_PAGES && mode === 'full' && fullHouseLayout && typeof window.drawReportImagery === 'function') {
        await window.drawReportImagery(doc, state, beginReportPage, brandingColors);
    }

    // Elevations
    const hasQuadImage = !firstMeasurePdfQuadViewsDisabled() && typeof state.quadImage === 'string' && state.quadImage.trim() !== '';
    const includeElev = hasQuadImage && !(state.elevationSettings && state.elevationSettings.include === false);
    if (s.page_elevations && includeElev && !hasExterior) {
        beginReportPage(roofTitle(pdfLabel("Roof Elevations"), "3D Elevations"));
        const qImg = new Image(); qImg.src = state.quadImage;
        await new Promise(r => qImg.onload = r);
        const qRatio = qImg.width / qImg.height;
        const elevY = 35;
        const imgDims = placeImageOnPage(doc, state.quadImage, qRatio, availableW, Math.min(200, pageHeight - elevY - 30), marginLeft, elevY);
        
        const pColor = { r: 103, g: 103, b: 103 };
        const elevImgX = marginLeft + (availableW - imgDims.w) / 2;
        const cellW = imgDims.w / 2;
        const cellH = imgDims.h / 2;
        const elevLabels = ["North View", "South View", "East View", "West View"];
        const elevOffsets = [
            { dx: -2.5, dy: -1 },
            { dx: 1.5, dy: -1 },
            { dx: -2.5, dy: 4 },
            { dx: 1.5, dy: 4 }
        ];
        const elevPositions = [
            { px: elevImgX, py: elevY },
            { px: elevImgX + cellW, py: elevY },
            { px: elevImgX, py: elevY + cellH },
            { px: elevImgX + cellW, py: elevY + cellH }
        ];
        
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(10);
        
        let maxTextW = 0;
        elevLabels.forEach(label => {
            const tw = doc.getTextWidth(pdfLabel(label));
            if (tw > maxTextW) maxTextW = tw;
        });
        const uniformPillW = (maxTextW + 6) * 3;
        const pillH = 8;
        const pillR = 2;
        
        elevPositions.forEach((pos, i) => {
            const label = elevLabels[i];
            const off = elevOffsets[i];
            const pillX = pos.px + (cellW - uniformPillW) / 2 + off.dx;
            const pillY = pos.py + 2 + off.dy - 1;
            
            doc.setFillColor(pColor.r, pColor.g, pColor.b);
            doc.roundedRect(pillX, pillY, uniformPillW, pillH, pillR, pillR, 'F');
            
            doc.setTextColor(255, 255, 255);
            doc.text(pdfLabel(label), pillX + uniformPillW / 2, pillY + pillH / 2 + 1, { align: 'center' });
        });
        doc.setTextColor(0);
    }

    // Wireframes
    const wireframesForPage = s.page_3d && typeof ensurePdfWireframesForState === 'function'
        ? await ensurePdfWireframesForState(state)
        : state.wireframes;
    const hasWireframePage = await pdfWireframeSetHasVisibleInk(wireframesForPage);
    if (s.page_3d && hasExterior && state.exteriorReport.roof?.length) {
        window.ExteriorPDF.drawRoofElevations(doc, state.exteriorReport, state.exteriorSettings || {}, beginReportPage, brandingColors);
    } else if (s.page_3d && hasWireframePage) {
        beginReportPage(roofTitle(includeElev ? pdfLabel("Roof Facets") : pdfLabel("Roof Elevations"), "3D Facets"));
        // The 2 x 2 grid's cells are as tall as they are wide; on a landscape page the height limits the width.
        const gridW = Math.min(availableW, 2 * ((pageHeight - 55 - 10) / 2 - 8) + 10);
        drawQuadGridPage(doc, wireframesForPage, marginLeft + (availableW - gridW) / 2, 35, gridW, pageHeight - 55, brandingColors);
    } else if (s.page_3d) {
        console.warn('[PDF 3D] Skipping the 3D facets page because the wireframe capture was unavailable.');
    }

    const drawSummarySections = async () => {
    // Summary
    if (s.page_summary) {
        if (updateStatusCallback) updateStatusCallback("Generating Summary Page...");
        beginReportPage(roofTitle(pdfLabel("Roof Summary"), "Project Summary"));
        emitPdfDebug('page:summary', {
            mode,
            page: pageCount,
            summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
        });
        const monoCanvas = await createReliableSummaryCanvasFromState(state);
        const monoImg = monoCanvas.toDataURL('image/jpeg', 0.40);
        await drawSummaryPageLayout(doc, state.report, monoImg, imgRatio, marginLeft, 30, availableW, state.manualTotalFacets, state.manualWastePct);
    }

    // ==========================================
    // MATERIALS — SPLIT BY PITCH: STEEP vs FLAT
    // ==========================================
    const formulaMaterials = s.page_materials ? await loadReportMaterialFormula(state) : null;
    if (formulaMaterials) {
        // The organization's own material formula (GP-297): the lines its Operations Materials list shows, by group.
        // Steep and flat pages only when the formula buys for the low-slope roof; otherwise one page.
        const flatLines = formulaMaterials.lines.filter(line => line.low_slope);
        const steepLines = formulaMaterials.lines.filter(line => !line.low_slope);
        const split = formulaMaterials.low_slope && flatLines.length && steepLines.length;
        const pages = split
            ? [[roofTitle("Steep-Slope Roof Materials", "Steep-Slope Materials"), steepLines], ["Flat Roof Materials", flatLines]]
            : [[roofTitle("Roof Materials", "Materials"), formulaMaterials.lines]];
        for (const [title, lines] of pages) {
            beginReportPage(title);
            pageCount += drawFormulaMaterialTable(doc, lines, marginLeft, 40, availableW,
                { logoData, pageNum: pageCount, address: state.address, brandingColors, pageTitle: title, dateLabel: state.pdfRenderDateLabel });
        }
    } else if (s.page_materials) {
        const pitchSplit = splitSquaresByPitch(state.report.materials.squares || {}, 2);
        const hasSteep = pitchSplit.steepTotal > 0;
        const hasFlat  = pitchSplit.flatTotal > 0;

        if (hasSteep) {
            const steepTitle = hasFlat ? roofTitle("Steep-Slope Roof Materials", "Steep-Slope Materials") : roofTitle("Roof Materials", "Materials");
            beginReportPage(steepTitle);

            const matEst = estimateMaterials(state.report, hasFlat ? pitchSplit : null);

            const extraPages = drawMaterialTable(
                doc, matEst, marginLeft, 40, availableW,
                "",
                state.manualTotalFacets, state.manualWastePct,
                { logoData, pageNum: pageCount, address: state.address, brandingColors, pageTitle: steepTitle, dateLabel: state.pdfRenderDateLabel }
            );
            pageCount += extraPages;
        }

        if (hasFlat) {
            const flatTitle = hasSteep ? "Flat Roof Materials" : roofTitle("Roof Materials", "Materials");
            beginReportPage(flatTitle);

            const flatEst = estimateFlatMaterials(pitchSplit.flatTotal, state.report);

            const flatExtraPages = drawFlatMaterialTable(
                doc, flatEst, marginLeft, 40, availableW,
                state.manualWastePct,
                { logoData, pageNum: pageCount, address: state.address, brandingColors, pageTitle: flatTitle, dateLabel: state.pdfRenderDateLabel }
            );
            pageCount += flatExtraPages;
        }
    }

    // Ventilation
    if (s.page_ventilation) {
        const includeVent = !(state.ventSettings && state.ventSettings.include === false);
        if (includeVent) {
            beginReportPage(roofTitle(pdfLabel("Roof Ventilation"), "Ventilation"));
            const matEst = estimateMaterials(state.report);
            emitPdfDebug('page:ventilation', {
                mode,
                page: pageCount,
                ventilation: {
                    estimatedRoofSquares: roundPdfDebugValue(state.report?.materials?.totalSquares),
                    estimatedRoofSqFt: roundPdfDebugValue((Number(state.report?.materials?.totalSquares) || 0) * 100, 2),
                    estimatedFootprintSqFt: roundPdfDebugValue(state.report?.materials?.totalFootprintSqFt, 2),
                    estimatedAtticAreaSqFt: roundPdfDebugValue(state.report?.materials?.atticAreaSqFt, 2)
                },
                summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
            });
            await drawVentilationPage(doc, state.report, matEst, marginLeft, 35, availableW, state);
        }
    }

    };
    if (fullHouseLayout) await drawSummarySections();

    // Pitch Diagram
    if (s.page_pitch) {
        if (updateStatusCallback) updateStatusCallback(`Generating Labels (${mode})...`);
        beginReportPage(roofTitle(pdfLabel("Roof Pitch Diagram"), "Pitch Diagram"));
        const pitchCanvas = await createFacetCanvasFromState(state, 'PITCH');
        const pitchImg = pitchCanvas.toDataURL('image/jpeg', 0.40);
        // Landscape: the diagram fills the left at full height and the breakdown sits centred beside it.
        const topY = 35;
        const tableY = landscape ? topY + (pageHeight - 25 - topY - 55) / 2 : 200;
        const imageBottom = landscape ? pageHeight - 25 : tableY - 5;
        const tableX = landscape ? sideX : marginLeft, tableW = landscape ? sideW : availableW;
        const facetCountText = pdfLabel("Total Facets: {value1}", {value1: state.manualTotalFacets});

        doc.setFont("Montserrat", "bold");
        doc.setFontSize(9);
        doc.setTextColor(40, 40, 40);
        doc.text(facetCountText, marginLeft, topY - 5);
        doc.setTextColor(0);

        placeImageCentered(doc, pitchImg, imgRatio, marginLeft, topY, imageBottom, mainW);
        drawPDFCompass(doc, marginLeft + 10, topY + 10, 3);
        drawPitchTable(doc, state.report.materials.squares, tableX, tableY, tableW, true);
    }

    // Area Diagram
    if (s.page_area) {
        beginReportPage(roofTitle(pdfLabel("Roof Area Diagram"), "Area Diagram"));
        emitPdfDebug('page:area-diagram', {
            mode,
            page: pageCount,
            summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
        });
        const areaCanvas = await createFacetCanvasFromState(state, 'AREA');
        const areaImg = areaCanvas.toDataURL('image/jpeg', 0.40);
        const topY = 35;
        const tableY = landscape ? topY + (pageHeight - 25 - topY - 55) / 2 : 200;
        const tableX = landscape ? sideX : marginLeft, tableW = landscape ? sideW : availableW;
        placeImageCentered(doc, areaImg, imgRatio, marginLeft, topY, landscape ? pageHeight - 25 : tableY - 5, mainW);
        drawPDFCompass(doc, marginLeft + 10, topY + 10, 3);
        drawSummaryBox(doc, tableX, tableY, tableW, 55, "Area Breakdown");
        drawPitchTable(doc, state.report.materials.squares, tableX, tableY, tableW, false);
    }

    // Layers
    if (s.page_layers) {
        const allLayers = [1, 2, 3, 4, 5, 6].filter(n => state.report.lines.some(l => (l.points[0].layer || 1) === n));

        for (let i = 0; i < allLayers.length; i++) {
            const layerNum = allLayers[i];
            if (updateStatusCallback) updateStatusCallback(`Generating Layer ${layerNum}...`);

            beginReportPage(roofTitle(pdfLabel("Roof Layer {value1} Measurements", {value1: layerNum}), `Layer ${layerNum} Measurements`));

            const layerCanvas = await createLayerCanvasFromState(state, layerNum, true, false);
            const layerImg = layerCanvas.toDataURL('image/jpeg', 0.40);
            
            const topY = 45; 
            const pad = 8;
            const layerLines = state.report.lines.filter(l => (l.points[0].layer || 1) === layerNum);
            const layerTotals = {};
            layerLines.forEach(item => {
                if (!layerTotals[item.type]) layerTotals[item.type] = 0;
                layerTotals[item.type] += item.length;
            });
            const layerFlowTypes = Object.keys(layerTotals).filter(type => !['unknown', 'skylight', 'chimney_edge', 'chimney_back', 'chimney_front'].includes(type));
            const layerFlowLabel = (type) => `${pdfLineTypeLabel(type)}: ${pdfMeasure(layerTotals[type], 'ft', `${Math.round(layerTotals[type])}'`)}`;
            const detailsX = landscape ? sideX : marginLeft, detailsW = landscape ? sideW : availableW;
            let layerAreaSq = 0;
            let layerFacetCount = 0;
            const autoExcludedLayerFaces = getReportAutoExcludedFaceIndexSet(state);
            const layerFaces = state.facesData.filter((f, idx) => (f.layer || 1) === layerNum && !autoExcludedLayerFaces.has(idx));

            const layerLabelMap = new Map();
            if (state.customLabels && Array.isArray(state.customLabels)) {
                state.customLabels.forEach(lbl => {
                    if (lbl.faceSignature) layerLabelMap.set(lbl.faceSignature, lbl);
                });
            }
            const mPerPx = getPdfMetersPerPx(state);

            layerFaces.forEach(f => {
                if (isObstacleFace(f, state.report)) return;
                const sig = getLocalFaceSignatureReport(f.points);
                if (getReportExcludedSignatureSet(state).has(sig)) return;

                layerFacetCount++;
                const areaPx = getPdfFaceNetAreaPx(f);
                const areaM2 = areaPx * (mPerPx * mPerPx);

                let pitchDeg = 0;
                let rise12 = 0;
                let usedOverride = false;

                const lbl = layerLabelMap.get(sig);
                if (lbl && (lbl.text !== undefined || lbl.pitchText !== undefined)) {
                    const parsed = getPdfLabelRise12(lbl);
                    if (Number.isFinite(parsed)) {
                        rise12 = parsed;
                        pitchDeg = Math.atan(rise12 / 12) * (180 / Math.PI);
                        usedOverride = true;
                    }
                }

                if (!usedOverride) {
                    const rise = getFacePitchRise12(f, mPerPx);
                    rise12 = Number.isFinite(rise) ? rise : 0;
                    if (rise12 < 0) rise12 = Math.abs(rise12);
                    pitchDeg = Math.atan((rise12 / 12)) * (180 / Math.PI);
                }

                const areaSq = (areaM2 / Math.cos(pitchDeg * (Math.PI / 180))) * 10.7639 / 100;
                layerAreaSq += areaSq;
            });

            const wasteFactor = 1 + ((typeof state.manualWastePct === 'number' ? state.manualWastePct : 10) / 100);
            const layerTotalTexts = [
                pdfLabel("Facets: {value1}", {value1: layerFacetCount}),
                pdfLabel("{value1}: {value2}", {value1: pdfAreaHeading("Squares Without Waste"), value2: pdfMeasure(layerAreaSq, "sq", Math.round(layerAreaSq * 10) / 10, false)}),
                pdfLabel("{value1}: {value2}", {value1: pdfAreaHeading("Squares With Waste"), value2: pdfMeasure(layerAreaSq * wasteFactor, "sq", Math.round(layerAreaSq * wasteFactor * 10) / 10, false)})
            ];
            // The three totals, measured. Portrait: on one line at their usual columns, moved right
            // when a translation or a metric value is wider than the gap, and onto the next line
            // (6 below) when the line is full. Landscape: one per line in the narrower box. A total
            // wider than the box wraps inside it. y is below the first line; FM-378.
            const layoutLayerTotals = (left, right) => {
                doc.setFont("Montserrat", "bold"); doc.setFontSize(9);
                const columns = landscape ? [0, 0, 0] : [0, 34, 90], placed = [];
                let rowY = 0, rowH = 0, nextX = left;
                layerTotalTexts.forEach((text, i) => {
                    const lines = doc.getTextWidth(text) > right - left ? doc.splitTextToSize(text, right - left) : [text];
                    const w = Math.max(...lines.map(line => doc.getTextWidth(line)));
                    let x = Math.max(left + columns[i], nextX);
                    if (placed.length && (landscape || x + w > right)) { rowY += rowH + 6; rowH = 0; x = left; }
                    lines.forEach((line, n) => placed.push({text: line, x, y: rowY + n * 4.5}));
                    rowH = Math.max(rowH, (lines.length - 1) * 4.5);
                    nextX = x + w + 8;
                });
                return {placed, height: rowY + rowH};
            };
            // Landscape: the layer drawing fills the left. The details box is as tall as its contents
            // (the totals, then the line lengths in as many rows as they wrap to) and the key sits
            // under it in two aligned columns of the box's width; the two together are centred beside
            // the drawing. Portrait: the drawing, the legend, then the details box at the bottom, at
            // least 50 tall and taller when the totals or line lengths need more rows.
            doc.setFont("Montserrat", "normal"); doc.setFontSize(9);
            let flowRows = layerFlowTypes.length ? 1 : 0, rowX = detailsX + pad;
            layerFlowTypes.forEach(type => {
                const textW = doc.getTextWidth(layerFlowLabel(type));
                if (rowX + textW > detailsX + detailsW - pad && rowX > detailsX + pad) { rowX = detailsX + pad; flowRows++; }
                rowX += textW + 8;
            });
            const contentH = 16 + layoutLayerTotals(detailsX + pad, detailsX + detailsW - pad).height + 8 + Math.max(0, flowRows - 1) * 8 + 7;
            let detailsH = landscape ? contentH : Math.max(50, contentH), bottomBoxY = pageHeight - 25 - detailsH, legendY = pdfLegendTop(doc, state.report, detailsX, bottomBoxY);
            if (landscape) {
                const blockH = detailsH + 8 + pdfLegendGridHeight(doc, state.report, detailsW, 2);
                bottomBoxY = Math.max(topY - 10, topY - 10 + (pageHeight - 25 - (topY - 10) - blockH) / 2);
                legendY = bottomBoxY + detailsH + 8;
            }

            placeImageCentered(doc, layerImg, imgRatio, marginLeft, landscape ? topY - 10 : topY, landscape ? pageHeight - 25 : legendY - 5, mainW);
            if (landscape) drawLegendGrid(doc, state.report, detailsX, legendY, detailsW, 2);
            else drawLegend(doc, state.report, detailsX, legendY);

            drawSummaryBox(doc, detailsX, bottomBoxY, detailsW, detailsH, `Layer ${layerNum} Details`, {
                forceDefault: forceDefaultBoxes,
                colors: brandingColors,
                pad
            });
            
            doc.setFontSize(9);
            const innerLeft  = detailsX + pad;
            const innerRight = detailsX + detailsW - pad;

            let lyCursor = bottomBoxY + 16;
            const layerTotalsLayout = layoutLayerTotals(innerLeft, innerRight);
            layerTotalsLayout.placed.forEach(item => doc.text(item.text, item.x, lyCursor + item.y));
            lyCursor += layerTotalsLayout.height;

            doc.setFont("Montserrat", "normal");
            lyCursor += 8;

            doc.setDrawColor(220);
            doc.line(innerLeft, lyCursor - 4, innerRight, lyCursor - 4);

            const itemGap = 8;
            let flowX = innerLeft;

            layerFlowTypes.forEach((type) => {
                const label = layerFlowLabel(type);
                const textW = doc.getTextWidth(label);

                if (flowX + textW > innerRight && flowX > innerLeft) {
                    flowX = innerLeft;
                    lyCursor += 8;
                }

                doc.text(pdfLabel(label), flowX, lyCursor);
                flowX += textW + itemGap;
            });
        }
    }

    // Structures
    const rawStructures = state.structures || [];
    const effectiveStructures = getEffectiveStructures(rawStructures, state.structureSettings || {});
    const forceStructurePreviewPage = !!(s.page_structures_preview === true && rawStructures.length > 1);
    const structuresForPage = (effectiveStructures && effectiveStructures.length > 1)
        ? effectiveStructures
        : (forceStructurePreviewPage ? getEffectiveStructures(rawStructures, {}) : []);
    if (structuresForPage && structuresForPage.length > 1) {
        const total = structuresForPage.length;
        const perPage = (total === 4) ? 2 : 3;
        const chunks = [];
        for (let i = 0; i < total; i += perPage) {
            chunks.push(structuresForPage.slice(i, i + perPage));
        }

        for (let ci = 0; ci < chunks.length; ci++) {
            const subtitle = chunks.length > 1
                ? `Structure Breakdown (${ci + 1} of ${chunks.length})`
                : "Structure Breakdown";
            beginReportPage(subtitle);
            await drawStructuresBatch(doc, chunks[ci], state, marginLeft, 35, availableW, pageHeight - 65);
        }
    }

    if (!fullHouseLayout) await drawSummarySections();

    // Gutters
    if (s.page_gutters) {
        const gutterMetrics = buildPdfGutterMetrics(state);
        if (gutterMetrics.eaveLines.length > 0) {
            if (updateStatusCallback) updateStatusCallback("Generating Gutter Page...");
            beginReportPage(pdfLabel("Gutters"));
            await drawGutterPage(doc, state, gutterMetrics, marginLeft, 35, availableW, pageHeight - 60, brandingColors);
        }
    }

    // Holiday Lights: ordered with the report (free); no setting hides it.
    if (shouldIncludePdfHolidayLights(state)) {
        const holidayModel = resolvePdfHolidayLightsModel(state);
        if (holidayModel) {
            if (updateStatusCallback) updateStatusCallback("Generating Holiday Lights Page...");
            beginReportPage(pdfLabel("Holiday Lights"));
            await drawHolidayLightsPage(doc, state, holidayModel, marginLeft, 35, availableW, pageHeight - 60, brandingColors);
        }
    }

    // A full-house customer summary carries the Full Exterior pages the organization chose (customerExteriorPages;
    // by default only the Exterior Summary). The full report keeps every exterior page.
    const summaryExteriorPages = mode === 'summary' && isCustomerFullHousePdf(state) && state.exteriorReport?.walls?.length ? customerExteriorPages(s) : null;
    if (summaryExteriorPages && Object.entries(summaryExteriorPages).some(([key, on]) => on && key !== 'notes')) {
        if (updateStatusCallback) updateStatusCallback('Generating exterior pages...');
        window.drawExteriorReportPages(doc, exteriorReportForPdf(state), state.exteriorSettings || {}, beginReportPage, brandingColors, summaryExteriorPages);
    }

    if (hasExterior) {
        if (updateStatusCallback) updateStatusCallback('Generating exterior report pages...');
        window.drawExteriorReportPages(doc, exteriorReportForPdf(state), state.exteriorSettings || {}, beginReportPage, brandingColors);
    }

    // ==========================================
    // NOTES PAGE
    // ==========================================
    if (s.page_notes) {
        if (updateStatusCallback) updateStatusCallback("Generating Notes Page...");
        beginReportPage(roofTitle(pdfLabel("Roof Notes"), "Notes"));

        if (!outlineImg) {
            const outlineCanvas = await createFacetCanvasFromState(state, 'OUTLINE');
            outlineImg = outlineCanvas.toDataURL('image/jpeg', 0.40);
        }
        let notesDiagramImg = outlineImg;
        try {
            const notesDiagramCanvas = await createNotesFacetReferenceCanvasFromState(state);
            notesDiagramImg = notesDiagramCanvas.toDataURL('image/jpeg', 0.40);
        } catch (e) {
            console.warn('[PDF] Failed to draw notes facet reference labels; using plain outline.', e);
        }

        await drawNotesPage(doc, state, notesDiagramImg, imgRatio, marginLeft, 35, availableW, pageHeight - 50, brandingColors);
    }


    if ((hasExterior && s.page_notes) || summaryExteriorPages?.notes) {
        window.drawExteriorNotes(doc, state.exteriorReport, state.exteriorSettings || {}, beginReportPage, brandingColors);
    }

    // ==========================================
    // UPLOAD / SAVE
    // ==========================================
    if (updateStatusCallback) updateStatusCallback(`Uploading ${mode}...`);
    
    const safeAddress = String(state.address || "Project")
        .replace(/,/g, '')
        .replace(/\./g, '')
        .replace(/\s+/g, ' ')
        .replace(/[/\\?%*:|"<>]/g, '-')
        .trim();

    const filename = runtimeOptions.outputFileName || ((mode === 'summary') ? `Summary - ${safeAddress}.pdf` : `Report - ${safeAddress}.pdf`);
    const pdfBlob = doc.output('blob');
    console.log(`[PDF-SIZE] TOTAL: ${Math.round(pdfBlob.size / 1024)} KB`);
    emitPdfDebug('generate:complete', {
        mode,
        filename,
        pdfSizeKb: Math.round(pdfBlob.size / 1024),
        summary: buildPdfDebugSummary(state, state.report, { includeFaces: false })
    });

    try {
        if (!runtimeOptions.skipUpload) {
            await window.firstMeasureUploadArtifact(
                state.folderId,
                pdfBlob,
                mode === 'summary' ? 'Summary.pdf' : 'Report.pdf'
            );
            
            if (mode === 'full' && !runtimeOptions.skipStatusUpdate) {
                await window.firstMeasureSetProjectStatus(state.folderId, 'awaiting_review');
            }
        }
    } catch (e) {
        console.error(`Failed to upload ${mode} report:`, e);
    }

    window.__pdfBrandingColorOverride = null;
    window.__pdfForceDefaultBoxes = false;
    window.PDF_DIAGRAM_FONT_SCALE = previousDiagramFontScale;
    window.PDF_MEASUREMENT_FONT_SCALE = previousMeasurementFontScale;

    return { blob: pdfBlob, filename };
}
window.generatePDFFromState = generatePDFFromState;



function triggerBlobDownload(blob, filename) {
    return new Promise(resolve => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
            resolve();
        }, 500);
    });
}
window.triggerBlobDownload = triggerBlobDownload;

// Draws a "summary-style" card (shadow + rounded border) WITHOUT the left color strip.
function drawPdfCard(doc, x, y, w, h, radius = 3) {
    // Shadow
    doc.setFillColor(230, 230, 230);
    doc.roundedRect(x + 1.5, y + 1.5, w, h, radius, radius, 'F');

    // Card + border
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(220, 220, 220);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, w, h, radius, radius, 'FD');
}


// --- UPDATED: Dynamic Cover Page (Summary Only) ---
// options.stacked (landscape side panel): "Prepared For" above "Roof Measurements", and the line
// lengths listed under the totals instead of beside them.
function drawDynamicCoverPage(doc, state, settings, x, y, w, h, options = {}) {
    const showCustomer = settings.cover_show_customer;
    const showStats = (settings.cover_show_squares || settings.cover_show_waste || settings.cover_show_pitch || settings.cover_show_facets);
    const showLines = settings.cover_show_breakdown;

    // --- COLOR SETUP ---
    let pColor = { r: 200, g: 40, b: 40 }; 
    if (window.projectOrganization && window.projectOrganization.branding && window.projectOrganization.branding.colors) {
        const c = window.projectOrganization.branding.colors.primary;
        if (c) {
            const hex = c.replace('#','');
            pColor = {
                r: parseInt(hex.substring(0,2), 16),
                g: parseInt(hex.substring(2,4), 16),
                b: parseInt(hex.substring(4,6), 16)
            };
        }
    }
    // Override from per-report branding
    if (state.brandingOverrides && state.brandingOverrides.primaryColor) {
        pColor = hexToRgbReport(state.brandingOverrides.primaryColor);
    }

    const gap = 8;
    let leftW = 0;
    let rightW = 0;
    let rightX = x;

    if (showCustomer) {
        leftW = (w * 0.4) - (gap / 2);
        rightW = (w * 0.6) - (gap / 2);
        rightX = x + leftW + gap;
        if (!showStats && !showLines) leftW = w;
    } else {
        rightW = w;
        rightX = x;
    }
    const stacked = !!options.stacked;
    let custH = h, rightY = y, rightH = h;
    if (stacked) {
        leftW = w; rightW = w; rightX = x;
        if (showCustomer && (showStats || showLines)) { custH = 50; rightY = y + custH + 6; rightH = h - custH - 6; }
    }

    const drawStyledBox = (bx, by, bw, bh, title) => {
        doc.setFillColor(230, 230, 230);
        doc.roundedRect(bx + 1.5, by + 1.5, bw, bh, 3, 3, 'F');

        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(220, 220, 220);
        doc.setLineWidth(0.3);
        doc.roundedRect(bx, by, bw, bh, 3, 3, 'FD');

        doc.setFillColor(pColor.r, pColor.g, pColor.b);
        
        const r = 3;         
        const wStrip = 2.0; 
        const k = r * 0.55228;

        doc.lines(
            [
                [-(wStrip - r), 0], 
                [-k, 0, -r, r - k, -r, r],
                [0, bh - (2 * r)],
                [0, k, r - k, r, r, r],
                [(wStrip - r), 0],
                [0, -bh]
            ], 
            bx + wStrip, by,
            [1, 1], 
            'F', 
            false 
        );

        if (title) {
            doc.setFontSize(9);
            doc.setTextColor(150); 
            doc.setFont("Montserrat", "bold");
            doc.text(pdfUpper(pdfLabel(title)), bx + 8, by + 7);
        }
    };

    // --- LEFT BOX: Prepared For ---
    if (showCustomer) {
        drawStyledBox(x, y, leftW, custH, "Prepared For");
        
        doc.setFontSize(11);
        doc.setTextColor(50);
        doc.setFont("Montserrat", "bold");
        
        const rName = (state.report && state.report.resident && state.report.resident.name) ? state.report.resident.name : "Homeowner";
        const rEmail = (state.report && state.report.resident && state.report.resident.email) ? state.report.resident.email : "";
        const rawPhone = (state.report && state.report.resident && state.report.resident.phone) ? state.report.resident.phone : "";
        const rPhone = formatPhone(rawPhone);

        let cy = y + 14; 
        const nameLines = doc.splitTextToSize(rName, leftW - 16);
        doc.text(nameLines, x + 8, cy);
        cy += (nameLines.length - 1) * 5;
        
        doc.setFont("Montserrat", "normal");
        doc.setFontSize(10);
        
        if(state.address) {
            cy += 5;
            const splitAddr = doc.splitTextToSize(state.address, leftW - 16);
            doc.text(splitAddr, x + 8, cy);
            cy += (splitAddr.length * 4);
        }

        cy += 2;
        doc.setFontSize(9);
        doc.setTextColor(80);
        
        if (rPhone) { doc.text(rPhone, x + 8, cy); cy += 5; }
        if (rEmail) { doc.text(rEmail, x + 8, cy); }
    }

    // --- RIGHT BOX: Roof Measurements ---
    if (showStats || showLines) {
        drawStyledBox(rightX, rightY, rightW, rightH, "Roof Measurements");

        const boxPad = 8;
        let leftColX = rightX + boxPad;
        let rightColX;
        if (showStats && showLines && !stacked) {
            rightColX = rightX + (rightW * 0.62);
        } else {
            rightColX = rightX + boxPad;
        }
        let statsEndY = rightY + 14;
        // How far right the stats reach, in the fonts they are drawn in (the lines column may start right after them).
        let statsRight = leftColX;
        const statText = (text, ty) => {
            doc.text(text, leftColX, ty);
            statsRight = Math.max(statsRight, leftColX + doc.getTextWidth(text));
        };

        if (showStats) {
            let cy = rightY + 14;
            const netSquares = state.report.materials.totalSquares || 0;
            const wastePct = (typeof state.manualWastePct === 'number') ? state.manualWastePct : 10;
            const wasteSquares = netSquares * (1 + (wastePct / 100));
            
            if (settings.cover_show_squares) {
                const val = settings.cover_show_waste ? wasteSquares : netSquares;
                doc.setFontSize(10);
                doc.setTextColor(50);
                doc.setFont("Montserrat", "bold");
                statText(
                    settings.cover_show_waste
                        ? pdfLabel("{value1} (+{value2}% Waste)", {value1: pdfAreaHeading("Total Squares"), value2: wastePct})
                        : pdfAreaHeading("Total Squares"),
                    cy
                );
                
                cy += 9;
                doc.setFontSize(28); 
                doc.setTextColor(pColor.r, pColor.g, pColor.b);
                statText(pdfLabel("{value1}", {value1: pdfMeasure(val, "sq", Math.round(val * 100) / 100, false)}), cy);
                
                cy += 7;
            }

            doc.setFontSize(9);
            doc.setTextColor(80);
            doc.setFont("Montserrat", "normal");
            const statLineH = 4.5;

            if (settings.cover_show_pitch) {
                let domPitch = "N/A";
                let maxArea = -1;
                const squaresData = state.report.materials.squares || {};
                Object.keys(squaresData).forEach(p => {
                    const val = squaresData[p];
                    if (typeof val === 'number' && val > maxArea) { maxArea = val; domPitch = p; }
                });
                statText(pdfLabel("Pitch: {value1}", {value1: pdfPitch(domPitch)}), cy); cy += statLineH;
            }
            if (settings.cover_show_waste) {
                statText(pdfLabel("Waste: {value1}%", {value1: wastePct}), cy); cy += statLineH;
            }
            if (settings.cover_show_facets) {
                statText(pdfLabel("Facets: {value1}", {value1: state.manualTotalFacets}), cy); cy += statLineH;
            }
            statsEndY = cy + 4;
        }

        if (showLines) {
            let cy = stacked && showStats ? statsEndY + 2 : rightY + 14;
            const lin = state.report.materials.linear || {};

            const types = [
                { key: 'ridge',     label: 'Ridge' },
                { key: 'hip',       label: 'Hip' },
                { key: 'valley',    label: 'Valley' },
                { key: 'rake',      label: 'Rake' },
                { key: 'eave',      label: 'Eave' },
                { key: 'head_wall', label: 'Headwall' },
                { key: 'side_wall', label: 'Sidewall' },
                { key: 'trans',     label: 'Transition' },
                { key: 'parapet',   label: 'Parapet' }
            ];

            const rows = types.map(t => {
                const matchKey = Object.keys(lin).find(k => k.toLowerCase().includes(t.key));
                const val = matchKey ? Math.round(lin[matchKey]) : 0;
                return val > 0 ? { label: pdfLabel(t.label), value: pdfLabel("{value1}", {value1: pdfMeasure(lin[matchKey], 'ft', `${val}'`)}) } : null;
            }).filter(Boolean);

            // Labels never run into their values (FM-518). Beside the stats, the column starts at 62% as before, or
            // further left (never into the stats) when its labels need the room. A label that still does not fit wraps
            // between words; while one needs more than two lines, or the wrapped rows would leave the box, every row
            // gets smaller together (down to 7.5 pt, then words break inside). Rows that fit at 9 pt are drawn as before.
            const right = rightX + rightW - boxPad, bottom = rightY + rightH - 3;
            let labelX = rightColX + 2;
            if (showStats && !stacked && rows.length) {
                doc.setFontSize(9);
                doc.setFont("Montserrat", "normal");
                const labelW = Math.max(...rows.map(r => doc.getTextWidth(r.label)));
                doc.setFont("Montserrat", "bold");
                const valueW = Math.max(...rows.map(r => doc.getTextWidth(r.value)));
                labelX = Math.min(labelX, Math.max(statsRight + 5, right - valueW - 3 - labelW));
            }
            const layoutAt = (size, breakWords) => {
                doc.setFontSize(size);
                const step = 5 * size / 9;
                const laid = rows.map(r => ({ ...r, ...drawPdfLabelValueRow(doc, r.label, r.value, labelX, right, 0, { valueStyle: 'bold', breakWords, draw: false }) }));
                const height = Math.max(0, laid.length - 1) * step + laid.reduce((sum, r) => sum + r.height, 0);
                const wraps = laid.some(r => r.lines.length > 1);
                return { size, step, laid, ok: laid.every(r => r.fits) && (!wraps || (laid.every(r => r.lines.length <= 2) && cy + height <= bottom)) };
            };
            let layout = null;
            for (const breakWords of [false, true]) {
                for (let size = 9; size >= 7.5 && !layout; size -= 0.5) {
                    const at = layoutAt(size, breakWords);
                    if (at.ok) layout = at;
                }
                if (layout) break;
            }
            if (!layout) layout = layoutAt(7.5, true);

            doc.setFontSize(layout.size);
            layout.laid.forEach(r => {
                drawPdfLabelValueRow(doc, r.label, r.value, labelX, right, cy, { labelColor: 80, valueStyle: 'bold', valueColor: 0 });
                cy += layout.step + r.height;
            });
        }
    }
}



window.generatePDFFromState = generatePDFFromState;



function getPdfDominantPitchLabel(squaresData) {
  if (!squaresData || typeof squaresData !== 'object') return "N/A";

  let domPitch = "N/A";
  let maxArea = -1;
  Object.keys(squaresData).forEach((pitch) => {
    const value = Number(squaresData[pitch]);
    if (!Number.isFinite(value) || value <= maxArea) return;
    maxArea = value;
    domPitch = pitch;
  });

  return domPitch;
}

function getPdfStructureFaceRowIndex(state) {
  if (state && state.__pdfStructureFaceRowIndex instanceof Map) {
    return state.__pdfStructureFaceRowIndex;
  }

  const index = new Map();
  const rows = collectPdfFaceDebugRows(state, state && state.report ? state.report : null);
  rows.forEach((row) => {
    if (!row || !row.signature) return;
    index.set(row.signature, row);
  });

  if (state && typeof state === 'object') {
    state.__pdfStructureFaceRowIndex = index;
  }

  return index;
}

function getPdfStructureMetrics(state, structure) {
  const rowIndex = getPdfStructureFaceRowIndex(state);
  const pitchSquares = {};
  let netSqFt = 0;
  let footprintSqFt = 0;
  let activeFaceCount = 0;
  const seenSignatures = new Set();

  (structure && Array.isArray(structure.faces) ? structure.faces : []).forEach((face) => {
    const signature = (typeof getLocalFaceSignatureReport === 'function')
      ? getLocalFaceSignatureReport(face.points)
      : window.getLocalFaceSignatureReport(face.points);
    if (!signature || seenSignatures.has(signature)) return;
    seenSignatures.add(signature);

    const row = rowIndex.get(signature);
    if (!row) return;

    const sqFt = Number(row.sq_ft) || 0;
    const squares = Number(row.squares) || 0;
    netSqFt += sqFt;
    footprintSqFt += Number(row.footprint_sq_ft) || 0;
    activeFaceCount++;

    if (!pitchSquares[row.pitch_label]) pitchSquares[row.pitch_label] = 0;
    pitchSquares[row.pitch_label] += squares;
  });

  return {
    activeFaceCount,
    netSqFt,
    netSquares: netSqFt / 100,
    footprintSqFt,
    pitchSquares,
    predominantPitch: getPdfDominantPitchLabel(pitchSquares)
  };
}

function getPdfLinePointPair(line) {
  if (Array.isArray(line?.points) && line.points.length >= 2) return [line.points[0], line.points[1]];
  if (line?.start && line?.end) return [line.start, line.end];
  if (line?.conn?.start && line?.conn?.end) return [line.conn.start, line.conn.end];
  return [null, null];
}

function getPdfLineEndpointKey(a, b) {
  if (!a || !b) return '';
  const pointKey = (p) => {
    const x = Number(p.x);
    const y = Number(p.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return '';
    return `${Math.round(x * 1000)},${Math.round(y * 1000)}`;
  };
  const ak = pointKey(a);
  const bk = pointKey(b);
  if (!ak || !bk) return '';
  return ak < bk ? `${ak}|${bk}` : `${bk}|${ak}`;
}

function getPdfReportLineLengthIndex(state) {
  if (state && state.__pdfReportLineLengthIndex instanceof Map) {
    return state.__pdfReportLineLengthIndex;
  }

  const index = new Map();
  const lines = Array.isArray(state?.report?.lines) ? state.report.lines : [];
  lines.forEach((line) => {
    const [start, end] = getPdfLinePointPair(line);
    const key = getPdfLineEndpointKey(start, end);
    const lengthFt = Number(line?.length_ft ?? line?.lengthFt ?? line?.feet ?? line?.ft ?? line?.length);
    if (!key || !Number.isFinite(lengthFt) || lengthFt < 0) return;

    if (!index.has(key)) index.set(key, []);
    index.get(key).push({
      type: String(line?.type || '').toLowerCase(),
      lengthFt
    });
  });

  if (state && typeof state === 'object') {
    state.__pdfReportLineLengthIndex = index;
  }

  return index;
}

function findPdfNearestReportLineMeasurement(state, line) {
  const [start, end] = getPdfLinePointPair(line);
  if (!start || !end) return null;

  const lineType = String(line?.type || '').toLowerCase();
  const structureMidX = ((Number(start.x) || 0) + (Number(end.x) || 0)) / 2;
  const structureMidY = ((Number(start.y) || 0) + (Number(end.y) || 0)) / 2;
  const structureLenPx = Math.hypot(
    (Number(end.x) || 0) - (Number(start.x) || 0),
    (Number(end.y) || 0) - (Number(start.y) || 0)
  );

  let best = null;
  const lines = Array.isArray(state?.report?.lines) ? state.report.lines : [];
  lines.forEach((reportLine) => {
    const reportType = String(reportLine?.type || '').toLowerCase();
    if (lineType && reportType && lineType !== reportType) return;

    const [reportStart, reportEnd] = getPdfLinePointPair(reportLine);
    if (!reportStart || !reportEnd) return;

    const lengthFt = Number(reportLine?.length_ft ?? reportLine?.lengthFt ?? reportLine?.feet ?? reportLine?.ft ?? reportLine?.length);
    if (!Number.isFinite(lengthFt) || lengthFt < 0) return;

    const reportMidX = ((Number(reportStart.x) || 0) + (Number(reportEnd.x) || 0)) / 2;
    const reportMidY = ((Number(reportStart.y) || 0) + (Number(reportEnd.y) || 0)) / 2;
    const reportLenPx = Math.hypot(
      (Number(reportEnd.x) || 0) - (Number(reportStart.x) || 0),
      (Number(reportEnd.y) || 0) - (Number(reportStart.y) || 0)
    );

    const midpointDelta = Math.hypot(structureMidX - reportMidX, structureMidY - reportMidY);
    const lengthDelta = Math.abs(structureLenPx - reportLenPx);
    const tolerance = Math.max(2, Math.min(20, Math.max(structureLenPx, reportLenPx) * 0.02));
    if (midpointDelta > tolerance || lengthDelta > tolerance) return;

    const score = midpointDelta + lengthDelta;
    if (!best || score < best.score) {
      best = {
        score,
        type: reportType || lineType,
        lengthFt
      };
    }
  });

  return best;
}

function getPdfStructureLineMeasurement(state, line, mPerPx) {
  const [start, end] = getPdfLinePointPair(line);
  const key = getPdfLineEndpointKey(start, end);
  const reportMatches = key ? getPdfReportLineLengthIndex(state).get(key) : null;
  if (Array.isArray(reportMatches) && reportMatches.length) {
    const lineType = String(line?.type || '').toLowerCase();
    const typeMatch = reportMatches.find((item) => item.type && lineType && item.type === lineType);
    const match = typeMatch || reportMatches[0];
    return {
      type: match.type || lineType,
      lengthFt: match.lengthFt
    };
  }

  const nearestReportLine = findPdfNearestReportLineMeasurement(state, line);
  if (nearestReportLine) {
    return {
      type: nearestReportLine.type,
      lengthFt: nearestReportLine.lengthFt
    };
  }

  const hasReportLines = Array.isArray(state?.report?.lines) && state.report.lines.length;
  const hasLinearTotals = !!(state?.report?.materials?.linear && typeof state.report.materials.linear === 'object');
  if (hasReportLines || hasLinearTotals) {
    if (typeof console !== 'undefined' && typeof console.warn === 'function') {
      console.warn('[PDF] Structure line missing finalized report measurement; omitting from structure totals.', {
        type: line?.type || '',
        key
      });
    }
    return {
      type: String(line?.type || '').toLowerCase(),
      lengthFt: 0
    };
  }

  if (!start || !end) {
    return {
      type: String(line?.type || '').toLowerCase(),
      lengthFt: 0
    };
  }

  const dx = ((Number(end.x) || 0) - (Number(start.x) || 0)) * mPerPx;
  const dy = ((Number(end.y) || 0) - (Number(start.y) || 0)) * mPerPx;
  const dz = (Number(start.z) || 0) - (Number(end.z) || 0);
  return {
    type: String(line?.type || '').toLowerCase(),
    lengthFt: Math.sqrt(dx*dx + dy*dy + dz*dz) * 3.28084
  };
}

async function drawStructuresBatch(doc, structs, state, x, y, w, h) {
  const count = structs.length;
  const maxCols = Math.min(count, 3); // never more than 3 columns
  const colGap = 10;
  const colW = (w - (colGap * (maxCols - 1))) / maxCols;
  let currX = x;
  const wastePct = state.manualWastePct || 10;
  const mPerPx = getPdfMetersPerPx(state);
  
  for (let i = 0; i < count; i++) {
    const s = structs[i];
    doc.setFillColor(245, 245, 245);
    doc.rect(currX, y, colW, 8, 'F');
    doc.setDrawColor(200);
    doc.rect(currX, y, colW, h, 'S');
    
    let titleLabel = pdfLabel("Structure {value1}", {value1:s.id});
    doc.setFontSize(9);
    doc.setFont("Montserrat", "bold");
    doc.setTextColor(50);
    doc.text(pdfLabel(titleLabel), currX + colW/2, y + 5.5, { align: 'center' });
    
    const canvas = await createStructureCanvas(state, s);
    const imgData = canvas.toDataURL('image/jpeg', 0.40);
    const maxImgH = Math.min(65, h * 0.38); // 65 mm in portrait; shorter on a landscape page
    const sRatio = canvas.width / canvas.height;
    let pW = colW - 6;
    let pH = pW / sRatio;
    if (pH > maxImgH) { pH = maxImgH; pW = pH * sRatio; }
    const imgY = y + 12;
    doc.addImage(imgData, 'JPEG', currX + 3 + (colW - 6 - pW)/2, imgY, pW, pH);
    
    const structureMetrics = getPdfStructureMetrics(state, s);
    const sSqFt = Math.round(structureMetrics.netSqFt || 0);
    const sSquaresWaste = Math.ceil((structureMetrics.netSquares || 0) * (1 + wastePct/100));

    const stats = { Eaves:0, Rakes:0, Ridges:0, Hips:0, Valleys:0, Trans:0 };
    let skylights = 0, chimneys = 0;
    if (s.lines) {
      s.lines.forEach(l => {
        const measurement = getPdfStructureLineMeasurement(state, l, mPerPx);
        const lenFt = measurement.lengthFt;
        const t = measurement.type;
        if (t.includes('eave')) stats.Eaves += lenFt;
        else if (t.includes('rake')) stats.Rakes += lenFt;
        else if (t.includes('ridge')) stats.Ridges += lenFt;
        else if (t.includes('hip')) stats.Hips += lenFt;
        else if (t.includes('valley')) stats.Valleys += lenFt;
        else if (t.includes('step') || t.includes('wall') || t.includes('trans')) stats.Trans += lenFt;
      });
      skylights = countConnectedRoofFeatures(s.lines, ['skylight']);
      chimneys = countConnectedRoofFeatures(s.lines, ['chimney_edge', 'chimney_back', 'chimney_front']);
    }
    
    let statsY = imgY + maxImgH + 8;
    doc.setDrawColor(220);
    doc.setLineWidth(0.5);
    doc.line(currX + 3, statsY, currX + colW - 3, statsY);
    statsY += 5;
    doc.setFontSize(8);
    
    const drawRow = (lbl, val, bold=false, color="#000000") => {
      doc.setFont("Montserrat", "normal");
      doc.setTextColor(80);
      doc.text(pdfLabel(lbl), currX + 5, statsY);
      doc.setFont("Montserrat", bold ? "bold" : "normal");
      doc.setTextColor(color);
      doc.text(val, currX + colW - 5, statsY, { align: 'right' });
      statsY += 4.5;
    };
    
    drawRow(pdfLabel("Facets:"), String(structureMetrics.activeFaceCount || 0));
    drawRow(pdfLabel("Pitch:"), pdfPitch(structureMetrics.predominantPitch || "N/A"));
    drawRow(window.ReportUnits?.current().metric ? pdfLabel("Square metres:") : pdfLabel("Square Feet:"), pdfMeasure(structureMetrics.netSqFt, "sf", sSqFt.toLocaleString('en-US'), false));
    drawRow(pdfLabel("{value1} ({value2}%):", {value1: pdfAreaHeading("Squares with Waste"), value2: wastePct}), pdfMeasure((structureMetrics.netSquares || 0) * (1 + wastePct/100), "sq", sSquaresWaste.toLocaleString('en-US'), false), true, "#d93025");
    statsY += 2;
    if (Math.round(stats.Eaves) > 0)   drawRow(pdfLabel("Eaves:"), pdfMeasure(stats.Eaves, 'ft', Math.round(stats.Eaves)+"'"));
    if (Math.round(stats.Rakes) > 0)   drawRow(pdfLabel("Rakes:"), pdfMeasure(stats.Rakes, 'ft', Math.round(stats.Rakes)+"'"));
    if (Math.round(stats.Ridges) > 0)  drawRow(pdfLabel("Ridges:"), pdfMeasure(stats.Ridges, 'ft', Math.round(stats.Ridges)+"'"));
    if (Math.round(stats.Hips) > 0)    drawRow(pdfLabel("Hips:"), pdfMeasure(stats.Hips, 'ft', Math.round(stats.Hips)+"'"));
    if (Math.round(stats.Valleys) > 0) drawRow(pdfLabel("Valleys:"), pdfMeasure(stats.Valleys, 'ft', Math.round(stats.Valleys)+"'"));
    if (Math.round(stats.Trans) > 0)   drawRow(pdfLabel("Transitions:"), pdfMeasure(stats.Trans, 'ft', Math.round(stats.Trans)+"'"));
    statsY += 2;
    if (Math.round(skylights) > 0) drawRow(pdfLabel("Skylights:"), Math.round(skylights).toString());
    if (Math.round(chimneys) > 0)  drawRow(pdfLabel("Chimneys:"), Math.round(chimneys).toString());
    
    currX += colW + colGap;
  }
}


function getEffectiveStructures(rawStructs, settings) {
    if (!settings || !rawStructs || rawStructs.length === 0) return rawStructs.map(s => ({ ...s, originalIds: [s.id] }));

    // Determine which IDs are hidden or being merged away
    const hiddenIds = new Set();
    const mergeMap = new Map(); // sourceId -> targetId

    rawStructs.forEach(s => {
        const cfg = settings[s.id];
        if (!cfg) return;
        if (cfg.hidden) hiddenIds.add(s.id);
        if (cfg.mergeTarget) {
            const targetId = parseInt(cfg.mergeTarget);
            if (Number.isFinite(targetId) && targetId !== s.id) {
                mergeMap.set(s.id, targetId);
            }
        }
    });

    // Build effective list: start with non-hidden, non-merged-away structures
    const byId = new Map();
    rawStructs.forEach(s => byId.set(s.id, s));

    const effective = new Map(); // targetId -> combined structure

    rawStructs.forEach(s => {
        if (hiddenIds.has(s.id)) return;
        if (mergeMap.has(s.id)) return; // this one merges into something else

        // Clone as base
        effective.set(s.id, {
            id: s.id,
            faces: [...(s.faces || [])],
            lines: [...(s.lines || [])],
            bounds: s.bounds ? { ...s.bounds } : null,
            originalIds: [s.id]
        });
    });

    // Merge sources into their targets
    mergeMap.forEach((targetId, sourceId) => {
        if (hiddenIds.has(sourceId)) return;
        const target = effective.get(targetId);
        const source = byId.get(sourceId);
        if (!target || !source) return;

        target.originalIds.push(sourceId);
        if (source.faces) target.faces.push(...source.faces);
        if (source.lines) target.lines.push(...source.lines);

        // Expand bounds
        if (source.bounds && target.bounds) {
            const tb = target.bounds;
            const sb = source.bounds;
            const newMinX = Math.min(tb.minX, sb.minX);
            const newMinY = Math.min(tb.minY, sb.minY);
            const newMaxX = Math.max(tb.minX + tb.width, sb.minX + sb.width);
            const newMaxY = Math.max(tb.minY + tb.height, sb.minY + sb.height);
            tb.minX = newMinX;
            tb.minY = newMinY;
            tb.width = newMaxX - newMinX;
            tb.height = newMaxY - newMinY;
        } else if (source.bounds && !target.bounds) {
            target.bounds = { ...source.bounds };
        }
    });

    return Array.from(effective.values());
}
window.getEffectiveStructures = getEffectiveStructures;


// --------------------------------------------------------
// UPDATED HELPER: Fixed Resolution for Uniform Line Density
// --------------------------------------------------------
async function createStructureCanvas(state, structure) {
    const TARGET_WIDTH = 1200; 
    const padding = 20; 
    
    const b = structure.bounds;
    // Guard against empty structures
    if (!b || b.width <= 0) {
        const c = document.createElement('canvas'); c.width=100; c.height=100; return c;
    }

    const w = b.width + padding * 2;
    const h = b.height + padding * 2;
    
    const aspect = w / h;
    const canvasH = TARGET_WIDTH / aspect;
    
    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = canvasH;
    const ctx = canvas.getContext('2d');
    
    const scaleFactor = TARGET_WIDTH / w;
    ctx.scale(scaleFactor, scaleFactor);
    ctx.translate(-b.minX + padding, -b.minY + padding);
    
    // BG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(b.minX - padding, b.minY - padding, w, h);
    
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // Faces
    if (structure.faces) {
        structure.faces.forEach(face => {
            ctx.beginPath();
            ctx.moveTo(face.points[0].x, face.points[0].y);
            for(let i=1; i<face.points.length; i++) ctx.lineTo(face.points[i].x, face.points[i].y);
            ctx.closePath();
            const isObs = isObstacleFace(face, state.report);
            ctx.fillStyle = isObs ? '#f5f5f5' : '#eeeeee';
            ctx.fill();
        });
    }
    
    // Lines
    const VISUAL_THICKNESS = 6; 
    const worldThickness = VISUAL_THICKNESS / scaleFactor;

    if (structure.lines) {
        structure.lines.forEach(l => {
            ctx.beginPath();
            ctx.moveTo(l.start.x, l.start.y);
            ctx.lineTo(l.end.x, l.end.y);
            ctx.strokeStyle = '#000000'; // Black
            ctx.lineWidth = worldThickness; // Uniform
            ctx.stroke();
        });
    }
    
    return canvas;
}


function summarizeObstacleDims(layerLines) {
  const out = {
    skylights: new Map(),
    chimneys: new Map()
  };

  const clusterDims = (lines, fallbackLabel) => {
    const clusters = groupSkylightsCorrectly(lines);
    return clusters.map(c => {
      const lengths = c.map(l => Math.round(l.length || 0)).filter(n => n > 0);
      const unique = [...new Set(lengths)].sort((a,b)=>a-b);
      let dimStr = fallbackLabel;
      if (unique.length === 1) dimStr = `${pdfMeasure(unique[0], 'ft', `${unique[0]}'`)}`;
      if (unique.length >= 2) dimStr = `${pdfMeasure(unique[0], 'ft', `${unique[0]}'`)}x${pdfMeasure(unique[unique.length-1], 'ft', `${unique[unique.length-1]}'`)}`;
      return dimStr;
    });
  };

  const skylightDims = clusterDims(layerLines.filter(l => l.type === 'skylight'), 'SKY');
  skylightDims.forEach(d => out.skylights.set(d, (out.skylights.get(d) || 0) + 1));

  const chimneyDims = clusterDims(layerLines.filter(l => l.type === 'chimney_edge' || l.type === 'chimney_back' || l.type === 'chimney_front'), 'CHIM');
  chimneyDims.forEach(d => out.chimneys.set(d, (out.chimneys.get(d) || 0) + 1));

  return out;
}

// ==========================================
// --- 3. DIAGRAM CANVAS HELPERS (UPDATED) ---
// ==========================================

function getPdfDiagramScaleSetting(state = null, fallback = 1.0) {
    const fromState = Number(state && state.diagramFontScale);
    if (Number.isFinite(fromState) && fromState > 0) return fromState;
    const fromWindow = Number(window.PDF_DIAGRAM_FONT_SCALE);
    if (Number.isFinite(fromWindow) && fromWindow > 0) return fromWindow;
    return fallback;
}

function getPdfCanvasRelativeLabelScale(canvasWidth, canvasHeight, baselineWidth = 2000) {
    const w = Math.max(1, Number(canvasWidth) || baselineWidth);
    const h = Math.max(1, Number(canvasHeight) || w);
    return Math.max(1, Math.max(w, h) / Math.max(1, baselineWidth));
}


async function createFacetCanvasFromState(state, mode, layerFilter = null) {
    // mode: 'OUTLINE' | 'BASE' | 'PITCH' | 'AREA'
    const extraPadPdf = state.editorCropPadding || 0;
    const crop = {
        minX: state.cropRegion.minX - extraPadPdf,
        minY: state.cropRegion.minY - extraPadPdf,
        width: state.cropRegion.width + extraPadPdf * 2,
        height: state.cropRegion.height + extraPadPdf * 2
    };


    // --- STANDARDIZATION LOGIC (High-Res & Legible) ---
    const TARGET_WIDTH = 2000; // Increased resolution
    const scale = TARGET_WIDTH / crop.width;
    const invScale = 1 / scale;
    const targetHeight = crop.height * scale;
    const labelRelativeScale = getPdfCanvasRelativeLabelScale(TARGET_WIDTH, targetHeight, TARGET_WIDTH);

    // Definitions relative to the 2000px canvas
    // We boost these so they remain visible when downscaled to PDF
    const LINE_THICKNESS_GRAY  = 5.0 * invScale; 
    const LINE_THICKNESS_BLACK = 7.0 * invScale; 
    const LINE_THICKNESS_THIN  = 3.0 * invScale;
    
    // Font size tracks the rendered diagram/page, not the roof footprint.
    const FONT_SIZE_PX = 40 * labelRelativeScale * invScale * getPdfDiagramScaleSetting(state);

    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');

    // Apply the scaling transform so coordinates match the geometry
    ctx.scale(scale, scale);
    ctx.translate(-crop.minX, -crop.minY);

    // 1. Draw Background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(crop.minX, crop.minY, crop.width, crop.height);

    // 2. Prepare Geometry (faces only; obstacles excluded from faces)
    const excludedFaceSignatures = getReportExcludedSignatureSet(state);
    const autoExcludedFaceIndexes = getReportAutoExcludedFaceIndexSet(state);
    let faces = (state.facesData || [])
        .filter((f, faceIndex) => {
            if (!f || !Array.isArray(f.points)) return false;
            if (autoExcludedFaceIndexes.has(faceIndex)) return false;
            if (isObstacleFace(f, state.report)) return false;
            const sig = getLocalFaceSignatureReport(f.points);
            return !excludedFaceSignatures.has(sig);
        })
        .map(f => ({
            ...f,
            points: f.points.map(p => ({ x: p.x, y: p.y, z: (p.z !== null ? p.z : 0) })),
            holes: (f.holes || []).map(h => h.map(p => ({ x: p.x, y: p.y, z: (p.z !== null ? p.z : 0) })))
        }));

    if (layerFilter !== null) {
        faces = faces.filter(f => (f.layer || 1) === layerFilter);
    }

    // --- MATH HELPERS ---
    function getPlane(pts) {
        if (pts.length < 3) return null;
        let nx = 0, ny = 0, nz = 0;
        let cx = 0, cy = 0, cz = 0;
        for (let i = 0; i < pts.length; i++) {
            const cur = pts[i];
            const nxt = pts[(i + 1) % pts.length];
            nx += (cur.y - nxt.y) * (cur.z + nxt.z);
            ny += (cur.z - nxt.z) * (cur.x + nxt.x);
            nz += (cur.x - nxt.x) * (cur.y + nxt.y);
            cx += cur.x; cy += cur.y; cz += cur.z;
        }
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (len < 0.0001) return null;
        const a = nx / len, b = ny / len, c = nz / len;
        const d = -(a * (cx / pts.length) + b * (cy / pts.length) + c * (cz / pts.length));
        return { a, b, c, d };
    }

    function getZAt(plane, x, y) {
        if (!plane || Math.abs(plane.c) < 0.001) return -99999;
        return -(plane.a * x + plane.b * y + plane.d) / plane.c;
    }

    function isPointInPoly(x, y, poly) {
        let inside = false;
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const xi = poly[i].x, yi = poly[i].y;
            const xj = poly[j].x, yj = poly[j].y;
            const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
            if (intersect) inside = !inside;
        }
        return inside;
    }

    function distToSegSquared(px, py, vx, vy, wx, wy) {
        const l2 = (vx - wx) ** 2 + (vy - wy) ** 2;
        if (l2 === 0) return (px - vx) ** 2 + (py - vy) ** 2;
        let t = ((px - vx) * (wx - vx) + (py - vy) * (wy - vy)) / l2;
        t = Math.max(0, Math.min(1, t));
        const projX = vx + t * (wx - vx);
        const projY = vy + t * (wy - vy);
        return (px - projX) ** 2 + (py - projY) ** 2;
    }

    // Pre-calculate Planes/Bounds
    const renderList = faces.map(f => {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, avgZ = 0;
        f.points.forEach(p => {
            if (p.x < minX) minX = p.x;
            if (p.x > maxX) maxX = p.x;
            if (p.y < minY) minY = p.y;
            if (p.y > maxY) maxY = p.y;
            avgZ += p.z;
        });
        avgZ /= f.points.length;
        return {
            face: f,
            plane: getPlane(f.points),
            bounds: { minX, maxX, minY, maxY },
            avgZ
        };
    });

    // --- PHASE 1: DRAW FILLS ---
    renderList.sort((a, b) => a.avgZ - b.avgZ);

    renderList.forEach(item => {
        const face = item.face;
        ctx.beginPath();
        ctx.moveTo(face.points[0].x, face.points[0].y);
        for (let i = 1; i < face.points.length; i++) ctx.lineTo(face.points[i].x, face.points[i].y);
        ctx.closePath();

        if (face.holes) {
            face.holes.forEach(h => {
                ctx.moveTo(h[0].x, h[0].y);
                for (let k = 1; k < h.length; k++) ctx.lineTo(h[k].x, h[k].y);
                ctx.closePath();
            });
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
    });

    // --- DRAW ALL LINES (GRAY UNDERLAY) ---
    ctx.lineWidth = LINE_THICKNESS_GRAY;
    ctx.strokeStyle = '#BBBBBB';
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    renderList.forEach(item => {
        const pts = item.face.points;
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
        ctx.lineTo(pts[0].x, pts[0].y);

        if (item.face.holes) {
            item.face.holes.forEach(h => {
                ctx.moveTo(h[0].x, h[0].y);
                for (let k = 1; k < h.length; k++) ctx.lineTo(h[k].x, h[k].y);
                ctx.lineTo(h[0].x, h[0].y);
            });
        }
    });
    ctx.stroke();

    // --- PHASE 2: RAYCAST VISIBLE LINES ---
    const SEGMENT_LEN = 1.0;
    const Z_BIAS = 0.15;
    let rawSegments = [];

    renderList.forEach(item => {
        const pts = item.face.points;

        const processLoop = (loopPts) => {
            for (let i = 0; i < loopPts.length; i++) {
                const p1 = loopPts[i];
                const p2 = loopPts[(i + 1) % loopPts.length];

                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                const dist = Math.sqrt(dx * dx + dy * dy);
                if (dist < 1e-6) continue;

                const ux = dx / dist;
                const uy = dy / dist;

                let currentDist = 0;
                let activeSegment = null;

                while (currentDist < dist) {
                    const nextDist = Math.min(currentDist + SEGMENT_LEN, dist);
                    const midDist = (currentDist + nextDist) / 2;

                    const sampX = p1.x + ux * midDist;
                    const sampY = p1.y + uy * midDist;
                    const t = midDist / dist;
                    const sampZ = p1.z + (p2.z - p1.z) * t;

                    let isOccluded = false;
                    for (let otherItem of renderList) {
                        if (otherItem === item) continue;
                        const b = otherItem.bounds;
                        if (sampX < b.minX || sampX > b.maxX || sampY < b.minY || sampY > b.maxY) continue;

                        if (isPointInPoly(sampX, sampY, otherItem.face.points)) {
                            const faceZ = getZAt(otherItem.plane, sampX, sampY);
                            if (faceZ > sampZ + Z_BIAS) {
                                let inHole = false;
                                if (otherItem.face.holes) {
                                    for (let h of otherItem.face.holes) {
                                        if (isPointInPoly(sampX, sampY, h)) { inHole = true; break; }
                                    }
                                }
                                if (!inHole) { isOccluded = true; break; }
                            }
                        }
                    }

                    const segStartX = p1.x + ux * currentDist;
                    const segStartY = p1.y + uy * currentDist;
                    const segEndX = p1.x + ux * nextDist;
                    const segEndY = p1.y + uy * nextDist;

                    if (!isOccluded) {
                        if (!activeSegment) {
                            activeSegment = { x1: segStartX, y1: segStartY, x2: segEndX, y2: segEndY };
                        } else {
                            activeSegment.x2 = segEndX;
                            activeSegment.y2 = segEndY;
                        }
                    } else {
                        if (activeSegment) {
                            rawSegments.push(activeSegment);
                            activeSegment = null;
                        }
                    }

                    currentDist = nextDist;
                }

                if (activeSegment) rawSegments.push(activeSegment);
            }
        };

        processLoop(pts);
        if (item.face.holes) item.face.holes.forEach(h => processLoop(h));
    });

    // --- PHASE 3: TOPOLOGY CLEANUP (Pruning) ---
    const CLEAN_MIN_LEN = 10;
    const TOUCH_TOL = 1.5 * 1.5;

    const obstacleConnectors = [];
    try {
        const lines = (state && state.report && Array.isArray(state.report.lines)) ? state.report.lines : [];
        lines.forEach(l => {
            const t = (l.type || '').toLowerCase();
            if (t !== 'skylight' && t !== 'chimney_edge' && t !== 'chimney_back' && t !== 'chimney_front') return;
            const a = l.points?.[0];
            const b = l.points?.[1];
            if (!a || !b) return;
            obstacleConnectors.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
        });
    } catch (e) {}

    let activeLines = rawSegments.filter(s => {
        const lx = s.x2 - s.x1, ly = s.y2 - s.y1;
        return (lx * lx + ly * ly) > 0.01;
    });

    const forEachConnector = (cb) => {
        for (let seg of activeLines) cb(seg);
        for (let seg of obstacleConnectors) cb(seg);
    };

    for (let pass = 0; pass < 3; pass++) {
        activeLines = activeLines.filter(s => {
            const lx = s.x2 - s.x1;
            const ly = s.y2 - s.y1;
            const len = Math.sqrt(lx * lx + ly * ly);
            if (len >= CLEAN_MIN_LEN) return true;

            let startConnected = false, endConnected = false;

            forEachConnector(other => {
                if (other === s) return;
                if (!startConnected && distToSegSquared(s.x1, s.y1, other.x1, other.y1, other.x2, other.y2) < TOUCH_TOL) startConnected = true;
                if (!endConnected && distToSegSquared(s.x2, s.y2, other.x1, other.y1, other.x2, other.y2) < TOUCH_TOL) endConnected = true;
            });

            return (startConnected && endConnected);
        });
    }

    // --- PHASE 4: DRAW VISIBLE LINES (BLACK) ---
    ctx.lineWidth = (mode === 'OUTLINE' || mode === 'AREA') ? LINE_THICKNESS_THIN : LINE_THICKNESS_BLACK;
    ctx.strokeStyle = (mode === 'BASE') ? '#CCCCCC' : '#000000';
    if (mode === 'PITCH') ctx.strokeStyle = '#333333';

    ctx.beginPath();
    activeLines.forEach(l => {
        ctx.moveTo(l.x1, l.y1);
        ctx.lineTo(l.x2, l.y2);
    });
    ctx.stroke();

    // --- PHASE 4.5: DRAW OBSTACLES (SKYLIGHTS / CHIMNEYS) ON TOP ---
    (function drawObstacleOverlay() {
        if (!state || !state.report || !Array.isArray(state.report.lines)) return;

        const obs = state.report.lines.filter(l => {
            const t = (l.type || '').toLowerCase();
            if (t !== 'skylight' && t !== 'chimney_edge' && t !== 'chimney_back' && t !== 'chimney_front') return false;
            if (layerFilter !== null) {
                const lp = (l.points && l.points[0]) ? (l.points[0].layer || 1) : 1;
                if (lp !== layerFilter) return false;
            }
            return true;
        });

        if (!obs.length) return;

        const w = (mode === 'BASE') ? LINE_THICKNESS_GRAY : ((mode === 'OUTLINE') ? LINE_THICKNESS_THIN : LINE_THICKNESS_BLACK);

        ctx.save();
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';

        obs.forEach(l => {
            const p1 = l.points?.[0];
            const p2 = l.points?.[1];
            if (!p1 || !p2) return;

            ctx.beginPath();
            ctx.moveTo(p1.x, p1.y);
            ctx.lineTo(p2.x, p2.y);

            ctx.strokeStyle = (mode === 'BASE') ? '#BBBBBB' : '#777777';
            ctx.lineWidth = w;
            ctx.stroke();
        });

        ctx.restore();
    })();

    // --- PHASE 5: DRAW LABELS ---
    if (mode === 'PITCH' || mode === 'AREA') {
        const autoExcludedLabelFaceIndexes = getReportAutoExcludedFaceIndexSet(state);
        const labels = (Array.isArray(state.customLabels) ? state.customLabels : []).filter(l => {
            if (l.excluded) return false;
            const idMatch = String(l.id || '').match(/^f_\d+_(\d+)_/);
            if (idMatch && autoExcludedLabelFaceIndexes.has(Number(idMatch[1]))) return false;
            if (layerFilter === null) return true;
            return (l.layer || 1) === layerFilter;
        });

        const LABEL_BG_COLOR = 'rgba(255, 255, 255, 0.9)';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        
        // Font size applied directly scaled
        ctx.font = `bold ${FONT_SIZE_PX}px Arial`;

        labels.forEach(lbl => {
            const x = state.cropRegion.minX + (lbl.x || 0);
            const y = state.cropRegion.minY + (lbl.y || 0);

            if (lbl.lined && lbl.leader) {
                const sx = state.cropRegion.minX + (lbl.leader.startX || 0);
                const sy = state.cropRegion.minY + (lbl.leader.startY || 0);
                ctx.save();
                ctx.strokeStyle = '#555';
                ctx.lineWidth = LINE_THICKNESS_THIN;
                ctx.beginPath();
                ctx.moveTo(sx, sy);
                ctx.lineTo(x, y);
                ctx.stroke();
                ctx.restore();
            }

            const text = (mode === 'AREA')
                ? pdfMeasure(lbl.areaSqFt ?? Number(lbl.areaText), 'sf', String(lbl.areaText ?? ''))
                : String(pdfPitch(String(lbl.pitchText ?? lbl.text ?? ''), 0));

            if (!text) return;

            drawLabelBox(ctx, text, x, y, FONT_SIZE_PX, 0, LABEL_BG_COLOR);
            ctx.save();
            ctx.fillStyle = '#000';
            ctx.fillText(text, x, y);
            ctx.restore();
        });
    }

    return canvas;
}
window.createFacetCanvasFromState = createFacetCanvasFromState;

function formatPdfFacetReferenceLabel(index) {
    let n = Math.max(0, Number(index) || 0) + 1;
    let label = '';
    while (n > 0) {
        n -= 1;
        label = String.fromCharCode(65 + (n % 26)) + label;
        n = Math.floor(n / 26);
    }
    return label || 'A';
}

function drawPdfCanvasLabelBox(ctx, text, x, y, fontPx, bgColor = 'rgba(255, 255, 255, 0.9)') {
    const hPad = fontPx * 0.35;
    const vPad = fontPx * 0.18;
    const metrics = ctx.measureText(text);
    const w = metrics.width + hPad * 2;
    const h = fontPx + vPad * 2;
    const r = Math.max(2, fontPx * 0.12);
    const left = x - w / 2;
    const top = y - h / 2;

    ctx.save();
    ctx.fillStyle = bgColor;
    ctx.beginPath();
    ctx.moveTo(left + r, top);
    ctx.lineTo(left + w - r, top);
    ctx.quadraticCurveTo(left + w, top, left + w, top + r);
    ctx.lineTo(left + w, top + h - r);
    ctx.quadraticCurveTo(left + w, top + h, left + w - r, top + h);
    ctx.lineTo(left + r, top + h);
    ctx.quadraticCurveTo(left, top + h, left, top + h - r);
    ctx.lineTo(left, top + r);
    ctx.quadraticCurveTo(left, top, left + r, top);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

async function createNotesFacetReferenceCanvasFromState(state) {
    const canvas = await createFacetCanvasFromState(state, 'OUTLINE');
    if (!state || !state.cropRegion) return canvas;

    const extraPadPdf = state.editorCropPadding || 0;
    const crop = {
        minX: state.cropRegion.minX - extraPadPdf,
        minY: state.cropRegion.minY - extraPadPdf,
        width: state.cropRegion.width + extraPadPdf * 2,
        height: state.cropRegion.height + extraPadPdf * 2
    };
    const scale = canvas.width / crop.width;
    const labelRelativeScale = getPdfCanvasRelativeLabelScale(canvas.width, canvas.height, 2000);
    const diagramScale = getPdfDiagramScaleSetting(state);
    const fontPx = 40 * labelRelativeScale * diagramScale;
    const leaderWidth = Math.max(2, 3 * labelRelativeScale * diagramScale);

    const labelBySignature = new Map();
    const labelByFaceIndex = new Map();
    const autoExcludedReferenceLabels = getReportAutoExcludedFaceIndexSet(state);
    (Array.isArray(state.customLabels) ? state.customLabels : []).forEach((label) => {
        if (!label || typeof label !== 'object') return;
        const idMatch = String(label.id || '').match(/^f_\d+_(\d+)_/);
        const faceIndex = idMatch ? Number(idMatch[1]) : null;
        if (faceIndex !== null && autoExcludedReferenceLabels.has(faceIndex)) return;
        if (label.faceSignature) labelBySignature.set(label.faceSignature, label);
        if (faceIndex !== null) labelByFaceIndex.set(faceIndex, label);
    });

    const rows = collectPdfFaceDebugRows(state, state.report)
        .sort((a, b) => {
            const areaDiff = (Number(b.sq_ft) || 0) - (Number(a.sq_ft) || 0);
            if (Math.abs(areaDiff) > 0.001) return areaDiff;
            return (Number(a.face_index) || 0) - (Number(b.face_index) || 0);
        });

    const ctx = canvas.getContext('2d');
    if (typeof ctx.resetTransform === 'function') ctx.resetTransform();
    else ctx.setTransform(1, 0, 0, 1, 0, 0);

    ctx.font = `bold ${fontPx}px Arial`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    rows.forEach((row, idx) => {
        const label = labelBySignature.get(row.signature) || labelByFaceIndex.get(row.face_index) || null;
        const face = (state.facesData || [])[row.face_index];
        const refText = formatPdfFacetReferenceLabel(idx);

        let localX;
        let localY;
        let leader = null;
        if (label) {
            localX = Number(label.x);
            localY = Number(label.y);
            if (label.lined && label.leader) leader = label.leader;
        }
        if (!Number.isFinite(localX) || !Number.isFinite(localY)) {
            const center = face && Array.isArray(face.points) && face.points.length
                ? getPolygonCentroid(face.points)
                : { x: state.cropRegion.minX + state.cropRegion.width / 2, y: state.cropRegion.minY + state.cropRegion.height / 2 };
            localX = center.x - state.cropRegion.minX;
            localY = center.y - state.cropRegion.minY;
        }

        const x = (localX + extraPadPdf) * scale;
        const y = (localY + extraPadPdf) * scale;

        if (leader) {
            const sx = (Number(leader.startX || 0) + extraPadPdf) * scale;
            const sy = (Number(leader.startY || 0) + extraPadPdf) * scale;
            ctx.save();
            ctx.strokeStyle = '#555';
            ctx.lineWidth = leaderWidth;
            ctx.beginPath();
            ctx.moveTo(sx, sy);
            ctx.lineTo(x, y);
            ctx.stroke();
            ctx.restore();
        }

        drawPdfCanvasLabelBox(ctx, refText, x, y, fontPx);
        ctx.save();
        ctx.fillStyle = '#000';
        ctx.fillText(refText, x, y);
        ctx.restore();
    });

    return canvas;
}
window.createNotesFacetReferenceCanvasFromState = createNotesFacetReferenceCanvasFromState;



window.recalculateReportMaterials = function(state) {
  const SOFFIT_FACTOR = 0.98;

  const report = JSON.parse(JSON.stringify(state.report));

  let totalSquares = 0;
  let totalFootprintSqFt = 0;
  const squaresByPitch = {};
  let activeFacetCount = 0;

  const labelMap = new Map();
  if (state.customLabels && Array.isArray(state.customLabels)) {
    state.customLabels.forEach(lbl => {
      if (lbl.faceSignature) labelMap.set(lbl.faceSignature, lbl);
    });
  }

  const metersPerPx = getPdfMetersPerPx(state);
  const autoExcludedFaceIndexes = getReportAutoExcludedFaceIndexSet(state);

  (state.facesData || []).forEach((face, faceIndex) => {
    if (isObstacleFace(face, report)) return;
    if (autoExcludedFaceIndexes.has(faceIndex)) return;

    const sig = (typeof getLocalFaceSignatureReport === 'function')
      ? getLocalFaceSignatureReport(face.points)
      : window.getLocalFaceSignatureReport(face.points);

    if (getReportExcludedSignatureSet(state).has(sig)) return;

    activeFacetCount++;

    const areaPx = getPdfFaceNetAreaPx(face);
    const areaM2 = areaPx * (metersPerPx * metersPerPx);

    // Footprint: flat projected area (no pitch correction)
    const footprintSqFt = areaM2 * 10.7639;
    totalFootprintSqFt += footprintSqFt;

    let pitchDeg = 0;
    let rise12 = 0;
    let usedOverride = false;

    const lbl = labelMap.get(sig);
    if (lbl && (lbl.text !== undefined || lbl.pitchText !== undefined)) {
      const parsed = getPdfLabelRise12(lbl);
      if (Number.isFinite(parsed)) {
        rise12 = parsed;
        pitchDeg = Math.atan(rise12 / 12) * (180 / Math.PI);
        usedOverride = true;
      }
    }

    if (!usedOverride) {
      const rise = getFacePitchRise12(face, metersPerPx);
      rise12 = Number.isFinite(rise) ? rise : 0;
      if (!Number.isFinite(rise12)) rise12 = 0;
      if (rise12 < 0) rise12 = Math.abs(rise12);
      pitchDeg = Math.atan((rise12 / 12)) * (180 / Math.PI);
    }

    const areaSqFt = (areaM2 / Math.cos(pitchDeg * (Math.PI / 180))) * 10.7639;
    const sq = areaSqFt / 100;
    const pitchBucket12 = Math.round(Math.abs(rise12));

    if (lbl && typeof lbl === 'object') {
      lbl.areaSqFt = areaSqFt;
      lbl.areaText = `${Math.round(areaSqFt)}`;
    }

    totalSquares += sq;

    const pKey = `${pitchBucket12}/12`;
    if (!squaresByPitch[pKey]) squaresByPitch[pKey] = 0;
    squaresByPitch[pKey] += sq;
  });

  const atticAreaSqFt = totalFootprintSqFt * SOFFIT_FACTOR;

  report.materials.totalSquares = totalSquares;
  report.materials.squares = squaresByPitch;
  report.materials.totalFootprintSqFt = totalFootprintSqFt;
  report.materials.atticAreaSqFt      = atticAreaSqFt;

  return {
    updatedReport: report,
    facetCount: activeFacetCount,
    totalSquares: totalSquares,
    totalFootprintSqFt: totalFootprintSqFt,
    atticAreaSqFt: atticAreaSqFt
  };
};





// ==========================================
// --- 4. LAYER CANVAS (UNCHANGED, BUT KEPT) ---
// ==========================================

async function createLayerCanvasFromState(state, layerNum, drawLabels, monochrome) {
    const extraPadPdf = state.editorCropPadding || 0;
    const crop = {
        minX: state.cropRegion.minX - extraPadPdf,
        minY: state.cropRegion.minY - extraPadPdf,
        width: state.cropRegion.width + extraPadPdf * 2,
        height: state.cropRegion.height + extraPadPdf * 2
    };
    
    // --- STANDARDIZATION LOGIC (Synced to Facet Canvas) ---
    const TARGET_WIDTH = 2000; 
    const scale = TARGET_WIDTH / crop.width; 
    const invScale = 1 / scale; 
    const targetHeight = crop.height * scale;
    const labelRelativeScale = getPdfCanvasRelativeLabelScale(TARGET_WIDTH, targetHeight, TARGET_WIDTH);

    // Constants relative to 2000px
    // Boosted for legibility on PDF
    const LINE_WIDTH_STD = (monochrome ? 6 : 5) * invScale;
    const measurementScale = Number(window.PDF_MEASUREMENT_FONT_SCALE);
    const lineMeasurementRelativeScale = Math.max(1.08, labelRelativeScale);
    const LINE_MEASUREMENT_FONT_REDUCTION = 0.7;
    const FONT_SIZE_STD  = 44 * LINE_MEASUREMENT_FONT_REDUCTION * lineMeasurementRelativeScale * invScale * (
        Number.isFinite(measurementScale) && measurementScale > 0 ? measurementScale : getPdfDiagramScaleSetting(state)
    );
    
    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');

    ctx.scale(scale, scale);
    ctx.translate(-crop.minX, -crop.minY);

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(crop.minX, crop.minY, crop.width, crop.height);

    const LABEL_BG_COLOR = 'rgba(255, 255, 255, 0.75)';

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    let linesToDraw = state.report.lines;
    if (layerNum !== null) {
        linesToDraw = linesToDraw.filter(l => (l.points[0].layer || 1) === layerNum);
    }

    // Draw Standard Lines
    linesToDraw.forEach(item => {
        if (item.type === 'skylight' || item.type === 'chimney_edge' || item.type === 'chimney_back') return;
        let color = '#000000';
        if (!monochrome) {
            const t = Object.values(getPdfLineTypes()).find(x => x.id === item.type);
            if (t) color = t.color;
        }
        drawLinePath(ctx, item, LINE_WIDTH_STD, color);
    });

    // Draw Obstacles
    const skylightLines = linesToDraw.filter(l => l.type === 'skylight');
    skylightLines.forEach(item => {
        const color = monochrome ? '#000000' : '#800080';
        drawLinePath(ctx, item, LINE_WIDTH_STD, color);
    });

    const chimneyLines = linesToDraw.filter(l => l.type === 'chimney_edge' || l.type === 'chimney_back' || l.type === 'chimney_front');
    chimneyLines.forEach(item => {
        const color = monochrome ? '#000000' : '#555555';
        drawLinePath(ctx, item, LINE_WIDTH_STD, color);
    });

    if (drawLabels && !monochrome) {
        const obstacles = [];

        const labelCluster = (lines, prefix) => {
            const clusters = groupSkylightsCorrectly(lines);
            clusters.forEach(c => {
                const center = getClusterCenter(c);
                const lengths = c.map(l => Math.round(l.length));
                const unique = [...new Set(lengths)].sort((a, b) => a - b);

                let dimStr = prefix;
                if (unique.length > 0) dimStr = `${pdfMeasure(unique[0], 'ft', `${unique[0]}'`)}x${pdfMeasure(unique[unique.length - 1], 'ft', `${unique[unique.length - 1]}'`)}`;
                if (prefix === "CHIM" && unique.length === 0) dimStr = "CHIM";

                drawLabelBox(ctx, dimStr, center.x, center.y, FONT_SIZE_STD, 0, LABEL_BG_COLOR);
                ctx.fillStyle = '#000000';
                ctx.font = `bold ${FONT_SIZE_STD}px Arial`;
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
                ctx.fillText(dimStr, center.x, center.y);
                obstacles.push(getTextBox(ctx, dimStr, center.x, center.y, FONT_SIZE_STD));
            });
        };

        labelCluster(skylightLines, "SKY");
        labelCluster(chimneyLines, "CHIM");

        const normalLines = linesToDraw.filter(l =>
            l.type !== 'skylight' && l.type !== 'chimney_edge' && l.type !== 'chimney_back' && l.type !== 'chimney_front' &&
            !shouldHidePdfLineMeasurementLabel(l)
        );
        const labels = solveLabels(ctx, normalLines, obstacles, FONT_SIZE_STD);

        labels.forEach(lbl => {
            drawLabelBox(ctx, lbl.text, lbl.x, lbl.y, FONT_SIZE_STD, lbl.angle, LABEL_BG_COLOR);
            ctx.save();
            ctx.translate(lbl.x, lbl.y);
            ctx.rotate(lbl.angle);
            ctx.fillStyle = '#000000';
            ctx.font = `bold ${FONT_SIZE_STD}px Arial`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(lbl.text, 0, 0);
            ctx.restore();
        });
    }
    return canvas;
}

function pdfCanvasHasVisibleInk(canvas) {
    if (!canvas || !canvas.width || !canvas.height) return false;

    try {
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const sampleCols = 16;
        const sampleRows = 16;
        const stepX = Math.max(1, Math.floor(canvas.width / sampleCols));
        const stepY = Math.max(1, Math.floor(canvas.height / sampleRows));

        for (let y = 0; y < canvas.height; y += stepY) {
            for (let x = 0; x < canvas.width; x += stepX) {
                const pixel = ctx.getImageData(x, y, 1, 1).data;
                if (pixel[3] === 0) continue;
                if (pixel[0] < 245 || pixel[1] < 245 || pixel[2] < 245) {
                    return true;
                }
            }
        }
    } catch (e) {
        console.warn('[PDF] Unable to inspect canvas contents:', e);
        return true;
    }

    return false;
}

async function createReliableSummaryCanvasFromState(state) {
    const monoCanvas = await createLayerCanvasFromState(state, null, false, true);
    if (pdfCanvasHasVisibleInk(monoCanvas)) {
        return monoCanvas;
    }

    console.warn('[PDF] Summary line canvas was blank; falling back to outline facet canvas.');
    return createFacetCanvasFromState(state, 'OUTLINE');
}


// ==========================================
// --- 5. DEFAULT LABEL BUILDER (shared logic)
// ==========================================

function buildDefaultDiagramLabelsInternal({ report, facesData, cropRegion, dims, radiusMeters, autoExcludedFacetIndexes = [] }) {
    const crop = cropRegion;
    const tmp = document.createElement('canvas');
    tmp.width = Math.max(10, crop.width * 2);
    tmp.height = Math.max(10, crop.height * 2);
    const ctx = tmp.getContext('2d');
    const fontSize = 12;
    ctx.font = `bold ${fontSize}px Arial`;
    const labels = [];

    const autoExcluded = getReportAutoExcludedFaceIndexSet({ autoExcludedFacetIndexes });
    (facesData || []).forEach((face, idx) => {
        if (autoExcluded.has(idx)) return;
        const currentLayer = face.layer || 1;
        // A cricket may share a chimney corner without being the chimney itself.
        if (isObstacleFace(face, report)) return;

        const areaPx = getPdfFaceNetAreaPx(face);
        const metersPerPx = getPdfMetersPerPx({ dims, radiusMeters });
        const areaM2 = areaPx * (metersPerPx * metersPerPx);
        const plane = localFitPlane(face.points);
        const rawSlope = Math.sqrt(plane.a * plane.a + plane.b * plane.b);
        const realSlope = rawSlope * (1 / metersPerPx);
        const pitchDeg = Math.atan(realSlope) * (180 / Math.PI);
        const riseExact = Math.tan(pitchDeg * (Math.PI / 180)) * 12;
        const pitchExactText = `${(Math.round(riseExact * 10) / 10).toFixed(1)}/12`;
        const riseRounded = Math.round(riseExact);
        const text = `${riseRounded}/12`;

        let placementHoles = [...(face.holes || [])];
        (facesData || []).forEach(other => {
            if (other === face) return;
            const otherLayer = other.layer || 1;
            const isHigherLayer = otherLayer > currentLayer;
            let intersects = false;
            if (isHigherLayer) {
                if (polygonsIntersectRough(face.points, other.points)) intersects = true;
            }
            const isContained = isPolygonContained(other.points, face.points);
            if (isContained || intersects) placementHoles.push(other.points);
        });

        const pole = getPoleOfInaccessibility(face.points, placementHoles, 1.0);
        const textWidth = ctx.measureText(text).width + 10;
        const textHeight = fontSize + 10;
        const requiredRadius = Math.sqrt((textWidth / 2) ** 2 + (textHeight / 2) ** 2);

        let lx = pole.x - crop.minX;
        let ly = pole.y - crop.minY;
        let lined = false;
        let leader = null;

        if (pole.dist < requiredRadius + 2) {
            lined = true;
            let leaderStart = getPolygonCentroid(face.points);
            const distToValid = getPointToPolygonDistWithHoles(leaderStart.x, leaderStart.y, face.points, placementHoles);
            if (distToValid < 0) leaderStart = { x: pole.x, y: pole.y };
            const leaderLocal = { x: leaderStart.x - crop.minX, y: leaderStart.y - crop.minY };
            const dists = [
                { dir: 'left', val: leaderLocal.x - 0 },
                { dir: 'right', val: crop.width - leaderLocal.x },
                { dir: 'top', val: leaderLocal.y - 0 },
                { dir: 'bottom', val: crop.height - leaderLocal.y }
            ];
            dists.sort((a, b) => a.val - b.val);
            const min = dists[0];
            const pad = 18;
            lx = leaderLocal.x;
            ly = leaderLocal.y;
            if (min.dir === 'left') lx = pad;
            else if (min.dir === 'right') lx = crop.width - pad;
            else if (min.dir === 'top') ly = pad;
            else ly = crop.height - pad;
            leader = { startX: leaderLocal.x, startY: leaderLocal.y };
        }

        lx = Math.max(0, Math.min(crop.width, lx));
        ly = Math.max(0, Math.min(crop.height, ly));
        const centroid = getPolygonCentroid(face.points);

        labels.push({
            id: `f_${currentLayer}_${idx}_${Math.floor(Math.random() * 1e9)}`,
            layer: currentLayer,
            text,
            pitchExact: riseExact,
            pitchExactText,
            areaSqFt: Math.round((areaM2 / Math.cos(pitchDeg * (Math.PI / 180))) * 10.7639),
            x: lx, y: ly,
            anchorX: Math.max(0, Math.min(crop.width, centroid.x - crop.minX)),
            anchorY: Math.max(0, Math.min(crop.height, centroid.y - crop.minY)),
            lined, leader
        });
    });
    return labels;
}
if (typeof window.buildDefaultDiagramLabels !== 'function') {
    window.buildDefaultDiagramLabels = buildDefaultDiagramLabelsInternal;
}


function polygonsIntersectRough(polyA, polyB) {
    for(let i=0; i<polyA.length; i++) {
        if(isPointInPolyReport(polyA[i].x, polyA[i].y, polyB)) return true;
    }
    for(let i=0; i<polyB.length; i++) {
        if(isPointInPolyReport(polyB[i].x, polyB[i].y, polyA)) return true;
    }
    return false;
}

function isPolygonContained(innerPts, outerPts) {
    let cx = 0, cy = 0;
    innerPts.forEach(p => { cx += p.x; cy += p.y; });
    cx /= innerPts.length;
    cy /= innerPts.length;
    return isPointInPolyReport(cx, cy, outerPts);
}

function isPointInPolyReport(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, yi = poly[i].y;
        const xj = poly[j].x, yj = poly[j].y;
        const intersect = ((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
        if (intersect) inside = !inside;
    }
    return inside;
}

function getPoleOfInaccessibility(outerRing, holes, precision = 1) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    outerRing.forEach(p => {
        if(p.x < minX) minX = p.x;
        if(p.x > maxX) maxX = p.x;
        if(p.y < minY) minY = p.y;
        if(p.y > maxY) maxY = p.y;
    });

    const width = maxX - minX;
    const height = maxY - minY;
    
    const centroid = getPolygonCentroid(outerRing);
    let bestCell = {
        x: centroid.x,
        y: centroid.y,
        dist: getPointToPolygonDistWithHoles(centroid.x, centroid.y, outerRing, holes)
    };

    if (bestCell.dist < 0) bestCell.dist = 0;

    const cellSize = Math.min(width, height) / 10;
    if (cellSize <= 0) return bestCell;

    const testPoint = (x, y) => {
        if (x < minX || x > maxX || y < minY || y > maxY) return;
        const d = getPointToPolygonDistWithHoles(x, y, outerRing, holes);
        if (d > bestCell.dist) {
            bestCell = { x, y, dist: d };
        }
    };

    for (let x = minX; x <= maxX; x += cellSize) {
        for (let y = minY; y <= maxY; y += cellSize) {
            testPoint(x, y);
        }
    }

    let step = cellSize / 2;
    while (step > precision) {
        const cx = bestCell.x;
        const cy = bestCell.y;
        testPoint(cx - step, cy - step); testPoint(cx, cy - step); testPoint(cx + step, cy - step);
        testPoint(cx - step, cy);                                  testPoint(cx + step, cy);
        testPoint(cx - step, cy + step); testPoint(cx, cy + step); testPoint(cx + step, cy + step);
        step /= 2;
    }

    return bestCell;
}

function getPointToPolygonDistWithHoles(x, y, outerRing, holes) {
    if (!isPointInPolyReport(x, y, outerRing)) return -1; 
    if (holes && holes.length > 0) {
        for (let i = 0; i < holes.length; i++) {
            if (isPointInPolyReport(x, y, holes[i])) return -1;
        }
    }
    let minDistSq = getMinDistToPolySquared(x, y, outerRing);
    if (holes && holes.length > 0) {
        for (let i = 0; i < holes.length; i++) {
            const dHoleSq = getMinDistToPolySquared(x, y, holes[i]);
            if (dHoleSq < minDistSq) minDistSq = dHoleSq;
        }
    }
    return Math.sqrt(minDistSq);
}

function getMinDistToPolySquared(x, y, poly) {
    let minSq = Infinity;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i].x, yi = poly[i].y;
        const xj = poly[j].x, yj = poly[j].y;
        
        const dSq = getDistToSegmentSquared(x, y, xi, yi, xj, yj);
        if (dSq < minSq) minSq = dSq;
    }
    return minSq;
}

function getDistToSegmentSquared(px, py, vx, vy, wx, wy) {
    const l2 = (vx - wx)**2 + (vy - wy)**2;
    if (l2 === 0) return (px - vx)**2 + (py - vy)**2;
    let t = ((px - vx) * (wx - vx) + (py - vy) * (wy - vy)) / l2;
    t = Math.max(0, Math.min(1, t));
    const projX = vx + t * (wx - vx);
    const projY = vy + t * (wy - vy);
    return (px - projX)**2 + (py - projY)**2;
}



// =============================================================================
// FIXED: createVentCanvas (Robust Live Image Retrieval)
// =============================================================================
async function createVentCanvas(report, crop, ventData, state, excludedRidges = []) {
    const TARGET_WIDTH = 1500; 
    const scale = TARGET_WIDTH / crop.width; 
    const invScale = 1 / scale; 
    const RIDGE_LINE_WIDTH = 12 * invScale;
    const BASE_LINE_WIDTH  = 3.5 * invScale;
    const BOX_SIZE         = 30 * invScale;
    
    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = crop.height * scale;
    const ctx = canvas.getContext('2d');
    
    ctx.scale(scale, scale);
    ctx.translate(-crop.minX, -crop.minY);
    
    // --- 1. Background Image Logic ---
    const viewId = getPdfVentilationViewId(state.imageSettings || {});
    
    let drawDone = false;

    // A. Priority: Use Live Canvas via Helper (Best for Configurator Preview)
    // We call ensureViewCanvas because direct access to viewCanvases might fail if variables aren't global
    let liveCvs = null;
    if (typeof window !== 'undefined' && typeof window.ensureViewCanvas === 'function') {
        liveCvs = window.ensureViewCanvas(viewId);
    } else if (typeof window !== 'undefined' && window.viewCanvases) {
        liveCvs = window.viewCanvases[viewId];
    }

    if (liveCvs) {
        // Draw full size, 0,0 alignment
        ctx.drawImage(liveCvs, 0, 0, liveCvs.width, liveCvs.height);
        drawDone = true;
    }
    // B. Fallback: Use Captured Blob (For PDF generation if live main.js context is gone or state locked)
    else if (state.ventImg) {
        const img = new Image();
        img.src = state.ventImg;
        await new Promise(r => img.onload = r);
        
        // Use state dims if available, else natural
        const drawW = state.dims ? state.dims.w : img.naturalWidth;
        const drawH = state.dims ? state.dims.h : img.naturalHeight;
        ctx.drawImage(img, 0, 0, drawW, drawH);
        drawDone = true;
    } 
    // C. Last Resort: Solar Image Blob
    else if (state.solarImg) {
        const img = new Image();
        img.src = state.solarImg;
        await new Promise(r => img.onload = r);
        const drawW = state.dims ? state.dims.w : img.naturalWidth;
        const drawH = state.dims ? state.dims.h : img.naturalHeight;
        ctx.drawImage(img, 0, 0, drawW, drawH);
        drawDone = true;
    }

    if (!drawDone) {
        ctx.fillStyle = '#FFFFFF'; 
        ctx.fillRect(crop.minX, crop.minY, crop.width, crop.height);
    }
    
    // Dimming overlay
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.fillRect(crop.minX, crop.minY, crop.width, crop.height);

    const ventSettings = (state && state.ventSettings && typeof state.ventSettings === 'object') ? state.ventSettings : {};
    const configuredBoxVents = Array.isArray(ventSettings.boxVents) ? ventSettings.boxVents : [];
    const configuredMode = ventSettings.mode || (ventData.systemType && ventData.systemType.includes("Box Vents Only") ? 'box' : 'ridge');
    const normalizedBoxVents = configuredBoxVents.map((vent) => {
        if (Number.isFinite(Number(vent.x)) && Number.isFinite(Number(vent.y))) return { x: Number(vent.x), y: Number(vent.y) };
        return {
            x: crop.minX + (Number(vent.nx) || 0.5) * crop.width,
            y: crop.minY + (Number(vent.ny) || 0.5) * crop.height
        };
    });

    // --- 2. Draw Existing/Configured Box Vents ---
    const allBoxVents = configuredMode === 'box' ? normalizedBoxVents : [];
    if (allBoxVents.length) {
        ctx.fillStyle = '#FF9800'; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 1 * invScale;
        allBoxVents.forEach(v => {
            ctx.beginPath();
            ctx.rect(v.x - BOX_SIZE/2, v.y - BOX_SIZE/2, BOX_SIZE, BOX_SIZE);
            ctx.fill(); ctx.stroke();
        });
    }

    // --- 3. Draw Ridge Vents ---
    if (configuredMode !== 'box' && !ventData.systemType.includes("Box Vents Only")) {
        const activeRidgeLines = report.lines.filter((l, idx) => l.type === 'ridge' && !excludedRidges.includes(idx));
        const totalRidgeFeet = activeRidgeLines.reduce((acc, l) => acc + (l.length || 0), 0);
        
        const reqExhaust = ventData.reqExhaust || 0; 
        const RIDGE_RATING = 18; 
        let percentage = 1.0;
        
        if (totalRidgeFeet > 0) {
            const neededFeet = reqExhaust / RIDGE_RATING;
            percentage = neededFeet / totalRidgeFeet;
            if (percentage > 1.0) percentage = 1.0;
        }

        report.lines.forEach((line, idx) => {
            if (line.type !== 'ridge') return;
            
            const p1 = line.points[0]; 
            const p2 = line.points[1];
            
            // Base structural line
            ctx.beginPath(); 
            ctx.moveTo(p1.x, p1.y); 
            ctx.lineTo(p2.x, p2.y);
            ctx.strokeStyle = 'rgba(0,0,0,0.4)'; 
            ctx.lineWidth = BASE_LINE_WIDTH; 
            ctx.stroke();
            
            // Active Vent line
            if (!excludedRidges.includes(idx)) {
                const midX = (p1.x + p2.x) / 2;
                const midY = (p1.y + p2.y) / 2;
                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                
                const segHalfDx = (dx / 2) * percentage;
                const segHalfDy = (dy / 2) * percentage;
                
                const startX = midX - segHalfDx;
                const startY = midY - segHalfDy;
                const endX = midX + segHalfDx;
                const endY = midY + segHalfDy;
                
                ctx.beginPath(); 
                ctx.moveTo(startX, startY); 
                ctx.lineTo(endX, endY);
                ctx.strokeStyle = '#FF0000'; 
                ctx.lineWidth = RIDGE_LINE_WIDTH; 
                ctx.lineCap = 'round'; 
                ctx.stroke();
            }
        });
    } else {
        report.lines.forEach((line) => {
            if (line.type !== 'ridge') return;
            const p1 = line.points[0]; const p2 = line.points[1];
            ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
            ctx.strokeStyle = 'rgba(0,0,0,0.4)'; ctx.lineWidth = BASE_LINE_WIDTH; ctx.stroke();
        });
    }
    
    return canvas;
}
window.createVentCanvas = createVentCanvas;

async function createGutterCanvas(state, metrics) {
    const extraPadPdf = state.editorCropPadding || 0;
    const crop = {
        minX: state.cropRegion.minX - extraPadPdf,
        minY: state.cropRegion.minY - extraPadPdf,
        width: state.cropRegion.width + extraPadPdf * 2,
        height: state.cropRegion.height + extraPadPdf * 2
    };

    const TARGET_WIDTH = 1600;
    const scale = TARGET_WIDTH / crop.width;
    const invScale = 1 / scale;
    const targetHeight = Math.max(1, Math.round(crop.height * scale));
    const labelRelativeScale = getPdfCanvasRelativeLabelScale(TARGET_WIDTH, targetHeight, TARGET_WIDTH);
    const BASE_LINE_WIDTH = 2.2 * invScale;
    const ACTIVE_LINE_WIDTH = 6.75 * invScale;
    const DOT_RADIUS = 19.4 * invScale;
    const DOT_STROKE = 2.5 * invScale;
    const LABEL_FONT_SIZE = 43.2 * labelRelativeScale * invScale;
    const LABEL_PAD_X = 2.4 * labelRelativeScale * invScale;
    const LABEL_PAD_Y = 1.2 * labelRelativeScale * invScale;

    const canvas = document.createElement('canvas');
    canvas.width = TARGET_WIDTH;
    canvas.height = targetHeight;
    const ctx = canvas.getContext('2d');

    ctx.scale(scale, scale);
    ctx.translate(-crop.minX, -crop.minY);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(crop.minX, crop.minY, crop.width, crop.height);

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const baseLines = Array.isArray(state?.report?.lines)
        ? state.report.lines.filter((line) => Array.isArray(line?.points) && line.points.length >= 2)
        : [];

    baseLines.forEach((line) => {
        const type = String(line?.type || '').toLowerCase();
        if (type === 'skylight' || type === 'chimney_edge' || type === 'chimney_back' || type === 'chimney_front') {
            return;
        }
        ctx.beginPath();
        ctx.moveTo(Number(line.points[0]?.x) || 0, Number(line.points[0]?.y) || 0);
        ctx.lineTo(Number(line.points[1]?.x) || 0, Number(line.points[1]?.y) || 0);
        ctx.strokeStyle = 'rgba(120, 132, 145, 0.45)';
        ctx.lineWidth = BASE_LINE_WIDTH;
        ctx.stroke();
    });

    metrics.eaveLines.forEach((entry) => {
        if (entry.disabled) return;
        ctx.beginPath();
        ctx.moveTo(Number(entry.start?.x) || 0, Number(entry.start?.y) || 0);
        ctx.lineTo(Number(entry.end?.x) || 0, Number(entry.end?.y) || 0);
        ctx.strokeStyle = '#1a73e8';
        ctx.lineWidth = ACTIVE_LINE_WIDTH;
        ctx.stroke();
    });

    metrics.eaveLines.forEach((entry) => {
        if (entry.disabled) return;

        const x1 = Number(entry.start?.x) || 0;
        const y1 = Number(entry.start?.y) || 0;
        const x2 = Number(entry.end?.x) || 0;
        const y2 = Number(entry.end?.y) || 0;
        const midX = (x1 + x2) / 2;
        const midY = (y1 + y2) / 2;
        let angle = Math.atan2(y2 - y1, x2 - x1);
        if (angle > (Math.PI / 2)) angle -= Math.PI;
        if (angle < (-Math.PI / 2)) angle += Math.PI;

        const text = formatPdfGutterRunLabel(entry.lengthFt);

        ctx.save();
        ctx.translate(midX, midY);
        ctx.rotate(angle);
        ctx.font = `700 ${LABEL_FONT_SIZE}px Arial`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const textWidth = ctx.measureText(text).width;
        const boxW = textWidth + (LABEL_PAD_X * 2);
        const boxH = (LABEL_FONT_SIZE * 0.78) + (LABEL_PAD_Y * 2);

        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.fillRect(-boxW / 2, -boxH / 2, boxW, boxH);

        ctx.fillStyle = '#24313d';
        ctx.fillText(text, 0, LABEL_FONT_SIZE * 0.05);
        ctx.restore();
    });

    metrics.miters.forEach((miter) => {
        if (miter.isOff) return;
        const fillColor = PDF_GUTTER_MITER_COLORS[miter.type] || PDF_GUTTER_MITER_COLORS.non90;

        ctx.beginPath();
        ctx.arc(miter.x, miter.y, DOT_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = fillColor;
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = DOT_STROKE;
        ctx.stroke();
    });

    return canvas;
}
window.createGutterCanvas = createGutterCanvas;





// =============================================================================
// 2. NEW: updateStateImages (Refreshes Blobs before PDF Gen)
// =============================================================================
async function updateStateImages(state, options = {}) {
    console.log("Refreshing State Images based on Config...");
    
    const settings = state.imageSettings || { mainViewId: 'solar', ventViewId: 'solar', cropPadding: 50 };
    settings.ventViewId = getPdfVentilationViewId(settings);
    const IMG_TARGET_WIDTH = 800;
    const IMG_JPEG_QUALITY = 0.55;
    const TOP_VIEW_JPEG_QUALITY = 0.85;

    // --- 1. Refresh Top View (Square Crop) ---
    const mainCvs = ensureViewCanvas(settings.mainViewId);
    if (mainCvs) {
        const baseCrop = state.cropRegion;
        const displayCrop = calculateReportTopViewCrop(baseCrop, mainCvs.width, mainCvs.height, {
            modelFillRatio: 0.5,
            zoom: settings.cropZoom || 1,
            sourceCanvas: mainCvs,
            avoidWhiteEdges: !!settings.topViewAutoSelection || !settings.topViewManualOverride
        });

        const tempCvs = document.createElement('canvas');
        tempCvs.width = displayCrop.width;
        tempCvs.height = displayCrop.height;
        const tCtx = tempCvs.getContext('2d');
        
        tCtx.fillStyle = '#FFFFFF';
        tCtx.fillRect(0, 0, displayCrop.width, displayCrop.height);
        
        tCtx.drawImage(
            mainCvs, 
            displayCrop.minX, displayCrop.minY, displayCrop.width, displayCrop.height,
            0, 0, displayCrop.width, displayCrop.height
        );
        
        // Update State
        state.solarImg = _downscaleCanvasToJpeg(tempCvs, IMG_TARGET_WIDTH, TOP_VIEW_JPEG_QUALITY);
        state.displayCrop = displayCrop;
    }

    // --- 2. Refresh Vent View (Full) ---
    const ventCvs = ensureViewCanvas(settings.ventViewId);
    if (ventCvs) {
        state.ventImg = _downscaleCanvasToJpeg(ventCvs, IMG_TARGET_WIDTH, IMG_JPEG_QUALITY);
    }

    // Re-capture the textured cover when the model, finishes or front changed since it was taken.
    if (window.ExteriorCover?.attach) await window.ExteriorCover.attach(state);

    if (options.captureWireframes === true && typeof window.ensurePdfWireframesForState === 'function') {
        await window.ensurePdfWireframesForState(state);
    }
}
window.updateStateImages = updateStateImages;

function waitForPdfAnimationFrames(frameCount = 2) {
    return new Promise((resolve) => {
        if (typeof requestAnimationFrame !== 'function') {
            setTimeout(resolve, Math.max(16, frameCount * 16));
            return;
        }
        let remaining = Math.max(1, frameCount);
        const step = () => {
            remaining -= 1;
            if (remaining <= 0) {
                resolve();
                return;
            }
            requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });
}

function isPdf3DLoaderVisible() {
    const loader = document.getElementById('three-loader');
    return !!(loader && loader.classList.contains('visible'));
}

function setPdf3DWireframeCaptureLoader(show) {
    let loader = document.getElementById('three-loader');
    if (!loader) {
        const wrapper = document.getElementById('three-view-wrapper');
        if (wrapper) {
            loader = document.createElement('div');
            loader.id = 'three-loader';
            loader.innerHTML = '<div class="slick-spinner"></div><div class="loader-text"></div>';
            wrapper.appendChild(loader);
        }
    }

    if (!loader) return;
    const textEl = loader.querySelector('.loader-text');
    if (show) {
        loader.dataset.pdfWireframeCapture = '1';
        if (textEl) textEl.textContent = 'Generating 3D facets view...';
        loader.classList.add('visible');
    } else if (loader.dataset.pdfWireframeCapture === '1') {
        delete loader.dataset.pdfWireframeCapture;
        if (textEl) textEl.textContent = 'Resolving Topology...';
        loader.classList.remove('visible');
    }
}

function countPdfWireframeRenderableObjects() {
    let count = 0;

    try {
        if (Array.isArray(window.lastResolvedFacesCache)) {
            count += window.lastResolvedFacesCache.length;
        }
    } catch (e) {}

    try {
        if (typeof facesGroup !== 'undefined' && facesGroup) {
            facesGroup.traverse((obj) => {
                if (obj && obj.isMesh && obj.visible !== false) count += 1;
            });
        }
    } catch (e) {}

    try {
        if (typeof geometryGroup !== 'undefined' && geometryGroup) {
            geometryGroup.traverse((obj) => {
                if (!obj || obj.visible === false) return;
                if (obj.userData && (obj.userData.__selected || obj.userData.__loopEdge)) return;
                if (obj.isLine || obj.isMesh) count += 1;
            });
        }
    } catch (e) {}

    return count;
}

async function waitForPdfWireframeSceneReady(timeoutMs = 2500) {
    if (typeof renderer === 'undefined' || !renderer) return false;
    const startedAt = Date.now();

    while ((Date.now() - startedAt) < timeoutMs) {
        try {
            if (typeof window.sync3DViewportSize === 'function') {
                window.sync3DViewportSize();
            }
        } catch (e) {}

        const canvas = renderer && renderer.domElement;
        const hasCanvas = !!(canvas && canvas.width > 0 && canvas.height > 0);
        const renderableCount = countPdfWireframeRenderableObjects();
        if (hasCanvas && renderableCount > 0) {
            await waitForPdfAnimationFrames(2);
            return true;
        }

        await new Promise((resolve) => setTimeout(resolve, 120));
    }

    return false;
}



// DROP-IN REPLACEMENT — paste over the existing captureWireframeViews function in scene_3d.js

async function captureWireframeViews(attempt = 1) {
    if (
        typeof renderer === 'undefined' || !renderer ||
        typeof scene === 'undefined' || !scene ||
        typeof camera === 'undefined' || !camera
    ) return [];
    const managesLoader = attempt === 1;
    if (managesLoader) setPdf3DWireframeCaptureLoader(true);

    // --- IMAGE SIZE BUDGET ---
    const WIREFRAME_CAPTURE_SIZE = 1000;
    const WIREFRAME_TARGET_WIDTH = 800;
    const WIREFRAME_JPEG_QUALITY = 0.60;
    const WIREFRAME_LINE_PIXEL_WIDTH = 2.2;

    const sceneReady = await waitForPdfWireframeSceneReady();
    await waitForPdfAnimationFrames(2);
    if (!sceneReady && attempt >= 2) {
        console.warn('[PDF 3D] 3D scene was not ready before wireframe capture.');
    }

    // 0) Ensure transforms are current so Box3 bounds are accurate
    try {
        scene.updateMatrixWorld(true);
        if (typeof facesGroup !== 'undefined' && facesGroup) facesGroup.updateMatrixWorld(true);
        if (typeof geometryGroup !== 'undefined' && geometryGroup) geometryGroup.updateMatrixWorld(true);
        camera.updateProjectionMatrix();
    } catch (e) {}

    // 1) Build bounds from scene contents
    const box = new THREE.Box3();
    
    if (typeof facesGroup !== 'undefined' && facesGroup) {
        facesGroup.traverse(obj => {
            if (obj && obj.isMesh) box.expandByObject(obj);
        });
    }
    if (typeof geometryGroup !== 'undefined' && geometryGroup) {
        geometryGroup.traverse(obj => {
            if (!obj) return;
            if (obj.userData && (obj.userData.__selected || obj.userData.__loopEdge)) return; 
            if (obj.isLine || obj.isMesh || obj.isPoints) box.expandByObject(obj);
        });
    }

    if (box.isEmpty() && typeof activeGeometry !== 'undefined' && activeGeometry && Array.isArray(activeGeometry.points)) {
        activeGeometry.points.forEach(p => {
            try { box.expandByPoint(getVector3(p)); } catch (e) {}
        });
    }

    const center = box.isEmpty() ? new THREE.Vector3(0, 0, 0) : box.getCenter(new THREE.Vector3());
    const sphere = box.getBoundingSphere(new THREE.Sphere());
    const radius = (sphere && sphere.radius && sphere.radius > 0) ? sphere.radius : 30;

    // 2) Compute initial distance from bounding sphere
    camera.updateProjectionMatrix();
    const vFov = THREE.MathUtils.degToRad(camera.fov || 50);
    const canvas = renderer.domElement;
    const canvasAspect = (canvas && canvas.width && canvas.height) ? (canvas.width / canvas.height) : 1;
    const aspect = (camera.aspect && Number.isFinite(camera.aspect) && camera.aspect > 0) ? camera.aspect : canvasAspect;
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const limitingFov = Math.min(vFov, hFov);
    let dist = radius / Math.sin(limitingFov / 2);
    dist *= 1.03;
    const MAX_CAPTURE_DISTANCE = Math.max(5000, radius * 20);
    dist = Math.max(dist, 20);
    dist = Math.min(dist, MAX_CAPTURE_DISTANCE);

    camera.near = Math.max(0.1, dist / 200);
    camera.far  = Math.max(2000, dist * 50);
    camera.updateProjectionMatrix();

    // 3) PREPARE UNIFORM MATERIALS
    const uniformGrayMat = new THREE.MeshBasicMaterial({
        color: new THREE.Color().setHSL(0, 0, 0.88),
        side: THREE.DoubleSide,
        transparent: false,
        opacity: 1,
        depthTest: true,
        depthWrite: true,
        polygonOffset: true,
        polygonOffsetFactor: 1.0,
        polygonOffsetUnits: 1.0
    });
    // Solid black material for tube lines — always renders on top
    const tubeMat = new THREE.MeshBasicMaterial({
        color: 0x000000,
        depthTest: false
    });

    // 4) Force renderer to SQUARE early so tube radius calculation has correct size
    const origCanvasW = renderer.domElement.width;
    const origCanvasH = renderer.domElement.height;
    const squareSize = WIREFRAME_CAPTURE_SIZE;
    if (!(squareSize > 0)) {
        uniformGrayMat.dispose();
        tubeMat.dispose();
        if (managesLoader) setPdf3DWireframeCaptureLoader(false);
        return [];
    }
    renderer.setSize(squareSize, squareSize, false);
    camera.aspect = 1.0;
    camera.updateProjectionMatrix();

    // Helper: compute a world-space tube radius that looks consistent
    const getTubeRadius = (pixelWidth = WIREFRAME_LINE_PIXEL_WIDTH) => {
        const d = camera.position.distanceTo(center);
        const fovRad = THREE.MathUtils.degToRad(camera.fov || 45);
        const worldPerPixel = (2 * d * Math.tan(fovRad / 2)) / squareSize;
        return Math.max(worldPerPixel * pixelWidth * 0.5, 0.001);
    };

    // 5) SAVE STATE & APPLY UNIFORM STYLE
    const originalBg = scene.background ? scene.background.clone() : null;
    scene.background = new THREE.Color(0xffffff);

    const restoreList = [];
    const tubeGroup = new THREE.Group(); // temporary tubes for thick lines
    tubeGroup.renderOrder = 999;
    scene.add(tubeGroup);
    const lineSegments = [];

    const clearTubeGroup = () => {
        while (tubeGroup.children.length > 0) {
            const child = tubeGroup.children[0];
            if (child.geometry) child.geometry.dispose();
            tubeGroup.remove(child);
        }
    };

    const rebuildTubeGroupForCurrentCamera = (pixelWidth = WIREFRAME_LINE_PIXEL_WIDTH) => {
        clearTubeGroup();
        const r = getTubeRadius(pixelWidth);
        lineSegments.forEach(segment => {
            const path = new THREE.LineCurve3(segment.start, segment.end);
            const tubeGeo = new THREE.TubeGeometry(path, 1, r, 6, false);
            const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
            tubeMesh.renderOrder = 999;
            tubeGroup.add(tubeMesh);
        });
    };

    const overrideObjectState = (obj) => {
        restoreList.push({ 
            obj: obj, 
            visible: obj.visible, 
            material: obj.material,
            renderOrder: obj.renderOrder
        });

        if (obj.userData && (obj.userData.__selected || obj.userData.__loopEdge)) {
            obj.visible = false;
            return;
        }

        // Hide original thin lines — we'll replace them with tubes
        if (obj.isLine) {
            // Extract all segments and create tubes for each
            const positions = obj.geometry?.attributes?.position;
            if (positions && positions.count >= 2) {
                obj.updateMatrixWorld();
                for (let seg = 0; seg < positions.count - 1; seg++) {
                    const p1 = new THREE.Vector3(
                        positions.getX(seg), positions.getY(seg), positions.getZ(seg)
                    );
                    const p2 = new THREE.Vector3(
                        positions.getX(seg + 1), positions.getY(seg + 1), positions.getZ(seg + 1)
                    );
                    // Apply the object's world transform
                    p1.applyMatrix4(obj.matrixWorld);
                    p2.applyMatrix4(obj.matrixWorld);
                    if (p1.distanceTo(p2) > 0.001) {
                        lineSegments.push({ start: p1, end: p2 });
                    }
                }
            }
            obj.visible = false;
        } else if (obj.isPoints) {
            obj.visible = false;
        } else if (obj.isMesh) {
            obj.visible = true;
            if (obj.userData && (obj.userData.faceDef || obj.userData.isConnection)) {
                obj.material = uniformGrayMat;
            }
        }
    };

    if (typeof facesGroup !== 'undefined' && facesGroup) {
        facesGroup.traverse(obj => { if (obj.isMesh) overrideObjectState(obj); });
    }
    if (typeof geometryGroup !== 'undefined' && geometryGroup) {
        geometryGroup.traverse(obj => { if (obj.isLine || obj.isPoints || obj.isMesh) overrideObjectState(obj); });
    }
    if (typeof mesh !== 'undefined' && mesh) {
        restoreList.push({ obj: mesh, visible: mesh.visible, material: mesh.material });
        mesh.visible = false;
    }

    // --- Helper: scan rendered pixels to find actual content bounding box ---
    // Returns { minX, maxX, minY, maxY } in pixel coords, or null if all white
    const scanContentBounds = () => {
        const gl = renderer.getContext();
        const w = squareSize;
        const h = squareSize;
        const pixels = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

        // WebGL readPixels is bottom-left origin, so row 0 = bottom of image
        let minX = w, maxX = 0, minY = h, maxY = 0;
        let found = false;
        const WHITE_THRESH = 250; // pixels darker than this are "content"

        for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
                const idx = (py * w + px) * 4;
                const r = pixels[idx], g = pixels[idx + 1], b = pixels[idx + 2];
                if (r < WHITE_THRESH || g < WHITE_THRESH || b < WHITE_THRESH) {
                    // Flip Y: WebGL row py=0 is screen bottom, so screen Y = (h-1-py)
                    const screenY = (h - 1 - py);
                    if (px < minX) minX = px;
                    if (px > maxX) maxX = px;
                    if (screenY < minY) minY = screenY;
                    if (screenY > maxY) maxY = screenY;
                    found = true;
                }
            }
        }

        return found ? { minX, maxX, minY, maxY } : null;
    };

    const exportCenteredCrop = (bounds) => {
        if (!bounds) return '';
        const rawW = Math.max(1, bounds.maxX - bounds.minX + 1);
        const rawH = Math.max(1, bounds.maxY - bounds.minY + 1);
        const paddedSpan = Math.max(rawW, rawH) * 1.16;
        const contentCX = (bounds.minX + bounds.maxX) / 2;
        const contentCY = (bounds.minY + bounds.maxY) / 2;

        const out = document.createElement('canvas');
        out.width = WIREFRAME_TARGET_WIDTH;
        out.height = WIREFRAME_TARGET_WIDTH;
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = 'high';
        const scale = out.width / Math.max(1, paddedSpan);
        const drawW = squareSize * scale;
        const drawH = squareSize * scale;
        const dx = (out.width / 2) - (contentCX * scale);
        const dy = (out.height / 2) - (contentCY * scale);
        ctx.drawImage(
            renderer.domElement,
            0, 0, squareSize, squareSize,
            dx, dy, drawW, drawH
        );
        return out.toDataURL('image/jpeg', WIREFRAME_JPEG_QUALITY);
    };

    // 6) Render the 4 views
    const images = [];
    let contentfulViews = 0;
    const captureElevationDeg = 62;
    const polarAngle = THREE.MathUtils.degToRad(90 - captureElevationDeg);
    const views = [
        { az: -Math.PI / 4,      label: "Southwest" },
        { az: Math.PI / 4,       label: "Southeast" },
        { az: -3 * Math.PI / 4,  label: "Northwest" },
        { az: 3 * Math.PI / 4,   label: "Northeast" }
    ];

    const oldTarget = (controls && controls.target) ? controls.target.clone() : new THREE.Vector3();
    const oldPos = camera.position.clone();
    const MARGIN = 0.10; // 10% margin on each side
    const EDGE_GUARD = Math.max(18, Math.round(squareSize * 0.035));
    const TARGET_SPAN = squareSize * (1 - 2 * MARGIN);
    const MAX_FIT_PASSES = 10;

    const boundsTouchesFrame = (bounds) => {
        if (!bounds) return false;
        return (
            bounds.minX <= EDGE_GUARD ||
            bounds.minY <= EDGE_GUARD ||
            bounds.maxX >= squareSize - 1 - EDGE_GUARD ||
            bounds.maxY >= squareSize - 1 - EDGE_GUARD
        );
    };

    const setCameraDistanceFromTarget = (target, nextDistance) => {
        const dir = new THREE.Vector3().subVectors(camera.position, target).normalize();
        camera.position.copy(target).addScaledVector(dir, nextDistance);
        camera.lookAt(target);
        camera.updateMatrixWorld();
        camera.updateProjectionMatrix();
    };

    for (let i = 0; i < 4; i++) {
        const v = views[i];
        const x = center.x + dist * Math.sin(polarAngle) * Math.sin(v.az);
        const y = center.y + dist * Math.cos(polarAngle);
        const z = center.z + dist * Math.sin(polarAngle) * Math.cos(v.az);

        let lookTarget = center.clone();
        camera.position.set(x, y, z);
        camera.lookAt(lookTarget);
        camera.updateMatrixWorld();
        camera.updateProjectionMatrix();

        // FIRST RENDER — get an initial image to scan
        let bounds = null;
        for (let fitPass = 0; fitPass < MAX_FIT_PASSES; fitPass++) {
            rebuildTubeGroupForCurrentCamera(WIREFRAME_LINE_PIXEL_WIDTH);
            renderer.render(scene, camera);
            bounds = scanContentBounds();
            if (!bounds) break;
            const initialContentW = bounds.maxX - bounds.minX;
            const initialContentH = bounds.maxY - bounds.minY;
            const initialContentSpan = Math.max(initialContentW, initialContentH);
            const initiallyClipped = boundsTouchesFrame(bounds);
            if (initiallyClipped) {
                const currentDist = camera.position.distanceTo(lookTarget);
                const zoomRatio = Math.max(initialContentSpan / TARGET_SPAN, 1.35);
                setCameraDistanceFromTarget(lookTarget, Math.max(1, Math.min(currentDist * zoomRatio, MAX_CAPTURE_DISTANCE)));
                continue;
            }
            const contentCX = (bounds.minX + bounds.maxX) / 2;
            const contentCY = (bounds.minY + bounds.maxY) / 2;
            const canvasCX = squareSize / 2;
            const canvasCY = squareSize / 2;

            // How far off-center is the content? (in NDC: -1 to 1)
            const offsetNdcX = ((contentCX - canvasCX) / squareSize) * 2;
            const offsetNdcY = -((contentCY - canvasCY) / squareSize) * 2; // flip Y for NDC

            const camRight = new THREE.Vector3();
            const camUp = new THREE.Vector3();
            const camFwd = new THREE.Vector3();
            camera.matrixWorld.extractBasis(camRight, camUp, camFwd);

            const d = camera.position.distanceTo(lookTarget);
            const fovRad = THREE.MathUtils.degToRad(camera.fov);
            const halfH = d * Math.tan(fovRad / 2);
            const halfW = halfH; // aspect is 1.0

            lookTarget.addScaledVector(camRight, offsetNdcX * halfW);
            lookTarget.addScaledVector(camUp, offsetNdcY * halfH);

            camera.lookAt(lookTarget);
            camera.updateMatrixWorld();
            camera.updateProjectionMatrix();

            // Zoom: scale distance so content fills (1 - 2*MARGIN) of the frame
            const contentW = bounds.maxX - bounds.minX;
            const contentH = bounds.maxY - bounds.minY;
            const contentSpan = Math.max(contentW, contentH);
            const clipped = boundsTouchesFrame(bounds);

            if (contentSpan > 1 && TARGET_SPAN > 1) {
                let zoomRatio = contentSpan / TARGET_SPAN;
                if (clipped) zoomRatio = Math.max(zoomRatio, 1.35);
                if (Math.abs(zoomRatio - 1) < 0.018 && !clipped) break;
                const currentDist = camera.position.distanceTo(lookTarget);
                const newDist = currentDist * zoomRatio;
                setCameraDistanceFromTarget(lookTarget, Math.max(1, Math.min(newDist, MAX_CAPTURE_DISTANCE)));
            } else if (!clipped) {
                break;
            }

            // SECOND RENDER — the final, centered and zoomed version
        }

        rebuildTubeGroupForCurrentCamera(WIREFRAME_LINE_PIXEL_WIDTH);
        renderer.render(scene, camera);
        bounds = scanContentBounds() || bounds;

        if (bounds) contentfulViews++;

        images.push({
            img: bounds ? exportCenteredCrop(bounds) : '',
            label: v.label
        });
    }

    // 7) RESTORE STATE
    // Remove temporary tube meshes and dispose geometry/material
    clearTubeGroup();
    scene.remove(tubeGroup);
    uniformGrayMat.dispose();
    tubeMat.dispose();

    scene.background = originalBg || null;
    
    restoreList.forEach(item => {
        if (item.obj) {
            item.obj.visible = item.visible;
            item.obj.material = item.material;
            item.obj.renderOrder = item.renderOrder || 0;
        }
    });

    camera.position.copy(oldPos);
    if (controls && controls.target) controls.target.copy(oldTarget);
    if (typeof window.sync3DViewportSize === 'function') {
        window.sync3DViewportSize();
    } else {
        renderer.setSize(origCanvasW, origCanvasH, false);
        camera.aspect = origCanvasW / Math.max(origCanvasH, 1);
        camera.updateProjectionMatrix();
    }
    renderer.render(scene, camera);

    if (contentfulViews < 4 && attempt < 3) {
        console.warn(`[PDF 3D] Wireframe capture attempt ${attempt} produced ${contentfulViews}/4 contentful views. Retrying...`);
        await waitForPdfWireframeSceneReady(3000);
        await waitForPdfAnimationFrames(2);
        const retryImages = await captureWireframeViews(attempt + 1);
        if (managesLoader) setPdf3DWireframeCaptureLoader(false);
        return retryImages;
    }

    if (contentfulViews === 0) {
        console.warn('[PDF 3D] Wireframe capture stayed blank after retries. Skipping 3D facet images for this run.');
        if (managesLoader) setPdf3DWireframeCaptureLoader(false);
        return [];
    }

    if (managesLoader) setPdf3DWireframeCaptureLoader(false);
    return images;
}

function downscalePdfWireframeCanvas(srcCanvas, targetWidth = 800, quality = 0.60) {
    if (!srcCanvas || !srcCanvas.width || !srcCanvas.height) return '';
    const srcW = srcCanvas.width;
    const srcH = srcCanvas.height;
    if (srcW <= targetWidth) {
        return srcCanvas.toDataURL('image/jpeg', quality);
    }

    const ratio = srcH / srcW;
    const downCanvas = document.createElement('canvas');
    downCanvas.width = targetWidth;
    downCanvas.height = Math.max(1, Math.round(targetWidth * ratio));
    const dCtx = downCanvas.getContext('2d');
    dCtx.imageSmoothingEnabled = true;
    dCtx.imageSmoothingQuality = 'high';
    dCtx.drawImage(srcCanvas, 0, 0, downCanvas.width, downCanvas.height);
    return downCanvas.toDataURL('image/jpeg', quality);
}

function isPdfWireframeDataUrlCandidate(dataUrl) {
    return typeof dataUrl === 'string' && /^data:image\/(?:jpeg|jpg|png);base64,/i.test(dataUrl) && dataUrl.length > 256;
}

async function pdfImageDataUrlHasVisibleInk(dataUrl) {
    if (!isPdfWireframeDataUrlCandidate(dataUrl)) return false;

    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            try {
                const probe = document.createElement('canvas');
                probe.width = Math.max(1, Math.min(96, img.naturalWidth || img.width || 96));
                probe.height = Math.max(1, Math.min(96, img.naturalHeight || img.height || 96));
                const ctx = probe.getContext('2d', { willReadFrequently: true });
                ctx.fillStyle = '#ffffff';
                ctx.fillRect(0, 0, probe.width, probe.height);
                ctx.drawImage(img, 0, 0, probe.width, probe.height);
                resolve(pdfCanvasHasVisibleInk(probe));
            } catch (e) {
                console.warn('[PDF 3D] Unable to inspect wireframe image contents:', e);
                resolve(true);
            }
        };
        img.onerror = () => resolve(false);
        img.src = dataUrl;
    });
}

async function pdfWireframeSetHasVisibleInk(wireframes) {
    if (!Array.isArray(wireframes) || wireframes.length !== 4) return false;

    for (const item of wireframes) {
        if (!item || !(await pdfImageDataUrlHasVisibleInk(item.img))) {
            return false;
        }
    }
    return true;
}

function collectPdfWireframeFaces(state) {
    if (state && Array.isArray(state.facesData) && state.facesData.length) {
        return state.facesData.filter(face => face && Array.isArray(face.points) && face.points.length >= 3);
    }

    if (state && state.geometry && Array.isArray(state.geometry.connections) && state.geometry.connections.length) {
        return state.geometry.connections
            .map(conn => {
                const a = conn && (conn.start || (Array.isArray(conn.points) ? conn.points[0] : null));
                const b = conn && (conn.end || (Array.isArray(conn.points) ? conn.points[1] : null));
                return (a && b) ? { points: [a, b] } : null;
            })
            .filter(Boolean);
    }

    return [];
}

function getPdfWireframeRadiusMeters(state) {
    const candidates = [
        Number(state && state.radiusMeters),
        Number(window.currentProjectManifest && window.currentProjectManifest.radius_meters),
        (typeof window.getRadiusMeters === 'function') ? Number(window.getRadiusMeters()) : NaN,
        Number(window.RADIUS_METERS)
    ];
    const radius = candidates.find(value => Number.isFinite(value) && value > 0);
    return radius || 20;
}

function buildPdfWireframeProjectionContext(state, faces) {
    const dims = (state && state.dims && typeof state.dims === 'object') ? state.dims : {};
    const w = Math.max(1, Number(dims.w) || Number(dims.width) || 1);
    const h = Math.max(1, Number(dims.h) || Number(dims.height) || 1);
    const radiusMeters = getPdfWireframeRadiusMeters(state);
    const zScale = 2.0 * (20 / radiusMeters);

    const zValues = [];
    let minSceneX = Infinity;
    let maxSceneX = -Infinity;
    let minSceneZ = Infinity;
    let maxSceneZ = -Infinity;

    (faces || []).forEach(face => {
        (face.points || []).forEach(point => {
            if (!point) return;
            const px = Number(point.x);
            const py = Number(point.y);
            const pz = Number(point.z);
            if (Number.isFinite(pz)) zValues.push(pz);
            if (Number.isFinite(px) && Number.isFinite(py)) {
                const sceneX = (px / w - 0.5) * 100;
                const sceneZ = (py / h - 0.5) * 100;
                minSceneX = Math.min(minSceneX, sceneX);
                maxSceneX = Math.max(maxSceneX, sceneX);
                minSceneZ = Math.min(minSceneZ, sceneZ);
                maxSceneZ = Math.max(maxSceneZ, sceneZ);
            }
        });
    });

    const zBounds = {
        min: zValues.length ? Math.min(...zValues) : 0,
        max: zValues.length ? Math.max(...zValues) : 0
    };
    const zRange = Math.max(0, zBounds.max - zBounds.min);
    const horizontalSpan = Math.max(
        1,
        Number.isFinite(minSceneX) && Number.isFinite(maxSceneX) ? (maxSceneX - minSceneX) : 0,
        Number.isFinite(minSceneZ) && Number.isFinite(maxSceneZ) ? (maxSceneZ - minSceneZ) : 0
    );
    const rawVerticalSpan = zRange * zScale;
    const maxVerticalSpan = Math.max(12, horizontalSpan * 0.9);
    const verticalClamp = rawVerticalSpan > maxVerticalSpan && rawVerticalSpan > 0
        ? (maxVerticalSpan / rawVerticalSpan)
        : 1;

    return {
        faces,
        dims: { w, h },
        zBounds,
        radiusMeters,
        zScale,
        effectiveZScale: zScale * verticalClamp,
        verticalClamp,
        rawVerticalSpan,
        maxVerticalSpan,
        horizontalSpan,
        elevationOffset: 0.1
    };
}

function normalizePdfWireframePoint(point, projectionContext) {
    const dims = (projectionContext && projectionContext.dims) || {};
    const zBounds = (projectionContext && projectionContext.zBounds) || { min: 0, max: 0 };
    const w = Math.max(1, Number(dims && dims.w) || Number(dims && dims.width) || 1);
    const h = Math.max(1, Number(dims && dims.h) || Number(dims && dims.height) || 1);
    const x = ((Number(point.x) || 0) / w - 0.5) * 100;
    const z = ((Number(point.y) || 0) / h - 0.5) * 100;
    const rawY = Number(point.z);
    const hasHeight = Number.isFinite(rawY) && Number.isFinite(zBounds.min) && Number.isFinite(zBounds.max) && zBounds.max > zBounds.min;
    const y = hasHeight ? ((rawY - zBounds.min) * projectionContext.effectiveZScale) + projectionContext.elevationOffset : 0;
    return { x, y, z };
}

function createFallbackPdfWireframeCanvas(state, view, projectionContext = null) {
    const canvas = document.createElement('canvas');
    canvas.width = 800;
    canvas.height = 800;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const faces = (projectionContext && Array.isArray(projectionContext.faces))
        ? projectionContext.faces
        : collectPdfWireframeFaces(state);
    if (!faces.length) return canvas;
    const context = projectionContext || buildPdfWireframeProjectionContext(state, faces);

    const az = Number(view && view.az) || 0;
    const sin = Math.sin(az);
    const cos = Math.cos(az);
    const fallbackElevationRad = Math.PI * 62 / 180;
    const fallbackDepthScale = Math.cos(fallbackElevationRad);
    const fallbackHeightScale = Math.sin(fallbackElevationRad);
    const projectedFaces = faces.map((face, faceIndex) => {
        const points = (face.points || []).map(point => {
            const p = normalizePdfWireframePoint(point, context);
            const screenX = p.x * cos - p.z * sin;
            const depth = p.x * sin + p.z * cos;
            const screenY = depth * fallbackDepthScale - p.y * fallbackHeightScale;
            const cameraDepth = depth * fallbackDepthScale + p.y * fallbackHeightScale;
            return { x: screenX, y: screenY, depth: cameraDepth };
        });
        const avgDepth = points.reduce((sum, p) => sum + p.depth, 0) / Math.max(1, points.length);
        return { points, avgDepth, faceIndex };
    }).filter(face => face.points.length >= 2);

    if (!projectedFaces.length) return canvas;

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    projectedFaces.forEach(face => {
        face.points.forEach(p => {
            minX = Math.min(minX, p.x);
            minY = Math.min(minY, p.y);
            maxX = Math.max(maxX, p.x);
            maxY = Math.max(maxY, p.y);
        });
    });

    const spanX = Math.max(1, maxX - minX);
    const spanY = Math.max(1, maxY - minY);
    const scale = Math.min((canvas.width * 0.78) / spanX, (canvas.height * 0.72) / spanY);
    const offsetX = (canvas.width - spanX * scale) / 2 - minX * scale;
    const offsetY = (canvas.height - spanY * scale) / 2 - minY * scale;

    const toCanvas = p => ({ x: p.x * scale + offsetX, y: p.y * scale + offsetY });
    projectedFaces.sort((a, b) => a.avgDepth - b.avgDepth);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    projectedFaces.forEach(face => {
        const points = face.points.map(toCanvas);
        if (points.length >= 3) {
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y);
            ctx.closePath();
            ctx.fillStyle = '#e3e3e3';
            ctx.fill();
            ctx.strokeStyle = '#202124';
            ctx.lineWidth = 3;
            ctx.stroke();
        } else if (points.length === 2) {
            ctx.beginPath();
            ctx.moveTo(points[0].x, points[0].y);
            ctx.lineTo(points[1].x, points[1].y);
            ctx.strokeStyle = '#202124';
            ctx.lineWidth = 4;
            ctx.stroke();
        }
    });

    return canvas;
}

function createFallbackPdfWireframesFromState(state) {
    const faces = collectPdfWireframeFaces(state);
    const projectionContext = buildPdfWireframeProjectionContext(state, faces);
    console.warn('[PDF 3D] Fallback wireframe scale', {
        radiusMeters: projectionContext.radiusMeters,
        zRange: Math.round((projectionContext.zBounds.max - projectionContext.zBounds.min) * 1000) / 1000,
        zScale: Math.round(projectionContext.zScale * 1000) / 1000,
        effectiveZScale: Math.round(projectionContext.effectiveZScale * 1000) / 1000,
        verticalClamp: Math.round(projectionContext.verticalClamp * 1000) / 1000,
        rawVerticalSpan: Math.round(projectionContext.rawVerticalSpan * 1000) / 1000,
        horizontalSpan: Math.round(projectionContext.horizontalSpan * 1000) / 1000
    });

    const views = [
        { az: -Math.PI / 4,      label: 'Southwest' },
        { az: Math.PI / 4,       label: 'Southeast' },
        { az: -3 * Math.PI / 4,  label: 'Northwest' },
        { az: 3 * Math.PI / 4,   label: 'Northeast' }
    ];

    return views.map(view => {
        const canvas = createFallbackPdfWireframeCanvas(state, view, projectionContext);
        return {
            label: view.label,
            img: downscalePdfWireframeCanvas(canvas, 800, 0.72)
        };
    });
}

async function ensurePdfWireframesForState(state, options = {}) {
    if (!state || typeof state !== 'object') return [];
    if (await pdfWireframeSetHasVisibleInk(state.wireframes)) return state.wireframes;

    const allowLiveCapture = options.allowLiveCapture !== false;
    if (allowLiveCapture && typeof captureWireframeViews === 'function') {
        try {
            const liveWireframes = await captureWireframeViews();
            if (await pdfWireframeSetHasVisibleInk(liveWireframes)) {
                state.wireframes = liveWireframes;
                return state.wireframes;
            }
        } catch (e) {
            console.warn('[PDF 3D] Live wireframe recapture failed; using geometry fallback.', e);
        }
    }

    const fallbackWireframes = createFallbackPdfWireframesFromState(state);
    if (await pdfWireframeSetHasVisibleInk(fallbackWireframes)) {
        console.warn('[PDF 3D] Using geometry-derived fallback wireframes because the WebGL capture was blank or unavailable.');
        state.wireframes = fallbackWireframes;
        return state.wireframes;
    }

    state.wireframes = [];
    return state.wireframes;
}
window.ensurePdfWireframesForState = ensurePdfWireframesForState;




// The row-label column of a summary table (FM-379): as wide as its longest label, translated ("Marge de perte",
// "Powierzchnia (m²)"), and at least `minW`, but never so wide a value column has no room for its widest value; past that
// the labels shrink. `inset` is where the labels start in the column.
function pdfSummaryLabelColumn(doc, labels, values, tableW, count, minW, inset) {
    doc.setFont("Montserrat", "bold");
    const widest = list => Math.max(0, ...list.map(t => doc.getTextWidth(String(t))));
    const labelTextW = widest(labels), needed = labelTextW + inset + 2;
    const width = Math.min(Math.max(minW, tableW - Math.max(1, count) * (widest(values) + 3)), Math.max(minW, needed));
    const size = doc.getFontSize();
    return { width, valueW: (tableW - width) / Math.max(1, count), labelSize: needed > width ? size * (width - inset - 2) / labelTextW : size };
}

function drawSummaryPageLayout(doc, report, imgData, imgRatio, x, y, w, facetCount, manualWastePct) {
    const hasManualWaste = manualWastePct !== null && typeof manualWastePct !== 'undefined' && Number.isFinite(Number(manualWastePct));
    manualWastePct = hasManualWaste
        ? Math.max(0, Math.round(Number(manualWastePct)))
        : calculateSuggestedWasteFromFacetCount(facetCount, calculateReportHipLengthFt(report));

    let cursorY = y + 8; 
    const squaresData = report.materials.squares;
    let totalSq = 0;
    Object.keys(squaresData).forEach(k => { if(typeof squaresData[k]==='number') totalSq += squaresData[k]; });
    emitPdfDebug('page:summary:text-source', {
        totalSquares: roundPdfDebugValue(totalSq),
        pitchBreakdown: buildPdfPitchDebugBreakdown(squaresData)
    });
    
    const pitches = Object.keys(squaresData).sort((a,b) => parseInt(a)-parseInt(b));
    let domPitch = null; let maxArea = -1;
    pitches.forEach(p => { 
        const val = squaresData[p];
        if(typeof val === 'number' && val > maxArea){maxArea=val; domPitch=p;} 
    });

    // Landscape: the pitch and waste tables share one band, then the diagram and the totals card below.
    const landscape = isPdfLandscape(doc), bandTop = cursorY, pageH = doc.internal.pageSize.getHeight();

    // --- PITCH TABLE (Card Style) ---
    const colCount = pitches.length + 1;
    const pitchLabels = [pdfLabel("Pitch"), window.ReportUnits?.current().metric ? pdfLabel("Area (m²)") : pdfLabel("Area (sq ft)"), pdfLabel("Percent")];
    // A longer (translated) label widens the card rather than narrowing its 25 mm value columns, where there is room.
    doc.setFontSize(9); doc.setFont("Montserrat", "bold");
    const pitchLabelNeed = Math.max(...pitchLabels.map(t => doc.getTextWidth(t))) + 6;
    const pitchTableW = Math.min(landscape ? w * 0.42 : w, colCount * 25 + Math.max(0, pitchLabelNeed - 25));
    const pitchTableX = landscape ? x : x + (w - pitchTableW) / 2;
    const colW = pitchTableW / colCount;
    const pitchTexts = pitches.map(p => pdfPitch(p));
    const pitchAreaTexts = pitches.map(p => {
        const val = squaresData[p];
        return (typeof val === 'number') ? pdfMeasure(val * 100, "sf", Math.round(val*100).toLocaleString('en-US'), false) : "0";
    });
    const pitchPctTexts = pitches.map(p => {
        const val = squaresData[p];
        return ((totalSq > 0 && typeof val === 'number') ? Math.round((val/totalSq)*100) : 0) + "%";
    });
    // The row labels get at least 22 mm in landscape (equal columns in portrait, as before), wider for longer labels.
    doc.setFontSize(9);
    const pitchCols = pdfSummaryLabelColumn(doc, pitchLabels, [...pitchTexts, ...pitchAreaTexts, ...pitchPctTexts], pitchTableW, colCount - 1, landscape ? 22 : colW, 4);
    const pitchLabelW = pitchCols.width, pitchValW = pitchCols.valueW;
    const pitchValX = (i) => pitchTableX + pitchLabelW + (i * pitchValW) + (pitchValW / 2);
    const pitchLabel = (text) => { doc.setFontSize(pitchCols.labelSize); doc.text(text, pitchTableX+4, cursorY+5); doc.setFontSize(9); };
    const pitchTableH = 27;

    // Draw card behind pitch table — sized to table, not full width
    drawPdfCard(doc, pitchTableX, cursorY - 2, pitchTableW, pitchTableH, 3);

    doc.setFontSize(9); doc.setTextColor(0);
    doc.setFont("Montserrat", "bold"); pitchLabel(pitchLabels[0]);
    pitches.forEach((p,i)=>doc.text(pitchTexts[i], pitchValX(i), cursorY+5, {align:'center'}));
    cursorY += 8;
    
    pitchLabel(pitchLabels[1]); doc.setFont("Montserrat", "normal");
    pitches.forEach((p,i)=>{
        if(p===domPitch) doc.setFont("Montserrat","bold"); else doc.setFont("Montserrat","normal");
        doc.text(pitchAreaTexts[i], pitchValX(i), cursorY+5, {align:'center'});
    });
    cursorY += 8;

    doc.setFont("Montserrat","bold"); pitchLabel(pitchLabels[2]); doc.setFont("Montserrat","normal");
    pitches.forEach((p,i)=>{
        if(p===domPitch) doc.setFont("Montserrat","bold"); else doc.setFont("Montserrat","normal");
        doc.text(pitchPctTexts[i], pitchValX(i), cursorY+5, {align:'center'});
    });
    cursorY += 16;

    // --- WASTE TABLE (Card Style) ---
    let wastes = getGafSummaryWasteOptions(manualWastePct);

    const suggestedIdx = wastes.indexOf(manualWastePct);
    const wasteX = landscape ? x + pitchTableW + 6 : x, wasteW = landscape ? w - pitchTableW - 6 : w;
    if (landscape) cursorY = bandTop;

    const wastePad = 6; // Left/right padding inside card
    const wasteInnerW = wasteW - (wastePad * 2);
    const wasteColW = wasteInnerW / (wastes.length + 1);
    const wasteContentX = wasteX + wastePad; // Content starts with padding
    const metricUnits = !!window.ReportUnits?.current().metric;
    const wasteLabels = [pdfLabel("Waste"), metricUnits ? pdfLabel("Area (m²)") : pdfLabel("Area (sq ft)"), ...(metricUnits ? [] : [pdfUnit("sq", "Squares")])];
    const wastePctTexts = wastes.map(v => v + "%");
    const wasteAreaTexts = wastes.map(v => pdfMeasure(totalSq*100*(1+v/100), "sf", Math.round(totalSq*100*(1+v/100)).toLocaleString('en-US'), false));
    const wasteSquareTexts = metricUnits ? [] : wastes.map(v => pdfMeasure(totalSq*(1+v/100), "sq", Math.ceil(totalSq*(1+v/100)).toString(), false));
    // The label column gets at least 22 mm in landscape (equal columns in portrait), wider for longer (translated) labels.
    const wasteCols = pdfSummaryLabelColumn(doc, wasteLabels, [...wastePctTexts, ...wasteAreaTexts, ...wasteSquareTexts], wasteInnerW, wastes.length, landscape ? 22 : wasteColW, 2);
    const wasteLabelW = wasteCols.width, wasteValW = wasteCols.valueW;
    const wasteValX = (i) => wasteContentX + wasteLabelW + (i * wasteValW) + (wasteValW / 2);
    const wasteLabel = (text) => { doc.setFontSize(wasteCols.labelSize); doc.text(text, wasteContentX+2, cursorY+5); doc.setFontSize(9); };
    const highlightX = wasteContentX + wasteLabelW + (suggestedIdx * wasteValW);
    const wasteTableH = metricUnits ? 20 : 28;
    
    // Draw card behind waste table
    drawPdfCard(doc, wasteX, cursorY - 2, wasteW, wasteTableH, 3);

    // Draw subtle inner grid lines
    doc.setDrawColor(230, 230, 230); 
    doc.setLineWidth(0.1); 

    for(let i=1; i <= wastes.length; i++) {
        const lineX = wasteContentX + wasteLabelW + ((i - 1) * wasteValW);
        doc.line(lineX, cursorY, lineX, cursorY + (metricUnits ? 16 : 24));
    }

    doc.line(wasteContentX, cursorY + 8, wasteContentX + wasteInnerW, cursorY + 8); 
    doc.line(wasteContentX, cursorY + 16, wasteContentX + wasteInnerW, cursorY + 16);

    // Highlight the Manual/Suggested Waste Column with primary color border
    if (suggestedIdx !== -1) {
        doc.setDrawColor(200,40,40); 
        doc.setLineWidth(0.7);
        doc.roundedRect(highlightX, cursorY - 1, wasteValW, metricUnits ? 18 : 26, 1, 1, 'S');
    }

    doc.setFont("Montserrat","bold"); doc.setTextColor(0); wasteLabel(wasteLabels[0]);
    wastes.forEach((v,i)=>doc.text(wastePctTexts[i], wasteValX(i), cursorY+5, {align:'center'}));
    cursorY+=8;
    
    wasteLabel(wasteLabels[1]); doc.setFont("Montserrat","normal");
    wastes.forEach((v,i)=>{
        if(i===suggestedIdx) doc.setFont("Montserrat","bold"); else doc.setFont("Montserrat","normal");
        doc.text(wasteAreaTexts[i], wasteValX(i), cursorY+5, {align:'center'});
    });
    cursorY+=8;

    if (!metricUnits) {
    doc.setFont("Montserrat","bold"); wasteLabel(wasteLabels[2]); doc.setFont("Montserrat","normal");
    wastes.forEach((v,i)=>{
        if(i===suggestedIdx) doc.setFont("Montserrat","bold"); else doc.setFont("Montserrat","normal");
        doc.text(wasteSquareTexts[i], wasteValX(i), cursorY+5, {align:'center'});
    });
    }
    cursorY += metricUnits ? 8 : 16;
    if (landscape) cursorY = Math.max(cursorY, bandTop + 33);

    // The diagram never runs into the footer note (portrait keeps its 130 mm).
    const statsW = landscape ? Math.max(40, w * 0.3 - 15) : 40;
    const imgAvail = w - statsW - 15;
    const imgDims = placeImageOnPage(doc, imgData, imgRatio, imgAvail, Math.min(130, pageH - 34 - cursorY), x, cursorY);

    const statsX = x + imgAvail + 10;
    let statsY = cursorY + 5;
    let rowHeight = 8;

    statsY += 3;
    const lin = report.materials.linear;
    
    const skyCount = countSkylights(report);
    const chimCount = countChimneys(report);

    // Counter Flashing = sum of all chimney line types
    const counterFlashing = Math.round((lin.chimney_edge || 0) + (lin.chimney_back || 0) + (lin.chimney_front || 0));

    // --- Build dynamic stat rows (only non-zero values shown) ---
    const statRows = [];

    // Always show these
    statRows.push([pdfLabel("Roof Area"), pdfMeasure(totalSq * 100, 'sf', Math.round(totalSq * 100) + " sq ft")]);
    statRows.push([pdfLabel("Facets"), facetCount.toString()]);
    statRows.push([pdfLabel("Pitch"), domPitch ? (window.ReportUnits?.current?.()?.pitchNotation === 'degrees' ? pdfPitch(domPitch) : domPitch.replace(/\//g, " / ")) : pdfLabel("N/A")]);

    // Counts — only if non-zero
    if (skyCount > 0)  statRows.push([pdfLabel("Skylights"), skyCount.toString()]);
    if (chimCount > 0) statRows.push([pdfLabel("Chimneys"), chimCount.toString()]);

    // Line types — map id to proper label, only show non-zero
    const lineStatTypes = [
        { id: 'ridge',          label: 'Ridge' },
        { id: 'hip',            label: 'Hip' },
        { id: 'valley',         label: 'Valley' },
        { id: 'rake',           label: 'Rake' },
        { id: 'eave',           label: 'Eave' },
        { id: 'head_wall',      label: 'Headwall Flashing' },
        { id: 'side_wall',      label: 'Sidewall Flashing' },
        { id: 'trans',          label: 'Transition' },
        { id: 'parapet',        label: 'Parapet Wall' },
        { id: 'protrusion',     label: 'Protrusion' },
        { id: 'chimney_back',   label: 'Chimney Back Pan' },
        { id: 'chimney_edge',   label: 'Chimney Step' },
        { id: 'chimney_front',  label: 'Chimney Apron' }
    ];

    lineStatTypes.forEach(t => {
        const val = Math.round(lin[t.id] || 0);
        if (val > 0) statRows.push([pdfLabel(t.label), pdfMeasure(lin[t.id] || 0, 'ft', val + " ft")]);
    });

    // Counter Flashing — only if non-zero
    if (counterFlashing > 0) statRows.push([pdfLabel("Counter Flashing"), pdfMeasure((lin.chimney_edge || 0) + (lin.chimney_back || 0) + (lin.chimney_front || 0), 'ft', counterFlashing + " ft")]);

    // --- Size the card to fit its rows (rows tighten only when they would reach the footer note) ---
    // Every label and value in the card has one type size (FM-380); a label too long for one line takes two lines and
    // its row grows by a line. 9 pt, or 8 pt once rows are tighter than 7 mm.
    const statLabels = statRows.map(([l, v]) => [pdfLabel(l), v]);
    const fitRowHeight = (card) => Math.max(5.5, Math.min(8, (pageH - 34 - statsY - card.extra) / Math.max(1, statRows.length - 1)));
    let card = layoutPdfStatCard(doc, statLabels, statsW, 9);
    rowHeight = fitRowHeight(card);
    if (rowHeight < 7) { card = layoutPdfStatCard(doc, statLabels, statsW, 8); rowHeight = fitRowHeight(card); }
    const cardPad = 6;  // equal padding top and bottom
    const cardH = cardPad + ((statRows.length - 1) * rowHeight) + card.extra + cardPad;
    const cardTopY = statsY - cardPad;

    drawPdfCard(doc, statsX - 2, cardTopY, statsW + 4, cardH, 3);

    // --- Draw all rows: a two-line row is centred on its value, half a line further down ---
    card.rows.forEach((row, idx) => {
        statsY += row.extra / 2;
        drawPdfStatRow(doc, row, statsX, statsY, statsW, card.size);
        if (idx < card.rows.length - 1) {
            doc.setDrawColor(230, 230, 230);
            doc.line(statsX, statsY + 2 + row.extra / 2, statsX + statsW, statsY + 2 + row.extra / 2);
        }
        statsY += rowHeight + row.extra / 2;
    });


    const footer = "Measurements rounded. Waste guidance only. Installer to verify.";
    doc.setFontSize(6); doc.setTextColor(80);
    doc.text(pdfLabel(footer), x, doc.internal.pageSize.getHeight()-28);

}



/**
 * The summary page's totals card (1M8-256, FM-305, FM-380): one type size for every label and value in the card, so the
 * rows read as one list. The value keeps its width at the right; a label that would reach it wraps onto two lines
 * between words, so long labels (Headwall Flashing, and longer in other languages) never overlap their values. The card
 * is `size` unless some label needs more than two lines at it: then every row gets smaller together, down to 7.5 pt. A
 * word still too wide is broken inside with a hyphen (then down to 6 pt), and nothing is cut off. `rows` are [label, value]; returns { size, extra, rows: [{ lines, value, extra }] }, `extra` being the height the
 * second lines add (the card's total, and each row's).
 */
function layoutPdfStatCard(doc, rows, width, size = 9) {
    const lineHeight = s => s * 0.3528 * 1.15;
    const layoutAt = (s, breakWords) => rows.map(([label, value]) => {
        const text = String(label ?? '').trim(), shown = String(value ?? '');
        doc.setFont("Montserrat", "normal"); doc.setFontSize(s);
        const labelW = Math.max(8, width - doc.getTextWidth(shown) - 2);
        doc.setFont("Montserrat", "bold");
        return { lines: wrapPdfStatLabel(doc, text, labelW, breakWords), value: shown, labelW };
    });
    const fitsTwo = laid => laid.every(r => r.lines.length <= 2 && r.lines.every(line => doc.getTextWidth(line) <= r.labelW));
    // Between words, the largest size down to 7.5 pt; then with words broken inside, the largest size down to 6 pt (a
    // long compound such as Firstwandanschlussblech is hyphenated rather than every row made small).
    let labelSize = null, laid = null;
    for (const [breakWords, min] of [[false, 7.5], [true, 6]]) {
        for (let s = size; s >= min && !laid; s -= 0.5) {
            doc.setFontSize(s);
            const at = layoutAt(s, breakWords);
            if (fitsTwo(at)) { labelSize = s; laid = at; }
        }
        if (laid) break;
    }
    // A label that needs a third line even then: the card gets smaller only while it does.
    if (!laid) for (labelSize = 6; ; labelSize -= 0.5) {
        laid = layoutAt(labelSize, true);
        if (laid.every(r => r.lines.length <= 2) || labelSize <= 4) break;
    }
    const lineH = lineHeight(labelSize);
    const out = laid.map(r => ({ lines: r.lines, value: r.value, extra: (r.lines.length - 1) * lineH }));
    doc.setFont("Montserrat", "normal"); doc.setFontSize(size);
    return { size: labelSize, lineH, extra: out.reduce((sum, r) => sum + r.extra, 0), rows: out };
}

/** A label as lines no wider than `labelW` at the current font: broken at spaces and after hyphens (German compounds),
 * and with `breakWords` a piece wider than the label broken inside with a hyphen, into two halves as even as possible,
 * or (a piece too long for two lines) where each line reaches the edge. */
function wrapPdfStatLabel(doc, text, labelW, breakWords) {
    const fits = line => doc.getTextWidth(line) <= labelW;
    // `space` is whether a space comes before a piece.
    let pieces = text.split(/\s+/).filter(Boolean).flatMap(word => word.split(/(?<=-)/).map((part, i) => ({ part, space: i === 0 })));
    if (breakWords) pieces = pieces.flatMap(({ part, space }) => {
        if (fits(part)) return [{ part, space }];
        let even = null;
        for (let n = 1; n < part.length; n++) {
            const head = part.slice(0, n) + '-', tail = part.slice(n);
            if (!fits(head) || !fits(tail)) continue;
            const widest = Math.max(doc.getTextWidth(head), doc.getTextWidth(tail));
            if (!even || widest < even.widest) even = { head, tail, widest };
        }
        if (even) return [{ part: even.head, space }, { part: even.tail, space: false }];
        const out = [];
        let rest = part;
        while (!fits(rest) && rest.length > 1) {
            let n = rest.length - 1;
            while (n > 1 && !fits(rest.slice(0, n) + '-')) n--;
            out.push({ part: rest.slice(0, n) + '-', space: out.length ? false : space });
            rest = rest.slice(n);
        }
        out.push({ part: rest, space: out.length ? false : space });
        return out;
    });
    return pieces.reduce((lines, { part, space }) => {
        const joined = lines.length ? lines[lines.length - 1] + (space ? ' ' : '') + part : null;
        if (joined != null && fits(joined)) lines[lines.length - 1] = joined; else lines.push(part);
        return lines;
    }, []);
}

/** One row of the card as layoutPdfStatCard laid it out: the label's lines centred on the value's baseline `y`. */
function drawPdfStatRow(doc, row, x, y, width, size) {
    const lineH = size * 0.3528 * 1.15;
    doc.setFont("Montserrat", "bold"); doc.setFontSize(size);
    row.lines.forEach((line, i) => doc.text(line, x, y - ((row.lines.length - 1) * lineH / 2) + i * lineH));
    doc.setFont("Montserrat", "normal");
    doc.text(row.value, x + width, y, { align: 'right' });
}

/** A label at `x` and its value right-aligned at `right`, on baseline `y` at the current type size (FM-518, the cover's
 * measurements boxes). The value keeps its width; a label that would reach it wraps onto more lines below (as
 * wrapPdfStatLabel), so a long translated label never runs into its value. Returns { lines, height }, `height` being
 * what the label's extra lines add to the row, and `fits` whether every line stops short of the value (a word wider than
 * that, with `breakWords: false`, does not). `draw: false` only measures; `breakWords: false` wraps only between words. */
function drawPdfLabelValueRow(doc, label, value, x, right, y, opts = {}) {
    const { labelStyle = 'normal', valueStyle = 'normal', labelColor = null, valueColor = null, breakWords = true, draw = true } = opts;
    const shown = String(value ?? ''), lineH = doc.getFontSize() * 0.3528 * 1.15;
    doc.setFont("Montserrat", valueStyle);
    const valueW = doc.getTextWidth(shown);
    doc.setFont("Montserrat", labelStyle);
    const labelW = Math.max(8, right - x - valueW - 3);
    const lines = wrapPdfStatLabel(doc, String(label ?? '').trim(), labelW, breakWords);
    const fits = lines.every(line => doc.getTextWidth(line) <= labelW + 0.01);
    if (draw) {
        if (labelColor != null) doc.setTextColor(labelColor);
        lines.forEach((line, i) => doc.text(line, x, y + i * lineH));
        doc.setFont("Montserrat", valueStyle);
        if (valueColor != null) doc.setTextColor(valueColor);
        doc.text(shown, right, y, { align: 'right' });
    }
    return { lines, fits, height: Math.max(0, lines.length - 1) * lineH };
}

// ─────────────────────────────────────────────────────────────────────────────
// Gutter PDF Page
// ─────────────────────────────────────────────────────────────────────────────

// =============================================================================
// Holiday Lights (a free add-on chosen when the report is ordered: manifest.include_holiday_lights)
// Lights along every eave and rake: the total, the length on each side of the house and, where a side has more than
// one roofline, on each roofline (lower, middle, upper); on the drawing each side is in its colour (as in the table)
// and each unbroken stretch is labelled with its length; and bulbs and clips at common spacings. Everything comes from the roof model (the same geometry as model_data.xml);
// nothing is entered in the editor. The browser's Holiday Lights tab (libraries/apps/measurements/holiday-lights.js)
// groups the same way. The model travels with the PDF snapshot (holidayLightsModel) because the server render has
// no XML generator.
// =============================================================================
const PDF_HOLIDAY_LIGHT_EDGES = [
    { type: 'EAVE', label: 'Eaves', lit: true },
    { type: 'RAKE', label: 'Rakes', lit: true },
    { type: 'RIDGE', label: 'Ridges', lit: false },
    { type: 'HIP', label: 'Hips', lit: false }
];
const PDF_HOLIDAY_SPACINGS_IN = [6, 8, 12, 15, 18];
const PDF_HOLIDAY_STANDARD_SPACING_IN = 12;
const PDF_HOLIDAY_BULB_RED = '#d93025';
const PDF_HOLIDAY_BULB_GREEN = '#188038';
// One colour per side; they avoid the bulbs' red and green.
const PDF_HOLIDAY_SIDE_COLORS = { north: '#1a73e8', east: '#f29900', south: '#9334e6', west: '#12b5cb', peak: '#e52592' };
const PDF_HOLIDAY_SIDE_NAMES = { north: 'North', east: 'East', south: 'South', west: 'West', peak: 'Ridges and hips' };
const PDF_HOLIDAY_LEVEL_NAMES = { lower: 'Lower', middle: 'Middle', upper: 'Upper' };

function shouldIncludePdfHolidayLights(state) {
    if (typeof state?.includeHolidayLights === 'boolean') return state.includeHolidayLights;
    const manifest = window.currentProjectManifest || {};
    return manifest.include_holiday_lights === true || manifest.include_holiday_lights === '1';
}

function parseHolidayLightsXml(xml) {
    if (!xml || typeof DOMParser !== 'function') return null;
    const doc = new DOMParser().parseFromString(xml, 'application/xml');
    if (doc.querySelector('parsererror')) return null;
    const roofs = [];
    const seenLines = new Set();
    for (const roof of doc.querySelectorAll('ROOF')) {
        const points = {};
        for (const p of roof.querySelectorAll('POINT')) {
            const xyz = String(p.getAttribute('data') || '').split(',').map(Number);
            if (xyz.length === 3 && xyz.every(Number.isFinite)) points[p.getAttribute('id')] = xyz;
        }
        const lineById = {};
        const lines = [];
        for (const l of roof.querySelectorAll('LINE')) {
            const ids = String(l.getAttribute('path') || '').split(',').map((id) => id.trim());
            if (ids.length !== 2 || !points[ids[0]] || !points[ids[1]]) continue;
            const line = { id: l.getAttribute('id'), a: ids[0], b: ids[1], type: String(l.getAttribute('type') || '').toUpperCase() };
            lineById[line.id] = line;
            // A line shared by two structures is counted once.
            const key = [points[ids[0]], points[ids[1]]].map((p) => p.map((v) => v.toFixed(2)).join(',')).sort().join('|');
            if (seenLines.has(key)) continue;
            seenLines.add(key);
            lines.push(line);
        }
        const faces = [];
        for (const face of roof.querySelectorAll('FACE')) {
            if (String(face.getAttribute('type') || 'ROOF').toUpperCase() !== 'ROOF') continue;
            const edges = String(face.querySelector('POLYGON')?.getAttribute('path') || '').split(',').map((id) => lineById[id.trim()]);
            if (edges.length < 3 || edges.some((edge) => !edge)) continue;
            // Walk the boundary; stored line directions need not agree.
            const pending = edges.slice(1);
            const ring = [edges[0].a, edges[0].b];
            while (pending.length) {
                const end = ring[ring.length - 1];
                const i = pending.findIndex((edge) => edge.a === end || edge.b === end);
                if (i < 0) break;
                const [edge] = pending.splice(i, 1);
                ring.push(edge.a === end ? edge.b : edge.a);
            }
            if (!pending.length && ring[0] === ring[ring.length - 1]) faces.push(ring.slice(0, -1));
        }
        const used = new Set([...lines.flatMap((line) => [line.a, line.b]), ...faces.flat()]);
        roofs.push({ points: Object.fromEntries(Object.entries(points).filter(([id]) => used.has(id))), lines, faces });
    }
    return roofs.some((roof) => roof.lines.length) ? { roofs } : null;
}

// The editor builds it from the current roof each time; a server render (no XML generator) uses the snapshot's copy.
function resolvePdfHolidayLightsModel(state) {
    if (typeof generateRoofXML !== 'function') return state?.holidayLightsModel?.roofs?.length ? state.holidayLightsModel : null;
    try { return parseHolidayLightsXml(generateRoofXML(state)); }
    catch (error) { console.warn('[Holiday Lights] Roof model unavailable:', error); return null; }
}

// Lights by side and roofline (FM-375). Each lit edge is on one side of the house (the compass side it faces, squared
// to the house's own walls) and one roofline (eave heights in bands at least a story apart: lower, middle, upper, or
// numbered above three). Edges: [{type, roof, a:[x,y,z], b:[x,y,z], length, keys}] in feet (x east, y north, z up),
// all four kinds whether lit or not, so a side or roofline never changes when an edge kind is switched on or off.
// faces: [{roof, ring:[[x,y,z], ...]}]. The same function is in holiday-lights.js and pdf.js; keep them identical.
function groupHolidayLights(edges, faces, lit){
    const SIDES = ['north', 'east', 'south', 'west', 'peak'];
    const PEAK = { RIDGE: 1, HIP: 1 };
    const near = (p, q) => Math.abs(p[0] - q[0]) < 0.02 && Math.abs(p[1] - q[1]) < 0.02 && Math.abs(p[2] - q[2]) < 0.02;
    const inside = ([x, y], ring) => {
        let hit = false;
        for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, yi] = ring[i], [xj, yj] = ring[j];
            if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) hit = !hit;
        }
        return hit;
    };
    const facesOf = (edge) => faces.filter((face) => face.roof === edge.roof && face.ring.some((p, i) => {
        const q = face.ring[(i + 1) % face.ring.length];
        return (near(p, edge.a) && near(q, edge.b)) || (near(p, edge.b) && near(q, edge.a));
    }));
    // The house's axes: the plan direction most eaves and rakes run in, folded to a quarter turn.
    let c = 0, s = 0;
    for (const edge of edges) {
        if (PEAK[edge.type]) continue;
        const dx = edge.b[0] - edge.a[0], dy = edge.b[1] - edge.a[1], run = Math.hypot(dx, dy);
        if (!run) continue;
        const angle = Math.atan2(dy, dx) * 4;
        c += run * Math.cos(angle); s += run * Math.sin(angle);
    }
    const axis = c || s ? Math.atan2(s, c) / 4 : 0;
    // Rooflines: eave heights, sorted, split where they jump more than 3.5 ft, then bands closer than a story (7 ft)
    // merged, nearest first. A sloping lot or a porch a few feet down stays on the same roofline.
    const bands = [];
    edges.filter((edge) => edge.type === 'EAVE')
        .map((edge) => ({ z: (edge.a[2] + edge.b[2]) / 2, w: edge.length }))
        .sort((p, q) => p.z - q.z)
        .forEach(({ z, w }) => {
            const last = bands[bands.length - 1];
            if (last && z - last.hi < 3.5) { last.hi = z; last.sum += z * w; last.w += w; }
            else bands.push({ lo: z, hi: z, sum: z * w, w });
        });
    for (;;) {
        let best = -1, gap = 7;
        for (let i = 0; i + 1 < bands.length; i++) {
            const d = bands[i + 1].sum / bands[i + 1].w - bands[i].sum / bands[i].w;
            if (d < gap) { gap = d; best = i; }
        }
        if (best < 0) break;
        const [p, q] = bands.splice(best, 2);
        bands.splice(best, 0, { lo: p.lo, hi: q.hi, sum: p.sum + q.sum, w: p.w + q.w });
    }
    const levelAt = (z) => {
        let level = 0, best = Infinity;
        bands.forEach((band, i) => { const d = z < band.lo ? band.lo - z : z > band.hi ? z - band.hi : 0; if (d < best) { best = d; level = i; } });
        return level;
    };
    const groups = new Map();
    for (const edge of edges) {
        if (!lit[edge.type]) continue;
        const own = facesOf(edge);
        let side = 'peak', z = Math.min(edge.a[2], edge.b[2]);
        if (PEAK[edge.type]) {
            // A ridge sits above its roofs' eaves: it takes the roofline of the lowest corner of the faces beside it.
            const corners = own.flatMap((face) => face.ring.map((p) => p[2]));
            if (corners.length) z = Math.min(...corners);
        } else {
            // Outward: square to the edge in plan, away from the face it bounds.
            const dx = edge.b[0] - edge.a[0], dy = edge.b[1] - edge.a[1], run = Math.hypot(dx, dy) || 1;
            let nx = dy / run, ny = -dx / run;
            const mid = [(edge.a[0] + edge.b[0]) / 2, (edge.a[1] + edge.b[1]) / 2];
            const face = own[0];
            const ahead = !!face && inside([mid[0] + nx * 0.25, mid[1] + ny * 0.25], face.ring);
            const behind = !!face && inside([mid[0] - nx * 0.25, mid[1] - ny * 0.25], face.ring);
            if (ahead && !behind) { nx = -nx; ny = -ny; }
            else if (ahead === behind) {
                // No face, or one too thin to tell: away from the middle of the face, else of the whole roof.
                const ring = face ? face.ring : edges.filter((other) => other.roof === edge.roof).flatMap((other) => [other.a, other.b]);
                const centre = [0, 1].map((i) => ring.reduce((sum, p) => sum + p[i], 0) / ring.length);
                if ((centre[0] - mid[0]) * nx + (centre[1] - mid[1]) * ny > 0) { nx = -nx; ny = -ny; }
            }
            const u = nx * Math.cos(axis) + ny * Math.sin(axis), v = -nx * Math.sin(axis) + ny * Math.cos(axis);
            side = Math.abs(u) > Math.abs(v) ? (u > 0 ? 'east' : 'west') : (v > 0 ? 'north' : 'south');
        }
        const level = levelAt(z);
        const id = `${side}:${level}`;
        if (!groups.has(id)) groups.set(id, { id, side, level, edges: [], length: 0, lengths: {} });
        const group = groups.get(id);
        group.edges.push(edge);
        group.length += edge.length;
        group.lengths[edge.type] = (group.lengths[edge.type] || 0) + edge.length;
    }
    // Pieces: the unbroken stretches of a group (each its own string), longest first.
    for (const group of groups.values()) {
        const parent = new Map();
        const find = (key) => { while (parent.get(key) !== key) { parent.set(key, parent.get(parent.get(key))); key = parent.get(key); } return key; };
        for (const edge of group.edges) for (const key of edge.keys) if (!parent.has(key)) parent.set(key, key);
        for (const edge of group.edges) parent.set(find(edge.keys[0]), find(edge.keys[1]));
        const pieces = new Map();
        for (const edge of group.edges) {
            const root = find(edge.keys[0]);
            if (!pieces.has(root)) pieces.set(root, { edges: [], length: 0 });
            pieces.get(root).edges.push(edge);
            pieces.get(root).length += edge.length;
        }
        group.pieces = [...pieces.values()].sort((p, q) => q.length - p.length);
    }
    const count = Math.max(1, bands.length);
    const levelKey = (level) => count === 1 ? '' : count === 2 ? ['lower', 'upper'][level] : count === 3 ? ['lower', 'middle', 'upper'][level] : String(level + 1);
    const list = [...groups.values()]
        .sort((p, q) => SIDES.indexOf(p.side) - SIDES.indexOf(q.side) || p.level - q.level)
        .map((group) => ({ ...group, levelKey: levelKey(group.level) }));
    const sides = SIDES.map((side) => ({ side, groups: list.filter((group) => group.side === side) }))
        .filter((side) => side.groups.length)
        .map((side) => ({ ...side, length: side.groups.reduce((sum, group) => sum + group.length, 0) }));
    return { levels: count, groups: list, sides, length: list.reduce((sum, group) => sum + group.length, 0) };
}

function buildPdfHolidayLightsMetrics(model) {
    const lengths = Object.fromEntries(PDF_HOLIDAY_LIGHT_EDGES.map((edge) => [edge.type, 0]));
    const edges = [], faces = [];
    (model?.roofs || []).forEach((roof, r) => {
        (roof.faces || []).forEach((ring) => { if (ring.every((id) => roof.points[id])) faces.push({ roof: r, ring: ring.map((id) => roof.points[id]) }); });
        roof.lines.forEach((line) => {
            if (!(line.type in lengths)) return;
            const a = roof.points[line.a], b = roof.points[line.b];
            const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
            if (!(length > 0.01)) return;
            lengths[line.type] += length;
            edges.push({ type: line.type, roof: r, line, a, b, length, keys: [`${r}:${line.a}`, `${r}:${line.b}`] });
        });
    });
    const lit = Object.fromEntries(PDF_HOLIDAY_LIGHT_EDGES.map((edge) => [edge.type, edge.lit]));
    const layout = groupHolidayLights(edges, faces, lit);
    // Names and colours: "North", "Upper"; one roofline leaves the level unnamed.
    const groups = layout.groups.map((group) => {
        const sideName = pdfLabel(PDF_HOLIDAY_SIDE_NAMES[group.side]);
        const levelName = !group.levelKey ? '' : PDF_HOLIDAY_LEVEL_NAMES[group.levelKey] ? pdfLabel(PDF_HOLIDAY_LEVEL_NAMES[group.levelKey]) : pdfLabel('Roofline {number}', { number: group.levelKey });
        return { ...group, sideName, levelName, color: PDF_HOLIDAY_SIDE_COLORS[group.side] };
    });
    const sides = layout.sides.map((side) => ({ ...side, name: groups.find((group) => group.side === side.side).sideName, color: PDF_HOLIDAY_SIDE_COLORS[side.side] }));
    const litEdges = groups.flatMap((group) => group.edges);
    // One bulb and one clip every `inches` along each edge, at least one per edge.
    const bySpacing = PDF_HOLIDAY_SPACINGS_IN.map((inches) => {
        const bulbs = litEdges.reduce((sum, edge) => sum + Math.max(1, Math.round(edge.length * 12 / inches)), 0);
        return { inches, bulbs, clips: bulbs };
    });
    return { lengths, totalFt: layout.length, levels: layout.levels, groups, sides, bySpacing };
}

// Triangles of a roof face, by ear clipping in plan (roof faces are never vertical).
function triangulateHolidayFace(pts) {
    const n = pts.length;
    if (n < 3) return [];
    let area = 0;
    for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1]; }
    const sign = area >= 0 ? 1 : -1;
    const cross = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * sign;
    const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
    const idx = pts.map((_, i) => i);
    const tris = [];
    let guard = n * n;
    while (idx.length > 3 && guard-- > 0) {
        let clipped = false;
        for (let i = 0; i < idx.length; i++) {
            const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
            const a = pts[ia], b = pts[ib], c = pts[ic];
            if (cross(a, b, c) <= 1e-9) continue;
            if (idx.some((j) => j !== ia && j !== ib && j !== ic && inside(pts[j], a, b, c))) continue;
            tris.push([ia, ib, ic]);
            idx.splice(i, 1);
            clipped = true;
            break;
        }
        if (!clipped) break;
    }
    if (idx.length === 3) tris.push([idx[0], idx[1], idx[2]]);
    return tris;
}

/** The roof from the south-east on white, each side in its colour with alternating red and green bulbs, each stretch
 *  labelled with its length, and a north arrow.
 *  Roofs go into a depth buffer, and every piece of a run line, outline and bulb is drawn only where nothing on
 *  the roof is in front of it, so a roof that sits over another hides the lights beneath it. */
function createHolidayLightsCanvas(model, metrics, { width = 1600, height = 1000 } = {}) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    const roofs = model?.roofs || [];
    const all = roofs.flatMap((roof) => Object.values(roof.points));
    if (!all.length) return canvas;

    const az = -Math.PI * 0.2, el = Math.PI * 0.22;
    const cosA = Math.cos(az), sinA = Math.sin(az), cosE = Math.cos(el), sinE = Math.sin(el);
    const view = ([x, y, z]) => {
        const rx = x * cosA - y * sinA, ry = x * sinA + y * cosA;
        return { sx: rx, sy: -(z * cosE) - ry * sinE, depth: ry * cosE - z * sinE };
    };
    const projected = all.map(view);
    const minX = Math.min(...projected.map((p) => p.sx)), maxX = Math.max(...projected.map((p) => p.sx));
    const minY = Math.min(...projected.map((p) => p.sy)), maxY = Math.max(...projected.map((p) => p.sy));
    const pad = 0.08;
    const scale = Math.min(width * (1 - pad * 2) / Math.max(maxX - minX, 1), height * (1 - pad * 2) / Math.max(maxY - minY, 1));
    const offX = (width - (maxX - minX) * scale) / 2 - minX * scale;
    const offY = (height - (maxY - minY) * scale) / 2 - minY * scale;
    const screen = (p) => { const v = view(p); return { x: v.sx * scale + offX, y: v.sy * scale + offY, depth: v.depth }; };

    // Roof faces: rasterised with a depth buffer (the view is orthographic, so depth is linear across a triangle).
    const depth = new Float32Array(width * height).fill(Infinity);
    const image = ctx.getImageData(0, 0, width, height);
    const px = image.data;
    const light = [0.35, -0.55, 0.76];
    roofs.forEach((roof) => {
        roof.faces.forEach((ring) => {
            const pts = ring.map((id) => roof.points[id]);
            let nx = 0, ny = 0, nz = 0;
            for (let i = 0; i < pts.length; i++) {
                const [x1, y1, z1] = pts[i], [x2, y2, z2] = pts[(i + 1) % pts.length];
                nx += (y1 - y2) * (z1 + z2); ny += (z1 - z2) * (x1 + x2); nz += (x1 - x2) * (y1 + y2);
            }
            const nl = Math.hypot(nx, ny, nz) || 1;
            if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
            const shade = Math.max(0, (nx * light[0] + ny * light[1] + nz * light[2]) / nl);
            const l = Math.round(200 + shade * 45), rgb = [l, l + 2, Math.min(255, l + 6)];
            const s = pts.map(screen);
            for (const [ia, ib, ic] of triangulateHolidayFace(pts)) {
                const a = s[ia], b = s[ib], c = s[ic];
                const det = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
                if (Math.abs(det) < 1e-9) continue;
                const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x, c.x))), x1 = Math.min(width - 1, Math.ceil(Math.max(a.x, b.x, c.x)));
                const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y, c.y))), y1 = Math.min(height - 1, Math.ceil(Math.max(a.y, b.y, c.y)));
                for (let yy = y0; yy <= y1; yy++) {
                    for (let xx = x0; xx <= x1; xx++) {
                        const cx = xx + 0.5, cy = yy + 0.5;
                        const w0 = ((b.y - c.y) * (cx - c.x) + (c.x - b.x) * (cy - c.y)) / det;
                        const w1 = ((c.y - a.y) * (cx - c.x) + (a.x - c.x) * (cy - c.y)) / det;
                        const w2 = 1 - w0 - w1;
                        if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
                        const d = w0 * a.depth + w1 * b.depth + w2 * c.depth;
                        const k = yy * width + xx;
                        if (d >= depth[k]) continue;
                        depth[k] = d;
                        px[k * 4] = rgb[0]; px[k * 4 + 1] = rgb[1]; px[k * 4 + 2] = rgb[2]; px[k * 4 + 3] = 255;
                    }
                }
            }
        });
    });
    ctx.putImageData(image, 0, 0);

    // A point on an edge shows unless every nearby pixel holds roof clearly in front of it.
    const tolerance = 1.0;
    const visible = (p) => {
        const cx = Math.round(p.x), cy = Math.round(p.y);
        for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            const xx = cx + dx, yy = cy + dy;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) return true;
            if (depth[yy * width + xx] >= p.depth - tolerance) return true;
        }
        return false;
    };
    const lerp = (a, b, t) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, depth: a.depth + (b.depth - a.depth) * t });
    // Stroke only the visible stretches of a segment, tested every few pixels.
    const strokeVisible = (sa, sb, style, lineWidth) => {
        const steps = Math.max(1, Math.ceil(Math.hypot(sb.x - sa.x, sb.y - sa.y) / 3));
        ctx.strokeStyle = style;
        ctx.lineWidth = lineWidth;
        ctx.lineCap = 'round';
        let start = null;
        for (let i = 0; i <= steps; i++) {
            const shown = i < steps && visible(lerp(sa, sb, (i + 0.5) / steps));
            if (shown && start === null) start = i;
            if (!shown && start !== null) {
                const p = lerp(sa, sb, start / steps), q = lerp(sa, sb, i / steps);
                ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.stroke();
                start = null;
            }
        }
    };

    roofs.forEach((roof) => roof.lines.forEach((line) => strokeVisible(screen(roof.points[line.a]), screen(roof.points[line.b]), '#a3abb8', 1.5)));

    // Every lit line's stretch (an unbroken run of one side and roofline) and its side's colour.
    const runOf = new Map();
    (metrics?.groups || []).forEach((group) => group.pieces.forEach((piece) => piece.edges.forEach((edge) => runOf.set(edge.line, { color: group.color, piece }))));
    const lineW = Math.max(5, Math.min(12, width / 150));
    const bulbR = Math.max(3.5, Math.min(7, width / 260));
    const badgeSpots = new Map();
    roofs.forEach((roof) => roof.lines.forEach((line) => {
        const run = runOf.get(line);
        if (!run) return;
        const a = roof.points[line.a], b = roof.points[line.b];
        const sa = screen(a), sb = screen(b);
        strokeVisible(sa, sb, run.color, lineW);
        // Bulbs a foot apart, thinned where the drawing is too small, so the run's colour shows between them.
        const length = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
        const span = Math.hypot(sb.x - sa.x, sb.y - sa.y);
        const count = Math.max(1, Math.min(Math.round(length), Math.floor(span / (bulbR * 5))));
        for (let i = 0; i < count; i++) {
            const p = lerp(sa, sb, (i + 0.5) / count);
            if (!visible(p)) continue;
            ctx.fillStyle = i % 2 ? PDF_HOLIDAY_BULB_GREEN : PDF_HOLIDAY_BULB_RED;
            ctx.beginPath(); ctx.arc(p.x, p.y, bulbR, 0, Math.PI * 2); ctx.fill();
            ctx.strokeStyle = '#ffffff';
            ctx.lineWidth = 1;
            ctx.stroke();
        }
        // Where this edge could carry its stretch's length: visible spots, the middle of long edges first.
        if (!badgeSpots.has(run.piece)) badgeSpots.set(run.piece, { run, spots: [] });
        for (const t of [0.5, 0.35, 0.65, 0.2, 0.8]) {
            const p = lerp(sa, sb, t);
            if (visible(p)) badgeSpots.get(run.piece).spots.push({ p, score: length * (1 - Math.abs(t - 0.5)) });
        }
    }));

    // Every stretch of 3 ft or more carries its length in its side's colour (shorter ones are corner returns, still
    // counted in the table), longest first, each where it overlaps no label already placed: on the stretch if it can,
    // else moved off it with a leader line. A stretch hidden behind the roof has no label.
    const badgeR = Math.max(12, Math.min(20, width / 80));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(badgeR * 1.05)}px Arial`;
    const placed = [];
    [...badgeSpots.entries()].sort(([p], [q]) => q.length - p.length).forEach(([piece, { run, spots }]) => {
        if (!spots.length || piece.length < 3) return;
        const text = pdfMeasure(piece.length, 'ft', `${Math.round(piece.length).toLocaleString('en-US')} ft`);
        const half = Math.max(badgeR, ctx.measureText(text).width / 2 + badgeR * 0.55);
        const box = (p) => ({ x0: p.x - half - 3, x1: p.x + half + 3, y0: p.y - badgeR - 3, y1: p.y + badgeR + 3 });
        const free = (b) => placed.every((o) => b.x1 < o.x0 || b.x0 > o.x1 || b.y1 < o.y0 || b.y0 > o.y1);
        spots.sort((a, b) => b.score - a.score);
        const at = spots.find((spot) => free(box(spot.p)))?.p;
        let p = at;
        if (!p) {
            const from = spots[0].p, step = badgeR * 2 + 8;
            const moves = [];
            for (let k = 1; k <= 6; k++) moves.push([0, -k], [0, k], [k * 2, 0], [-k * 2, 0]);
            const move = moves.map(([dx, dy]) => ({ x: from.x + dx * half, y: from.y + dy * step }))
                .find((q) => q.x - half > 0 && q.x + half < width && q.y - badgeR > 0 && q.y + badgeR < height && free(box(q)));
            p = move || from;
            if (move) {
                ctx.strokeStyle = run.color;
                ctx.lineWidth = 2;
                ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(p.x, p.y); ctx.stroke();
            }
        }
        placed.push(box(p));
        ctx.fillStyle = run.color;
        ctx.beginPath();
        ctx.arc(p.x - half + badgeR, p.y, badgeR, Math.PI / 2, Math.PI * 1.5);
        ctx.arc(p.x + half - badgeR, p.y, badgeR, -Math.PI / 2, Math.PI / 2);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.5;
        ctx.stroke();
        ctx.fillStyle = '#ffffff';
        ctx.fillText(text, p.x, p.y + 1);
    });

    // North arrow, top right: the sides in the table read against it.
    const origin = view([0, 0, 0]), north = view([0, 1, 0]);
    const nx = north.sx - origin.sx, ny = north.sy - origin.sy, nl = Math.hypot(nx, ny) || 1;
    const arrow = Math.max(22, width / 40), ax = width - arrow * 2, ay = arrow * 2.2;
    const ux = nx / nl, uy = ny / nl;
    ctx.fillStyle = '#475467';
    ctx.beginPath();
    ctx.moveTo(ax + ux * arrow, ay + uy * arrow);
    ctx.lineTo(ax - ux * arrow * 0.7 - uy * arrow * 0.45, ay - uy * arrow * 0.7 + ux * arrow * 0.45);
    ctx.lineTo(ax - ux * arrow * 0.35, ay - uy * arrow * 0.35);
    ctx.lineTo(ax - ux * arrow * 0.7 + uy * arrow * 0.45, ay - uy * arrow * 0.7 - ux * arrow * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.font = `700 ${Math.round(arrow * 0.8)}px Arial`;
    ctx.fillText(pdfLabel(PDF_HOLIDAY_SIDE_NAMES.north).charAt(0).toUpperCase(), ax + ux * arrow * 1.75, ay + uy * arrow * 1.75);
    return canvas;
}

async function drawHolidayLightsPage(doc, state, model, x, y, w, h, brandingColors) {
    const metrics = buildPdfHolidayLightsMetrics(model);
    const gap = 5;
    const pColor = (brandingColors && brandingColors.primary) ? brandingColors.primary : { r: 200, g: 40, b: 40 };
    const feet = (value) => pdfMeasure(value, 'ft', `${Math.round(value).toLocaleString('en-US')} ft`);
    // A row's side colour, as on the drawing.
    const swatch = (group, cx, cy) => {
        const rgb = hexToRgbReport(group.color);
        doc.setFillColor(rgb.r, rgb.g, rgb.b);
        doc.roundedRect(cx - 1.7, cy - 1.7, 3.4, 3.4, 0.8, 0.8, 'F');
    };

    // Top row, kept short so the drawing gets the page: lights needed, and the length on each side, in its colour.
    const totalW = w * 0.24;
    const sidesX = x + totalW + gap, sidesW = w - totalW - gap;
    const topH = 20;
    drawSummaryBox(doc, x, y, totalW, topH, "Lights Needed");
    doc.setFont("Montserrat", "bold");
    doc.setFontSize(14);
    doc.setTextColor(pColor.r, pColor.g, pColor.b);
    doc.text(feet(metrics.totalFt), x + totalW / 2, y + 16, { align: 'center' });

    drawSummaryBox(doc, sidesX, y, sidesW, topH, "By Side");
    const sideW = (sidesW - 12) / Math.max(4, metrics.sides.length);
    metrics.sides.forEach((side, index) => {
        const sx = sidesX + 6 + index * sideW, cy = y + 14.5;
        const rgb = hexToRgbReport(side.color);
        doc.setFillColor(rgb.r, rgb.g, rgb.b);
        doc.roundedRect(sx + 1, cy - 2.2, 3.4, 3.4, 0.8, 0.8, 'F');
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(60);
        doc.text(side.name, sx + 6, cy + 0.6);
        doc.setFont("Montserrat", "normal");
        doc.text(feet(side.length), sx + 7 + doc.getTextWidth(side.name) + 1.5, cy + 0.6);
    });

    // Bottom: bulbs and clips by spacing, one column per spacing, three rows.
    const rowH = 6.5;
    const tableH = 13 + rowH * 3;
    const tableY = y + h - tableH;
    const midY = y + topH + gap, midH = tableY - gap - midY;

    // The table of sides and rooflines: one row per side, or per roofline on a side with more than one. Beside the
    // drawing on a landscape page; under it on a portrait one, in two columns when it is long. Spaced like the bulbs
    // and clips table below it: 8 mm in from the box, a header row, 6.5 mm rows, numbers centred in equal columns.
    const groups = metrics.groups;
    const showLevel = metrics.levels > 1;
    const wide = w > h;
    const columns = !wide && groups.length > 8 ? 2 : 1;
    const perColumn = Math.max(1, Math.ceil(groups.length / columns));
    const listRowH = 6.5;
    const listW = wide ? Math.min(w * 0.42, 110) : w;
    const listH = wide ? midH : 13 + listRowH * (perColumn + 1);
    const listX = wide ? x + w - listW : x, listY = wide ? midY : midY + midH - listH;
    const viewW = wide ? w - listW - gap : w, viewH = wide ? midH : midH - listH - gap;
    drawSummaryBox(doc, listX, listY, listW, listH, showLevel ? "Lights By Side And Roofline" : "Lights By Side");
    const compact = columns > 1 || listW < 150;
    const textSize = compact ? 9 : 10.5, headSize = compact ? 8 : 9;
    const blockGap = 8, blockW = (listW - 16 - blockGap * (columns - 1)) / columns;
    // The side and roofline columns are as wide as their longest (translated) label, the numbers share the rest.
    const widest = (texts, style) => { doc.setFont("Montserrat", style); doc.setFontSize(textSize); return Math.max(0, ...texts.map((text) => doc.getTextWidth(text))); };
    const nameColW = Math.max(compact ? 20 : 34, 5.5 + widest(groups.map((group) => group.sideName), "bold") + 4);
    const levelColW = showLevel ? Math.max(compact ? 16 : 30, widest([pdfLabel('Roofline'), ...groups.map((group) => group.levelName)], "normal") + 4) : 0;
    const numbers = [
        ['Eaves', (group) => group.lengths.EAVE ? feet(group.lengths.EAVE) : '—'],
        ['Rakes', (group) => group.lengths.RAKE ? feet(group.lengths.RAKE) : '—'],
        ['Length', (group) => feet(group.length)]
    ];
    for (let column = 0; column < columns; column++) {
        const left = listX + 8 + column * (blockW + blockGap), right = left + blockW;
        const nameX = left + 5.5, levelX = left + nameColW, numW = (blockW - nameColW - levelColW) / numbers.length;
        const numX = (i) => left + nameColW + levelColW + numW * (i + 0.5);
        const headY = listY + 15;
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(headSize);
        doc.setTextColor(120);
        doc.text(pdfLabel('Side'), nameX, headY);
        if (showLevel) doc.text(pdfLabel('Roofline'), levelX, headY);
        numbers.forEach(([label], i) => doc.text(pdfLabel(label), numX(i), headY, { align: 'center' }));
        const rows = groups.slice(column * perColumn, (column + 1) * perColumn);
        rows.forEach((group, index) => {
            const rowY = headY + (index + 1) * listRowH;
            // A line under the header and between rows; darker where a new side starts.
            const newSide = index === 0 || rows[index - 1].side !== group.side;
            doc.setDrawColor(...(newSide ? [215, 215, 215] : [236, 236, 236]));
            doc.setLineWidth(0.25);
            doc.line(left, rowY - listRowH + 2.3, right, rowY - listRowH + 2.3);
            if (newSide) {
                swatch(group, left + 1.7, rowY - 1.1);
                doc.setFont("Montserrat", "bold");
                doc.setFontSize(textSize);
                doc.setTextColor(50);
                doc.text(group.sideName, nameX, rowY);
            }
            doc.setFont("Montserrat", "normal");
            doc.setFontSize(textSize);
            doc.setTextColor(70);
            if (showLevel) doc.text(group.levelName, levelX, rowY);
            numbers.forEach(([label, value], i) => {
                doc.setFont("Montserrat", label === 'Length' ? "bold" : "normal");
                doc.setTextColor(label === 'Length' ? 30 : 70);
                doc.text(value(group), numX(i), rowY, { align: 'center' });
            });
        });
    }
    if (!groups.length) {
        doc.setFont("Montserrat", "normal");
        doc.setFontSize(9);
        doc.setTextColor(120);
        doc.text(pdfLabel("No eaves or rakes on this roof."), listX + 8, listY + 20);
    }

    drawSummaryBox(doc, x, midY, viewW, viewH, "Light Runs");
    const canvasH = Math.round(1600 * Math.max(0.4, (viewH - 19) / (viewW - 6)));
    const canvas = createHolidayLightsCanvas(model, metrics, { width: 1600, height: canvasH });
    placeImageCentered(doc, canvas.toDataURL('image/jpeg', 0.85), canvas.width / canvas.height, x + 3, midY + 15, midY + viewH - 4, viewW - 6);

    drawSummaryBox(doc, x, tableY, w, tableH, "Bulbs And Clips By Spacing");
    const labelW = 26;
    const colW = (w - 12 - labelW) / metrics.bySpacing.length;
    const rows = [
        ['Spacing', (row) => pdfLabel('{inches} in', { inches: row.inches })],
        ['Bulbs', (row) => row.bulbs.toLocaleString('en-US')],
        ['Clips', (row) => row.clips.toLocaleString('en-US')]
    ];
    rows.forEach(([label, value], r) => {
        const rowY = tableY + 15 + r * rowH;
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(9);
        doc.setTextColor(120);
        doc.text(pdfLabel(label), x + 8, rowY);
        metrics.bySpacing.forEach((row, c) => {
            const standard = row.inches === PDF_HOLIDAY_STANDARD_SPACING_IN;
            doc.setFont("Montserrat", standard || r === 0 ? "bold" : "normal");
            doc.setFontSize(10.5);
            if (standard) doc.setTextColor(pColor.r, pColor.g, pColor.b); else doc.setTextColor(r === 0 ? 90 : 50);
            doc.text(value(row), x + 8 + labelW + colW * (c + 0.5), rowY, { align: 'center' });
        });
        if (r < rows.length - 1) {
            doc.setDrawColor(236, 236, 236);
            doc.setLineWidth(0.25);
            doc.line(x + 8, rowY + 2.3, x + w - 8, rowY + 2.3);
        }
    });
}
window.shouldIncludePdfHolidayLights = shouldIncludePdfHolidayLights;
window.resolvePdfHolidayLightsModel = resolvePdfHolidayLightsModel;
window.buildPdfHolidayLightsMetrics = buildPdfHolidayLightsMetrics;
window.createHolidayLightsCanvas = createHolidayLightsCanvas;

async function drawGutterPage(doc, state, metrics, x, y, w, h, brandingColors) {
    const gap = 5;
    const summaryH = 28;
    const directionH = 28;
    const diagramH = Math.max(90, h - summaryH - directionH - (gap * 2));
    const metricW = (w - (gap * 2)) * 0.23;
    const metric2X = x + metricW + gap;
    const summaryRightX = metric2X + metricW + gap;
    const summaryRightW = w - (metricW * 2) - (gap * 2);
    const diagramY = y + summaryH + gap;
    const directionY = diagramY + diagramH + gap;
    const pColor = (brandingColors && brandingColors.primary)
        ? brandingColors.primary
        : { r: 200, g: 40, b: 40 };

    const drawMetricCard = (bx, title, value, suffix = '') => {
        drawSummaryBox(doc, bx, y, metricW, summaryH, title);
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(16);
        doc.setTextColor(pColor.r, pColor.g, pColor.b);
        doc.text(pdfLabel("{value1}{value2}", {value1: value, value2: suffix}), bx + (metricW / 2), y + 20, { align: 'center' });
    };

    drawMetricCard(x, "Active Gutter", pdfMeasure(metrics.totalLengthFt,"ft",Math.round(metrics.totalLengthFt).toLocaleString('en-US'),false), ' '+pdfUnit("ft","ft"));
    drawMetricCard(metric2X, "Downspouts", String(metrics.estimatedDownspouts));

    drawSummaryBox(doc, summaryRightX, y, summaryRightW, summaryH, "Miter Counts");
    const miterCols = [
        { label: 'Outside 90', value: metrics.miterCounts.outside90, color: PDF_GUTTER_MITER_COLORS.outside90 },
        { label: 'Inside 90', value: metrics.miterCounts.inside90, color: PDF_GUTTER_MITER_COLORS.inside90 },
        { label: 'Non-90', value: metrics.miterCounts.non90, color: PDF_GUTTER_MITER_COLORS.non90 }
    ];
    const miterColW = summaryRightW / miterCols.length;
    miterCols.forEach((col, index) => {
        const colX = summaryRightX + (miterColW * index);
        if (index > 0) {
            doc.setDrawColor(228, 228, 228);
            doc.setLineWidth(0.25);
            doc.line(colX, y + 9, colX, y + summaryH - 3);
        }
        const rgb = hexToRgbReport(col.color);
        doc.setFillColor(rgb.r, rgb.g, rgb.b);
        doc.circle(colX + 8, y + 14, 1.8, 'F');
        doc.setFont("Montserrat", "normal");
        doc.setFontSize(7);
        doc.setTextColor(105);
        doc.text(pdfLabel(col.label), colX + 12, y + 15);
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(15);
        doc.setTextColor(rgb.r, rgb.g, rgb.b);
        doc.text(String(col.value), colX + 8, y + 23);
    });

    drawSummaryBox(doc, x, diagramY, w, diagramH, "Gutter Diagram");
    const legendY = diagramY + 11;
    const legendItems = [
        { kind: 'line', label: 'Run', color: '#1a73e8' },
        { kind: 'dot', label: 'Out 90', color: PDF_GUTTER_MITER_COLORS.outside90 },
        { kind: 'dot', label: 'In 90', color: PDF_GUTTER_MITER_COLORS.inside90 },
        { kind: 'dot', label: 'Non-90', color: PDF_GUTTER_MITER_COLORS.non90 }
    ];
    let legendX = x + 8;
    doc.setFont("Montserrat", "normal");
    doc.setFontSize(6.5);
    legendItems.forEach((item) => {
        if (item.kind === 'line') {
            const rgb = hexToRgbReport(item.color);
            doc.setDrawColor(rgb.r, rgb.g, rgb.b);
            doc.setLineWidth(1.0);
            doc.line(legendX, legendY, legendX + 8, legendY);
            legendX += 11;
        } else if (item.kind === 'dot') {
            const rgb = hexToRgbReport(item.color);
            doc.setFillColor(rgb.r, rgb.g, rgb.b);
            doc.circle(legendX + 2.5, legendY, 1.6, 'F');
            legendX += 7;
        }
        doc.setTextColor(100);
        doc.text(pdfLabel(item.label), legendX, legendY + 1.3);
        legendX += doc.getTextWidth(pdfLabel(item.label)) + 8;
    });

    const gutterCanvas = await createGutterCanvas(state, metrics);
    const gutterImg = gutterCanvas.toDataURL('image/jpeg', 0.72);
    const gutterRatio = gutterCanvas.width / gutterCanvas.height;
    placeImageCentered(
        doc,
        gutterImg,
        gutterRatio,
        x + 3,
        diagramY + 15,
        diagramY + diagramH - 4,
        w - 6
    );
    drawPDFCompass(doc, x + 10, diagramY + 21, 3);

    drawSummaryBox(doc, x, directionY, w, directionH, "Stories By Direction");
    const dirColW = w / PDF_GUTTER_DIRECTIONS.length;
    PDF_GUTTER_DIRECTIONS.forEach((dir, index) => {
        const colX = x + (dirColW * index);
        const centerX = colX + (dirColW / 2);
        const storyText = String(metrics.directional[dir].stories || '').trim() || 'Not set';
        if (index > 0) {
            doc.setDrawColor(228, 228, 228);
            doc.setLineWidth(0.25);
            doc.line(colX, directionY + 8, colX, directionY + directionH - 5);
        }

        doc.setFont("Montserrat", "bold");
        doc.setFontSize(7.5);
        doc.setTextColor(60);
        doc.text(pdfLabel(PDF_GUTTER_DIRECTION_LABELS[dir]), centerX, directionY + 14.5, { align: 'center' });

        doc.setTextColor(storyText === 'Not set' ? 180 : pColor.r, storyText === 'Not set' ? 67 : pColor.g, storyText === 'Not set' ? 54 : pColor.b);
        if (storyText === 'Not set') {
            doc.setFont("Montserrat", "normal");
            doc.setFontSize(8);
            doc.text(pdfLabel(storyText), centerX, directionY + 21.5, { align: 'center' });
        } else {
            doc.setFont("Montserrat", "bold");
            doc.setFontSize(14);
            doc.text(pdfLabel(storyText), centerX, directionY + 21.5, { align: 'center' });
        }
    });

    doc.setTextColor(0);
}

// ─────────────────────────────────────────────────────────────────────────────
// DROP-IN REPLACEMENT: drawVentilationPage  (in pdf.js) — v8
// ─────────────────────────────────────────────────────────────────────────────

async function drawVentilationPage(doc, report, est, x, y, w, state) {
    if (state.ventSettings && state.ventSettings.include === false) return;

    const RIDGE_VENT_RATING = 18;
    const BOX_VENT_RATING   = 50;
    const SOFFIT_FACTOR     = 0.98;

    const excluded = (state.ventSettings && state.ventSettings.excludedRidges) ? state.ventSettings.excludedRidges : [];
    
    // Fix: Force use of Company Default for ratio, ignoring editor state if needed
    const orgGen = window.projectOrganization?.report_settings?.general;
    const selectedRatio = (orgGen && orgGen.nfva_ratio) ? parseInt(orgGen.nfva_ratio) : 300;

    const roofSurfaceSqFt = (report.materials.totalSquares || 0) * 100;
    const footprintSqFt   = report.materials.totalFootprintSqFt || roofSurfaceSqFt;
    const atticArea        = report.materials.atticAreaSqFt || (footprintSqFt * SOFFIT_FACTOR);

    const activeRidgeLines = report.lines.filter((l, i) => l.type === 'ridge' && !excluded.includes(i));
    const totalRidgeFt = activeRidgeLines.reduce((acc, l) => acc + (l.length || 0), 0);

    const computeForRatio = (ratio) => {
        const totalNfvaSqIn = (atticArea / ratio) * 144;
        const reqExhaust = totalNfvaSqIn / 2;
        const reqIntake  = totalNfvaSqIn / 2;
        const ridgeCapacity = totalRidgeFt * RIDGE_VENT_RATING;
        const ridgeNeededFt = reqExhaust / RIDGE_VENT_RATING;
        const ridgeDeficit = Math.max(0, reqExhaust - ridgeCapacity);
        const supplementBoxVents = (ridgeDeficit > 0) ? Math.ceil(ridgeDeficit / BOX_VENT_RATING) : 0;
        const boxOnlyCount = Math.ceil(reqExhaust / BOX_VENT_RATING);
        const recommendRidge = (ridgeCapacity >= reqExhaust && totalRidgeFt >= 4);
        return { ratio, totalNfvaSqIn, reqExhaust, reqIntake, ridgeNeededFt,
                 ridgeCapacity, ridgeDeficit, supplementBoxVents, boxOnlyCount,
                 recommendRidge };
    };

    const data300 = computeForRatio(300);
    const data150 = computeForRatio(150);
    const selected = (selectedRatio === 150) ? data150 : data300;

    const pad = 8;
    const bClr = [200, 200, 200];
    const bW = 0.35;

    return new Promise(async resolve => {

        // ════════════════════════════════════════════════════
        // ROW 1: Attic Area + Recommended Exhaust & Intake
        // ════════════════════════════════════════════════════
        const atticBoxH = 24;
        drawSummaryBox(doc, x, y, w, atticBoxH, "Ventilation Summary");

        doc.setFontSize(8); doc.setFont("Montserrat", "normal"); doc.setTextColor(100);
        doc.text(pdfLabel("Estimated Attic Area"), x + pad, y + 13);
        doc.setFontSize(15); doc.setFont("Montserrat", "bold"); doc.setTextColor(217, 48, 37);
        doc.text(pdfLabel("{value1}", {value1: pdfMeasure(atticArea, 'sf', `${Math.round(atticArea).toLocaleString('en-US')} sq ft`)}), x + pad, y + 20);

        doc.setFontSize(6.5); doc.setFont("Montserrat", "normal"); doc.setTextColor(140);
        doc.text(pdfLabel("Footprint: {value1}  |  Surface: {value2}", {value1: pdfMeasure(footprintSqFt, 'sf', `${Math.round(footprintSqFt).toLocaleString('en-US')} sq ft`), value2: pdfMeasure(roofSurfaceSqFt, 'sf', `${Math.round(roofSurfaceSqFt).toLocaleString('en-US')} sq ft`)}), x + pad + 50, y + 20);

        // Right side: Exhaust + Intake stacked
        const rightSide = x + w - pad;

        doc.setFontSize(7); doc.setFont("Montserrat", "normal"); doc.setTextColor(100);
        doc.text(pdfLabel("Recommended Exhaust"), rightSide, y + 5, { align: 'right' });
        doc.setFontSize(12); doc.setFont("Montserrat", "bold"); doc.setTextColor(217, 48, 37);
        doc.text(pdfLabel("{value1}", {value1: pdfMeasure(selected.reqExhaust, 'si', `${Math.round(selected.reqExhaust)} sq in`)}), rightSide, y + 10, { align: 'right' });

        doc.setFontSize(7); doc.setFont("Montserrat", "normal"); doc.setTextColor(100);
        doc.text(pdfLabel("Recommended Intake"), rightSide, y + 15, { align: 'right' });
        doc.setFontSize(12); doc.setFont("Montserrat", "bold"); doc.setTextColor(217, 48, 37);
        doc.text(pdfLabel("{value1}", {value1: pdfMeasure(selected.reqIntake, 'si', `${Math.round(selected.reqIntake)} sq in`)}), rightSide, y + 20, { align: 'right' });

        doc.setTextColor(0);

        // ════════════════════════════════════════════════════
        // LAYOUT
        // Portrait: the NFVA and Exhaust tables side by side, the intake products, then the diagram
        // card (its key beside the diagram) down to the disclaimer, all at full width.
        // Landscape: under the summary, the two tables and the intake products stacked in the left
        // half and the diagram card (its key above the diagram) beside them in the right half.
        // The disclaimer always sits at the foot of the page, above the footer address.
        // ════════════════════════════════════════════════════
        const landscape = isPdfLandscape(doc);
        const pageH = doc.internal.pageSize.getHeight();
        const note = pdfLabel(`Note: The estimated quantity of attic ventilation products in this report is based on the estimated attic floor area and is meant for estimating purposes only. It is the responsibility of the installer to verify the correct quantity and type of attic ventilation products prior to commencement of work. Installer must always review job-specific attic ventilation needs such as local code requirements, attic floor square footage, roof design, and conditioned spaces under the roof. GAF recommends a minimum of 1 square foot of attic ventilation (evenly split between intake and exhaust) for every 150–300 square feet of attic floor space depending on vapor barrier status. The amount of exhaust ventilation at or near the ridge must never exceed the amount of intake ventilation at or near the soffit. See gaf.com/ventcalculator for details.`);
        doc.setFont("Montserrat", "normal"); doc.setFontSize(6);
        const noteLines = doc.splitTextToSize(window.ReportUnits?.current().metric ? note.replace("1 square foot", "1 square metre").replace("square feet", "square metres").replace("square footage", "area") : note, w);
        const noteY = Math.max(pageH - 20 - (noteLines.length - 1) * 3.5, pageH - 40);
        const contentBottom = noteY - 2.2 - 5;

        const rowH = 32;
        const colGap = 5;
        const titleBarH = 7;
        const tablesTop = y + atticBoxH + 5;
        const columnW = landscape ? (w - 6) / 2 : w;
        const nfvaBox = landscape ? { x, y: tablesTop, w: columnW } : { x, y: tablesTop, w: (w - colGap) * 0.45 };
        const exhaustBox = landscape ? { x, y: tablesTop + rowH + 5, w: columnW } : { x: x + nfvaBox.w + colGap, y: tablesTop, w: (w - colGap) * 0.55 };
        const intakeY = exhaustBox.y + rowH + 5;
        const intakeH = landscape ? Math.max(36, Math.min(40, contentBottom - intakeY)) : 40;
        const diagramBox = landscape
            ? { x: x + columnW + 6, y: tablesTop, w: w - columnW - 6, h: intakeY + intakeH - tablesTop }
            : { x, y: intakeY + intakeH + 5, w, h: contentBottom - (intakeY + intakeH + 5) };

        // ── Shared inset for fills so they don't overlap rounded borders ──
        const r = 2;       // corner radius
        const inset = 0.6; // fill inset from edges

        // ── Helper: draw a table box (shadow + fills first, then borders on top) ──
        const drawTableBox = (bx, by, bw, title, halfW, highlightColX, highlightFill) => {
            const contentTop = by + titleBarH, contentH = rowH - titleBarH;
            // 0) Shadow — offset slightly down-right, light gray
            doc.setFillColor(220, 220, 220);
            doc.roundedRect(bx + 1.5, by + 1.5, bw, rowH, r, r, 'F');

            // 1) White background fill (rounded)
            doc.setFillColor(255, 255, 255);
            doc.roundedRect(bx, by, bw, rowH, r, r, 'F');

            // 2) Title bar fill — inset so rounded corners show through
            doc.setFillColor(245, 245, 245);
            doc.rect(bx + inset, by + inset, bw - inset * 2, titleBarH - inset, 'F');

            // 3) Highlight column fill — inset from all edges it touches
            doc.setFillColor(...highlightFill);
            const isLeftCol = (highlightColX <= bx + 1);
            const isRightCol = (highlightColX + halfW >= bx + bw - 1);
            doc.rect(
                highlightColX + (isLeftCol ? inset : 0.15),
                contentTop + 0.15,
                halfW - (isLeftCol ? inset + 0.15 : 0) - (isRightCol ? inset + 0.15 : 0.15),
                contentH - inset - 0.15,
                'F'
            );

            // 4) Outer border on top (stroke only)
            doc.setDrawColor(...bClr); doc.setLineWidth(bW);
            doc.roundedRect(bx, by, bw, rowH, r, r, 'S');

            // 5) Title bar bottom line
            doc.line(bx, by + titleBarH, bx + bw, by + titleBarH);

            // 6) Vertical divider
            doc.line(bx + halfW, contentTop, bx + halfW, by + rowH);

            // 7) Title text
            doc.setFontSize(7.5); doc.setFont("Montserrat", "bold"); doc.setTextColor(80);
            doc.text(pdfLabel(title), bx + 4, by + 4.8);
        };

        // ── NFVA TABLE ──
        const ratioColW = nfvaBox.w / 2;
        const rCol1X = nfvaBox.x;
        const rCol2X = nfvaBox.x + ratioColW;
        const selRColX = (selectedRatio === 300) ? rCol1X : rCol2X;

        drawTableBox(nfvaBox.x, nfvaBox.y, nfvaBox.w, "NFVA Requirement", ratioColW, selRColX, [235, 245, 255]);

        const drawRatioCol = (d, cx, isRec) => {
            let dy = nfvaBox.y + titleBarH + 6;

            // Left-aligned title
            doc.setFontSize(9); doc.setFont("Montserrat", "bold");
            doc.setTextColor(isRec ? 26 : 100, isRec ? 115 : 100, isRec ? 232 : 100);
            doc.text(pdfLabel("1/{value1}", {value1: d.ratio}), cx + 3, dy);
            dy += 5;

            // Data
            doc.setFontSize(8); doc.setFont("Montserrat", "normal"); doc.setTextColor(60);
            doc.text(pdfLabel("NFVA: {value1}", {value1: pdfMeasure(d.totalNfvaSqIn, 'si', `${Math.round(d.totalNfvaSqIn)} sq in`)}), cx + 3, dy); dy += 3.5;
            doc.text(pdfLabel("Exhaust: {value1}", {value1: pdfMeasure(d.reqExhaust, 'si', `${Math.round(d.reqExhaust)} sq in`)}), cx + 3, dy); dy += 3.5;
            doc.text(pdfLabel("Intake: {value1}", {value1: pdfMeasure(d.reqIntake, 'si', `${Math.round(d.reqIntake)} sq in`)}), cx + 3, dy);

            // "Recommended" at bottom, left-aligned
            if (isRec) {
                const recY = nfvaBox.y + rowH - 2.5;
                doc.setFontSize(7); doc.setFont("Montserrat", "bold"); doc.setTextColor(26, 115, 232);
                doc.text(pdfLabel("Recommended"), cx + 3, recY);
            }
        };

        drawRatioCol(data300, rCol1X, selectedRatio === 300);
        drawRatioCol(data150, rCol2X, selectedRatio === 150);

        // ── EXHAUST OPTIONS TABLE ──
        const ventColW = exhaustBox.w / 2;
        const vCol1X = exhaustBox.x;
        const vCol2X = exhaustBox.x + ventColW;
        const recVColX = selected.recommendRidge ? vCol1X : vCol2X;

        drawTableBox(exhaustBox.x, exhaustBox.y, exhaustBox.w, "Exhaust Options", ventColW, recVColX, [240, 252, 243]);

        const drawVentCol = (title, isRec, cx, lines) => {
            let dy = exhaustBox.y + titleBarH + 6;

            // Left-aligned title
            doc.setFontSize(9); doc.setFont("Montserrat", "bold");
            doc.setTextColor(isRec ? 52 : 80, isRec ? 168 : 80, isRec ? 83 : 80);
            doc.text(title, cx + 3, dy);
            dy += 5;

            // Data
            doc.setFontSize(8); doc.setFont("Montserrat", "normal"); doc.setTextColor(60);
            lines.forEach(l => { doc.text(l, cx + 3, dy); dy += 3.5; });

            // "Recommended" at bottom, left-aligned
            if (isRec) {
                const recY = exhaustBox.y + rowH - 2.5;
                doc.setFontSize(7); doc.setFont("Montserrat", "bold"); doc.setTextColor(52, 168, 83);
                doc.text(pdfLabel("Recommended"), cx + 3, recY);
            }
        };

        const ridgeLines = [];
        ridgeLines.push(pdfLabel("Needed: {value1} (@ 18\"/lf)", {value1: pdfMeasure(selected.ridgeNeededFt, 'ft', `${Math.round(selected.ridgeNeededFt)}'`)}));
        ridgeLines.push(pdfLabel("Available: {value1}", {value1: pdfMeasure(totalRidgeFt, 'ft', `${Math.round(totalRidgeFt)}'`)}));
        if (selected.recommendRidge) {
            ridgeLines.push(pdfLabel(`Capacity sufficient`));
        } else if (totalRidgeFt < 4) {
            ridgeLines.push(pdfLabel(`Insufficient ridge`));
        } else {
            ridgeLines.push(pdfLabel("Deficit: {value1}", {value1: pdfMeasure(selected.ridgeDeficit, 'si', `${Math.round(selected.ridgeDeficit)} sq in`)}));
        }

        const boxLines = [];
        boxLines.push(pdfLabel("Needed: {value1} vents", {value1: selected.boxOnlyCount}));
        boxLines.push(pdfLabel("{value1} NFA each", {value1: pdfMeasure(BOX_VENT_RATING, 'si', `${BOX_VENT_RATING} sq in`)}));
        boxLines.push(pdfLabel("Total: {value1}", {value1: pdfMeasure(selected.boxOnlyCount * BOX_VENT_RATING, 'si', `${selected.boxOnlyCount * BOX_VENT_RATING} sq in`)}));

        drawVentCol("Ridge Vent", selected.recommendRidge, vCol1X, ridgeLines);
        drawVentCol("Box Vents", !selected.recommendRidge, vCol2X, boxLines);

        // ════════════════════════════════════════════════════
        // Intake Products Table
        // ════════════════════════════════════════════════════
        drawSummaryBox(doc, x, intakeY, columnW, intakeH, "Recommended Intake Products");

        let iy = intakeY + 14;
        // Column positions: 65 and 110 mm in at full width, proportionally closer in a narrower box.
        const intakeInner = columnW - pad * 2;
        const ratingX = x + pad + Math.min(65, intakeInner * 0.42);
        const qtyX = x + pad + Math.min(110, intakeInner * 0.72);

        // Header row
        doc.setFillColor(245, 245, 245); doc.rect(x + 2, iy - 2, columnW - 4, 6, 'F');
        doc.setFontSize(8); doc.setFont("Montserrat", "bold"); doc.setTextColor(80);
        doc.text(pdfLabel("Product"), x + pad, iy + 2);
        doc.text(pdfLabel("Rating"), ratingX, iy + 2);
        doc.text(pdfLabel("Qty Needed"), qtyX, iy + 2);
        iy += 10;

        const drawIRow = (n, r, q) => {
            doc.setFont("Montserrat", "normal"); doc.setFontSize(8); doc.setTextColor(60);
            doc.text(n, x + pad, iy);
            doc.text(r, ratingX, iy);
            doc.setFont("Montserrat", "bold");
            doc.text(q, qtyX, iy);
            iy += 5.5;
        };
        const halfIn = Math.round(selected.reqIntake);
        drawIRow(pdfLabel("Vented Drip Edge"), (window.ReportUnits?.current().metric ? "190.5 cm²/m" : "9 sq in/ft"), `${pdfMeasure(halfIn / 9, 'ft', `${Math.ceil(halfIn / 9)} ft`)}`);
        drawIRow(pdfLabel("Soffit Vent"), (window.ReportUnits?.current().metric ? "190.5 cm²/m" : "9 sq in/ft"), `${pdfMeasure(halfIn / 9, 'ft', `${Math.ceil(halfIn / 9)} ft`)}`);
        drawIRow(pdfLabel("Bird Blocks"), ("~" + pdfMeasure(3.5,"si","3.5 sq in")), `${Math.ceil(halfIn / 3.5)} ea`);

        // ════════════════════════════════════════════════════
        // Diagram card: the vent diagram and its key
        // ════════════════════════════════════════════════════
        const ventMode = state.ventSettings && state.ventSettings.mode ? state.ventSettings.mode : (selected.recommendRidge ? 'ridge' : 'box');
        const drawRidge = ventMode !== 'box' && selected.recommendRidge;

        const ventData = {
            ratioUsed: selectedRatio,
            systemType: drawRidge ? 'Ridge Vent Sufficient' : 'Box Vents Only',
            reqExhaust: selected.reqExhaust,
            ridgeCapacity: Math.round(selected.ridgeCapacity),
            deficitSqIn: Math.round(selected.ridgeDeficit),
            boxVentsNeeded: drawRidge ? 0 : selected.boxOnlyCount,
            totalRidgeLen: totalRidgeFt
        };

        const vCvs = await createVentCanvas(report, state.cropRegion, ventData, state, excluded);
        const vImg = vCvs.toDataURL('image/jpeg', 0.40);
        const vRat = vCvs.width / vCvs.height;

        drawPdfCard(doc, diagramBox.x, diagramBox.y, diagramBox.w, diagramBox.h, 3);

        // The key: "Key", a ridge vent line and a box vent square. A wide card (portrait) puts it in a
        // column beside the diagram and centres the pair in the card; a narrow one (landscape) puts it
        // in a row above the diagram, starting at the diagram's left edge.
        doc.setFont("Montserrat", "normal"); doc.setFontSize(7);
        const ridgeLabel = pdfLabel("Ridge Vent"), boxLabel = pdfLabel("Box Vent"), keyLabel = pdfLabel("Key");
        const keyColumnW = Math.max(30, 13 + Math.max(doc.getTextWidth(ridgeLabel), doc.getTextWidth(boxLabel)));
        const keyBeside = diagramBox.w / diagramBox.h > 1.3;
        const cardPad = 5, keyRowH = 9;
        const imgAreaW = diagramBox.w - cardPad * 2 - (keyBeside ? keyColumnW + 8 : 0);
        const imgAreaH = diagramBox.h - cardPad * 2 - (keyBeside ? 0 : keyRowH);
        let imgW = imgAreaW, imgH = imgW / vRat;
        if (imgH > imgAreaH) { imgH = imgAreaH; imgW = imgH * vRat; }
        let imgX, imgY, keyX;
        if (keyBeside) {
            keyX = diagramBox.x + (diagramBox.w - (keyColumnW + 8 + imgW)) / 2;
            imgX = keyX + keyColumnW + 8;
            imgY = diagramBox.y + (diagramBox.h - imgH) / 2;
        } else {
            imgX = diagramBox.x + (diagramBox.w - imgW) / 2;
            imgY = diagramBox.y + cardPad + keyRowH + (imgAreaH - imgH) / 2;
            keyX = imgX;
        }

        // The diagram, clipped to a rounded rect using raw PDF path operators
        const imgR = 2;
        const k = doc.internal.scaleFactor;
        const pH = doc.internal.pageSize.getHeight();
        const px = imgX * k;
        const py = (pH - imgY - imgH) * k;
        const pw = imgW * k;
        const ph = imgH * k;
        const pr = imgR * k;
        const kappa = 0.5522848;
        const kr = pr * kappa;
        const f2 = (n) => n.toFixed(2);

        doc.internal.write('q'); // save graphics state
        doc.internal.write(
            `${f2(px + pr)} ${f2(py)} m ` +
            `${f2(px + pw - pr)} ${f2(py)} l ` +
            `${f2(px + pw - pr + kr)} ${f2(py)} ${f2(px + pw)} ${f2(py + pr - kr)} ${f2(px + pw)} ${f2(py + pr)} c ` +
            `${f2(px + pw)} ${f2(py + ph - pr)} l ` +
            `${f2(px + pw)} ${f2(py + ph - pr + kr)} ${f2(px + pw - pr + kr)} ${f2(py + ph)} ${f2(px + pw - pr)} ${f2(py + ph)} c ` +
            `${f2(px + pr)} ${f2(py + ph)} l ` +
            `${f2(px + pr - kr)} ${f2(py + ph)} ${f2(px)} ${f2(py + ph - pr + kr)} ${f2(px)} ${f2(py + ph - pr)} c ` +
            `${f2(px)} ${f2(py + pr)} l ` +
            `${f2(px)} ${f2(py + pr - kr)} ${f2(px + pr - kr)} ${f2(py)} ${f2(px + pr)} ${f2(py)} c ` +
            'W n'
        );
        doc.addImage(vImg, 'JPEG', imgX, imgY, imgW, imgH);
        doc.internal.write('Q'); // restore graphics state

        // Rounded border on top
        doc.setDrawColor(...bClr); doc.setLineWidth(bW);
        doc.roundedRect(imgX, imgY, imgW, imgH, imgR, imgR, 'S');

        const ridgeSwatch = (sx, sy) => { doc.setDrawColor(255, 0, 0); doc.setLineWidth(1.5); doc.line(sx, sy, sx + 10, sy); };
        const boxSwatch = (sx, sy) => { doc.setFillColor(255, 152, 0); doc.rect(sx, sy - 2.5, 5, 5, 'F'); };
        const keyText = (label, tx, ty) => { doc.setTextColor(60); doc.setFont("Montserrat", "normal"); doc.setFontSize(7); doc.text(label, tx, ty); };
        doc.setFontSize(8); doc.setFont("Montserrat", "bold"); doc.setTextColor(0);
        if (keyBeside) {
            const keyTop = imgY + (imgH - 20) / 2 + 3;
            doc.text(keyLabel, keyX, keyTop);
            ridgeSwatch(keyX, keyTop + 7); keyText(ridgeLabel, keyX + 13, keyTop + 8);
            boxSwatch(keyX, keyTop + 15); keyText(boxLabel, keyX + 13, keyTop + 16);
        } else {
            const keyY = imgY - 4;
            doc.text(keyLabel, keyX, keyY);
            let kx = keyX + doc.getTextWidth(keyLabel) + 6;
            ridgeSwatch(kx, keyY - 1); keyText(ridgeLabel, kx + 13, keyY);
            kx += 13 + doc.getTextWidth(ridgeLabel) + 8;
            boxSwatch(kx, keyY - 1); keyText(boxLabel, kx + 8, keyY);
        }

        // ════════════════════════════════════════════════════
        // Disclaimer
        // ════════════════════════════════════════════════════
        doc.setFont("Montserrat", "normal"); doc.setFontSize(6); doc.setTextColor(90);
        doc.text(noteLines, x, noteY);
        doc.setTextColor(0);

        resolve();
    });
}

// =============================================================================
// Notes pages: Roof Notes (drawNotesPage) and Wall Notes (exterior_pdf.js drawExteriorNotes) share
// one layout and one notes card, so the two pages always look the same.
//   Landscape: the reference images in a square on the left (one image fills it; four make a 2 x 2
//   grid of square cells) and a tall, slim notes card on the right.
//   Portrait: the images above (60% of the height) and the notes card below.
// Everything ends PDF_NOTES_BOTTOM mm above the page bottom, clear of the footer address.
// =============================================================================
const PDF_NOTES_GAP = 5, PDF_NOTES_TOP = 35, PDF_NOTES_BOTTOM = 22;
function pdfNotesLayout(doc, count = 1) {
    const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    const x = 25, w = W - 40, top = PDF_NOTES_TOP, h = H - PDF_NOTES_BOTTOM - top, gap = PDF_NOTES_GAP;
    let images, notes;
    if (W > H) {
        const side = Math.min(h, w * 0.68);
        images = { x, y: top, w: side, h: side };
        notes = { x: x + side + gap, y: top, w: w - side - gap, h };
    } else {
        const imagesH = Math.round(h * 0.6);
        images = { x, y: top, w, h: imagesH };
        notes = { x, y: top + imagesH + gap, w, h: h - imagesH - gap };
    }
    const n = Math.max(0, Math.min(4, count)), cols = n > 1 ? 2 : 1, rows = n > 2 ? 2 : 1;
    const cw = (images.w - gap * (cols - 1)) / cols, ch = (images.h - gap * (rows - 1)) / rows;
    const cells = Array.from({ length: n }, (_, i) => ({ x: images.x + (i % cols) * (cw + gap), y: images.y + Math.floor(i / cols) * (ch + gap), w: cw, h: ch }));
    return { images, notes, cells, page: { x, y: top, w, h } };
}
window.pdfNotesLayout = pdfNotesLayout;

// The ruled notes card: the primary strip on its left, a "NOTES" title, then ruled lines. `paragraphs`
// (typed notes) are written on the rules, one line of text per rule; returns the lines that did not fit.
function drawPdfNotesCard(doc, rect, paragraphs = [], brandingColors) {
    const { x, y, w, h } = rect;
    const CARD_RADIUS = 3, LINE_SPACING = 8, SIDE_PAD = 8, TOP_PAD = 14;
    const pColor = (brandingColors && brandingColors.primary) ? brandingColors.primary : { r: 200, g: 40, b: 40 };

    doc.setFillColor(230, 230, 230);
    doc.roundedRect(x + 1.5, y + 1.5, w, h, CARD_RADIUS, CARD_RADIUS, 'F');
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(220, 220, 220);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, y, w, h, CARD_RADIUS, CARD_RADIUS, 'FD');

    // Left color strip (same style as drawSummaryBox)
    doc.setFillColor(pColor.r, pColor.g, pColor.b);
    const stripW = 2.0, r = CARD_RADIUS, kappa = r * 0.55228;
    doc.lines([[(r - stripW), 0], [-kappa, 0, -r, (r - kappa), -r, r], [0, h - (r * 2)], [0, kappa, (r - kappa), r, r, r], [-(r - stripW), 0], [0, -h]], x + stripW, y, [1, 1], 'F', false);

    doc.setFontSize(9);
    doc.setTextColor(150);
    doc.setFont("Montserrat", "bold");
    doc.text(pdfLabel("NOTES"), x + SIDE_PAD, y + 8);

    doc.setDrawColor(235, 235, 235);
    doc.setLineWidth(0.25);
    doc.line(x + SIDE_PAD, y + TOP_PAD - 2, x + w - SIDE_PAD, y + TOP_PAD - 2);

    doc.setFont("Montserrat", "normal");
    doc.setFontSize(8);
    const lines = paragraphs.flatMap(p => doc.splitTextToSize(String(p), w - SIDE_PAD * 2));
    let written = 0;
    doc.setLineWidth(0.25);
    for (let ry = y + TOP_PAD + LINE_SPACING; ry <= y + h - 5; ry += LINE_SPACING) {
        doc.setDrawColor(220, 228, 240);
        doc.line(x + SIDE_PAD, ry, x + w - SIDE_PAD, ry);
        if (written < lines.length) {
            doc.setTextColor(44, 51, 60);
            doc.text(lines[written++], x + SIDE_PAD, ry - 1.6);
        }
    }

    doc.setDrawColor(0);
    doc.setLineWidth(0.3);
    doc.setTextColor(0);
    return lines.slice(written);
}
window.drawPdfNotesCard = drawPdfNotesCard;
window.drawPdfCard = drawPdfCard;

// Roof Notes: the facet reference diagram (with its compass and the key measurements pill) as the one
// reference image, and the notes card. `x`, `startY`, `availW` and `availH` are kept for callers; the
// layout comes from pdfNotesLayout.
async function drawNotesPage(doc, state, outlineImg, imgRatio, x, startY, availW, availH, brandingColors) {
    const CARD_RADIUS = 3, diagInset = 3;
    const pColor = (brandingColors && brandingColors.primary) ? brandingColors.primary : { r: 200, g: 40, b: 40 };
    const { cells, notes } = pdfNotesLayout(doc, 1), card = cells[0];

    doc.setFillColor(230, 230, 230);
    doc.roundedRect(card.x + 1.5, card.y + 1.5, card.w, card.h, CARD_RADIUS, CARD_RADIUS, 'F');
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(220, 220, 220);
    doc.setLineWidth(0.3);
    doc.roundedRect(card.x, card.y, card.w, card.h, CARD_RADIUS, CARD_RADIUS, 'FD');

    placeImageCentered(doc, outlineImg, imgRatio, card.x + diagInset, card.y + diagInset, card.y + card.h - diagInset, card.w - diagInset * 2);
    drawPDFCompass(doc, card.x + 10, card.y + 10, 3);

    // Key measurements pill — bottom-right of the diagram card
    const netSquares = state.report.materials.totalSquares || 0;
    const wastePct   = (typeof state.manualWastePct === 'number') ? state.manualWastePct : 10;
    const withWaste  = Math.round(netSquares * (1 + wastePct / 100) * 100) / 100;
    let domPitch = "N/A";
    let maxArea = -1;
    const squaresData = state.report.materials.squares || {};
    Object.keys(squaresData).forEach(p => {
        const val = squaresData[p];
        if (typeof val === 'number' && val > maxArea) { maxArea = val; domPitch = p; }
    });
    const pillText = pdfLabel("{value1}  ·  {value2}  ·  {value3} facets", {value1: pdfMeasure(withWaste, 'sq', `${withWaste} sq`), value2: domPitch, value3: state.manualTotalFacets});
    doc.setFont("Montserrat", "bold");
    doc.setFontSize(7.5);
    const pillW = doc.getTextWidth(pillText) + 10, pillH = 7, pillR = 3;
    const pillX = card.x + card.w - pillW - diagInset, pillY = card.y + card.h - pillH - diagInset;
    doc.setFillColor(pColor.r, pColor.g, pColor.b);
    doc.roundedRect(pillX, pillY, pillW, pillH, pillR, pillR, 'F');
    doc.setTextColor(255, 255, 255);
    doc.text(pdfLabel(pillText), pillX + pillW / 2, pillY + pillH / 2 + 1, { align: 'center' });
    doc.setTextColor(0);

    drawPdfNotesCard(doc, notes, [], brandingColors);
    doc.setFont("Montserrat", "normal");
}
window.drawNotesPage = drawNotesPage;



// --- UPDATED DRAW TEMPLATE: Proportional Logo Width ---
function drawReportTemplate(doc, pageNum, logoData, isFirstPage, titleText, addressVal, colors, dateLabel) {
    const height = doc.internal.pageSize.getHeight();
    const width = doc.internal.pageSize.getWidth();
    const margin = 20;

    const p = colors ? colors.primary : {r: 200, g: 40, b: 40};
    const s = colors ? colors.secondary : {r: 150, g: 0, b: 0};

    // Draw Sidebar Lines
    doc.setFillColor(p.r, p.g, p.b);
    doc.rect(0, 0, 8, height, 'F');
    doc.setFillColor(s.r, s.g, s.b);
    doc.rect(8, 0, 2, height, 'F');

    const date = dateLabel || new Date().toLocaleDateString(window.ReportUnits?.current().language || 'en-US');

    // LOGO: Register once with alias, reuse on every page
    const drawLogo = () => {
        if (!logoData) return;
        const imgData = "data:image/png;base64," + logoData;
        try {
            // Always pass image bytes; jsPDF reuses the stable alias without treating it as a URL.
            const LOGO_ALIAS = '__report_logo__';
            const targetHeight = 12;

            let props;
            try {
                // Reading properties from image bytes avoids a fetch for /__report_logo__.
                props = doc.getImageProperties(imgData);
                const aspect = props.width / props.height;
                doc.addImage(imgData, 'PNG', 20, 10, targetHeight * aspect, targetHeight, LOGO_ALIAS, undefined, 'NONE');
                return;
            } catch (e) {
                // Alias not registered yet — register it now (page 1)
            }

            props = doc.getImageProperties(imgData);
            const aspect = props.width / props.height;
            const targetWidth = targetHeight * aspect;
            // Register with alias so subsequent pages reference the same bytes
            doc.addImage(imgData, 'PNG', 20, 10, targetWidth, targetHeight, LOGO_ALIAS, undefined, 'NONE');
        } catch (e) {
            console.warn("Logo rendering failed, using fallback.", e);
            try { doc.addImage(imgData, 'PNG', 20, 10, 35, 12); } catch (e2) {}
        }
    };

    if (isFirstPage) {
        drawLogo();
        doc.setFontSize(9);
        doc.setFont("Montserrat", "normal");
        doc.setTextColor(100);
        const addrWidth = doc.getTextWidth(addressVal);
        doc.text(addressVal, width - margin - addrWidth, 15);
        const dateWidth = doc.getTextWidth(date);
        doc.text(date, width - margin - dateWidth, 20);
    } else {
        drawLogo();
        doc.setFontSize(12);
        doc.setFont("Montserrat", "bold");
        doc.setTextColor(50);
        const titleW = doc.getTextWidth(pdfLabel(titleText));
        doc.text(pdfLabel(titleText), width - margin - titleW, 18);
        doc.setFontSize(8);
        doc.setFont("Montserrat", "normal");
        doc.setTextColor(150);
        const footerY = height - 16;
        doc.text(`${addressVal}  |  ${date}`, 25, footerY);
        doc.text(pdfLabel("Page {value1}", {value1: pageNum}), width - margin + 5, footerY, { align: 'right' });
    }
    doc.setTextColor(0);
}


// --- UPDATED: drawQuadGridPage with front-page card styling ---
function drawQuadGridPage(doc, images, x, y, w, h, colors) {
    const gap = 10; const headerH = 8;
    const cellW = (w-gap)/2; const cellH = cellW+headerH;
    const positions = [ {px:x,py:y}, {px:x+cellW+gap,py:y}, {px:x,py:y+cellH+gap}, {px:x+cellW+gap,py:y+cellH+gap} ];
    const radius = 3;

    // Get primary color for header backgrounds
    const pColor = { r: 103, g: 103, b: 103 }; // #777777
    
    images.forEach((item,i) => {
        if(i>=4)return;
        const pos = positions[i];

        // 1) Shadow (matches front page card)
        doc.setFillColor(230, 230, 230);
        doc.roundedRect(pos.px + 1.5, pos.py + 1.5, cellW, cellH, radius, radius, 'F');

        // 2) White card background + border
        doc.setFillColor(255, 255, 255);
        doc.setDrawColor(220, 220, 220);
        doc.setLineWidth(0.3);
        doc.roundedRect(pos.px, pos.py, cellW, cellH, radius, radius, 'FD');

        // 3) Primary-color header bar with rounded top corners
        doc.setFillColor(pColor.r, pColor.g, pColor.b);
        const k = radius * 0.55228;
        // Start at top-left, just after the TL curve: (pos.px + radius, pos.py)
        doc.lines(
            [
                // Top edge: right across
                [cellW - (radius * 2), 0],
                // Top-right curve: down-right
                [k, 0, radius, radius - k, radius, radius],
                // Right edge: down to header bottom
                [0, headerH - radius],
                // Bottom edge: left across full width
                [-cellW, 0],
                // Left edge: up to TL curve start
                [0, -(headerH - radius)],
                // Top-left curve: up-right back to start
                [0, -k, radius - k, -radius, radius, -radius]
            ],
            pos.px + radius, pos.py,  // Start at top-left after curve
            [1, 1],
            'F',
            true  // closed path
        );

        // 4) Header text (white on primary)
        doc.setFont("Montserrat","bold"); 
        doc.setFontSize(10);
        doc.setTextColor(255, 255, 255);
        doc.text(pdfLabel(item.label), pos.px + cellW/2, pos.py + headerH/2 + 1, {align:'center'});
        doc.setTextColor(0); // Reset

        // 5) Place image inside card body (below header)
        const imgProps = doc.getImageProperties(item.img);
        const r = imgProps.width/imgProps.height;
        const imgAreaH = cellH - headerH - 4; // 2mm padding top+bottom
        const imgAreaW = cellW - 4; // 2mm padding left+right
        let pw = imgAreaW; let ph = pw/r;
        if(ph > imgAreaH) { ph = imgAreaH; pw=ph*r; }
        const imgX = pos.px + 2 + (imgAreaW - pw) / 2;
        const imgY = pos.py + headerH + 2;
        doc.addImage(item.img, 'JPEG', imgX, imgY, pw, ph);
    });
}

function drawPitchTable(doc, squaresData, x, y, w, highlightDominant = false) {
    let totalSq = 0;
    const rows = [];
    
    Object.keys(squaresData).forEach(k => {
        if (typeof squaresData[k] === 'number') {
            totalSq += squaresData[k];
        }
    });
    
    let domPitch = null;
    if (highlightDominant) {
        let maxVal = -1;
        Object.keys(squaresData).forEach(p => {
            const val = squaresData[p];
            if (typeof val === 'number' && val > maxVal) { maxVal = val; domPitch = p; }
        });
    }
    
    Object.keys(squaresData).sort().forEach(pitch => {
        const val = squaresData[pitch];
        const sq = (typeof val === 'number') ? val : 0;
        const pct = (totalSq > 0) ? (sq / totalSq) * 100 : 0;
        rows.push({ pitch, sq, pct });
    });
    emitPdfDebug('page:pitch-table:text-source', {
        highlightDominant,
        totalSquares: roundPdfDebugValue(totalSq),
        rows: rows.map((row) => ({
            pitch: row.pitch,
            sq: roundPdfDebugValue(row.sq),
            sq_ft: roundPdfDebugValue(row.sq * 100, 2),
            pct: roundPdfDebugValue(row.pct, 2)
        }))
    });

    drawSummaryBox(doc, x, y, w, 55, "Pitch Breakdown");
    
    const sorted = rows.sort((a, b) => b.pct - a.pct).slice(0, 6);
    
    // PADDING: Match the box title indentation (8mm)
    const pad = 8;

    let cy = y + 15;
    doc.setFont("Montserrat", "bold");
    doc.setFontSize(9);
    
    // Headers (Adjusted X positions)
    doc.text(pdfLabel("Pitch"), x + pad + 10, cy, {align:'center'});
    doc.text(pdfUnit("sf", "Area"), x + w/2, cy, {align:'center'});
    doc.text(pdfLabel("Percent"), x + w - pad - 10, cy, {align:'center'});

    // Divider Line (Adjusted start/end)
    doc.line(x + pad, cy+2, x + w - pad, cy+2);
    cy += 8;

    doc.setFont("Montserrat", "normal");
    sorted.forEach(r => {
        if (highlightDominant && r.pitch === domPitch) {
            doc.setFont("Montserrat", "bold");
        } else {
            doc.setFont("Montserrat", "normal");
        }

        // Row Data (Adjusted X positions)
        doc.text(String(pdfPitch(r.pitch)), x + pad + 10, cy, {align:'center'}); // Centered under header
        doc.text(pdfMeasure(r.sq, "sq", r.sq.toFixed(2), false), x + w/2, cy, {align:'center'});
        doc.text(Math.round(r.pct) + "%", x + w - pad - 10, cy, {align:'right'}); // Right-align to padding
        cy += 5;
    });
}


// =============================================================================
// DROP-IN REPLACEMENT: estimateMaterials  (pdf.js)
// Brand-aware, measurement-driven — one flagship product per brand per section.
// =============================================================================

function estimateMaterials(report, pitchSplit) {
    // If pitchSplit provided, use steep-only squares; otherwise full total
    var hasSplit = pitchSplit && Number.isFinite(pitchSplit.steepTotal);
    var sq            = hasSplit ? pitchSplit.steepTotal : (report.materials.totalSquares || 0);
    var lin           = report.materials.linear || {};

    var eaveLen       = lin['eave']          || 0;
    var rakeLen       = lin['rake']          || 0;
    var hipLen        = lin['hip']           || 0;
    var ridgeLen      = lin['ridge']         || 0;
    var valleyLen     = lin['valley']        || 0;
    var wallLen       = lin['side_wall']     || 0;
    var headwallLen   = lin['head_wall']     || 0;
    var transLen      = lin['trans']         || 0;
    var chimneyEdge   = lin['chimney_edge']  || 0;
    var chimneyFront  = lin['chimney_front'] || 0;
    var chimneyBack   = lin['chimney_back']  || 0;
    var parapetLen    = lin['parapet']       || 0;

    var perimeter       = eaveLen + rakeLen;
    var hipRidgeLen     = hipLen + ridgeLen;
    var stepFlashLen    = wallLen + transLen + chimneyEdge;
    var chimneyPerimeter= chimneyEdge + chimneyFront + chimneyBack;

    var skyLines        = report.lines.filter(function(l) { return l.type === 'skylight'; });
    var skylightCount   = Math.round(skyLines.length / 4);
    var chimLines       = report.lines.filter(function(l) {
        return l.type === 'chimney_edge' || l.type === 'chimney_back' || l.type === 'chimney_front';
    });
    var chimneyCount    = Math.round(chimLines.length / 4);

    var shingleBundlesPerSquare = 3;
    var shingles = [
        { label: 'GAF Timberline HDZ',        bps: shingleBundlesPerSquare, bundles: Math.ceil(sq * shingleBundlesPerSquare) },
        { label: 'OC TruDef Duration',         bps: shingleBundlesPerSquare, bundles: Math.ceil(sq * shingleBundlesPerSquare) },
        { label: 'CertainTeed Landmark',       bps: shingleBundlesPerSquare, bundles: Math.ceil(sq * shingleBundlesPerSquare) },
        { label: 'Malarkey Vista AR',          bps: shingleBundlesPerSquare, bundles: Math.ceil(sq * shingleBundlesPerSquare) }
    ];

    var starterLF = perimeter;
    var starter = [
        { label: 'GAF Pro-Start',              lfPer: 120, bundles: Math.ceil(starterLF / 120) },
        { label: 'OC Starter Strip',           lfPer: 105, bundles: Math.ceil(starterLF / 105) },
        { label: 'CertainTeed SwiftStart',     lfPer: 100, bundles: Math.ceil(starterLF / 100) },
        { label: 'Malarkey Starter Strip',     lfPer: 100, bundles: Math.ceil(starterLF / 100) }
    ];

    var hrLF = hipRidgeLen;
    var hipRidge = [
        { label: 'GAF Seal-A-Ridge',           lfPer: 25, bundles: Math.ceil(hrLF / 25) },
        { label: 'OC ProEdge',                 lfPer: 33, bundles: Math.ceil(hrLF / 33) },
        { label: 'CertainTeed Shadow Ridge',   lfPer: 30, bundles: Math.ceil(hrLF / 30) },
        { label: 'Malarkey EZ-Ridge',          lfPer: 25, bundles: Math.ceil(hrLF / 25) }
    ];

    var deckSqFt = sq * 100;
    var underlayment = [
        { label: 'GAF FeltBuster',             sqPerRoll: 900, rolls: Math.ceil(deckSqFt / 900) },
        { label: 'OC ProArmor',               sqPerRoll: 900, rolls: Math.ceil(deckSqFt / 900) },
        { label: 'CertainTeed RoofRunner',     sqPerRoll: 900, rolls: Math.ceil(deckSqFt / 900) },
        { label: 'Malarkey Secure Start Plus',  sqPerRoll: 900, rolls: Math.ceil(deckSqFt / 900) }
    ];

    var valleySqFt    = valleyLen * 3.0;
    var chimneySqFt   = chimneyPerimeter * 3.0;
    var skylightSqFt  = skylightCount * 20 * 3.0;
    var wallIWSqFt    = (wallLen + transLen) * 3.0;
    var fixedIWSqFt   = valleySqFt + chimneySqFt + skylightSqFt + wallIWSqFt;

    var perim36SqFt   = perimeter * 3.0;
    var perim18SqFt   = perimeter * 1.5;
    var totalIW36     = fixedIWSqFt + perim36SqFt;
    var totalIW18     = fixedIWSqFt + perim18SqFt;

    var iceWater = [
        { label: 'GAF WeatherWatch',          sqPerRoll: 200, rolls36: Math.ceil(totalIW36 / 200), rolls18: Math.ceil(totalIW18 / 200) },
        { label: 'OC WeatherLock Flex',        sqPerRoll: 225, rolls36: Math.ceil(totalIW36 / 225), rolls18: Math.ceil(totalIW18 / 225) },
        { label: 'CertainTeed WinterGuard',    sqPerRoll: 195, rolls36: Math.ceil(totalIW36 / 195), rolls18: Math.ceil(totalIW18 / 195) },
        { label: 'Malarkey Secure Start I&W',  sqPerRoll: 200, rolls36: Math.ceil(totalIW36 / 200), rolls18: Math.ceil(totalIW18 / 200) }
    ];

    var dripEdgeEave   = Math.ceil(eaveLen / 10);
    var dripEdgeRake   = Math.ceil(rakeLen / 10);
    var dripEdgeTotal  = dripEdgeEave + dripEdgeRake;
    var valleyMetal10  = Math.ceil(valleyLen / 10);
    var stepPieces     = Math.ceil(stepFlashLen * 2.14);
    var counterLF      = wallLen + chimneyPerimeter;
    var counterPieces  = Math.ceil(counterLF / 10);
    var headwallPieces = Math.ceil((headwallLen + transLen) / 10);

    var chimneyAprons     = chimneyCount;
    var chimneyCrickets   = chimneyCount;
    var chimneyStepPcs    = Math.ceil(chimneyEdge * 2.14);
    var chimneyCounterPcs = Math.ceil(chimneyPerimeter / 10);

    var ridgeVent4ft   = Math.ceil(ridgeLen / 4);

    var nailBoxes      = Math.ceil((sq * 320) / 7200);
    var capNailBoxes   = Math.ceil(sq / 50);
    var caulkTubes     = Math.ceil(sq / 20);

    return {
        totalSquares: sq,
        pitchSplit: pitchSplit || null,
        shingles: shingles, starter: starter, hipRidge: hipRidge, underlayment: underlayment,
        iceWater: iceWater,
        iwBreakdown: {
            perim36SqFt: Math.round(perim36SqFt),
            perim18SqFt: Math.round(perim18SqFt),
            valleySqFt:  Math.round(valleySqFt),
            chimneySqFt: Math.round(chimneySqFt),
            skylightSqFt:Math.round(skylightSqFt),
            wallIWSqFt:  Math.round(wallIWSqFt),
            total36:     Math.round(totalIW36),
            total18:     Math.round(totalIW18)
        },
        dripEdgeEave: dripEdgeEave, dripEdgeRake: dripEdgeRake, dripEdgeTotal: dripEdgeTotal,
        valleyMetal10: valleyMetal10, stepPieces: stepPieces, counterPieces: counterPieces, counterLF: counterLF,
        headwallPieces: headwallPieces, headwallLen: headwallLen + transLen,
        chimneyCount: chimneyCount, chimneyAprons: chimneyAprons, chimneyCrickets: chimneyCrickets,
        chimneyStepPcs: chimneyStepPcs, chimneyCounterPcs: chimneyCounterPcs,
        skylightCount: skylightCount, ridgeVent4ft: ridgeVent4ft, ridgeLen: ridgeLen,
        nailBoxes: nailBoxes, capNailBoxes: capNailBoxes, caulkTubes: caulkTubes,
        // Legacy fields
        shingleBundles:  Math.ceil(sq * 3),
        starterBundles:  Math.ceil(perimeter / 100),
        hipRidgeBundles: Math.ceil(hipRidgeLen / 20),
        starterLF: starterLF, hipRidgeLen: hipRidgeLen,
        valleyLen: valleyLen, eavesRakesLen: perimeter, stepFlashLen: stepFlashLen
    };
}

// ─────────────────────────────────────────────────────────────────────────────
// DROP-IN REPLACEMENT: drawFlatMaterialTable
// Adds per-row noWaste support (fasteners/plates/etc shouldn’t scale with waste).
// ─────────────────────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────
// DROP-IN REPLACEMENT: drawFlatMaterialTable
// Fix: row backgrounds match divider line width (pad on both sides)
// Restore: Parapet Wall Heights table (also aligned to padded width)
// ─────────────────────────────────────────────────────────────────────────────
/**
 * The organization's material formula for this report (GP-297): its measurement defaults evaluated on the server
 * against the totals this report draws, through the same calculation as its Operations Materials list. The headless
 * renderer provides window.__fmReportMaterials; the editor asks /projects/:id/report-materials. Null (the report's
 * own materials page) when the organization has not saved its own formula, or when it cannot be reached.
 */
async function loadReportMaterialFormula(state) {
    try {
        const projectId = String(state?.folderId || window.currentProjectId || '');
        const materials = state?.report?.materials;
        if (!projectId || !materials || window.FIRSTMEASURE_TUTORIAL?.enabled) return null;
        const lines = Array.isArray(state.report.lines) ? state.report.lines.slice(0, 20000)
            .map(line => ({ type: String(line?.type || '').slice(0, 60), length: Number(line?.length) }))
            .filter(line => line.type && Number.isFinite(line.length)) : [];
        const number = value => (Number.isFinite(Number(value)) ? Number(value) : undefined);
        const numbers = value => Object.fromEntries(Object.entries(value && typeof value === 'object' ? value : {})
            .filter(([, v]) => Number.isFinite(Number(v))).map(([k, v]) => [k, Number(v)]));
        const payload = {
            report: {
                materials: { linear: numbers(materials.linear), squares: numbers(materials.squares), totalSquares: number(materials.totalSquares), ventilationSquares: number(materials.ventilationSquares) },
                lines
            },
            gutters: shouldIncludePdfGutters(state)
        };
        let result = null;
        if (typeof window.__fmReportMaterials === 'function') {
            result = await window.__fmReportMaterials(payload);
        } else if (typeof window.firstMeasureFetchJson === 'function') {
            result = await window.firstMeasureFetchJson(`/projects/${encodeURIComponent(projectId)}/report-materials`, {
                method: 'POST',
                headers: { 'Accept': 'application/json', 'Content-Type': 'application/json' },
                body: JSON.stringify(payload)
            });
        }
        return result && result.applies && Array.isArray(result.lines) && result.lines.length ? result : null;
    } catch (error) {
        console.warn('[PDF] Material formula unavailable; drawing the report\'s own materials page.', error?.message || error);
        return null;
    }
}

/** The formula's lines, in its groups: what is needed and what to order (whole packages). */
function drawFormulaMaterialTable(doc, lines, x, y, w, pageContext) {
    var pad = 8;
    var contentLeft = x + pad, contentRight = x + w - pad, contentW = contentRight - contentLeft;
    var nameColW = contentW * 0.52, qtyColW = contentW * 0.24;
    var qtyRight = contentLeft + nameColW + qtyColW - 4, orderRight = contentRight;
    var ROW_H = 5.5, SECTION_H = 6, SECTION_GAP = 2;
    var cursorY = y;
    var round = function(n) { return Math.round(Number(n) * 100) / 100; };
    var amount = function(n, unit) {
        var legacy = round(n).toLocaleString('en-US');
        return pdfMaterialAmount(round(n), unit, legacy) + ' ' + pdfMaterialUnit(unit || '');
    };

    var drawColumnHeaders = function() {
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(8);
        doc.setTextColor(80);
        doc.text(pdfLabel("Material"), contentLeft, cursorY);
        doc.text(pdfLabel("Needed"), qtyRight, cursorY, { align: 'right' });
        doc.text(pdfLabel("Order"), orderRight, cursorY, { align: 'right' });
        cursorY += 2.5;
        doc.setDrawColor(180);
        doc.setLineWidth(0.3);
        doc.line(contentLeft, cursorY, contentRight, cursorY);
        cursorY += 3;
    };
    drawColumnHeaders();

    var extraPages = 0;
    var breakPageIfNeeded = function(needed) {
        if (!pageContext || cursorY + needed <= doc.internal.pageSize.getHeight() - 26) return;
        extraPages++;
        doc.addPage();
        drawReportTemplate(doc, pageContext.pageNum + extraPages, pageContext.logoData, false, pageContext.pageTitle || "Roof Materials", pageContext.address, pageContext.brandingColors, pageContext.dateLabel);
        cursorY = y;
        drawColumnHeaders();
    };

    var groups = [];
    lines.forEach(function(line) {
        var name = String(line.group || 'Materials');
        var group = groups.find(function(entry) { return entry.name === name; });
        if (!group) groups.push(group = { name: name, lines: [] });
        group.lines.push(line);
    });

    groups.forEach(function(group) {
        breakPageIfNeeded(SECTION_GAP + SECTION_H + ROW_H);
        cursorY += SECTION_GAP;
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(8.5);
        doc.setTextColor(0);
        doc.text(group.name, contentLeft, cursorY);
        doc.setDrawColor(210);
        doc.line(contentLeft, cursorY + 1.5, contentRight, cursorY + 1.5);
        cursorY += SECTION_H;

        group.lines.forEach(function(line, idx) {
            breakPageIfNeeded(ROW_H);
            if (idx % 2 === 0) {
                doc.setFillColor(252, 252, 252);
                doc.rect(contentLeft, cursorY - 3.5, contentW, ROW_H, 'F');
            }
            doc.setFont("Montserrat", "normal");
            doc.setFontSize(8);
            doc.setTextColor(40);
            var name = String(line.name || '');
            var wrapped = doc.splitTextToSize(name, nameColW - 4);
            doc.text(wrapped.length > 1 ? wrapped[0] + '\u2026' : name, contentLeft, cursorY);
            doc.setTextColor(120);
            doc.text(amount(line.quantity, line.unit), qtyRight, cursorY, { align: 'right' });
            doc.setFont("Montserrat", "bold");
            doc.setTextColor(0);
            var ordered = line.order_unit && line.order_unit !== line.unit
                ? round(line.order_quantity).toLocaleString('en-US') + ' ' + line.order_unit
                : amount(line.order_quantity, line.unit);
            doc.text(ordered, orderRight, cursorY, { align: 'right' });
            cursorY += ROW_H;
        });
    });

    cursorY += 6;
    breakPageIfNeeded(6);
    doc.setFont("Montserrat", "normal");
    doc.setFontSize(6);
    doc.setTextColor(130);
    doc.text(pdfLabel("Quantities from your company's material formula, waste included. Numbers are estimates only."), contentLeft, cursorY);
    return extraPages;
}

function drawFlatMaterialTable(doc, flatEst, x, y, w, manualWastePct, pageContext) {
    var pad = 8;
    var wasteFactor = 1 + (manualWastePct / 100);
    var systems = flatEst.systems;

    // Content bounds (MATCHES divider lines)
    var contentLeft  = x + pad;
    var contentRight = x + w - pad;
    var contentW     = contentRight - contentLeft;

    // ── Column layout ──
    var labelColW = contentW * 0.40;
    var unitColW  = contentW * 0.08;
    var dataStart = contentLeft + labelColW + unitColW;
    var dataW     = contentW - labelColW - unitColW;
    var sysColW   = dataW / systems.length;

    var ROW_H        = 5.5;
    var SECTION_H    = 6;
    var SECTION_GAP  = 2;
    var ROW_FONT     = 8;
    var SECTION_FONT = 8.5;
    var HEADER_FONT  = 8;

    var cursorY = y;

    // ── Area Summary ──
    doc.setFont("Montserrat", "bold");
    doc.setFontSize(9);
    doc.setTextColor(0);
    doc.text(
        (window.ReportUnits?.current().metric ? "Flat Roof Area: " + pdfMeasure(flatEst.flatSqFt,"sf","") + "  |  Waste: " + manualWastePct + "%" : "Flat Roof Area: " + flatEst.flatSqFt.toLocaleString('en-US') + " sq ft  (" + flatEst.flatSquares.toFixed(2) + " sq)  |  Waste: " + manualWastePct + "%"),
        contentLeft, cursorY
    );
    cursorY += 8;

    // ── Column Headers ──
    var drawColumnHeaders = function() {
    doc.setFont("Montserrat", "bold");
    doc.setFontSize(HEADER_FONT);
    doc.setTextColor(80);

    doc.text(pdfLabel("Material"), contentLeft, cursorY);
    doc.text(pdfLabel("Unit"), contentLeft + labelColW + 2, cursorY);

    systems.forEach(function(sys, i) {
        var cx = dataStart + (i * sysColW) + (sysColW / 2);
        doc.text(sys, cx, cursorY, { align: 'center' });
    });

    cursorY += 2.5;
    doc.setDrawColor(180);
    doc.setLineWidth(0.3);
    doc.line(contentLeft, cursorY, contentRight, cursorY);
    cursorY += 3;
    };
    drawColumnHeaders();

    // A row that would reach the footer continues on a new page with the column headers repeated
    // (needed on landscape pages; a portrait page only breaks when the list is longer than the page).
    var extraPages = 0;
    var breakPageIfNeeded = function(needed) {
        if (!pageContext || cursorY + needed <= doc.internal.pageSize.getHeight() - 26) return;
        extraPages++;
        doc.addPage();
        drawReportTemplate(doc, pageContext.pageNum + extraPages, pageContext.logoData, false, pageContext.pageTitle || "Flat Roof Materials", pageContext.address, pageContext.brandingColors, pageContext.dateLabel);
        cursorY = y;
        drawColumnHeaders();
    };

    // ── Rows ──
    flatEst.rows.forEach(function(row, idx) {
        breakPageIfNeeded(row.section ? SECTION_GAP + SECTION_H + ROW_H : ROW_H);
        if (row.section) {
            cursorY += SECTION_GAP;

            doc.setFont("Montserrat", "bold");
            doc.setFontSize(SECTION_FONT);
            doc.setTextColor(0);
            doc.text(pdfLabel(row.section), contentLeft, cursorY);

            doc.setDrawColor(210);
            doc.line(contentLeft, cursorY + 1.5, contentRight, cursorY + 1.5);

            cursorY += SECTION_H;
            return;
        }

        // Alternating row background (NOW MATCHES CONTENT WIDTH)
        if (idx % 2 === 0) {
            doc.setFillColor(252, 252, 252);
            doc.rect(contentLeft, cursorY - 3.5, contentW, ROW_H, 'F');
        }

        doc.setFont("Montserrat", "normal");
        doc.setFontSize(ROW_FONT);
        doc.setTextColor(40);

        doc.text(pdfLabel(row.label), contentLeft, cursorY);
        doc.setTextColor(120);
        doc.text(pdfMaterialUnit(row.unit || ''), contentLeft + labelColW + 2, cursorY);

        systems.forEach(function(sys, i) {
            var cx = dataStart + (i * sysColW) + (sysColW / 2);
            var val = row.values ? row.values[sys] : null;

            if (val === null || val === undefined) {
                doc.setFont("Montserrat", "normal");
                doc.setTextColor(180);
                doc.text("\u2014", cx, cursorY, { align: 'center' });
            } else {
                var adjusted = row.noWaste ? Math.ceil(val) : Math.ceil(val * wasteFactor);
                doc.setFont("Montserrat", "bold");
                doc.setTextColor(0);
                doc.text(pdfMaterialAmount(val * (row.noWaste ? 1 : wasteFactor), row.unit, adjusted.toString()), cx, cursorY, { align: 'center' });
            }
        });

        cursorY += ROW_H;
    });

    cursorY += 6;

    // ══════════════════════════════════════════════════════════════════════
    // PARAPET WALL HEIGHT LOOKUP TABLE (RESTORED)
    // ══════════════════════════════════════════════════════════════════════
    if (flatEst.parapetLen > 0 && flatEst.parapetTable && flatEst.parapetTable.length > 0) {
        breakPageIfNeeded(18 + flatEst.parapetTable.length * 5);

        doc.setFont("Montserrat", "bold");
        doc.setFontSize(9);
        doc.setTextColor(0);
        doc.text(pdfLabel("Parapet Wall Heights"), contentLeft, cursorY);
        cursorY += 5;

        doc.setFont("Montserrat", "normal");
        doc.setFontSize(8);
        doc.setTextColor(80);
        doc.text(
            pdfLabel("Parapet Perimeter: ") + pdfMeasure(flatEst.parapetLen,"ft",flatEst.parapetLen+"'") + pdfLabel("  |  Waste: ") + manualWastePct + pdfLabel("%  |  Measure wall height on-site."),
            contentLeft, cursorY
        );
        cursorY += 6;

        var tableX = contentLeft;
        var tableW = contentW;
        var pColW = tableW / 5;

        var cols = [
            { label: 'Wall Ht' },
            { label: 'Wall Area' },
            { label: 'Total Area' },
            { label: 'Membrane' },
            { label: "Add'l Adhesive" }
        ];

        var headerH = 6;

        // Header bg + border
        doc.setFillColor(245, 245, 245);
        doc.rect(tableX, cursorY - 1, tableW, headerH, 'F');
        doc.setDrawColor(200);
        doc.setLineWidth(0.3);
        doc.rect(tableX, cursorY - 1, tableW, headerH, 'S');

        doc.setFont("Montserrat", "bold");
        doc.setFontSize(7);
        doc.setTextColor(60);

        var colX = tableX;
        cols.forEach(function(col) {
            doc.text(pdfLabel(col.label), colX + pColW / 2, cursorY + 2.5, { align: 'center' });
            colX += pColW;
        });

        cursorY += headerH;

        var tableBodyTop = cursorY;
        var rowH = 5;
        var lastRowBottomY = cursorY;

        flatEst.parapetTable.forEach(function(row, ridx) {
            var rowY = cursorY;

            // zebra rows
            if (ridx % 2 === 0) {
                doc.setFillColor(250, 250, 250);
                doc.rect(tableX, rowY, tableW, rowH, 'F');
            }

            colX = tableX;

            // Wall Ht
            doc.setFont("Montserrat", "bold");
            doc.setFontSize(8);
            doc.setTextColor(0);
            doc.text(pdfMeasure(row.heightIn,"inch",row.heightLabel), colX + pColW / 2, rowY + 3, { align: 'center' });
            colX += pColW;

            // Wall Area
            doc.setFont("Montserrat", "normal");
            doc.setFontSize(8);
            doc.setTextColor(0);
            doc.text(pdfMeasure(row.upturnSqFt * wasteFactor, 'sf', Math.round(row.upturnSqFt * wasteFactor).toLocaleString('en-US') + " sf"), colX + pColW / 2, rowY + 3, { align: 'center' });
            colX += pColW;

            // Total Area
            doc.setFont("Montserrat", "bold");
            doc.text(pdfMeasure(row.totalSqFt * wasteFactor, 'sf', Math.round(row.totalSqFt * wasteFactor).toLocaleString('en-US') + " sf"), colX + pColW / 2, rowY + 3, { align: 'center' });
            colX += pColW;

            // Membrane rolls
            doc.setFont("Montserrat", "normal");
            var adjRolls = Math.ceil((row.totalSqFt * wasteFactor) / flatEst.membrane.rollSqFt);
            doc.text(adjRolls.toString(), colX + pColW / 2, rowY + 3, { align: 'center' });
            colX += pColW;

            // Additional adhesive
            var adjAdhesive = Math.ceil((row.upturnSqFt * wasteFactor) / flatEst.adhesive.sqFtPerGal);
            doc.text(pdfMeasure(adjAdhesive, 'gallon', adjAdhesive + " gal"), colX + pColW / 2, rowY + 3, { align: 'center' });

            cursorY += rowH;
            lastRowBottomY = cursorY;
        });

        // Row dividers (between rows only)
        doc.setDrawColor(230);
        doc.setLineWidth(0.2);
        for (var ri = 1; ri < flatEst.parapetTable.length; ri++) {
            var divY = tableBodyTop + (ri * rowH);
            doc.line(tableX, divY, tableX + tableW, divY);
        }

        // Outer border (flush)
        doc.setDrawColor(200);
        doc.setLineWidth(0.3);
        doc.rect(tableX, tableBodyTop - headerH - 1, tableW, lastRowBottomY - tableBodyTop + headerH + 1, 'S');

        cursorY = lastRowBottomY + 5;
    }

    // ── Footnote ──
    doc.setFont("Montserrat", "normal");
    doc.setFontSize(6);
    doc.setTextColor(130);
    doc.text(
        pdfLabel("Sections at 2/12 or below classified as low-slope. Quantities include ") + manualWastePct + pdfLabel("% waste where applicable. Numbers are estimates only."),
        contentLeft, cursorY
    );

    return extraPages;
}



/**
 * Splits squares-by-pitch data into flat (≤ threshold/12) and steep (> threshold/12).
 */
function splitSquaresByPitch(squaresData, threshold) {
    if (threshold === undefined) threshold = 2;
    var flat = {}, steep = {};
    var flatTotal = 0, steepTotal = 0;

    Object.keys(squaresData).forEach(function(pitchKey) {
        var val = squaresData[pitchKey];
        if (typeof val !== 'number') return;
        var rise = parseInt(pitchKey, 10);
        if (!Number.isFinite(rise)) return;

        if (rise <= threshold) {
            flat[pitchKey] = val;
            flatTotal += val;
        } else {
            steep[pitchKey] = val;
            steepTotal += val;
        }
    });

    return { flat: flat, steep: steep, flatTotal: flatTotal, steepTotal: steepTotal };
}


// ─────────────────────────────────────────────────────────────────────────────
// DROP-IN REPLACEMENT: estimateFlatMaterials
// Adds column: "TPO (MF)" and only items we can estimate well from area/perimeter.
// ─────────────────────────────────────────────────────────────────────────────
function estimateFlatMaterials(flatSquares, report) {
    // =========================
    // TUNABLES (house defaults)
    // =========================
    const SHEET_SQFT = 32; // 4'×8'

    // Generic fastener heuristic (same as your current logic)
    const FIELD_FASTENER_SQFT_PER = 6;      // 1 fastener per 6 sqft (tweak)
    const PERIM_FASTENER_PER_FT = 1;        // 1 per linear ft around perimeter (tweak)

    // TPO membrane roll size
    const TPO_ROLL_SQFT = 1000; // 10'×100'

    // Mechanically-fastened seam estimate model (derived from area only)
    // Assume the roof is roughly square to estimate seam LF.
    const SHEET_W_FT = 10;     // TPO width
    const SHEET_L_FT = 100;    // TPO length
    const SEAM_FUDGE = 1.15;   // adds patches/field variation/details (tweak)
    const MF_FASTENER_SPACING_IN = 6; // along seam (6" common; 12" sometimes)

    // Walk pads in rolls (customer list uses 34"×50')
    const WALKPAD_PCT = 0.05;      // 5% of roof area (tweak)
    const WALKPAD_MAX_SQFT = 200;  // cap (tweak)
    const WALKPAD_ROLL_W_FT = 34 / 12;
    const WALKPAD_ROLL_L_FT = 50;
    const WALKPAD_ROLL_SQFT = WALKPAD_ROLL_W_FT * WALKPAD_ROLL_L_FT; // ~141.7 sqft/roll

    // Adhesives: keep adhered column behavior as you had it
    const BONDING_ADHESIVE_SQFT_PER_GAL = 60;

    // Perimeter-based consumables (kept conservative; tweak or zero out if you dislike)
    const CUT_EDGE_SEALANT_FT_PER_EACH = 250; // one "each" per 250 ft of terminations
    const CLEANER_FT_PER_EACH = 500;          // one "each" per 500 ft (wipe downs)
    const SINGLE_PLY_SEALANT_FT_PER_TUBE = 30; // tube per 30 ft of termination/detail

    // =========================
    // INPUTS
    // =========================
    const sqFt = flatSquares * 100;
    const lin = (report && report.materials && report.materials.linear) ? report.materials.linear : {};

    const parapetLen   = lin['parapet'] || 0;
    const flatEaveLen  = lin['eave']    || 0;
    const flatRakeLen  = lin['rake']    || 0;

    const perimeterFt    = parapetLen + flatEaveLen + flatRakeLen;
    const nonParapetEdge = flatEaveLen + flatRakeLen;

    // =========================
    // SHARED BASE QUANTITIES
    // =========================
    const coverBoardSheets = Math.ceil(sqFt / SHEET_SQFT);
    const insulationSheets = Math.ceil(sqFt / SHEET_SQFT);

    const perimFasteners = Math.ceil(perimeterFt * PERIM_FASTENER_PER_FT);
    const fieldFasteners = Math.ceil(sqFt / FIELD_FASTENER_SQFT_PER);
    const totalFasteners = perimFasteners + fieldFasteners;

    const insulationPlates3in = totalFasteners;                  // 1 plate per insulation fastener
    const insulationFasteners2in_per1000 = Math.ceil(totalFasteners / 1000);

    const termBarPieces   = Math.ceil(parapetLen / 10);
    const edgeMetalPieces = Math.ceil(nonParapetEdge / 10);

    const walkPadSqFt   = Math.min(sqFt * WALKPAD_PCT, WALKPAD_MAX_SQFT);
    const walkPadRolls  = Math.ceil(walkPadSqFt / WALKPAD_ROLL_SQFT);

    // =========================
    // TPO (MF) SEAM-BASED ITEMS
    // =========================
    const estSeamLf = (() => {
        if (sqFt <= 0) return 0;

        const sideFt = Math.sqrt(sqFt);

        // number of 10' strips across one dimension
        const strips = Math.max(1, Math.ceil(sideFt / SHEET_W_FT));
        const seamsBetweenStrips = Math.max(0, strips - 1);
        const longSeamLf = seamsBetweenStrips * sideFt;

        // if the side is longer than 100', you have end laps
        const segmentsPerStrip = Math.max(1, Math.ceil(sideFt / SHEET_L_FT));
        const endLapsPerStrip = Math.max(0, segmentsPerStrip - 1);
        const endLapLf = strips * endLapsPerStrip * SHEET_W_FT;

        return Math.ceil((longSeamLf + endLapLf) * SEAM_FUDGE);
    })();

    const mfSeamFastenersEa = Math.ceil((estSeamLf * 12) / MF_FASTENER_SPACING_IN);
    const mfMembranePlates_per1000 = Math.ceil(mfSeamFastenersEa / 1000);
    const mfHdFasteners2in_per1000 = Math.ceil(mfSeamFastenersEa / 1000);

    // =========================
    // SYSTEM COLUMNS
    // =========================
    const systems = ['TPO (Adh)', 'TPO (MF)', 'EPDM', 'PVC', 'Mod Bit'];

    const rows = [];

    rows.push({ section: 'Membrane System' });

    rows.push({
        label: 'Membrane / Cap Sheet',
        unit: 'roll',
        values: {
            'TPO (Adh)': Math.ceil(sqFt / TPO_ROLL_SQFT),
            'TPO (MF)':  Math.ceil(sqFt / TPO_ROLL_SQFT),
            'EPDM':      Math.ceil(sqFt / 1000),
            'PVC':       Math.ceil(sqFt / 1000),
            'Mod Bit':   Math.ceil(sqFt / 100)
        }
    });

    // Only include bonding adhesive for adhered (your old behavior)
    rows.push({
        label: 'Bonding Adhesive',
        unit: 'gal',
        values: {
            'TPO (Adh)': Math.ceil(sqFt / BONDING_ADHESIVE_SQFT_PER_GAL),
            'TPO (MF)':  null,
            'EPDM':      Math.ceil(sqFt / BONDING_ADHESIVE_SQFT_PER_GAL),
            'PVC':       Math.ceil(sqFt / BONDING_ADHESIVE_SQFT_PER_GAL),
            'Mod Bit':   null
        }
    });

    rows.push({ section: 'Insulation & Cover Board' });

    // Customer list wants coverboard in SQ; we’ll give both rows:
    // - SQ (matches their takeoff sheet style)
    // - sheets (matches your current)
    rows.push({
        label: '1/2" 4x8 Cover Board',
        unit: 'SQ',
        values: {
            'TPO (Adh)': flatSquares,
            'TPO (MF)':  flatSquares,
            'EPDM':      flatSquares,
            'PVC':       flatSquares,
            'Mod Bit':   flatSquares
        }
    });

    rows.push({
        label: 'Cover Board (4\'×8\')',
        unit: 'sheet',
        values: {
            'TPO (Adh)': coverBoardSheets,
            'TPO (MF)':  coverBoardSheets,
            'EPDM':      coverBoardSheets,
            'PVC':       coverBoardSheets,
            'Mod Bit':   coverBoardSheets
        }
    });

    rows.push({
        label: 'Polyiso Insulation (4\'×8\')',
        unit: 'sheet',
        values: {
            'TPO (Adh)': insulationSheets,
            'TPO (MF)':  insulationSheets,
            'EPDM':      insulationSheets,
            'PVC':       insulationSheets,
            'Mod Bit':   insulationSheets
        }
    });

    // Split plates vs fasteners (customer list explicitly calls these out)
    rows.push({
        label: '3" Insulation Plates',
        unit: 'ea',
        noWaste: true,
        values: {
            'TPO (Adh)': insulationPlates3in,
            'TPO (MF)':  insulationPlates3in,
            'EPDM':      insulationPlates3in,
            'PVC':       insulationPlates3in,
            'Mod Bit':   insulationPlates3in
        }
    });

    rows.push({
        label: '2" HD Fasteners',
        unit: '1000',
        noWaste: true,
        values: {
            'TPO (Adh)': insulationFasteners2in_per1000,
            'TPO (MF)':  insulationFasteners2in_per1000,
            'EPDM':      insulationFasteners2in_per1000,
            'PVC':       insulationFasteners2in_per1000,
            'Mod Bit':   insulationFasteners2in_per1000
        }
    });

    // MF-only seam attachment items (derived from seam estimate)
    rows.push({ section: 'Mechanically-Fastened (TPO Only)' });

    rows.push({
        label: '2-3/8" Membrane Plates',
        unit: '1000',
        noWaste: true,
        values: {
            'TPO (Adh)': null,
            'TPO (MF)':  mfMembranePlates_per1000,
            'EPDM':      null,
            'PVC':       null,
            'Mod Bit':   null
        }
    });

    rows.push({
        label: 'Seam Fasteners (for membrane plates)',
        unit: '1000',
        noWaste: true,
        values: {
            'TPO (Adh)': null,
            'TPO (MF)':  mfHdFasteners2in_per1000,
            'EPDM':      null,
            'PVC':       null,
            'Mod Bit':   null
        }
    });

    // =========================
    // Edge & termination
    // =========================
    rows.push({ section: 'Edge & Termination' });

    rows.push({
        label: 'Termination Bar (10 ft)',
        unit: 'piece',
        values: {
            'TPO (Adh)': termBarPieces || null,
            'TPO (MF)':  termBarPieces || null,
            'EPDM':      termBarPieces || null,
            'PVC':       termBarPieces || null,
            'Mod Bit':   termBarPieces || null
        }
    });

    rows.push({
        label: 'Edge Metal (10 ft)',
        unit: 'piece',
        values: {
            'TPO (Adh)': edgeMetalPieces || null,
            'TPO (MF)':  edgeMetalPieces || null,
            'EPDM':      edgeMetalPieces || null,
            'PVC':       edgeMetalPieces || null,
            'Mod Bit':   edgeMetalPieces || null
        }
    });

    // =========================
    // Sealant & accessories (perimeter-driven only)
    // =========================
    rows.push({ section: 'Sealant & Accessories' });

    rows.push({
        label: 'Walk Pad (34"×50\')',
        unit: 'roll',
        values: {
            'TPO (Adh)': walkPadRolls || null,
            'TPO (MF)':  walkPadRolls || null,
            'EPDM':      walkPadRolls || null,
            'PVC':       walkPadRolls || null,
            'Mod Bit':   null
        }
    });

    rows.push({
        label: 'TPO Cut Edge Sealant',
        unit: 'each',
        noWaste: true,
        values: {
            'TPO (Adh)': Math.max(1, Math.ceil(perimeterFt / CUT_EDGE_SEALANT_FT_PER_EACH)),
            'TPO (MF)':  Math.max(1, Math.ceil(perimeterFt / CUT_EDGE_SEALANT_FT_PER_EACH)),
            'EPDM':      null,
            'PVC':       null,
            'Mod Bit':   null
        }
    });

    rows.push({
        label: 'Cleaner',
        unit: 'each',
        noWaste: true,
        values: {
            'TPO (Adh)': Math.max(1, Math.ceil(perimeterFt / CLEANER_FT_PER_EACH)),
            'TPO (MF)':  Math.max(1, Math.ceil(perimeterFt / CLEANER_FT_PER_EACH)),
            'EPDM':      null,
            'PVC':       null,
            'Mod Bit':   null
        }
    });

    rows.push({
        label: 'Universal Single Ply Sealant',
        unit: 'tube',
        noWaste: true,
        values: {
            'TPO (Adh)': Math.max(1, Math.ceil(perimeterFt / SINGLE_PLY_SEALANT_FT_PER_TUBE)),
            'TPO (MF)':  Math.max(1, Math.ceil(perimeterFt / SINGLE_PLY_SEALANT_FT_PER_TUBE)),
            'EPDM':      Math.max(1, Math.ceil(perimeterFt / SINGLE_PLY_SEALANT_FT_PER_TUBE)),
            'PVC':       Math.max(1, Math.ceil(perimeterFt / SINGLE_PLY_SEALANT_FT_PER_TUBE)),
            'Mod Bit':   null
        }
    });

    // Keep your original generic caulk row behavior (area + parapet)
    const caulkTubes = Math.ceil(parapetLen / 30) + Math.ceil(sqFt / 200);
    rows.push({
        label: 'Sealant / Caulk',
        unit: 'tube',
        values: {
            'TPO (Adh)': caulkTubes,
            'TPO (MF)':  caulkTubes,
            'EPDM':      caulkTubes,
            'PVC':       caulkTubes,
            'Mod Bit':   caulkTubes
        }
    });

    // Return object consumed by drawFlatMaterialTable + parapet height table logic (unchanged)
    const MEMBRANE_ROLL_SQFT = 1000;
    const ADHESIVE_SQFT_PER_GAL = BONDING_ADHESIVE_SQFT_PER_GAL;

    const parapetHeights = [12, 18, 24, 30, 36, 42, 48];
    const parapetTable = parapetHeights.map(function(heightIn) {
        const heightFt = heightIn / 12;
        const upturnSqFt = parapetLen * heightFt; // no hidden fudge
        const totalWithWalls = sqFt + upturnSqFt;
        return {
            heightIn: heightIn,
            heightIn,
            heightLabel: heightIn + '"',
            upturnSqFt: Math.round(upturnSqFt),
            totalSqFt: Math.round(totalWithWalls),
            membraneRolls: Math.ceil(totalWithWalls / MEMBRANE_ROLL_SQFT),
            additionalAdhesiveGal: Math.ceil(upturnSqFt / ADHESIVE_SQFT_PER_GAL)
        };
    });

    return {
        flatSquares: flatSquares,
        flatSqFt: sqFt,
        parapetLen: Math.round(parapetLen),
        systems: systems,
        rows: rows,
        parapetTable: parapetTable,
        totalPerimeterFt: Math.round(perimeterFt),
        nonParapetEdgeFt: Math.round(nonParapetEdge),
        membrane: { rollSqFt: MEMBRANE_ROLL_SQFT },
        adhesive: { sqFtPerGal: ADHESIVE_SQFT_PER_GAL }
    };
}

// =============================================================================
// DROP-IN REPLACEMENT: drawMaterialTable  (pdf.js)
// Two-page layout: page 1 = Shingles through I&W, page 2 = Metals onward.
//
// NEW: accepts pageContext as final argument:
//   { logoData, pageNum, address, brandingColors }
// Returns the number of EXTRA pages added (1) so the caller can update pageCount.
// =============================================================================

function drawMaterialTable(doc, est, x, y, w, titleSuffix, facetCount, manualWastePct, pageContext) {
    const hasManualWaste = manualWastePct !== null && typeof manualWastePct !== 'undefined' && Number.isFinite(Number(manualWastePct));
    manualWastePct = hasManualWaste
        ? Math.max(0, Math.round(Number(manualWastePct)))
        : calculateSuggestedWasteFromFacetCount(facetCount, 0);

    // --- Waste columns ---
    let wastes = getGafMaterialWasteOptions(manualWastePct);

    const suggestedWaste = manualWastePct;
    const suggestedIdx   = wastes.indexOf(suggestedWaste);
    const pad = 8;

    // Landscape draws each page's sections in two columns side by side; setColumn moves the table.
    const landscape = isPdfLandscape(doc), halfW = (w - 8) / 2;
    let X = x, W = w, colStart, colTotalW, colW, boxStartX;
    // A half-width column gives the product names more of the width (labelShare) and 8 pt rows.
    const labelShare = landscape ? 0.58 : 0.45;
    const setColumn = (cx, cw) => { X = cx; W = cw; colStart = cx + (cw * labelShare); colTotalW = (cw * (1 - labelShare)) - pad; colW = colTotalW / wastes.length; boxStartX = colStart + (suggestedIdx * colW); };
    setColumn(x, landscape ? halfW : w);
    const highlight = (topY) => { doc.setDrawColor(200, 40, 40); doc.setLineWidth(0.8); doc.rect(boxStartX, topY - 5, colW, (cursorY - (topY - 4))); };

    // --- Spacing constants (original sizes, tighter header) ---
    const ROW_H        = 6;
    const SECTION_H    = 6;
    const SECTION_GAP  = 4;
    const ROW_FONT     = landscape ? 8 : 9;
    const SECTION_FONT = 9;

    // ── Shared: draw waste column header ──
    const drawWasteHeader = (startY) => {
        doc.setFontSize(10);
        doc.setFont("Montserrat", "bold");
        doc.setTextColor(0);
        doc.text(pdfLabel("Waste"), colStart - 15, startY);

        let cx = colStart + (colW / 2);
        wastes.forEach(waste => {
            doc.text(pdfLabel("{value1}%", {value1: waste}), cx, startY, { align: 'center' });
            cx += colW;
        });

        const lineY = startY + 5;
        doc.setDrawColor(200);
        doc.line(X + pad, lineY, X + W - pad, lineY);
        return lineY + 5;
    };

    // ── Shared: draw a data row ──
    let cursorY = 0;
    const drawRow = (label, unit, baseVal) => {
        doc.setFont("Montserrat", "normal");
        doc.setFontSize(ROW_FONT);
        doc.setTextColor(0);
        doc.text(pdfLabel(label), X + pad, cursorY);
        doc.text(pdfMaterialUnit(unit), colStart - 10, cursorY, { align: 'right' });

        let cx = colStart + (colW / 2);
        wastes.forEach(waste => {
            const factor = 1 + (waste / 100);
            const val = Math.ceil(baseVal * factor);
            if (waste === suggestedWaste) doc.setFont("Montserrat", "bold");
            else doc.setFont("Montserrat", "normal");
            doc.text(pdfMaterialAmount(baseVal * factor, unit, val.toString()), cx, cursorY, { align: 'center' });
            cx += colW;
        });
        cursorY += ROW_H;
    };

    // ── Shared: draw section title ──
    const drawSection = (title) => {
        doc.setFont("Montserrat", "bold");
        doc.setFontSize(SECTION_FONT);
        doc.setTextColor(0);
        doc.text(title, X + pad, cursorY);
        cursorY += SECTION_H;
    };

    // ════════════════════════════════════════════════════════════════════════
    // PAGE 1: Shingles, Starter, Hip/Ridge, Underlayment, Ice & Water Shield
    // ════════════════════════════════════════════════════════════════════════
    const page1TopY = y;
    cursorY = drawWasteHeader(page1TopY);

    drawSection(pdfLabel("Shingle Products"));
    est.shingles.forEach(s => drawRow(s.label, "bundle", s.bundles));
    cursorY += SECTION_GAP;

    drawSection(pdfLabel("Starter Strip"));
    est.starter.forEach(s => drawRow(s.label, "bundle", s.bundles));
    cursorY += SECTION_GAP;

    drawSection(pdfLabel("Hip & Ridge Cap"));
    est.hipRidge.forEach(s => drawRow(s.label, "bundle", s.bundles));
    if (landscape) { highlight(page1TopY); setColumn(x + halfW + 8, halfW); cursorY = drawWasteHeader(page1TopY); }
    else cursorY += SECTION_GAP;

    drawSection(pdfLabel("Synthetic Underlayment"));
    est.underlayment.forEach(s => drawRow(s.label, "roll", s.rolls));
    cursorY += SECTION_GAP;

    drawSection(pdfLabel("Ice & Water Shield"));

    doc.setFont("Montserrat", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100);
    doc.text(pdfLabel("{value1} perimeter application ({value2})", {value1: "36\u201D", value2: pdfMeasure(est.iwBreakdown.total36, 'sf', `${est.iwBreakdown.total36} sq ft`)}), X + pad + 2, cursorY);
    cursorY += 5;
    doc.setTextColor(0);
    est.iceWater.forEach(s => drawRow(s.label, "roll", s.rolls36));
    cursorY += 2;

    doc.setFont("Montserrat", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100);
    doc.text(pdfLabel("{value1} perimeter application ({value2})", {value1: "18\u201D", value2: pdfMeasure(est.iwBreakdown.total18, 'sf', `${est.iwBreakdown.total18} sq ft`)}), X + pad + 2, cursorY);
    cursorY += 5;
    doc.setTextColor(0);
    est.iceWater.forEach(s => drawRow(s.label, "roll", s.rolls18));

    // ── Page 1 highlight box ──
    highlight(page1TopY);

    doc.setFont("Montserrat", "normal");
    doc.setFontSize(8);
    doc.setTextColor(0);
    doc.text(pdfLabel(titleSuffix), X + pad, cursorY + 8);

    // ════════════════════════════════════════════════════════════════════════
    // PAGE 2: Metals & Flashing, Ventilation, Accessories
    // ════════════════════════════════════════════════════════════════════════
    let extraPages = 0;

    if (pageContext) {
        extraPages = 1;
        doc.addPage();
        const pg = pageContext.pageNum + 1;
        // Use the same title as page 1 (e.g. "Steep-Slope Materials" or "Materials")
        const page2Title = (pageContext.pageTitle) ? pageContext.pageTitle : "Materials";
        drawReportTemplate(doc, pg, pageContext.logoData, false, page2Title, pageContext.address, pageContext.brandingColors, pageContext.dateLabel);

        const page2TopY = y;
        setColumn(x, landscape ? halfW : w);
        cursorY = drawWasteHeader(page2TopY);

        drawSection(pdfLabel("Metals & Flashing"));
        if (est.dripEdgeEave > 0)   drawRow(pdfLabel("Eave Drip Edge (10 ft)"), "piece", est.dripEdgeEave);
        if (est.dripEdgeRake > 0)   drawRow(pdfLabel("Rake Drip Edge (10 ft)"), "piece", est.dripEdgeRake);
        if (est.valleyMetal10 > 0)  drawRow(pdfLabel("Valley Metal W (10 ft)"), "piece", est.valleyMetal10);
        if (est.stepPieces > 0)     drawRow(pdfLabel("Step Flashing (5x7)"), "piece", est.stepPieces);
        if (est.counterPieces > 0)  drawRow(pdfLabel("Counter Flashing (10 ft)"), "piece", est.counterPieces);
        if (est.headwallPieces > 0) drawRow(pdfLabel("Headwall Flashing (10 ft)"), "piece", est.headwallPieces);

        if (est.chimneyCount > 0) {
            drawRow(pdfLabel("Chimney Apron (front)"), "ea", est.chimneyAprons);
            drawRow(pdfLabel("Chimney Back Pan / Cricket"), "ea", est.chimneyCrickets);
            if (est.chimneyStepPcs > 0)    drawRow(pdfLabel("Chimney Step Flashing"), "piece", est.chimneyStepPcs);
            if (est.chimneyCounterPcs > 0) drawRow(pdfLabel("Chimney Counter Flash (10 ft)"), "piece", est.chimneyCounterPcs);
        }
        if (est.skylightCount > 0) drawRow(pdfLabel("Skylight Flashing Kit"), "kit", est.skylightCount);
        if (landscape) { highlight(page2TopY); setColumn(x + halfW + 8, halfW); cursorY = drawWasteHeader(page2TopY); }
        else cursorY += SECTION_GAP;

        drawSection(pdfLabel("Ventilation"));
        if (est.ridgeVent4ft > 0) drawRow(pdfLabel("Ridge Vent (4 ft sections)"), "piece", est.ridgeVent4ft);
        cursorY += SECTION_GAP;

        drawSection(pdfLabel("Accessories"));
        drawRow(pdfLabel("Coil Nails (1.25 in, 50 lb)"), "box", est.nailBoxes);
        drawRow(pdfLabel("Plastic Cap Nails"), "box", est.capNailBoxes);
        drawRow(pdfLabel("Roofing Caulk (Tube)"), "tube", est.caulkTubes);

        // ── Page 2 highlight box ──
        highlight(page2TopY);

        doc.setFont("Montserrat", "normal");
        doc.setFontSize(8);
        doc.setTextColor(0);
        doc.text(pdfLabel(titleSuffix), X + pad, cursorY + 8);
    }

    return extraPages;
}



function placeImageOnPage(doc, imgData, imgRatio, maxW, maxH, x, y) {
    let printW = maxW;
    let printH = printW / imgRatio;
    if (printH > maxH) {
        printH = maxH;
        printW = printH * imgRatio;
    }
    const xOffset = x + (maxW - printW) / 2;

    // Auto-detect format from data URL (safe after your find/replace)
    let fmt = 'JPEG';
    if (typeof imgData === 'string') {
        if (imgData.startsWith('data:image/png')) fmt = 'PNG';
        else if (imgData.startsWith('data:image/webp')) fmt = 'WEBP';
        else if (imgData.startsWith('data:image/jpeg') || imgData.startsWith('data:image/jpg')) fmt = 'JPEG';
    }

    doc.addImage(imgData, fmt, xOffset, y, printW, printH);
    return { w: printW, h: printH };
}

// --- DROP-IN REPLACEMENT ---
// Summary-style box used everywhere
function drawSummaryBox(doc, bx, by, bw, bh, title, opts = {}) {
    const pad = Number.isFinite(opts.pad) ? opts.pad : 8;

    const defaultRed = { r: 200, g: 40, b: 40 };

    const globalForceDefault = !!window.__pdfForceDefaultBoxes;
    const forceDefault = (opts.forceDefault !== undefined) ? !!opts.forceDefault : globalForceDefault;

    // Pick primary strip color
    let pColor = defaultRed;

    // 1) explicit override via opts.colors
    if (opts.colors && opts.colors.primary && Number.isFinite(opts.colors.primary.r)) {
        pColor = opts.colors.primary;
    }
    // 2) per-report override (from configurator) when not forced default
    else if (!forceDefault && window.__pdfBrandingColorOverride) {
        pColor = window.__pdfBrandingColorOverride;
    }
    // 3) org branding ONLY when not forced default
    else if (!forceDefault) {
        try {
            if (window.projectOrganization && window.projectOrganization.branding && window.projectOrganization.branding.colors) {
                const c = window.projectOrganization.branding.colors.primary;
                if (c) {
                    const hex = String(c).replace('#','');
                    if (hex.length === 6) {
                        pColor = {
                            r: parseInt(hex.substring(0,2), 16),
                            g: parseInt(hex.substring(2,4), 16),
                            b: parseInt(hex.substring(4,6), 16)
                        };
                    }
                }
            }
        } catch (e) {}
    }

    // 1) Shadow
    doc.setFillColor(230, 230, 230);
    doc.roundedRect(bx + 1.5, by + 1.5, bw, bh, 3, 3, 'F');

    // 2) Main Box
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(220, 220, 220);
    doc.setLineWidth(0.3);
    doc.roundedRect(bx, by, bw, bh, 3, 3, 'FD');

    // 3) Left color strip (rounded corners)
    doc.setFillColor(pColor.r, pColor.g, pColor.b);

    const r = 3;
    const borderW = 2.0;
    const k = r * 0.55228;

    doc.lines(
        [
            [(r - borderW), 0],
            [-k, 0, -r, (r - k), -r, r],
            [0, bh - (r * 2)],
            [0, k, (r - k), r, r, r],
            [-(r - borderW), 0],
            [0, -bh]
        ],
        bx + borderW, by,
        [1, 1],
        'F',
        false
    );

    // 4) Title
    if (title) {
        doc.setFontSize(9);
        doc.setTextColor(150);
        doc.setFont("Montserrat", "bold");
        doc.text(pdfUpper(pdfLabel(String(title))), bx + pad, by + 8);
    }

    // Reset
    doc.setTextColor(0);
    doc.setFont("Montserrat", "normal");
}



// The line types the layer legend lists: those with a length, without chimney and skylight parts.
function pdfLegendItems(report) {
    const linear = (report && report.materials && report.materials.linear) || {};
    return Object.values(getPdfLineTypes()).filter(t => {
        if (['skylight', 'chimney_back', 'chimney_edge', 'chimney_front', 'unknown'].includes(t.id.toLowerCase())) return false;
        return Math.round(linear[t.id] || 0) > 0;
    });
}
const PDF_LEGEND_GRID_ROW = 7;
// The landscape key's rows (FM-518): each label wraps inside its column, and a row grows by a line for each extra line
// its longest label needs. The height and the drawing share this layout.
function layoutPdfLegendGrid(doc, report, w, cols = 2) {
    const colW = w / cols, boxSize = 4, lineH = 9 * 0.3528 * 1.15;
    doc.setFontSize(9);
    doc.setFont("Montserrat", "normal");
    const cells = pdfLegendItems(report).map(t => ({ t, lines: wrapPdfStatLabel(doc, pdfLabel(t.label), colW - boxSize - 2 - 3, true) }));
    const rows = [];
    for (let i = 0; i < cells.length; i += cols) {
        const row = cells.slice(i, i + cols);
        rows.push({ cells: row, height: PDF_LEGEND_GRID_ROW + (Math.max(...row.map(c => c.lines.length)) - 1) * lineH });
    }
    return { rows, colW, boxSize, lineH, height: rows.reduce((sum, r) => sum + r.height, 0) };
}
function pdfLegendGridHeight(doc, report, w, cols = 2) {
    return layoutPdfLegendGrid(doc, report, w, cols).height;
}
// The legend as an aligned grid `cols` wide across `w` (the landscape layer page, under the details box).
// Same swatches and labels as drawLegend; items run across each row in the legend's order.
function drawLegendGrid(doc, report, x, y, w, cols = 2) {
    const grid = layoutPdfLegendGrid(doc, report, w, cols);
    doc.setTextColor(0);
    let cy = y;
    grid.rows.forEach(row => {
        row.cells.forEach(({ t, lines }, i) => {
            const cx = x + i * grid.colW;
            const color = hexToRgbReport(t.color);
            doc.setFillColor(color.r, color.g, color.b);
            doc.rect(cx, cy, grid.boxSize, grid.boxSize, 'F');
            lines.forEach((line, n) => doc.text(line, cx + grid.boxSize + 2, cy + 2.8 + n * grid.lineH));
        });
        cy += row.height;
    });
    return cy;
}

// The portrait key under the layer drawing: swatches and labels in a row, wrapping to the next row at the right
// margin. Each item is as wide as its label as printed (FM-518: measuring the English label let a longer Spanish one
// run into the next swatch). Returns the items with their places and how many rows they take.
const PDF_LEGEND_ROW = 10;
function layoutPdfLegend(doc, report, x) {
    doc.setFontSize(9);
    doc.setFont("Montserrat", "normal");
    const boxSize = 4, padding = 2, itemGap = 15;
    const right = doc.internal.pageSize.getWidth() - 15; // Keep 15mm away from the edge
    let currX = x, row = 0;
    const items = pdfLegendItems(report).map(t => {
        const label = pdfLabel(t.label), width = boxSize + padding + doc.getTextWidth(label);
        if (currX + width > right && currX > x) { currX = x; row++; }
        const item = { t, label, x: currX, row, boxSize, padding };
        currX += width + itemGap;
        return item;
    });
    return { items, rows: items.length ? row + 1 : 0 };
}
// Where the portrait key starts above the details box at `boxY`: two rows fit in the usual 20; more rows start higher.
function pdfLegendTop(doc, report, x, boxY) {
    return boxY - 20 - Math.max(0, layoutPdfLegend(doc, report, x).rows - 2) * PDF_LEGEND_ROW;
}
function drawLegend(doc, report, x, y) {
    const legend = layoutPdfLegend(doc, report, x);
    doc.setTextColor(0);
    // One row only: it sits a row lower, nearer the details box.
    if (legend.rows === 1) y += PDF_LEGEND_ROW;
    legend.items.forEach(({ t, label, x: ix, row, boxSize, padding }) => {
        const iy = y + row * PDF_LEGEND_ROW;
        const color = hexToRgbReport(t.color);
        doc.setFillColor(color.r, color.g, color.b);
        doc.rect(ix, iy, boxSize, boxSize, 'F');
        doc.text(label, ix + boxSize + padding, iy + 2.8);
    });
}


function resolvePdfAssetUrl(url) {
    const raw = String(url || '').trim();
    if (!raw) return raw;
    if (/^(?:[a-z]+:)?\/\//i.test(raw) || raw.startsWith('data:') || raw.startsWith('blob:')) return raw;
    if (raw.startsWith('/')) {
        const base = (typeof window !== 'undefined' && typeof window.__pdfAssetBaseUrl === 'string')
            ? window.__pdfAssetBaseUrl.trim().replace(/\/+$/, '')
            : '';
        if (base && /^\/(?:fonts|images)\//i.test(raw)) return `${base}${raw}`;
    }
    return raw;
}

function fetchAssetAsBase64(url) {
    const resolvedUrl = resolvePdfAssetUrl(url);
    return fetch(resolvedUrl)
        .then(r => {
            if (!r.ok) throw new Error(`Asset request failed (${r.status}) for ${resolvedUrl}`);
            return r.blob();
        })
        .then(b => new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => {
                const fullDataUrl = reader.result;
                // Downscale large images (logos) to max 400px wide, JPEG quality 0.85
                const img = new Image();
                img.onload = () => {
                    const MAX_W = 400;
                    const MAX_H = 200;
                    let w = img.width;
                    let h = img.height;

                    // Skip compression for already-small images
                    if (w <= MAX_W && h <= MAX_H && b.size < 50000) {
                        resolve(fullDataUrl.split(',')[1]);
                        return;
                    }

                    // Scale down preserving aspect ratio
                    if (w > MAX_W) { h = Math.round(h * (MAX_W / w)); w = MAX_W; }
                    if (h > MAX_H) { w = Math.round(w * (MAX_H / h)); h = MAX_H; }

                    const cvs = document.createElement('canvas');
                    cvs.width = w;
                    cvs.height = h;
                    const ctx = cvs.getContext('2d');
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(img, 0, 0, w, h);

                    // Use PNG to preserve transparency (logos often need it)
                    const compressed = cvs.toDataURL('image/png');
                    const kb = Math.round((compressed.length * 0.75) / 1024);
                    console.log(`[LOGO] Resized ${img.naturalWidth}x${img.naturalHeight} → ${w}x${h} (${kb} KB)`);
                    resolve(compressed.split(',')[1]);
                };
                img.onerror = () => {
                    // Fallback: return original if image decode fails
                    resolve(fullDataUrl.split(',')[1]);
                };
                img.src = fullDataUrl;
            };
            reader.readAsDataURL(b);
        }));
}

function fetchImageAssetAsPngBase64(url) {
    const resolvedUrl = resolvePdfAssetUrl(url);
    return fetch(resolvedUrl)
        .then(r => {
            if (!r.ok) throw new Error(`Asset request failed (${r.status}) for ${resolvedUrl}`);
            return r.blob();
        })
        .then(b => new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onerror = () => reject(new Error(`Failed to read image asset ${resolvedUrl}`));
            reader.onload = () => {
                const fullDataUrl = reader.result;
                const img = new Image();
                img.onload = () => {
                    const MAX_W = 400;
                    const MAX_H = 200;
                    const naturalW = Math.max(1, img.naturalWidth || img.width || 1);
                    const naturalH = Math.max(1, img.naturalHeight || img.height || 1);
                    const isPng = typeof fullDataUrl === 'string' && /^data:image\/png;base64,/i.test(fullDataUrl);

                    // Preserve already-small PNGs byte-for-byte so local and headless PDF
                    // renders remain deterministic. Large PNGs must be normalized: jsPDF
                    // embeds decoded PNG pixels, so a highly compressed multi-megapixel logo
                    // can otherwise inflate a summary PDF by many megabytes.
                    if (isPng && naturalW <= MAX_W && naturalH <= MAX_H) {
                        resolve(fullDataUrl.split(',')[1]);
                        return;
                    }

                    let w = naturalW;
                    let h = naturalH;

                    if (w > MAX_W) { h = Math.round(h * (MAX_W / w)); w = MAX_W; }
                    if (h > MAX_H) { w = Math.round(w * (MAX_H / h)); h = MAX_H; }

                    const cvs = document.createElement('canvas');
                    cvs.width = Math.max(1, w);
                    cvs.height = Math.max(1, h);
                    const ctx = cvs.getContext('2d');
                    ctx.imageSmoothingEnabled = true;
                    ctx.imageSmoothingQuality = 'high';
                    ctx.drawImage(img, 0, 0, cvs.width, cvs.height);

                    const pngDataUrl = cvs.toDataURL('image/png');
                    const kb = Math.round((pngDataUrl.length * 0.75) / 1024);
                    console.log(`[LOGO] Normalized ${naturalW}x${naturalH} -> ${cvs.width}x${cvs.height} (${kb} KB)`);
                    resolve(pngDataUrl.split(',')[1]);
                };
                img.onerror = () => reject(new Error(`Failed to decode logo image ${resolvedUrl}`));
                img.src = fullDataUrl;
            };
            reader.readAsDataURL(b);
        }));
}

function calculateTotalLinear(report) {
    let sum = 0;
    if (report && report.materials && report.materials.linear) {
        Object.keys(report.materials.linear).forEach(key => {
            if(key !== 'unknown' && key !== 'skylight') {
                sum += report.materials.linear[key];
            }
        });
    }
    return sum;
}

function countSkylights(report) {
    return countConnectedRoofFeatures(report.lines, ['skylight']);
}

function countChimneys(report) {
    return countConnectedRoofFeatures(report.lines, ['chimney_edge', 'chimney_back', 'chimney_front']);
}

function countConnectedRoofFeatures(lines, acceptedTypes) {
    const typeSet = new Set(acceptedTypes);
    // Finalized report lines use `points`; structure geometry uses `start/end`
    // (and older snapshots wrap those in `conn`). Normalize before grouping.
    const featureLines = (Array.isArray(lines) ? lines : [])
        .filter(line => typeSet.has(line && line.type))
        .map(line => ({ ...line, points: getPdfLinePointPair(line) }))
        .filter(line => line.points.every(point => point && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y))));
    return featureLines.length > 0 ? groupSkylightsCorrectly(featureLines).length : 0;
}

function formatLineType(typeId) {
    const t = Object.values(getPdfLineTypes()).find(x => x.id === typeId);
    return t ? t.label : typeId;
}

function hexToRgbReport(hex) {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result ? { r: parseInt(result[1], 16), g: parseInt(result[2], 16), b: parseInt(result[3], 16) } : { r: 0, g: 0, b: 0 };
}

function drawLinePath(ctx, item, width, color) {
    const p1 = item.points[0];
    const p2 = item.points[1];
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
}


function getGlobalCropRegion(allLines, totalW, totalH) {
    let minX = totalW, maxX = 0, minY = totalH, maxY = 0;
    if(allLines.length === 0) return { minX:0, minY:0, width: totalW, height: totalH };

    allLines.forEach(line => {
        line.points.forEach(pt => {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
        });
    });
    const padding = 20; 
    minX = Math.max(0, minX - padding);
    minY = Math.max(0, minY - padding);
    maxX = Math.min(totalW, maxX + padding);
    maxY = Math.min(totalH, maxY + padding);
    return { minX, minY, width: maxX - minX, height: maxY - minY };
}

function drawLabelBox(ctx, text, x, y, fontSize, angle = 0, color = "rgba(255, 255, 255, 0.75)") {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.font = `bold ${fontSize}px Arial`;
    const hPad = fontSize * 0.15;
    const w = ctx.measureText(text).width + hPad * 2;
    const h = fontSize * 0.75;
    ctx.fillStyle = color;
    const r = fontSize * 0.06;
    const boxX = -w/2;
    const boxY = -h/2;
    ctx.beginPath();
    ctx.moveTo(boxX + r, boxY);
    ctx.lineTo(boxX + w - r, boxY);
    ctx.quadraticCurveTo(boxX + w, boxY, boxX + w, boxY + r);
    ctx.lineTo(boxX + w, boxY + h - r);
    ctx.quadraticCurveTo(boxX + w, boxY + h, boxX + w - r, boxY + h);
    ctx.lineTo(boxX + r, boxY + h);
    ctx.quadraticCurveTo(boxX, boxY + h, boxX, boxY + h - r);
    ctx.lineTo(boxX, boxY + r);
    ctx.quadraticCurveTo(boxX, boxY, boxX + r, boxY);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
}

function drawPDFCompass(doc, x, y, size) {
    doc.setTextColor(68, 68, 68); 
    doc.setDrawColor(68, 68, 68);
    doc.setFillColor(68, 68, 68);
    doc.setLineWidth(0.5);

    doc.circle(x, y, size, 'S'); 

    doc.setFont("Montserrat", "bold");
    doc.setFontSize(size * 2.5); 
    doc.text(pdfLabel("N"), x, y - size - 1, { align: 'center', baseline: 'bottom' });
    
    doc.setFont("Montserrat", "normal"); 

    doc.triangle(
        x, y - size + 2,             
        x - (size / 2.5), y + (size / 2), 
        x + (size / 2.5), y + (size / 2), 
        'F' 
    );
}

function solveLabels(ctx, lines, fixedObstacles, fontSize) {
  const pad = fontSize * 0.25; // small padding so bg doesn't kiss the stroke

  return lines.map(line => {
    const p1 = line.points[0];
    const p2 = line.points[1];

    const mx = (p1.x + p2.x) / 2;
    const my = (p1.y + p2.y) / 2;

    // segment angle
    let a = Math.atan2(p2.y - p1.y, p2.x - p1.x);

    // keep text upright (avoid upside-down)
    if (a > Math.PI / 2) a -= Math.PI;
    if (a < -Math.PI / 2) a += Math.PI;

    return {
      text: pdfMeasure(line.length, "ft", Math.round(line.length).toString()),
      x: mx,
      y: my,
      angle: a,
      // optional: tell drawLabelBox to make background slightly larger
      _pad: pad
    };
  });
}



function groupSkylightsCorrectly(lines) {
    const clusters = [];
    const visited = new Set();
    const adj = new Map();
    lines.forEach(l => {
        if(!adj.has(l)) adj.set(l, []);
        lines.forEach(other => {
            if(l !== other) {
                const p1 = l.points;
                const p2 = other.points;
                const connected = p1.some(a => p2.some(b => Math.hypot(a.x-b.x, a.y-b.y) < 5));
                if(connected) adj.get(l).push(other);
            }
        });
    });
    lines.forEach(startNode => {
        if(visited.has(startNode)) return;
        const cluster = [];
        const queue = [startNode];
        visited.add(startNode);
        while(queue.length > 0) {
            const curr = queue.pop();
            cluster.push(curr);
            const neighbors = adj.get(curr) || [];
            neighbors.forEach(n => {
                if(!visited.has(n)) { visited.add(n); queue.push(n); }
            });
        }
        clusters.push(cluster);
    });
    return clusters;
}

function getClusterCenter(cluster) {
    let x=0, y=0, cnt = 0;
    cluster.forEach(l => { 
        x+=l.points[0].x; y+=l.points[0].y; 
        x+=l.points[1].x; y+=l.points[1].y;
        cnt+=2;
    });
    return { x: x/cnt, y: y/cnt };
}

function getTextBox(ctx, text, x, y, fontSize) { return {x,y,w:10,h:10}; }

function getPolygonCentroid(pts) {
    let x=0, y=0, area=0;
    for(let i=0; i<pts.length; i++){
        const p1 = pts[i];
        const p2 = pts[(i+1)%pts.length];
        const f = p1.x*p2.y - p2.x*p1.y;
        x += (p1.x+p2.x)*f;
        y += (p1.y+p2.y)*f;
        area += f;
    }
    const f = area*3;
    if (Math.abs(f) < 1e-6) {
        let avgX=0, avgY=0;
        pts.forEach(p=>{avgX+=p.x; avgY+=p.y;});
        return {x:avgX/pts.length, y:avgY/pts.length};
    }
    return { x: x/f, y: y/f };
}

// A facet's roof area is its outline less the holes cut in it (a dormer, chimney or skylight
// standing on it): the technician cuts the hole so the area underneath is not counted twice (FM-520).
function getPdfFaceNetAreaPx(face) {
    const outer = Array.isArray(face?.points) && face.points.length >= 3 ? Math.abs(getSignedArea(face.points)) : 0;
    const seen = new Set();
    let holes = 0;
    (Array.isArray(face?.holes) ? face.holes : []).forEach((hole) => {
        if (!Array.isArray(hole) || hole.length < 3) return;
        const key = hole.map(p => `${Math.round((Number(p?.x) || 0) * 100)},${Math.round((Number(p?.y) || 0) * 100)}`).sort().join('|');
        if (seen.has(key)) return;
        seen.add(key);
        holes += Math.abs(getSignedArea(hole));
    });
    return Math.max(0, outer - holes);
}
window.getPdfFaceNetAreaPx = getPdfFaceNetAreaPx;

function getSignedArea(pts) {
    let area=0;
    for(let i=0; i<pts.length; i++){
        const p1 = pts[i];
        const p2 = pts[(i+1)%pts.length];
        area += (p1.x*p2.y - p2.x*p1.y);
    }
    return area/2;
}

function localFitPlane(points) {
    if(typeof window.fitPlaneLinearInternal === 'function') {
        return window.fitPlaneLinearInternal(points);
    }
    const n = points.length;
    if(n < 3) return {a:0,b:0,c:0};
    const v1 = {x: points[1].x - points[0].x, y: points[1].y - points[0].y, z: points[1].z - points[0].z};
    const v2 = {x: points[2].x - points[0].x, y: points[2].y - points[0].y, z: points[2].z - points[0].z};
    const nx = v1.y*v2.z - v1.z*v2.y;
    const ny = v1.z*v2.x - v1.x*v2.z;
    const nz = v1.x*v2.y - v1.y*v2.x;
    if(Math.abs(nz) < 1e-6) return {a:0,b:0,c:0}; 
    return { a: -nx/nz, b: -ny/nz, c: 0 };
}

// Helper: Format string as (XXX) XXX-XXXX
function formatPhone(str) {
    const cleaned = ('' + str).replace(/\D/g, '');
    const match = cleaned.match(/^(\d{3})(\d{3})(\d{4})$/);
    if (match) {
        return '(' + match[1] + ') ' + match[2] + '-' + match[3];
    }
    return str;
}

// Helper: Draw Icon for measurement types
function drawMeasurementIcon(doc, type, x, y, size, color) {
    doc.setDrawColor(color.r, color.g, color.b);
    doc.setFillColor(color.r, color.g, color.b);
    doc.setLineWidth(0.4);
    
    const t = type.toLowerCase();
    const s = size / 2; // half size for offsets

    if (t.includes('ridge')) {
        // Inverted V
        doc.lines([[s, -s], [s, s]], x - s, y + s/2, [1, 1], 'S', true);
    } else if (t.includes('hip')) {
        // Standard V
        doc.lines([[s, s], [s, -s]], x - s, y - s/2, [1, 1], 'S', true);
    } else if (t.includes('valley')) {
        // Double V or "Y" shape simplified
        doc.lines([[s, s], [s, -s]], x - s, y - s/2, [1, 1], 'S', true);
        doc.line(x, y, x, y+s);
    } else if (t.includes('rake')) {
        // Slanted line
        doc.line(x - s, y + s, x + s, y - s);
    } else if (t.includes('eave')) {
        // Horizontal line
        doc.line(x - s, y, x + s, y);
    } else if (t.includes('flash') || t.includes('wall')) {
        // Step shape
        doc.lines([[s, 0], [0, -s], [s, 0]], x - s, y + s/2, [1, 1], 'S', true);
    } else {
        // Default Circle
        doc.circle(x, y, s * 0.6, 'F');
    }
}


/* --- NEW HELPER: Vertically & Horizontally Center Image --- */
function placeImageCentered(doc, imgData, imgRatio, x, yTop, yBottom, maxW) {
    // 1. Calculate available vertical space
    const availableH = yBottom - yTop;
    
    // 2. Determine Dimensions
    let printW = maxW;
    let printH = printW / imgRatio;

    // 3. Constrain by Height if necessary
    if (printH > availableH) {
        printH = availableH;
        printW = printH * imgRatio;
    }

    // 4. Calculate Centering Offsets
    const xOffset = x + (maxW - printW) / 2;
    const yOffset = yTop + (availableH - printH) / 2;

    // 5. Draw
    let fmt = 'JPEG';
    if (typeof imgData === 'string') {
        if (imgData.startsWith('data:image/png')) fmt = 'PNG';
        else if (imgData.startsWith('data:image/webp')) fmt = 'WEBP';
    }

    doc.addImage(imgData, fmt, xOffset, yOffset, printW, printH);

    // Return bounds so we can place the compass or legend relative to the actual image if needed
    return { x: xOffset, y: yOffset, w: printW, h: printH, bottom: yOffset + printH };
}
