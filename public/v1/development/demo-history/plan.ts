/**
 * The demo company's history as a plan: pure, deterministic, no I/O.
 *
 * Every project is placed relative to `now` (the launch) and walks the lifecycle in the
 * demo-company spec, stopping at its state. The executor (`run.ts`) turns each plan into
 * writes through the domain writers. Counts, sources, trade mix, seasonality and ticket
 * sizes are the default "roofing with subs" profile; other profiles pass their own.
 */

export type Trade = 'roofing' | 'gutters' | 'siding';
export type Stage = 'new' | 'appointment' | 'proposal' | 'signed' | 'production' | 'completed' | 'lost';
export type JobKind = 'replacement' | 'repair';

export interface DemoAddress {
  key: string;
  address: string;
  city?: string;
  lat?: number;
  lng?: number;
  squares?: number;
  pitch?: string | number;
  has_gutters_lf?: number;
  /** The report's eave length: where gutters hang when the report has no gutter run of its own. */
  eaves_lf?: number | null;
  has_siding_sqft?: number;
  /** The roof's waste percent: its report's own, else the organization's roof waste (filled by the adapters). */
  waste_percent?: number | null;
}

export interface PlanLine { trade: Trade; kind: JobKind; label: string; quantity: number; unit: string; unit_price: number; total: number }
export interface PlanInvoice { key: 'deposit' | 'progress' | 'final' | 'full'; label: string; percent: number; amount: number; issued_at: string; due_at: string; paid_at: string | null; method: 'check' | 'cash' | 'card' | 'ach' | null }
export interface PlanWork { trade: Trade; assignee: { kind: 'crew'; index: number } | { kind: 'sub'; trade: 'gutters' | 'siding'; index: number } | { kind: 'tech' }; start_at: string; end_at: string }
export interface PlanTouch { at: string; kind: 'call' | 'note' | 'sms' | 'email_in' | 'email_out' | 'todo'; by: 'rep' | 'office' | 'production' | 'owner' | 'tech' | 'crew' | 'customer'; text: string; done_at?: string | null }

export interface ProjectPlan {
  key: string;
  index: number;
  stage: Stage;
  kind: JobKind;
  trades: Trade[];
  source: SourceId;
  customer: { first: string; last: string; phone: string; email: string };
  address: DemoAddress;
  report: boolean;
  rep: number;
  lead_at: string;
  contacted_at: string | null;
  appointment_at: string | null;
  inspected_at: string | null;
  proposal_at: string | null;
  presented: boolean;
  signed_at: string | null;
  lost_at: string | null;
  lost_reason: string | null;
  lost_stage: 'contact' | 'inspection' | 'proposal' | null;
  handed_at: string | null;
  materials_at: string | null;
  scheduled_at: string | null;
  portal_at: string | null;
  completed_at: string | null;
  lines: PlanLine[];
  total: number;
  work: PlanWork[];
  invoices: PlanInvoice[];
  touches: PlanTouch[];
}

export const SOURCES = [
  ['referral', 'Referral', 22],
  ['google', 'Google (LSA + search)', 20],
  ['website', 'Website form', 14],
  ['canvass', 'Door knocking', 10],
  ['angi', 'Angi / HomeAdvisor', 8],
  ['facebook', 'Facebook / Instagram', 8],
  ['storm', 'Storm / insurance', 7],
  ['yard_sign', 'Yard sign', 6],
  ['repeat', 'Repeat customer', 5]
] as const;
export type SourceId = typeof SOURCES[number][0];

/** The default profile. Counts are at launch; history covers `months`. */
export interface HistoryProfile {
  months: number;
  counts: Record<Exclude<Stage, never>, number>;
  repair_share: number;
  mix: Array<[Trade[], number]>;
  /** Jan..Dec relative lead volume. */
  seasonality: number[];
  crews: number;
  reps: number;
  /** Trailing 12 months of invoiced work the prices are scaled to. */
  revenue_target: number;
}

export const DEFAULT_PROFILE: HistoryProfile = {
  months: 18,
  counts: { new: 4, appointment: 8, proposal: 22, signed: 10, production: 5, completed: 135, lost: 240 },
  repair_share: 0.15,
  mix: [[['roofing'], 65], [['roofing', 'gutters'], 18], [['gutters'], 7], [['siding'], 5], [['roofing', 'siding', 'gutters'], 3], [['roofing', 'siding'], 2]],
  seasonality: [0.3, 0.35, 0.65, 1.05, 1.3, 1.4, 1.35, 1.35, 1.3, 1.2, 0.75, 0.35],
  crews: 3,
  reps: 3,
  revenue_target: 1_600_000
};

const LOST_REASONS: Record<'contact' | 'inspection' | 'proposal', string[]> = {
  contact: ['No response after three attempts', 'Was only price shopping', 'Outside our service area', 'Renter, not the owner'],
  inspection: ['No-show for the inspection', 'Roof has years left; told them to wait', 'Insurance denied the claim'],
  proposal: ['Went with another contractor', 'Went with another contractor', 'Price too high', 'Decided to wait until spring', 'Financing not approved', 'Insurance denied the claim', 'No decision; stopped responding', 'Chose a repair instead of a replacement']
};

const FIRST = ['Avery', 'Jordan', 'Taylor', 'Casey', 'Riley', 'Jamie', 'Cameron', 'Drew', 'Morgan', 'Parker', 'Alexis', 'Quinn', 'Robin', 'Sam', 'Blair', 'Reese', 'Lee', 'Dana', 'Jesse', 'Skyler', 'Kendall', 'Emery', 'Rowan', 'Finley', 'Harper', 'Logan', 'Peyton', 'Elliot', 'Hayden', 'Marley', 'Sawyer', 'Teagan', 'Linda', 'Robert', 'Maria', 'David', 'Susan', 'Michael', 'Karen', 'James', 'Patricia', 'Thomas', 'Nancy', 'Daniel', 'Carol', 'Paul', 'Diane', 'Mark', 'Janet', 'Steven', 'Gloria', 'Kevin', 'Ruth', 'Brian', 'Joyce', 'Gary', 'Teresa', 'Frank', 'Helen', 'Raymond'];
const LAST = ['Morgan', 'Rivera', 'Chen', 'Brooks', 'Patel', 'Wilson', 'Reed', 'Bennett', 'Ellis', 'Hayes', 'Turner', 'Foster', 'Campbell', 'Mitchell', 'Roberts', 'Cooper', 'Anderson', 'Price', 'Sullivan', 'Davis', 'Hughes', 'Scott', 'Kelly', 'Ward', 'Novak', 'Kowalski', 'Moreau', 'Lindqvist', 'Okafor', 'Haddad', 'Nguyen', 'Santos', 'Brennan', 'Fitzgerald', 'Albrecht', 'Delgado', 'Marchetti', 'Pruitt', 'Whitaker', 'Galloway', 'Thibodeau', 'Lindgren', 'Castellano', 'Pemberton', 'Ashby', 'Holloway', 'Kincaid', 'Mercer', 'Vasquez', 'Dunleavy'];

const DAY = 86_400_000;
const STREETS = ['Glenway Ave', 'Harrison Ave', 'Werk Rd', 'Montana Ave', 'Ridge Ave', 'Kenwood Rd', 'Madison Rd', 'Erie Ave', 'Observatory Ave', 'Paxton Ave', 'Beechmont Ave', 'Linwood Ave', 'Delta Ave', 'Ludlow Ave', 'Colerain Ave', 'Galbraith Rd', 'Winton Rd', 'Daly Rd', 'North Bend Rd', 'Cheviot Rd', 'Montgomery Rd', 'Reading Rd', 'Vine St', 'Clifton Ave'];

/** mulberry32: small, fast, deterministic. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return {
    next,
    int: (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1)),
    real: (lo: number, hi: number) => lo + next() * (hi - lo),
    chance: (p: number) => next() < p,
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    weighted: <T>(list: ReadonlyArray<readonly [T, number]>) => { const total = list.reduce((n, [, w]) => n + w, 0); let r = next() * total; for (const [v, w] of list) { r -= w; if (r < 0) return v; } return list[list.length - 1]![0]; }
  };
}
type Rng = ReturnType<typeof rng>;

/** Move to business hours (8:00-17:30 local-ish, expressed in UTC for a US Eastern company) and off Sundays. */
function workHours(t: number, r: Rng, early = 8, late = 17) {
  const d = new Date(t);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  d.setUTCHours(early + 5 + r.int(0, late - early - 1), r.pick([0, 0, 15, 30, 30, 45]), 0, 0);
  return d.getTime();
}
function weekday(t: number) { const d = new Date(t); while ([0, 6].includes(d.getUTCDay())) d.setUTCDate(d.getUTCDate() + 1); return d.getTime(); }
function at(t: number, hour: number, minute = 0) { const d = new Date(t); d.setUTCHours(hour + 5, minute, 0, 0); return d.getTime(); }
const iso = (t: number) => new Date(t).toISOString();
const round = (n: number, step = 1) => Math.round(Math.round(n / step) * step * 100) / 100;

/** A lead day drawn by season inside [from, to]. */
function seasonalDay(r: Rng, from: number, to: number, weights: number[]) {
  for (let tries = 0; tries < 200; tries++) {
    const t = r.real(from, to);
    const w = weights[new Date(t).getUTCMonth()]!;
    if (r.next() * 1.5 < w) return t;
  }
  return r.real(from, to);
}
/** Winter slows production down: longer waits Dec-Mar. */
const winterFactor = (t: number) => [1.8, 1.7, 1.4, 1.1, 1, 1, 1, 1, 1, 1, 1.2, 1.6][new Date(t).getUTCMonth()]!;

function pricing(r: Rng, trades: Trade[], kind: JobKind, address: DemoAddress): PlanLine[] {
  if (kind === 'repair') {
    const label = r.pick(['Leak repair at chimney flashing', 'Replace wind-damaged shingles', 'Pipe boot replacement', 'Valley repair', 'Skylight reflash', 'Ridge cap repair', 'Ice dam damage repair']);
    const total = round(r.real(450, 2500), 5);
    return [{ trade: 'roofing', kind, label, quantity: 1, unit: 'job', unit_price: total, total }];
  }
  const lines: PlanLine[] = [];
  if (trades.includes('roofing')) {
    // Squares sold with the roof's waste: its report's own, else the organization's; never a made-up factor.
    const waste = Number(address.waste_percent) >= 0 && address.waste_percent != null ? Number(address.waste_percent) : 0;
    const squares = Number(address.squares) > 0 ? round(Number(address.squares) * (1 + waste / 100), 1 / 3) : round(r.real(18, 38), 1 / 3);
    const unit = round(r.real(470, 610), 5);
    lines.push({ trade: 'roofing', kind, label: 'Architectural shingle roof replacement', quantity: squares, unit: 'sq', unit_price: unit, total: round(squares * unit) });
  }
  if (trades.includes('gutters')) {
    // The report's gutter run, else its eaves (gutters hang on the eaves); a made-up run only with no report.
    const measured = Number(address.has_gutters_lf) > 0 ? Number(address.has_gutters_lf) : Number(address.eaves_lf) > 0 ? Number(address.eaves_lf) : 0;
    const lf = measured ? Math.round(measured) : r.int(110, 220);
    const unit = round(r.real(13, 16.5), 0.25);
    lines.push({ trade: 'gutters', kind, label: '6" seamless aluminum gutters and downspouts', quantity: lf, unit: 'lf', unit_price: unit, total: round(lf * unit) });
  }
  if (trades.includes('siding')) {
    const sqft = Math.max(1100, Math.min(3000, Number(address.has_siding_sqft) || r.int(1200, 2600)));
    const unit = round(r.real(8, 9.5), 0.05);
    lines.push({ trade: 'siding', kind, label: 'Vinyl siding replacement with house wrap', quantity: sqft, unit: 'sqft', unit_price: unit, total: round(sqft * unit) });
  }
  return lines;
}

const QUOTES = {
  call: ['Called back within the hour. Booked the inspection.', 'Spoke with the homeowner; noticed granules in the gutters. Booked a visit.', 'Left a voicemail, then reached them by text. Inspection booked.', 'Homeowner wants it done before winter. Booked the earliest slot.', 'Neighbor referred them. Booked the inspection.'],
  inspect: ['Inspected the roof: two layers, soft decking at the rear eave.', 'Inspection done. Lifted shingles on the north slope, failed pipe boots.', 'Hail bruising on the south slope; photographed for the adjuster.', 'Inspected. Gutters pulling away at the front corner.', 'Inspection complete; measurement report ordered and on file.'],
  followup: ['Followed up on the proposal; they are comparing two quotes.', 'Checked in; homeowner wants to see the charcoal sample in person.', 'Sent the financing options they asked for.', 'Spouse wants to review on the weekend; will call Monday.'],
  production: ['Materials confirmed for delivery the day before install.', 'Dumpster ordered; driveway access confirmed after 8 a.m.', 'Crew briefed at the yard. Protect the garden beds on the east side.', 'Permit pulled and posted.'],
  completion: ['Job complete. Magnetic sweep done twice; customer walked the site with us.', 'Finished today. Final photos uploaded and the customer is happy.', 'All done; replaced four sheets of decking as allowed in the contract.', 'Wrapped up. Customer asked about gutter guards next spring.']
};

export interface PlanInput { now: Date | number; addresses: DemoAddress[]; trades?: Partial<Record<Trade, boolean>>; profile?: Partial<HistoryProfile>; seed?: number }

/** The whole history. Projects using a trade that is turned off are dropped, not converted. */
export function planDemoHistory(input: PlanInput): ProjectPlan[] {
  const profile = { ...DEFAULT_PROFILE, ...input.profile, counts: { ...DEFAULT_PROFILE.counts, ...input.profile?.counts } };
  const now = +input.now;
  const enabled = (t: Trade) => input.trades?.[t] !== false;
  const r = rng(input.seed ?? 20261203);
  const start = now - profile.months * 30.4 * DAY;
  const addresses = input.addresses.length ? input.addresses : [{ key: 'fallback', address: '1 Main Street' }];
  const reportAddresses = addresses.filter(a => a.key !== 'fallback');
  const plans: ProjectPlan[] = [];
  const crewBusy: number[][] = Array.from({ length: profile.crews }, () => []);
  let n = 0;
  const usedNames = new Set<string>();

  const make = (stage: Stage): ProjectPlan => {
    const kind: JobKind = r.chance(profile.repair_share) ? 'repair' : 'replacement';
    const trades: Trade[] = kind === 'repair' ? ['roofing'] : [...r.weighted(profile.mix)];
    let first = '', last = '';
    do { first = r.pick(FIRST); last = r.pick(LAST); } while (usedNames.has(first + last) && usedNames.size < FIRST.length * LAST.length);
    usedNames.add(first + last);
    const index = n++;
    const source = stage === 'completed' || stage === 'lost' ? r.weighted(SOURCES.map(s => [s[0], s[2]] as const)) : r.weighted(SOURCES.filter(s => s[0] !== 'repeat').map(s => [s[0], s[2]] as const));
    const address = addresses[index % addresses.length]!;
    const lines = pricing(r, trades, kind, address);
    return {
      key: `demo-history:${index}`, index, stage, kind, trades, source,
      customer: { first, last, phone: `513-555-${String(1000 + index).slice(-4)}`, email: `${first}.${last}.${index}@example.test`.toLowerCase() },
      address, report: false, rep: r.int(0, profile.reps - 1),
      lead_at: '', contacted_at: null, appointment_at: null, inspected_at: null, proposal_at: null, presented: false,
      signed_at: null, lost_at: null, lost_reason: null, lost_stage: null, handed_at: null, materials_at: null, scheduled_at: null, portal_at: null, completed_at: null,
      lines, total: lines.reduce((s, l) => s + l.total, 0), work: [], invoices: [], touches: []
    };
  };

  /** Lead -> contact -> appointment. Returns the appointment time. */
  const front = (p: ProjectPlan, lead: number, appointment?: number) => {
    p.lead_at = iso(lead);
    const contacted = lead + r.int(8, p.source === 'website' || p.source === 'google' ? 240 : 600) * 60_000;
    p.contacted_at = iso(contacted);
    const appt = appointment ?? weekday(workHours(contacted + r.int(1, 5) * DAY, r, 9, 17));
    p.appointment_at = iso(appt);
    p.touches.push({ at: p.contacted_at, kind: 'call', by: p.kind === 'repair' ? 'office' : 'rep', text: r.pick(QUOTES.call) });
    return appt;
  };
  const inspect = (p: ProjectPlan, appt: number) => {
    p.inspected_at = iso(appt + 75 * 60_000);
    p.report = true;
    p.touches.push({ at: p.inspected_at, kind: 'note', by: p.kind === 'repair' ? 'tech' : 'rep', text: r.pick(QUOTES.inspect) });
    p.presented = p.kind === 'repair' || r.chance(0.35);
    const proposal = p.presented ? appt + 100 * 60_000 : workHours(appt + r.int(1, 3) * DAY, r, 8, 18);
    p.proposal_at = iso(proposal);
    return proposal;
  };
  /** Signed -> production. Returns completion, scheduling crews without overlaps. */
  const back = (p: ProjectPlan, signed: number, startAt?: number) => {
    p.signed_at = iso(signed);
    p.handed_at = iso(signed + r.int(30, 600) * 60_000);
    p.materials_at = iso(workHours(signed + r.int(1, 3) * DAY, r));
    p.scheduled_at = iso(workHours(signed + r.int(1, 4) * DAY, r));
    p.portal_at = p.kind === 'repair' ? null : iso(signed + r.int(60, 2 * 1440) * 60_000);
    const wait = p.kind === 'repair' ? r.int(3, 14) : Math.round(r.int(7, 42) * winterFactor(signed));
    let day = weekday(startAt ?? signed + wait * DAY);
    for (const trade of p.trades.slice().sort(t => (t === 'roofing' ? -1 : 1))) {
      if (p.kind === 'repair') { p.work.push({ trade, assignee: { kind: 'tech' }, start_at: iso(at(day, 8)), end_at: iso(at(day, 12)) }); continue; }
      if (trade === 'roofing') {
        const line = p.lines.find(l => l.trade === 'roofing')!;
        const days = line.quantity > 32 ? 2 : 1 + (r.chance(0.25) ? 1 : 0);
        day = Math.floor(day / DAY) * DAY;
        let crew = 0;
        // Working days only: a two-day job started on a Friday finishes on Monday.
        const span = (from: number) => { const out = [weekday(from)]; while (out.length < days) out.push(weekday(out[out.length - 1]! + DAY)); return out; };
        for (let shift = 0; shift < 60; shift++) {
          const need = span(day);
          const free = crewBusy.findIndex(b => !need.some(d => b.includes(d)));
          if (free >= 0) { crew = free; break; }
          day = weekday(day + DAY);
        }
        const used = span(day);
        crewBusy[crew]!.push(...used);
        day = used[0]!;
        const end = used[used.length - 1]!;
        p.work.push({ trade, assignee: { kind: 'crew', index: crew }, start_at: iso(at(day, 7)), end_at: iso(at(end, 16, 30)) });
        day = weekday(end + r.int(1, 4) * DAY);
      } else {
        const days = trade === 'siding' ? r.int(3, 5) : 1;
        const end = weekday(day + (days - 1) * DAY);
        p.work.push({ trade, assignee: { kind: 'sub', trade, index: r.int(0, 1) }, start_at: iso(at(day, 8)), end_at: iso(at(end, 16)) });
        day = weekday(end + DAY);
      }
    }
    const done = Math.max(...p.work.map(w => +new Date(w.end_at)));
    p.touches.push({ at: iso(workHours(signed + DAY, r)), kind: 'note', by: 'production', text: r.pick(QUOTES.production) });
    p.touches.push({ at: iso(+new Date(p.work[0]!.start_at) - DAY), kind: 'todo', by: 'production', text: `Confirm material delivery for ${p.customer.last}`, done_at: null });
    return done;
  };
  const payDelay = () => r.int(0, 9) * DAY + r.int(1, 8) * 3_600_000;
  const invoices = (p: ProjectPlan) => {
    const signed = +new Date(p.signed_at!);
    const method = () => r.weighted([['check', 50], ['card', 20], ['ach', 25], ['cash', 5]] as const);
    if (p.kind === 'repair') {
      if (!p.completed_at) return;
      const issued = +new Date(p.completed_at) + 2 * 3_600_000;
      const paid = issued + payDelay();
      p.invoices.push({ key: 'full', label: 'Invoice', percent: 100, amount: p.total, issued_at: iso(issued), due_at: iso(issued + 14 * DAY), paid_at: paid < now ? iso(paid) : null, method: paid < now ? method() : null });
      return;
    }
    const parts = [['deposit', 'Deposit', 40, signed + 3_600_000], ['progress', 'Progress payment', 30, p.work.length ? +new Date(p.work[0]!.start_at) : NaN], ['final', 'Final payment', 30, p.completed_at ? +new Date(p.completed_at) + 3 * 3_600_000 : NaN]] as const;
    let left = p.total;
    for (const [key, label, percent, issued] of parts) {
      if (!Number.isFinite(issued) || issued > now) continue;
      const amount = key === 'final' ? left : round(p.total * percent / 100, 0.01);
      left = round(left - amount, 0.01);
      // Most pay inside a week; a few finals run long and some recent ones are still open.
      let paid = issued + payDelay();
      if (key === 'final' && r.chance(0.06)) paid = issued + r.int(35, 70) * DAY;
      // A few recent finals are still open, some of them past due.
      if (key === 'final' && issued > now - 75 * DAY && r.chance(0.3)) paid = Infinity;
      const settled = paid < now;
      p.invoices.push({ key, label, percent, amount, issued_at: iso(issued), due_at: iso(issued + (key === 'deposit' ? 7 : 14) * DAY), paid_at: settled ? iso(paid) : null, method: settled ? method() : null });
    }
  };

  // Completed: walk forward from a seasonal lead day, keep those finished before launch.
  for (let made = 0, guard = 0; made < profile.counts.completed && guard < 5000; guard++) {
    const p = make('completed');
    const appt = front(p, workHours(seasonalDay(r, start, now - 45 * DAY, profile.seasonality), r, 7, 20));
    const proposal = inspect(p, appt);
    const signed = p.presented && r.chance(0.6) ? proposal + 20 * 60_000 : workHours(proposal + r.int(1, 12) * DAY, r);
    const done = back(p, signed);
    if (done > now - 2 * DAY) { n--; continue; }
    p.completed_at = iso(done + 30 * 60_000);
    p.touches.push({ at: p.completed_at, kind: 'note', by: p.kind === 'repair' ? 'tech' : 'crew', text: r.pick(QUOTES.completion) });
    invoices(p);
    plans.push(p); made++;
  }
  // Lost: at contact, after inspection, or after the proposal.
  for (let made = 0; made < profile.counts.lost; made++) {
    const p = make('lost');
    const lead = workHours(seasonalDay(r, start, now - 21 * DAY, profile.seasonality), r, 7, 20);
    const where = r.weighted([['contact', 30], ['inspection', 10], ['proposal', 60]] as const);
    p.lost_stage = where;
    if (where === 'contact') {
      p.lead_at = iso(lead); p.contacted_at = iso(lead + r.int(10, 300) * 60_000);
      p.touches.push({ at: p.contacted_at, kind: 'call', by: 'rep', text: 'Called; no answer. Left a voicemail and sent a text.' });
      p.lost_at = iso(Math.min(now - DAY, lead + r.int(5, 14) * DAY));
    } else {
      const appt = front(p, lead);
      if (where === 'inspection') { p.lost_at = iso(Math.min(now - DAY, appt + r.int(1, 10) * DAY)); if (r.chance(0.5)) { p.inspected_at = iso(appt + 3_600_000); p.report = true; } }
      else { const proposal = inspect(p, appt); p.touches.push({ at: iso(workHours(proposal + r.int(3, 6) * DAY, r)), kind: 'call', by: 'rep', text: r.pick(QUOTES.followup) }); p.lost_at = iso(Math.min(now - DAY, workHours(proposal + r.int(7, 45) * DAY, r))); }
    }
    p.lost_reason = r.pick(LOST_REASONS[where]);
    p.touches.push({ at: p.lost_at!, kind: 'note', by: 'rep', text: `Marked lost: ${p.lost_reason}.` });
    plans.push(p);
  }
  // Open pipeline, placed backwards from launch.
  for (let i = 0; i < profile.counts.production; i++) {
    const p = make('production');
    const startDay = weekday(at(now + (i - 2) * DAY, 7));
    const signed = workHours(startDay - r.int(10, 35) * DAY, r);
    const proposal = signed - r.int(1, 8) * DAY;
    const appt = workHours(proposal - r.int(0, 2) * DAY, r, 9, 16);
    front(p, appt - r.int(2, 5) * DAY, appt); p.inspected_at = iso(appt + 75 * 60_000); p.report = true; p.proposal_at = iso(Math.max(proposal, appt + 100 * 60_000));
    back(p, signed, startDay); invoices(p);
    plans.push(p);
  }
  for (let i = 0; i < profile.counts.signed; i++) {
    const p = make('signed');
    const signed = workHours(now - r.int(1, 25) * DAY, r);
    const startDay = weekday(at(now + r.int(7, 35) * DAY, 7));
    const appt = workHours(signed - r.int(2, 12) * DAY, r, 9, 16);
    front(p, appt - r.int(2, 5) * DAY, appt); p.inspected_at = iso(appt + 75 * 60_000); p.report = true; const proposal = appt + r.int(2, 48) * 3_600_000; p.proposal_at = iso(proposal > signed ? appt + 100 * 60_000 : proposal);
    back(p, signed, startDay); invoices(p);
    plans.push(p);
  }
  for (let i = 0; i < profile.counts.proposal; i++) {
    const p = make('proposal');
    const appt = workHours(now - r.int(3, 32) * DAY, r, 9, 16);
    front(p, appt - r.int(1, 5) * DAY, appt);
    const proposal = inspect(p, appt);
    p.proposal_at = iso(Math.max(appt + 100 * 60_000, Math.min(proposal, now - 6 * 3_600_000)));
    if (+new Date(p.proposal_at) < now - 4 * DAY) p.touches.push({ at: iso(workHours(+new Date(p.proposal_at) + 3 * DAY, r)), kind: 'call', by: 'rep', text: r.pick(QUOTES.followup) });
    p.touches.push({ at: iso(workHours(now + r.int(0, 3) * DAY, r)), kind: 'todo', by: 'rep', text: `Follow up with ${p.customer.first} ${p.customer.last} on the proposal`, done_at: null });
    plans.push(p);
  }
  for (let i = 0; i < profile.counts.appointment; i++) {
    const p = make('appointment');
    const appt = weekday(workHours(now + r.int(1, 7) * DAY, r, 9, 16));
    front(p, now - r.int(4, 72) * 3_600_000, appt);
    p.report = true; // reports are ordered ahead of the visit
    plans.push(p);
  }
  for (let i = 0; i < profile.counts.new; i++) {
    const p = make('new');
    p.lead_at = iso(now - r.int(20, 46 * 60) * 60_000);
    plans.push(p);
  }

  // Addresses: one per project, from the city's report corpus, assigned over the whole history so a
  // project keeps its address whichever trades are on. An inspected project gets its report from it;
  // the rest only use the street address. Each corpus entry is used once.
  plans.sort((x, y) => x.lead_at.localeCompare(y.lead_at));
  const pool = [...reportAddresses];
  const take = (wantGutters: boolean) => { const i = wantGutters ? pool.findIndex(x => Number(x.has_gutters_lf) > 0) : -1; return pool.splice(i >= 0 ? i : 0, 1)[0]; };
  for (const p of plans.filter(p => p.report)) { const next = take(p.trades.includes('gutters')); if (next) p.address = next; else p.report = false; }
  // Leads that never had an inspection need no report: once the corpus is used up they get a
  // street address of their own in the same city.
  const cities = reportAddresses.length ? reportAddresses : addresses;
  for (const [i, p] of plans.filter(p => !p.report).entries()) {
    const next = pool.shift();
    if (next) { p.address = next; continue; }
    const near = cities[(i * 7) % cities.length]!;
    const tail = near.address.split(',').slice(1).join(',').trim() || 'Cincinnati, OH';
    p.address = { key: `street-${i}`, address: `${100 + ((i * 389) % 9800)} ${STREETS[i % STREETS.length]}, ${tail}`, city: near.city };
  }
  // Price from the measured roof, then scale so the trailing twelve months land on the revenue target.
  for (const p of plans) { p.lines = pricing(rng(7919 * (p.index + 1)), p.trades, p.kind, p.address); p.total = round(p.lines.reduce((s, l) => s + l.total, 0), 0.01); }
  const yearAgo = now - 365 * DAY;
  const invoiced = plans.flatMap(p => p.invoices.filter(i => +new Date(i.issued_at) >= yearAgo).map(i => p.total * i.percent / 100)).reduce((s, v) => s + v, 0);
  const scale = invoiced ? profile.revenue_target / invoiced : 1;
  for (const p of plans) {
    for (const l of p.lines) { l.unit_price = round(l.unit_price * scale, 0.05); l.total = round(l.quantity * l.unit_price, 0.01); }
    p.total = round(p.lines.reduce((s, l) => s + l.total, 0), 0.01);
    let left = p.total;
    for (const inv of p.invoices) { inv.amount = inv.key === 'final' || inv.key === 'full' ? round(left, 0.01) : round(p.total * inv.percent / 100, 0.01); left = round(left - inv.amount, 0.01); }
  }
  const kept = plans.filter(p => p.trades.every(enabled));
  kept.forEach((p, i) => { p.index = i; p.key = `demo-history:${i}`; });
  return kept;
}

export interface PlanSummary { projects: number; by_stage: Record<string, number>; by_source: Record<string, number>; by_trades: Record<string, number>; repairs_completed: number; trailing_12m_invoiced: number; trailing_12m_collected: number; outstanding: number; overdue: number; close_rate: number }
export function summarizePlan(plans: ProjectPlan[], now: Date | number): PlanSummary {
  const t = +now, yearAgo = t - 365 * DAY;
  const count = (f: (p: ProjectPlan) => string) => plans.reduce<Record<string, number>>((m, p) => { const k = f(p); m[k] = (m[k] || 0) + 1; return m; }, {});
  const inv = plans.flatMap(p => p.invoices);
  const inspected = plans.filter(p => p.inspected_at && (p.signed_at || p.stage === 'lost'));
  return {
    projects: plans.length,
    by_stage: count(p => p.stage), by_source: count(p => p.source), by_trades: count(p => p.trades.join('+')),
    repairs_completed: plans.filter(p => p.stage === 'completed' && p.kind === 'repair').length,
    trailing_12m_invoiced: Math.round(inv.filter(i => +new Date(i.issued_at) >= yearAgo).reduce((s, i) => s + i.amount, 0)),
    trailing_12m_collected: Math.round(inv.filter(i => i.paid_at && +new Date(i.paid_at) >= yearAgo).reduce((s, i) => s + i.amount, 0)),
    outstanding: Math.round(inv.filter(i => !i.paid_at).reduce((s, i) => s + i.amount, 0)),
    overdue: Math.round(inv.filter(i => !i.paid_at && +new Date(i.due_at) < t).reduce((s, i) => s + i.amount, 0)),
    close_rate: inspected.length ? Math.round(100 * inspected.filter(p => p.signed_at).length / inspected.length) / 100 : 0
  };
}
