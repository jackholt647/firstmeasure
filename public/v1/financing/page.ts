import { financingConsentText, financingOfferPath, financingOffers, financingPlacementCopy, fillCompany, isFinancingPlacement, verifyFinancingProjectRef } from "./service.js";

/**
 * The FirstMate financing page (docs/architecture/financing.md): the company's name and logo, the active offers with
 * their providers' copy and disclosures, and FirstMate's own notes. Server-rendered, no scripts.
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

const STYLE = `:root{color-scheme:light;--bg:#f4f5f7;--card:#fff;--ink:#1d2433;--muted:#5d6676;--line:#e3e6eb;--accent:#1f5f99}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:860px;margin:0 auto;padding:0 20px}
.top{background:var(--card);border-bottom:1px solid var(--line)}.top .wrap{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;padding-top:14px;padding-bottom:14px}
.brand{display:flex;align-items:center;gap:12px;min-width:0}.logo{display:block;height:40px;width:auto;max-width:180px;object-fit:contain}
.mark{flex:0 0 40px;width:40px;height:40px;border-radius:10px;background:var(--accent);color:#fff;display:grid;place-items:center;font-weight:700;font-size:15px}
.brand strong{display:block;font-size:16px;line-height:1.3}.brand div span{display:block;color:var(--muted);font-size:13px}
.with{display:flex;align-items:center;gap:8px;color:var(--muted);font-size:13px;font-weight:600}.with b{color:var(--ink)}
.hero{padding:36px 0 18px}h1{margin:0 0 10px;font-size:clamp(26px,4vw,34px);line-height:1.15;letter-spacing:-.01em}.hero p{margin:0;max-width:640px;color:var(--muted);font-size:17px}
.offers{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:18px;padding:12px 0 8px}
.offer{display:flex;flex-direction:column;background:var(--card);border:1px solid var(--line);border-radius:16px;padding:22px;box-shadow:0 1px 2px rgba(16,24,40,.05),0 8px 24px rgba(16,24,40,.06)}
.provider{display:flex;align-items:center;gap:10px;margin-bottom:14px}.provider img{height:26px;width:auto;max-width:160px;object-fit:contain}
.provider .name{font-weight:800;font-size:18px;color:var(--pc)}.product{margin:0 0 4px;color:var(--muted);font-size:13px;font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.offer h2{margin:0 0 8px;font-size:21px;line-height:1.25}.offer .body{margin:0 0 12px;color:var(--muted)}
.facts{list-style:none;margin:0 0 16px;padding:0;display:grid;gap:6px}.facts li{display:flex;gap:8px;font-size:15px}.facts li::before{content:"";flex:0 0 7px;height:7px;margin-top:9px;border-radius:50%;background:var(--pc)}
.choose{margin-top:auto}.tell{display:flex;gap:8px;margin:0 0 12px;font-size:14px}.go{width:100%;border:0;font:inherit;cursor:pointer;display:block;text-align:center;text-decoration:none;background:var(--pc);color:#fff;font-weight:700;padding:13px 18px;border-radius:10px}.go:hover{filter:brightness(.95)}
.disclosure{margin:14px 0 0;color:var(--muted);font-size:12.5px;line-height:1.5}
.notes{padding:18px 0 40px;color:var(--muted);font-size:13px}.notes p{margin:0 0 8px;max-width:760px}
.foot{border-top:1px solid var(--line);color:var(--muted);font-size:12px}.foot .wrap{padding-top:14px;padding-bottom:24px}
.empty{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:28px;margin:20px 0 40px}`;

/**
 * The page as HTML. `from` and `ref` are carried in each offer's form so the choice keeps its placement and project; `offer`
 * shows only that one. The question about telling the company is asked only from a project's own link, and starts unticked.
 */
export function renderFinancingPage(orgId: string, company: FinancingPageCompany, query: { from?: unknown; ref?: unknown; offer?: unknown }) {
  const copy = financingPlacementCopy();
  const active = financingOffers(), one = active.filter((offer) => offer.id === String(query.offer ?? "").trim());
  const offers = String(query.offer ?? "").trim() ? one : active;
  if (!copy || !offers.length) return null;
  const name = String(company.name || "").trim();
  const from = isFinancingPlacement(query.from) ? String(query.from) : "";
  const ref = verifyFinancingProjectRef(orgId, query.ref) ? String(query.ref) : "";
  const consent = ref ? financingConsentText(name) : "";
  const accent = color(company.accent, "#1f5f99");
  const logo = logoSrc(company.logoUrl);
  const providers = [...new Set(offers.map((offer) => offer.provider.split(" ")[0]!))];
  const cards = offers.map((offer) => {
    const mark = offer.logo
      ? `<img src="${esc(assetUrl(offer.logo))}" alt="${esc(offer.provider)}">`
      : `<span class="name">${esc(offer.provider)}</span>`;
    return `<section class="offer" style="--pc:${color(offer.color, accent)}">
<div class="provider">${mark}</div>
<p class="product">${esc(offer.product)}</p>
<h2>${esc(offer.headline)}</h2>
${offer.body ? `<p class="body">${esc(offer.body)}</p>` : ""}
${offer.facts.length ? `<ul class="facts">${offer.facts.map((fact) => `<li>${esc(fact)}</li>`).join("")}</ul>` : ""}
<form class="choose" method="post" action="${esc(financingOfferPath(orgId, offer.id))}"><input type="hidden" name="placement" value="${esc(from)}"><input type="hidden" name="p" value="${esc(ref)}">
${consent ? `<label class="tell"><input type="checkbox" name="tell" value="1"> ${consent.split("\n").map(esc).join("<br>")}</label>` : ""}<button class="go" type="submit">${esc(offer.cta)}</button></form>
<p class="disclosure">${esc(offer.disclosure)}</p>
</section>`;
  }).join("");
  const title = fillCompany(copy.page.title, name);
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}${name ? ` · ${esc(name)}` : ""}</title>
<style>${STYLE}:root{--accent:${accent}}</style>
</head><body>
<header class="top"><div class="wrap"><div class="brand">${logo ? `<img class="logo" src="${esc(logo)}" alt="">` : `<span class="mark" aria-hidden="true">${esc(initials(name))}</span>`}<div><strong>${esc(name || "Financing")}</strong><span>${esc(title)}</span></div></div>
<div class="with">Options from <b>${esc(providers.join(" & "))}</b></div></div></header>
<main class="wrap">
<div class="hero"><h1>${esc(title)}</h1>${copy.page.intro ? `<p>${esc(fillCompany(copy.page.intro, name))}</p>` : ""}</div>
<div class="offers">${cards}</div>
<div class="notes">${copy.page.footer.map((text) => `<p>${esc(fillCompany(text, name))}</p>`).join("")}</div>
</main>
<footer class="foot"><div class="wrap">Financing page provided by FirstMate.</div></footer>
</body></html>`;
}

/** The moment between our page and the lender's: moves on by itself, with a link for a browser that does not. */
export function renderFinancingHandoff(input: { offer: { provider: string }; company: FinancingPageCompany; url: string }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><meta http-equiv="refresh" content="1;url=${esc(input.url)}"><title>${esc(input.offer.provider)}</title>
<style>${STYLE}</style></head><body><main class="wrap"><div class="empty"><h1>Taking you to ${esc(input.offer.provider)}</h1><p><a href="${esc(input.url)}" rel="noopener noreferrer">Continue to ${esc(input.offer.provider)}</a></p></div></main></body></html>`;
}
