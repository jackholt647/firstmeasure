/**
 * The quality guard (docs/architecture/marketing-suite.md, "Looks are checked when saved"): every look of a design is
 * drawn as printed and refused, with the reason in words, when words do not fit or run too close to the edge, text is
 * hard to read on what is behind it, or the logo or a photo would be cut off. The assistant sees the same words and a
 * picture of each look.
 */
import { badRequest } from "../../platform/errors.js";
import type { JsonObject } from "../../platform/storage.js";
import { drawDocumentPages } from "../editing-assistant.js";
import { FMDocModel } from "../schemas.js";
import { applyVariant, declarationProblems, optionsOf, variantsOf } from "./declaration.js";
import { list, obj, sampleSubject, text } from "./public-data.js";
import { marketingPagesInput } from "./resolve.js";

/** Runs in the drawn page. Plain JavaScript: it is sent to the browser as it is written here. */
const INSPECT = String.raw`function (arg) {
  var px = 96 / 72, out = [], pages = Array.prototype.slice.call(document.querySelectorAll(".fmdoc-page"));
  // Colors come back as the browser computes them (rgb, color(srgb), oklab, oklch, lab, lch): turned into sRGB 0..255 here.
  var probe = document.createElement("i"); probe.style.display = "none"; document.body.appendChild(probe);
  function gam(v) { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055); }
  function fromLinear(r, g, b, a) { return [gam(r), gam(g), gam(b), a]; }
  function oklab(L, A, B, a) {
    var l = Math.pow(L + 0.3963377774 * A + 0.2158037573 * B, 3), m = Math.pow(L - 0.1055613458 * A - 0.0638541728 * B, 3), s = Math.pow(L - 0.0894841775 * A - 1.291485548 * B, 3);
    return fromLinear(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s, a);
  }
  function lab(L, A, B, a) {
    var fy = (L + 16) / 116, fx = fy + A / 500, fz = fy - B / 200, e = 216 / 24389, k = 24389 / 27;
    var x = 0.96422 * (fx * fx * fx > e ? fx * fx * fx : (116 * fx - 16) / k), y = 1 * (L > k * e ? fy * fy * fy : L / k), z = 0.82521 * (fz * fz * fz > e ? fz * fz * fz : (116 * fz - 16) / k);
    // D50 to D65, then to linear sRGB.
    var X = 0.9554734527042182 * x - 0.023098536874261423 * y + 0.0632593086610217 * z, Y = -0.028369706963208136 * x + 1.0099954580058226 * y + 0.021041398966943008 * z, Z = 0.012314001688319899 * x - 0.020507696433477912 * y + 1.3303659366080753 * z;
    return fromLinear(3.2409699419 * X - 1.5373831776 * Y - 0.4986107603 * Z, -0.9692436363 * X + 1.8759675015 * Y + 0.0415550574 * Z, 0.0556300797 * X - 0.2039769589 * Y + 1.0569715142 * Z, a);
  }
  function rgb(css) {
    probe.style.color = ""; probe.style.color = css; var c = getComputedStyle(probe).color;
    var m = /^(\w[\w-]*)\((.*)\)$/.exec(c.trim()); if (!m) return [0, 0, 0, 0];
    var fn = m[1], parts = m[2].replace(/,/g, " ").replace("/", " / ").split(/\s+/).filter(Boolean), slash = parts.indexOf("/");
    var alpha = slash >= 0 ? parseFloat(parts[slash + 1]) : fn === "rgba" && parts.length > 3 ? parseFloat(parts[3]) : 1, v = (slash >= 0 ? parts.slice(0, slash) : parts).map(function (p) { return p === "none" ? 0 : parseFloat(p) / (/%$/.test(p) ? 100 : 1); });
    if (/%/.test(parts[3] || "") && slash < 0) alpha = alpha / 100;
    if (fn === "rgb" || fn === "rgba") return [v[0], v[1], v[2], alpha];
    if (fn === "color") { var space = (m[2].split(/\s+/)[0]); v = v.slice(1); if (space === "srgb-linear") return fromLinear(v[0], v[1], v[2], alpha); return [v[0] * 255, v[1] * 255, v[2] * 255, alpha]; }
    if (fn === "oklab") return oklab(v[0], v[1], v[2], alpha);
    if (fn === "oklch") return oklab(v[0], v[1] * Math.cos(v[2] * Math.PI / 180), v[1] * Math.sin(v[2] * Math.PI / 180), alpha);
    if (fn === "lab") return lab(v[0] * (/%/.test(parts[0]) ? 100 : 1), v[1], v[2], alpha);
    if (fn === "lch") return lab(v[0] * (/%/.test(parts[0]) ? 100 : 1), v[1] * Math.cos(v[2] * Math.PI / 180), v[1] * Math.sin(v[2] * Math.PI / 180), alpha);
    return [0, 0, 0, 0];
  }
  function lum(c) { function f(v) { v = v / 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); } return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); }
  function ratio(a, b) { var x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); }
  function behind(el, x, y) {
    var stack = document.elementsFromPoint(x, y);
    for (var i = 0; i < stack.length; i++) {
      var e = stack[i]; if (el.contains(e) && e !== el) continue;
      if (e.tagName === "IMG" || e.tagName === "CANVAS" || e.tagName === "image") return null;
      var cs = getComputedStyle(e);
      if (cs.backgroundImage && cs.backgroundImage !== "none") return null;
      if (e instanceof SVGElement) { if (!/^(path|rect|circle|ellipse|polygon)$/i.test(e.tagName)) continue; if (/url\(/.test(cs.fill)) return null; if (cs.fill && cs.fill !== "none") { var f = rgb(cs.fill); if (f[3] * Number(cs.fillOpacity || 1) * Number(cs.opacity || 1) > 0.6) return f; } continue; }
      var c = rgb(cs.backgroundColor); if (c[3] * Number(cs.opacity || 1) > 0.6) return c;
      if (e.classList.contains("fmdoc-page")) return [255, 255, 255, 1];
    }
    return [255, 255, 255, 1];
  }
  pages.forEach(function (pageEl, index) {
    var P, safe = arg.safe * px, bleed = arg.bleed * px;
    // What is behind a word is found by asking the page at that point, which answers only for what is on screen.
    // Only the window moves: a page clips what is past its edge, and scrolling the page itself would hide that.
    function look(el) {
      var r = el.getBoundingClientRect();
      window.scrollTo(window.scrollX + r.left + r.width / 2 - window.innerWidth / 2, window.scrollY + r.top + r.height / 2 - window.innerHeight / 2);
      P = pageEl.getBoundingClientRect();
    }
    var side = pages.length > 1 ? (index === 0 ? " on the front" : index === 1 ? " on the back" : " on side " + (index + 1)) : "";
    pageEl.querySelectorAll('[data-node-type="text"]').forEach(function (node) {
      var said = (node.textContent || "").trim().replace(/\s+/g, " ");
      if (!said || node.closest('[data-node-type="widget"]')) return;
      look(node);
      var box = node.getBoundingClientRect(); if (!box.width || !box.height) return;
      // The words themselves: a space at the end of a line may hang past the box, and is not printed.
      var rects = [], words = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), each;
      while ((each = words.nextNode())) {
        var found, pattern = /\S+/g;
        while ((found = pattern.exec(each.textContent))) {
          var range = document.createRange(); range.setStart(each, found.index); range.setEnd(each, found.index + found[0].length);
          Array.prototype.forEach.call(range.getClientRects(), function (r) { if (r.width > 0 && r.height > 0) rects.push(r); });
        }
      }
      if (!rects.length) return;
      var t = { left: Math.min.apply(null, rects.map(function (r) { return r.left; })), right: Math.max.apply(null, rects.map(function (r) { return r.right; })), top: Math.min.apply(null, rects.map(function (r) { return r.top; })), bottom: Math.max.apply(null, rects.map(function (r) { return r.bottom; })) };
      var name = '"' + (said.length > 40 ? said.slice(0, 38) + "…" : said) + '"';
      if (t.right - box.right > 3 || box.left - t.left > 3 || t.bottom - box.bottom > 4) out.push(name + side + " does not fit its box.");
      else if (t.left < P.left + safe - 1 || t.right > P.right - safe + 1 || t.top < P.top + safe - 1 || t.bottom > P.bottom - safe + 1) out.push(name + side + " runs too close to the edge and could be cut off.");
      var walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT), first = walker.nextNode();
      while (first && !first.textContent.trim()) first = walker.nextNode();
      if (!first) return;
      var r0 = rects[0], fg = rgb(getComputedStyle(first.parentElement).color), bg = behind(node, r0.left + Math.min(r0.width / 2, 20), r0.top + r0.height / 2);
      if (bg && fg[3] > 0.3 && ratio(fg, bg) < arg.contrast) out.push(name + side + " is hard to read: its color is too close to what is behind it.");
    });
    pageEl.querySelectorAll('[data-node-type="image"]').forEach(function (node) {
      look(node);
      var id = node.getAttribute("data-node-id"), box = node.getBoundingClientRect(), img = node.querySelector("img");
      if (!box.width || !box.height || !img || !img.naturalWidth) return;
      if (arg.logos.indexOf(id) >= 0) {
        var top = img; while (top.parentElement && top.parentElement !== node) top = top.parentElement;
        var d = top.getBoundingClientRect();
        if (d.left < P.left + safe - 1 || d.right > P.right - safe + 1 || d.top < P.top + safe - 1 || d.bottom > P.bottom - safe + 1) out.push("The logo" + side + " runs too close to the edge and could be cut off.");
        return;
      }
      var sides = [["left", P.left - box.left], ["right", box.right - P.right], ["top", P.top - box.top], ["bottom", box.bottom - P.bottom]];
      sides.forEach(function (edge) { if (edge[1] > 0.5 && edge[1] < bleed - 1) out.push("A photo" + side + " goes past the " + edge[0] + " edge but not far enough: it would print with a white line. Take it " + arg.bleed + " points past the edge, or keep it inside."); });
      var seen = (Math.min(box.right, P.right) - Math.max(box.left, P.left)) * (Math.min(box.bottom, P.bottom) - Math.max(box.top, P.top));
      if (seen < box.width * box.height * 0.6) out.push("A photo" + side + " is mostly off the page.");
    });
  });
  return out.filter(function (v, i) { return out.indexOf(v) === i; }).slice(0, 12);
}`;

/** Parts that draw the company's logo, by id. */
function logoIds(definition: JsonObject): string[] {
  const out: string[] = [];
  FMDocModel.walkNodes(definition, (node: JsonObject) => { if (node.type === "image" && /org\.logo_url/.test(text(obj(obj(node.bind).props)["props.media"]))) out.push(text(node.id)); });
  return out;
}

/** What a drawn design or piece is looked over for before it is printed: words too close to an edge or to the color behind them, a photo short of the edge. */
export function printInspection(definition: JsonObject) {
  const print = obj(obj(definition.settings).print);
  return { script: INSPECT, arg: { safe: Number(print.safe_pt) || 9, bleed: Number(print.bleed_pt) || 9, contrast: 3, logos: logoIds(definition) } };
}

export type LookCheck = { variant: string; name: string; problems: string[]; images?: string[] };
/** Every look drawn with the company as it is and its options' defaults. `pictures`: also a picture of each side. */
export async function checkLooks(orgId: string, definition: JsonObject, { pictures = false, only, values }: { pictures?: boolean; only?: string[]; values?: Record<string, string> } = {}): Promise<LookCheck[]> {
  const structure = declarationProblems(definition);
  if (structure.length) return [{ variant: "", name: "The design", problems: structure }];
  const out: LookCheck[] = [];
  for (const variant of variantsOf(definition).filter((entry) => !only?.length || only.includes(entry.id))) {
    const look = applyVariant(definition, variant.id), { input, paper } = await marketingPagesInput(orgId, look, { subject: { ...sampleSubject(look), values: values ?? longestValues(definition) } });
    const drawn = await drawDocumentPages(input, paper as Parameters<typeof drawDocumentPages>[1], variant.name, {
      pages: pictures ? list(look.pages).map((_, index) => index + 1).slice(0, 4) : [Number.MAX_SAFE_INTEGER], scale: pictures ? 1 : 0.5,
      inspect: printInspection(look)
    }) as Awaited<ReturnType<typeof drawDocumentPages>> & { inspected?: string[] };
    out.push({ variant: variant.id, name: variant.name, problems: [...(drawn.error ? [`It could not be drawn: ${drawn.error}`] : []), ...(drawn.inspected || [])], ...(pictures ? { images: drawn.images.map((entry) => entry.image) } : {}) });
  }
  return out;
}

// A look is checked with the most anyone may put in it: every words option as long as it may be, in ordinary words
// so they wrap as typed words do, and every choice at its longest. An empty default would hide words that do not
// fit or cannot be read.
const FILLER = "Here when you need us, rain or shine, with care for every home on the street and";
function longestValues(definition: JsonObject): Record<string, string> {
  const out: Record<string, string> = {};
  for (const option of optionsOf(definition)) {
    if (option.kind === "choice") out[option.key] = [...option.choices].sort((a, b) => b.value.length - a.value.length)[0]!.value;
    if (option.kind !== "words") continue;
    const room = option.max;
    let words = FILLER.repeat(Math.ceil(room / FILLER.length));
    if (words.length > room) words = words.slice(0, room).replace(/\s+\S*$/, "") || words.slice(0, room);
    out[option.key] = words;
  }
  return out;
}

/** Refuses a design whose looks would print badly: what a publish of a marketing design goes through. */
export async function requireGoodLooks(orgId: string, definition: JsonObject) {
  const bad = (await checkLooks(orgId, definition)).filter((entry) => entry.problems.length);
  if (!bad.length) return;
  const words = bad.map((entry) => `${entry.name}: ${entry.problems.join(" ")}`).join(" ");
  throw badRequest("marketing_design_problems", `This would print badly, so it was not saved. ${words}`, { looks: bad });
}
