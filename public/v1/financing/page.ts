import type { FinancingOffer } from "../config-library/kinds/financing_offer.js";
import { financingOfferPath, financingOffers, financingPlacementCopy, fillCompany, isFinancingPlacement, verifyFinancingProjectRef } from "./service.js";

/**
 * The FirstMate financing page (docs/architecture/financing.md): the company's name and logo, the active offers with
 * their providers' copy and disclosures, and FirstMate's own notes. Server-rendered, no scripts. The offers are one
 * form: the tick box is the page's, and each offer's button posts it to that offer.
 */
export type FinancingPageCompany = { name: string; logoUrl?: string; accent?: string };

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c]!));
const color = (value: unknown, fallback: string) => /^#[0-9a-fA-F]{6}$/.test(String(value ?? "")) ? String(value) : fallback;
const logoSrc = (value: unknown) => {
  const url = String(value ?? "").trim();
  return /^https:\/\//i.test(url) || /^\/(?!\/)/.test(url) || /^data:image\/(png|jpe?g|gif|webp);base64,/i.test(url) ? url : "";
};
const initials = (name: string) => name.split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map((word) => word[0]!.toUpperCase()).join("") || "?";
const assetUrl = (asset: string | undefined) => asset ? `/v1/config-library/assets/${asset.replace(/^asset:/, "")}` : "";

export const FINANCING_PAGE_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((value) => value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
/** A colour white text reads on (4.5:1 or more): the lender's own, darkened only as far as it has to be. */
export function financingButtonColor(value: unknown) {
  let hex = color(value, "#1d2433");
  while (1.05 / (luminance(hex) + 0.05) < 4.5) hex = `#${[1, 3, 5].map((at) => Math.floor(parseInt(hex.slice(at, at + 2), 16) * 0.97).toString(16).padStart(2, "0")).join("")}`;
  return hex;
}

const providerMark = (offer: Pick<FinancingOffer, "logo" | "provider">) => offer.logo
  ? `<img src="${esc(assetUrl(offer.logo))}" alt="${esc(offer.provider)}">`
  : `<span class="name">${esc(offer.provider)}</span>`;

const STYLE = `:root{color-scheme:light;--bg:#f4f5f7;--card:#fff;--ink:#1d2433;--muted:#5d6676;--line:#e3e6eb;--accent:#1f5f99}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:860px;margin:0 auto;padding:0 20px}
.top{background:var(--card);border-bottom:1px solid var(--line)}.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-top:14px;padding-bottom:14px}
.brand{display:flex;align-items:center;gap:12px;min-width:0}.logo{display:block;height:40px;width:auto;max-width:180px;object-fit:contain}
.mark{flex:0 0 40px;width:40px;height:40px;border-radius:10px;background:var(--accent);color:#fff;display:grid;place-items:center;font-weight:700;font-size:15px}
.brand strong{display:block;font-size:16px;line-height:1.3}.brand div span{display:block;color:var(--muted);font-size:13px}
.with{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px;font-weight:600}.with b{color:var(--ink)}
.hero{padding:36px 0 18px}h1{margin:0 0 10px;font-size:clamp(26px,4vw,34px);line-height:1.15;letter-spacing:-.01em}.hero p{margin:0;max-width:640px;color:var(--muted);font-size:17px}
.offers{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(300px,100%),1fr));gap:18px;padding:12px 0 8px}
.offer{display:grid;grid-row:span 3;grid-template-rows:subgrid;row-gap:0;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px;box-shadow:0 1px 2px rgba(16,24,40,.05),0 8px 24px rgba(16,24,40,.06)}
.provider{display:flex;align-items:center;gap:10px;margin-bottom:14px}.provider img{height:26px;width:auto;max-width:160px;object-fit:contain}
.provider .name{font-weight:700;font-size:18px;line-height:26px;color:var(--ink)}.product{margin:0 0 4px;color:var(--muted);font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.offer h2{margin:0 0 8px;font-size:21px;line-height:1.25}.offer .body{margin:0 0 12px;color:var(--muted)}
.facts{list-style:none;margin:0 0 16px;padding:0;display:grid;gap:6px}.facts li{display:flex;gap:8px;font-size:15px}.facts li::before{content:"";flex:0 0 7px;height:7px;margin-top:9px;border-radius:50%;background:var(--pc)}
.agree{display:flex;gap:12px;align-items:flex-start;padding:4px 0 12px;cursor:pointer}.agree input{flex:0 0 auto;width:22px;height:22px;margin:1px 0 0;accent-color:var(--ink)}
.agree b{display:block;font-weight:650}.agree small{display:block;color:var(--muted);font-size:13.5px}
.go{appearance:none;border:0;margin:0;display:block;width:100%;min-height:48px;text-align:center;text-decoration:none;background:var(--pc);color:#fff;font:inherit;font-weight:700;line-height:1.3;padding:13px 18px;border-radius:10px;cursor:pointer;transition:filter .15s ease,transform .15s ease}.go:hover{filter:brightness(.93)}.go:active{transform:scale(.99)}
:focus-visible{outline:3px solid color-mix(in srgb,var(--ink) 55%,#fff);outline-offset:3px;border-radius:6px}.go:focus-visible{border-radius:10px}
.disclosure{margin:14px 0 0;color:var(--muted);font-size:12.5px;line-height:1.5}
.notes{padding:18px 0 40px;color:var(--muted);font-size:13px}.notes p{margin:0 0 8px;max-width:760px}
.foot{border-top:1px solid var(--line);color:var(--muted);font-size:12px}.foot .wrap{padding-top:14px;padding-bottom:24px}
.offers.one{grid-template-columns:minmax(0,520px)}
@media (max-width:480px){.hero{padding:24px 0 12px}.hero p{font-size:16px}.offer{padding:18px}.wrap{padding-left:16px;padding-right:16px}}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}`;

const MOVING_STYLE = `.moving{min-height:100vh;display:grid;place-items:center;padding:20px}.moving main{width:100%;max-width:420px;text-align:center;animation:in .3s ease both}.moving .provider{justify-content:center;margin:0 0 22px}.moving .provider img{height:34px;max-width:220px}.moving .provider .name{font-size:24px;line-height:34px}
.moving h1{font-size:22px;margin:0 0 18px}.track{height:4px;border-radius:4px;background:var(--line);overflow:hidden;margin:0 0 22px}.track i{display:block;height:100%;border-radius:4px;background:var(--pc);transform-origin:left;animation:go 1.2s cubic-bezier(.4,0,.2,1) both}
.moving a{color:var(--pc);font-weight:700}.moving .disclosure{margin-top:26px}@keyframes go{from{transform:scaleX(.04)}}@keyframes in{from{opacity:0;transform:translateY(8px)}}`;

const HEAD = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">`;

/**
 * The page as HTML. `from` and `ref` are posted with the offer the homeowner chooses, so the click keeps its placement
 * and project. `offer` is an offer's id: the page of that offer alone (a document block set to one kind of financing).
 */
export function renderFinancingPage(orgId: string, company: FinancingPageCompany, query: { from?: unknown; ref?: unknown; offer?: unknown }) {
  const copy = financingPlacementCopy();
  const only = String(query.offer ?? "").trim();
  const offers = financingOffers().filter((offer) => !only || offer.id === only);
  if (!copy || !offers.length) return null;
  const name = String(company.name || "").trim();
  const from = isFinancingPlacement(query.from) ? String(query.from) : "";
  const ref = verifyFinancingProjectRef(orgId, query.ref) ? String(query.ref) : "";
  const consent = ref ? financingConsentText(name) : "";
  const accent = color(company.accent, "#1f5f99");
  const logo = logoSrc(company.logoUrl);
  const providers = [...new Set(offers.map((offer) => offer.provider.split(" ")[0]!))];
  // Without a project there is nobody to tell the company about, so nothing to agree to.
  const consent = ref && copy.page.consent ? `<label class="agree"><input type="checkbox" name="tell" value="1" autocomplete="off"><span><b>${esc(fillCompany(copy.page.consent, name))}</b>${copy.page.consent_note ? `<small>${esc(fillCompany(copy.page.consent_note, name))}</small>` : ""}</span></label>` : "";
  const cards = offers.map((offer) => `<section class="offer" style="--pc:${financingButtonColor(offer.color)}">
<div><div class="provider">${providerMark(offer)}</div>
<p class="product">${esc(offer.product)}</p>
<h2>${esc(offer.headline)}</h2>
${offer.body ? `<p class="body">${esc(offer.body)}</p>` : ""}
${offer.facts.length ? `<ul class="facts">${offer.facts.map((fact) => `<li>${esc(fact)}</li>`).join("")}</ul>` : ""}</div>
<button class="go" type="submit" formaction="${esc(financingOfferPath(orgId, offer.id))}">${esc(offer.cta)}</button>
<p class="disclosure">${esc(offer.disclosure)}</p>
</section>`).join("");
  // The first button goes nowhere ("dialog" without a dialog): Enter on the tick box would otherwise press a lender's.
  const title = fillCompany(copy.page.title, name);
  return `<!doctype html>
<html lang="en"><head>${HEAD}<meta name="referrer" content="same-origin"><title>${esc(title)}${name ? ` · ${esc(name)}` : ""}</title>
<style>${STYLE}:root{--accent:${accent}}</style>
</head><body>
<header class="top"><div class="wrap"><div class="brand">${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : `<span class="mark" aria-hidden="true">${esc(initials(name))}</span>`}<div><strong>${esc(name || "Financing")}</strong><span>${esc(title)}</span></div></div>
<div class="with">Options from <b>${esc(providers.join(" & "))}</b></div></div></header>
<main class="wrap">
<div class="hero"><h1>${esc(title)}</h1>${copy.page.intro ? `<p>${esc(fillCompany(copy.page.intro, name))}</p>` : ""}</div>
<form method="post"><button type="submit" formmethod="dialog" hidden></button><input type="hidden" name="placement" value="${esc(from)}"><input type="hidden" name="p" value="${esc(ref)}">
${consent}<div class="offers${offers.length === 1 ? " one" : ""}">${cards}</div></form>
<div class="notes">${copy.page.footer.map((text) => `<p>${esc(fillCompany(text, name))}</p>`).join("")}</div>
</main>
<footer class="foot"><div class="wrap">Financing page provided by FirstMate.</div></footer>
</body></html>`;
}

/** After the form: the lender's page opens by itself (no script), with a link for when it does not. */
export function renderFinancingHandoff({ offer, url: target }: { offer: FinancingOffer; company?: FinancingPageCompany; url: string }) {
  const moving = financingPlacementCopy()?.page.moving?.replace(/\{\{\s*provider\s*\}\}/g, offer.provider) || offer.cta;
  return `<!doctype html>
<html lang="en"><head>${HEAD}<meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="1;url=${esc(target)}"><title>${esc(moving)}</title>
<style>${STYLE}${MOVING_STYLE}:root{--pc:${financingButtonColor(offer.color)}}</style>
</head><body class="moving"><main>
<div class="provider">${providerMark(offer)}</div>
<h1 role="status">${esc(moving)}</h1>
<div class="track" aria-hidden="true"><i></i></div>
<a href="${esc(target)}" rel="noopener noreferrer">${esc(offer.cta)}</a>
<p class="disclosure">${esc(offer.disclosure)}</p>
</main></body></html>`;
}
