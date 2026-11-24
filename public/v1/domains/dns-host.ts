// Which company serves a customer domain's DNS, read from its nameservers (GP-210), so the domain workflow can say
// where to add a record and link straight to that page. Detection only: the browser holds the how-to copy for each
// host (settings/domains.js), and falls back to general steps with this name and link, or with none.
//
// A public NS lookup, like the email records check: it never calls a provider.

import { resolveNs } from "node:dns/promises";

export type DnsHostResolver = { resolveNs(name: string): Promise<string[]> };

type DnsHostDefinition = {
  id: string;
  name: string;
  /** Nameserver host names end in one of these. */
  nameservers: string[];
  /** The host's DNS page for the domain, or its account page when it has no stable link to one. `{domain}` is filled in. */
  url: string;
};

export const DNS_HOSTS: DnsHostDefinition[] = [
  { id: "godaddy", name: "GoDaddy", nameservers: ["domaincontrol.com"], url: "https://dcc.godaddy.com/control/portfolio/{domain}/settings?tab=dns" },
  { id: "cloudflare", name: "Cloudflare", nameservers: ["ns.cloudflare.com"], url: "https://dash.cloudflare.com/?to=/:account/{domain}/dns/records" },
  { id: "namecheap", name: "Namecheap", nameservers: ["registrar-servers.com"], url: "https://ap.www.namecheap.com/Domains/DomainControlPanel/{domain}/advancedns" },
  // Google Domains moved to Squarespace and kept these nameservers (Google Cloud DNS shares them).
  { id: "squarespace", name: "Squarespace", nameservers: ["googledomains.com", "squarespacedns.com"], url: "https://account.squarespace.com/domains/managed/{domain}/dns/dns-settings" },
  { id: "wix", name: "Wix", nameservers: ["wixdns.net"], url: "https://manage.wix.com/account/domains" },
  { id: "bluehost", name: "Bluehost", nameservers: ["bluehost.com"], url: "https://my.bluehost.com/" },
  { id: "hostgator", name: "HostGator", nameservers: ["hostgator.com"], url: "https://portal.hostgator.com/" },
  { id: "route53", name: "Amazon Route 53", nameservers: ["awsdns-"], url: "https://console.aws.amazon.com/route53/v2/hostedzones" },
  { id: "ionos", name: "IONOS", nameservers: ["ui-dns.com", "ui-dns.de", "ui-dns.org", "ui-dns.biz"], url: "https://my.ionos.com/domains" },
  { id: "networksolutions", name: "Network Solutions", nameservers: ["worldnic.com"], url: "https://www.networksolutions.com/my-account/" },
  { id: "hostinger", name: "Hostinger", nameservers: ["dns-parking.com"], url: "https://hpanel.hostinger.com/domains" },
  { id: "wordpress", name: "WordPress.com", nameservers: ["wordpress.com"], url: "https://wordpress.com/domains/manage" },
  { id: "porkbun", name: "Porkbun", nameservers: ["porkbun.com"], url: "https://porkbun.com/account/domainsSpeedy" },
  { id: "namecom", name: "Name.com", nameservers: ["name.com"], url: "https://www.name.com/account/domain/details/{domain}#dns" },
  { id: "dreamhost", name: "DreamHost", nameservers: ["dreamhost.com"], url: "https://panel.dreamhost.com/index.cgi?tree=domain.dashboard" },
  { id: "siteground", name: "SiteGround", nameservers: ["siteground.net"], url: "https://my.siteground.com/" },
  { id: "hover", name: "Hover", nameservers: ["hover.com"], url: "https://www.hover.com/control_panel/domain/{domain}/dns" },
  { id: "dynadot", name: "Dynadot", nameservers: ["dyna-ns.net"], url: "https://www.dynadot.com/account/domain/name/list.html" },
  { id: "gandi", name: "Gandi", nameservers: ["gandi.net"], url: "https://admin.gandi.net/domain/" },
  { id: "digitalocean", name: "DigitalOcean", nameservers: ["digitalocean.com"], url: "https://cloud.digitalocean.com/networking/domains/{domain}" },
  { id: "azure", name: "Azure DNS", nameservers: ["azure-dns.com", "azure-dns.net", "azure-dns.org", "azure-dns.info"], url: "https://portal.azure.com/#browse/Microsoft.Network%2FdnsZones" }
];

export type DnsHost = {
  /** A known host's id; `firstmate` when the domain already uses the zone FirstMate assigned; null when unknown. */
  id: string | null;
  name: string;
  url: string;
  /** What the domain answered with; empty when it has no nameservers (not registered, or the lookup failed). */
  nameservers: string[];
  checked_at: string;
};

const host = (value: unknown) => String(value ?? "").trim().toLowerCase().replace(/\.+$/, "");

/** The known host whose nameservers these are (every one must match the same host), or null. */
export function identifyDnsHost(nameservers: string[]) {
  const names = nameservers.map(host).filter(Boolean);
  if (!names.length) return null;
  const matches = (name: string, suffix: string) => suffix.endsWith("-") ? name.includes(`.${suffix}`) || name.startsWith(suffix) : name === suffix || name.endsWith(`.${suffix}`);
  return DNS_HOSTS.find((entry) => names.every((name) => entry.nameservers.some((suffix) => matches(name, suffix)))) ?? null;
}

/**
 * Look the domain's nameservers up and name its DNS host. `assigned` are the nameservers FirstMate gave the domain
 * (an email domain's Cloudflare zone): when the domain answers with those, FirstMate serves its records.
 */
export async function detectDnsHost(domain: string, options: { resolver?: DnsHostResolver; assigned?: string[]; timeoutMs?: number } = {}): Promise<DnsHost> {
  const resolver = options.resolver ?? { resolveNs };
  const name = host(domain);
  let timer: NodeJS.Timeout | undefined;
  const found = await Promise.race([
    resolver.resolveNs(name).catch(() => [] as string[]),
    new Promise<string[]>((resolve) => { timer = setTimeout(() => resolve([]), options.timeoutMs ?? 3000); })
  ]).finally(() => clearTimeout(timer));
  const nameservers = [...new Set(found.map(host).filter(Boolean))].sort();
  const checked_at = new Date().toISOString();
  const assigned = (options.assigned ?? []).map(host).filter(Boolean);
  if (assigned.length && nameservers.length && assigned.every((entry) => nameservers.includes(entry))) {
    return { id: "firstmate", name: "FirstMate", url: "", nameservers, checked_at };
  }
  const known = identifyDnsHost(nameservers);
  return known
    ? { id: known.id, name: known.name, url: known.url.replace("{domain}", encodeURIComponent(name)), nameservers, checked_at }
    : { id: null, name: "", url: "", nameservers, checked_at };
}

/** Whether a new detection says something different from the stored one (so a check only saves a change). */
export function dnsHostChanged(stored: unknown, next: DnsHost) {
  const prior = stored && typeof stored === "object" ? stored as Partial<DnsHost> : {};
  return (prior.id ?? null) !== next.id || (prior.nameservers ?? []).join(",") !== next.nameservers.join(",");
}
