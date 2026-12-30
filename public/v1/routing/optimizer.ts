/* Who goes to which visit on one day, when the times are already promised.
 *
 * N stops with fixed times and places, M subjects (people, crews). Decide who takes each stop so nobody is in two
 * places at once, every drive fits its gap and every stop is inside its subject's working time, with the least driving.
 * Because start times are fixed a subject's order is fully determined by time: this is an assignment problem with
 * interval and travel feasibility, not a TSP.
 *
 * It starts from the day as it is. A stop keeps its subject unless moving it seats a stop nobody had, resolves a clash,
 * or saves more driving than `changeMinutes`; with nothing to gain it changes nothing. Driving counts between stops only
 * (nobody's starting point is known), so someone with an empty day would look free: `callInMinutes` is what sending
 * them out at all costs. Two starts are tried (the day as it is, and an empty day filled by regret-2 insertion), each
 * improved by relocating and swapping, and the better one wins. A stop nobody can take stays with whoever has it, and
 * keeps blocking them.
 *
 * Deterministic and pure: no storage, no event types, no clock. The caller decides which stops and subjects take part
 * and what "travel minutes" means.
 */

export type RoutingStop = {
  id: string;
  start_ms: number;
  end_ms: number;
  /** Who has it now. */
  subject_id?: string;
  /** Stays with `subject_id` whatever happens (locked, no known place, started, an all-day job). */
  fixed?: boolean;
  /** Who may take it. Left out: anyone. */
  subject_ids?: ReadonlySet<string>;
};

export type RoutingSubject = {
  id: string;
  /** When they can work, as [from, until) in ms. Left out: all day. */
  available?: ReadonlyArray<readonly [number, number]>;
  /** Takes nothing new: only here because their work blocks someone (a crew somebody on the list belongs to). */
  closed?: boolean;
  /** Subjects made of the same people (a crew and its members): never two places at once between them either. */
  shares_with?: readonly string[];
};

export type TravelMinutesFn = (fromStopId: string, toStopId: string) => number;

export type RouteLeg = {
  from_stop_id: string;
  to_stop_id: string;
  travel_minutes: number;
  /** What is left between arriving and the next start. Negative: they cannot make it. */
  slack_minutes: number;
};
export type SubjectRoute = { subject_id: string; stop_ids: string[]; legs: RouteLeg[]; travel_minutes: number };

export type OptimizeResult = {
  routes: SubjectRoute[];
  changes: Array<{ stop_id: string; from: string; to: string }>;
  /** Nobody could take it. `subject_id` is who still has it, empty when nobody does. */
  unplaced: Array<{ stop_id: string; subject_id: string }>;
  total_travel_minutes: number;
};

/* Places in a day looked at before the best answer so far is given, so a huge day never holds the server. */
const MAX_CHECKS = 4_000_000;
const EPSILON = 1e-9;

const chrono = (a: RoutingStop, b: RoutingStop) => a.start_ms - b.start_ms || a.end_ms - b.end_ms || a.id.localeCompare(b.id);
const overlaps = (a: RoutingStop, b: RoutingStop) => a.start_ms < b.end_ms && b.start_ms < a.end_ms;

export function optimizeRoutes(stopsInput: RoutingStop[], subjectsInput: RoutingSubject[], travelMinutes: TravelMinutesFn, options: { slackMinutes?: number; changeMinutes?: number; callInMinutes?: number } = {}): OptimizeResult {
  const slack = Math.max(0, Number(options.slackMinutes) || 0);
  const changeCost = Math.max(0, Number(options.changeMinutes) || 0);
  const callInCost = Math.max(0, Number(options.callInMinutes) || 0);
  const subjects = subjectsInput.filter((subject) => subject.id);
  const subjectIndex = new Map(subjects.map((subject, index) => [subject.id, index]));
  const shares = subjects.map((subject) => (subject.shares_with || []).map((id) => subjectIndex.get(id)).filter((index): index is number => index !== undefined));
  /** Stops and subjects are their index from here on; a lower stop index is an earlier stop. */
  const stops = stopsInput.filter((stop) => stop.id && Number.isFinite(stop.start_ms) && Number.isFinite(stop.end_ms)).sort(chrono);
  const holder = stops.map((stop) => (stop.subject_id ? subjectIndex.get(stop.subject_id) ?? -1 : -1));
  /** Someone with nothing that day costs a drive out and back; nobody is charged for a day they already have. */
  const idle = subjects.map((_, who) => !holder.includes(who));
  const minutes = new Float64Array(stops.length * stops.length).fill(Number.NaN);
  const travel = (from: number, to: number) => {
    if (from < 0 || to < 0) return 0;
    const at = from * stops.length + to;
    if (Number.isNaN(minutes[at]!)) minutes[at] = travelMinutes(stops[from]!.id, stops[to]!.id);
    return minutes[at]!;
  };
  /** Whether a subject may have a stop at all: allowed, and inside their working time. */
  const allowed = subjects.map((subject, who) => stops.map((stop, index) => (holder[index] === who || (!subject.closed && (!stop.subject_ids || stop.subject_ids.has(subject.id))))
    && (!subject.available || subject.available.some(([from, until]) => from <= stop.start_ms && stop.end_ms <= until))));
  let checks = 0;

  type Plan = { routes: number[][]; unplaced: number[]; cost: number };
  type Join = { fits: boolean; cost: number };

  /**
   * What `stop` would do in this subject's day, with `skip` taken out of it: whether it clashes with anything (what
   * already clashes there is not this stop's concern), and what it adds in driving, in calling someone in and in telling people of a change.
   */
  function join(routes: number[][], who: number, stop: number, skip = -1): Join {
    const route = routes[who]!, own = stops[stop]!;
    let before = -1, after = -1, lastEnd = -1, nextStart = -1, fits = allowed[who]![stop]!;
    checks += 1 + route.length;
    for (const other of route) {
      if (other === stop || other === skip) continue;
      const held = stops[other]!;
      if (overlaps(own, held)) fits = false;
      else if (held.end_ms <= own.start_ms) { if (lastEnd < 0 || held.end_ms > stops[lastEnd]!.end_ms) lastEnd = other; }
      else if (nextStart < 0) nextStart = other;
      if (other < stop) before = other;
      else if (after < 0) after = other;
    }
    if (fits && lastEnd >= 0) fits = (own.start_ms - stops[lastEnd]!.end_ms) / 60_000 >= travel(lastEnd, stop) + slack;
    if (fits && nextStart >= 0) fits = (stops[nextStart]!.start_ms - own.end_ms) / 60_000 >= travel(stop, nextStart) + slack;
    if (fits) for (const other of shares[who]!) if (routes[other]!.some((held) => held !== stop && held !== skip && overlaps(own, stops[held]!))) { fits = false; break; }
    return { fits, cost: travel(before, stop) + travel(stop, after) - (before >= 0 && after >= 0 ? travel(before, after) : 0)
      + (holder[stop]! >= 0 && holder[stop] !== who ? changeCost : 0) + (idle[who] && before < 0 && after < 0 ? callInCost : 0) };
  }

  function solve(fromToday: boolean, kept: ReadonlySet<number>): Plan {
    const limit = checks + MAX_CHECKS / 2;
    const routes: number[][] = subjects.map(() => []);
    const isFixed = stops.map((stop, index) => stop.fixed === true || kept.has(index));
    const pending = new Set<number>();
    const add = (who: number, stop: number) => { const route = routes[who]!; let at = route.length; while (at > 0 && route[at - 1]! > stop) at -= 1; route.splice(at, 0, stop); };
    const drop = (who: number, stop: number) => { routes[who]!.splice(routes[who]!.indexOf(stop), 1); };
    stops.forEach((_, stop) => { if (isFixed[stop] && holder[stop]! >= 0) add(holder[stop]!, stop); });
    stops.forEach((_, stop) => {
      if (isFixed[stop]) return;
      if (fromToday && holder[stop]! >= 0 && join(routes, holder[stop]!, stop).fits) add(holder[stop]!, stop);
      else pending.add(stop);
    });

    /* Regret-2: the stop that would lose most by waiting is seated first. Only the route that grew is looked at again. */
    const options = new Map<number, Array<Join | null>>();
    for (const stop of pending) options.set(stop, subjects.map((_, who) => (allowed[who]![stop] ? join(routes, who, stop) : null)));
    while (pending.size && checks < limit) {
      let chosen = -1, chosenWho = -1, chosenRegret = -1;
      for (const stop of pending) {
        let best = -1, bestCost = 0, second = Number.POSITIVE_INFINITY;
        const row = options.get(stop)!;
        for (let who = 0; who < subjects.length; who += 1) {
          const option = row[who];
          if (!option?.fits) continue;
          // Equal: whoever has it, then whoever has less to do.
          const tie = best >= 0 && Math.abs(option.cost - bestCost) <= EPSILON;
          if (best < 0 || option.cost < bestCost - EPSILON || (tie && best !== holder[stop] && (who === holder[stop] || routes[who]!.length < routes[best]!.length))) { if (best >= 0) second = Math.min(second, bestCost); best = who; bestCost = option.cost; }
          else second = Math.min(second, option.cost);
        }
        if (best < 0) continue;
        const regret = second === Number.POSITIVE_INFINITY ? Number.MAX_SAFE_INTEGER : second - bestCost;
        if (regret > chosenRegret) { chosen = stop; chosenWho = best; chosenRegret = regret; }
      }
      if (chosen < 0) break;
      pending.delete(chosen);
      add(chosenWho, chosen);
      for (const stop of pending) for (const who of [chosenWho, ...shares[chosenWho]!]) if (allowed[who]![stop]) options.get(stop)![who] = join(routes, who, stop);
    }

    /* Then sweep the day, taking every change that makes it better, until a whole sweep finds none. */
    const relocate = () => {
      let better = false;
      for (let from = 0; from < routes.length; from += 1) for (const stop of [...routes[from]!]) {
        if (isFixed[stop]) continue;
        let best = -1, bestCost = join(routes, from, stop).cost;
        for (let to = 0; to < routes.length; to += 1) {
          if (to === from || !allowed[to]![stop]) continue;
          const option = join(routes, to, stop);
          if (option.fits && option.cost < bestCost - EPSILON) { best = to; bestCost = option.cost; }
        }
        if (best >= 0) { drop(from, stop); add(best, stop); better = true; }
        if (checks > limit) return false;
      }
      return better;
    };
    /* A stop nobody could take: room may have opened, or someone can hand one of theirs on. Being visited outranks driving. */
    const seat = () => {
      let better = false;
      next: for (const stop of [...pending]) {
        for (let who = 0; who < routes.length; who += 1) if (allowed[who]![stop] && join(routes, who, stop).fits) { pending.delete(stop); add(who, stop); better = true; continue next; }
        for (let host = 0; host < routes.length; host += 1) {
          if (!allowed[host]![stop]) continue;
          for (const moved of [...routes[host]!]) {
            if (isFixed[moved] || !join(routes, host, stop, moved).fits) continue;
            drop(host, moved); add(host, stop);
            for (let other = 0; other < routes.length; other += 1) if (other !== host && allowed[other]![moved] && join(routes, other, moved).fits) { pending.delete(stop); add(other, moved); better = true; continue next; }
            drop(host, stop); add(host, moved);
            if (checks > limit) return false;
          }
        }
      }
      return better;
    };
    const swap = () => {
      let better = false;
      for (let a = 0; a < routes.length; a += 1) for (let b = a + 1; b < routes.length; b += 1) for (const stopA of [...routes[a]!]) {
        if (isFixed[stopA] || !allowed[b]![stopA]) continue;
        const nowA = join(routes, a, stopA).cost;
        for (const stopB of [...routes[b]!]) {
          if (isFixed[stopB] || !allowed[a]![stopB]) continue;
          const intoB = join(routes, b, stopA, stopB), intoA = join(routes, a, stopB, stopA);
          if (!intoA.fits || !intoB.fits || intoA.cost + intoB.cost >= nowA + join(routes, b, stopB).cost - EPSILON) continue;
          drop(a, stopA); drop(b, stopB); add(a, stopB); add(b, stopA);
          better = true;
          break;
        }
        if (checks > limit) return false;
      }
      return better;
    };
    while (checks < limit && (relocate() || seat() || swap()));

    let cost = 0;
    routes.forEach((route, who) => { if (idle[who] && route.length) cost += callInCost; });
    routes.forEach((route, who) => route.forEach((stop, index) => { cost += (index ? travel(route[index - 1]!, stop) : 0) + (holder[stop]! >= 0 && holder[stop] !== who ? changeCost : 0); }));
    return { routes, unplaced: [...pending], cost };
  }

  /* A stop nobody can take stays where it is and still blocks its person, so the day is worked out again around it. */
  const kept = new Set<number>();
  let plan: Plan;
  for (let round = 1; ; round += 1) {
    const today = solve(true, kept), fresh = solve(false, kept);
    plan = fresh.unplaced.length < today.unplaced.length || (fresh.unplaced.length === today.unplaced.length && fresh.cost < today.cost - EPSILON) ? fresh : today;
    const stuck = plan.unplaced.filter((stop) => holder[stop]! >= 0);
    if (!stuck.length) break;
    stuck.forEach((stop) => kept.add(stop));
    // A day that keeps coming apart: everyone keeps what they have, and only the rest is shared out.
    if (round === 6) holder.forEach((who, stop) => { if (who >= 0) kept.add(stop); });
  }

  const after = new Map<number, number>();
  const routes = subjects.map((subject, who): SubjectRoute => {
    const route = plan.routes[who]!;
    route.forEach((stop) => after.set(stop, who));
    const legs = route.slice(1).map((stop, index): RouteLeg => {
      const previous = route[index]!, took = travel(previous, stop);
      return { from_stop_id: stops[previous]!.id, to_stop_id: stops[stop]!.id, travel_minutes: took, slack_minutes: Math.round((stops[stop]!.start_ms - stops[previous]!.end_ms) / 60_000 - took) };
    });
    return { subject_id: subject.id, stop_ids: route.map((stop) => stops[stop]!.id), legs, travel_minutes: legs.reduce((sum, leg) => sum + leg.travel_minutes, 0) };
  });
  const nameOf = (who: number) => subjects[who]?.id || "";
  return {
    routes,
    changes: stops.flatMap((stop, index) => (after.has(index) && after.get(index) !== holder[index] ? [{ stop_id: stop.id, from: nameOf(holder[index]!), to: nameOf(after.get(index)!) }] : [])),
    unplaced: stops.flatMap((stop, index) => (!stop.fixed && (kept.has(index) || !after.has(index)) ? [{ stop_id: stop.id, subject_id: nameOf(holder[index]!) }] : [])),
    total_travel_minutes: routes.reduce((sum, route) => sum + route.travel_minutes, 0)
  };
}

/* Straight-line distance in kilometers between two coordinates. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number) {
  const toRad = (value: number) => (value * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(a)));
}
