// The demo company's seeded feedback (development/demo-history/feedback.ts) as the Responses API returns it, for
// browser tests and screenshots of the Responses tab. Run with tsx: plans the demo history relative to `now`, keeps
// what the seed would write, and shapes it like feedbackRequestSummary. Projects have no title here beyond the plan's.
import { planDemoHistory } from '../../development/demo-history/plan.ts';
import { feedbackOutcome, feedbackPlans } from '../../development/demo-history/feedback.ts';

export function demoFeedbackRequests(now = Date.now()) {
  const addresses = Array.from({ length: 397 }, (_, i) => ({ key: `cin-${i}`, address: `${100 + i * 7} ${['Maple', 'Oak', 'Ridge', 'Willow', 'Hillcrest', 'Cedar'][i % 6]} ${['St', 'Ave', 'Dr', 'Ln'][i % 4]}, Cincinnati, OH 45248, USA`, city: 'Cincinnati', squares: 18 + (i % 25) }));
  const plans = feedbackPlans(planDemoHistory({ now, addresses }), now);
  const reps = ['Derek', 'Sam', 'Jasmine'];
  const requests = plans.map((plan, i) => {
    const outcome = feedbackOutcome(plan, now, { rep: plan.kind === 'repair' ? '' : reps[plan.rep % 3] });
    if (!outcome) return null;
    const scope = plan.kind === 'repair' ? 'Roof repair' : plan.trades.length === 1 ? { roofing: 'Roof replacement', gutters: 'Gutters', siding: 'Siding' }[plan.trades[0]] : plan.trades.map(t => ({ roofing: 'Roof', gutters: 'gutters', siding: 'siding' })[t]).join(' + ');
    return {
      id: `feedback_${i}`, project_id: `project_${plan.key}`, project_title: `${plan.customer.last} — ${scope}`,
      status: outcome.rated_at ? 'rated' : outcome.opened_at ? 'opened' : 'sent',
      contact: { name: `${plan.customer.first} ${plan.customer.last}`, phone: plan.customer.phone, email: plan.customer.email },
      rating: outcome.rating, rating_scale: outcome.rating ? 5 : 0, comment: outcome.comment,
      sends: outcome.channels.map(channel => ({ channel, at: outcome.requested_at })), destination_clicks: outcome.clicks,
      last_sent_at: outcome.requested_at, opened_at: outcome.opened_at || '', rated_at: outcome.rated_at || '', created_at: outcome.requested_at
    };
  }).filter(Boolean);
  const rated = requests.filter(r => r.rating > 0);
  return {
    requests,
    totals: { sent: requests.length, rated: rated.length, average_rating: Math.round(rated.reduce((n, r) => n + r.rating, 0) / rated.length * 100) / 100, review_clicks: requests.reduce((n, r) => n + r.destination_clicks.length, 0) }
  };
}
