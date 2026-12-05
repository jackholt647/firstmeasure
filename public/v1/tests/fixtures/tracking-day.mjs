// A realistic seeded day of assignee location tracking, in the shape of
// GET /v1/.../payroll/tracking/day (side-session contract, 2026-12-04). Deterministic: the same payload every run.
// Two groups, five people: a group clocks in together at the shop and drives to a roof; one member peels off to a
// supplier and buys materials (receipt) and comes back; one member has background location denied (foreground only,
// so long gaps); one has no app at all; the other group's member works two projects with the phone off for 30 minutes.
// `node public/v1/tests/fixtures/tracking-day.mjs > public/v1/tests/fixtures/tracking-day.json` rewrites the JSON.

const DATE = '2026-12-04';
const OFFSET = '-05:00';
const at = (hhmm) => new Date(`${DATE}T${hhmm}:00${OFFSET}`).getTime();
const iso = (hhmm) => new Date(at(hhmm)).toISOString();

// A small deterministic random, so paths jitter the same way every run.
let seed = 7;
const rand = () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const jitter = (m) => (rand() - 0.5) * 2 * m / 111320;

const SHOP = { lat:35.77960, lng:-78.63820 };
const P1 = { lat:35.82500, lng:-78.69000 };
const P2 = { lat:35.74000, lng:-78.58000 };
const P3 = { lat:35.87000, lng:-78.62000 };
const DEPOT = { lat:35.81200, lng:-78.70500 };

const round = (v) => Math.round(v * 1e6) / 1e6;
// Road-like route: along a few grid legs between a and b, `n` points evenly in time.
function route(a, b, start, end, { legs = 3, every = 15, noise = 4 } = {}){
  const corners = [a];
  for (let i = 1; i < legs; i++) {
    const f = i / legs;
    const prev = corners[corners.length - 1];
    corners.push(i % 2 ? { lat:prev.lat, lng:a.lng + (b.lng - a.lng) * f + jitter(250) } : { lat:a.lat + (b.lat - a.lat) * f + jitter(250), lng:prev.lng });
  }
  corners.push({ lat:b.lat, lng:corners[corners.length - 1].lng });
  corners.push(b);
  const lengths = corners.slice(1).map((c, i) => Math.hypot(c.lat - corners[i].lat, c.lng - corners[i].lng));
  const total = lengths.reduce((s, l) => s + l, 0) || 1;
  const count = Math.max(2, Math.round((end - start) / 1000 / every));
  const points = [];
  for (let k = 0; k <= count; k++) {
    let d = (k / count) * total, i = 0;
    while (i < lengths.length - 1 && d > lengths[i]) { d -= lengths[i]; i++; }
    const f = lengths[i] ? Math.min(1, d / lengths[i]) : 0;
    const p = corners[i], q = corners[i + 1];
    points.push([round(p.lat + (q.lat - p.lat) * f + (k && k < count ? jitter(noise) : 0)), round(p.lng + (q.lng - p.lng) * f + (k && k < count ? jitter(noise) : 0)), Math.round(start + (end - start) * k / count)]);
  }
  return points;
}
// Few readings in a straight line (what the server leaves `straight`).
function straight(a, b, start, end, n = 3){
  return Array.from({ length:n + 1 }, (_, k) => [round(a.lat + (b.lat - a.lat) * k / n + (k && k < n ? jitter(30) : 0)), round(a.lng + (b.lng - a.lng) * k / n + (k && k < n ? jitter(30) : 0)), Math.round(start + (end - start) * k / n)]);
}
function still(p, start, end, every = 300, radius = 18){
  const count = Math.max(1, Math.round((end - start) / 1000 / every));
  return Array.from({ length:count + 1 }, (_, k) => [round(p.lat + jitter(radius)), round(p.lng + jitter(radius)), Math.round(start + (end - start) * k / count)]);
}
const seg = (kind, method, start, end, path) => ({ kind, method, start:iso(start), end:iso(end), path });
const metersOf = (segments) => {
  let m = 0;
  for (const s of segments) if (s.kind !== 'still' && s.kind !== 'gap') for (let i = 1; i < s.path.length; i++) {
    const [a, b] = [s.path[i - 1], s.path[i]];
    const dy = (b[0] - a[0]) * 111320, dx = (b[1] - a[1]) * 111320 * Math.cos(a[0] * Math.PI / 180);
    m += Math.hypot(dx, dy);
  }
  return Math.round(m);
};
const movingOf = (segments) => segments.filter((s) => s.kind === 'drive' || s.kind === 'walk').reduce((sum, s) => sum + (Date.parse(s.end) - Date.parse(s.start)) / 1000, 0);
function track(segments, raw){
  const kept = segments.filter((s) => s.kind !== 'gap').reduce((n, s) => n + s.path.length, 0);
  return { distance_m:metersOf(segments), moving_s:movingOf(segments), raw_points:raw || Math.round(kept * 1.27), kept_points:kept, segments };
}
const stop = (id, p, arrived, left, place, radius = 40) => ({ id, lat:p.lat, lng:p.lng, radius_m:radius, arrived_at:iso(arrived), left_at:iso(left), duration_s:(at(left) - at(arrived)) / 1000, place });
const ev = (id, kind, hhmm, p, extra = {}) => ({ id, kind, at:iso(hhmm), lat:p ? round(p.lat + jitter(6)) : null, lng:p ? round(p.lng + jitter(6)) : null, acc:p ? (extra.acc ?? 8) : null, located:p ? 'device' : 'none', label:'', ...extra });
const shop = { kind:'home_base', label:'Shop' };
const proj = (id, label) => ({ kind:'project', project_id:id, label });

// ---- Ana: the group's lead, a plain day ---------------------------------------------------------------------
const anaSegments = [
  seg('still', 'smoothed', '07:02', '07:06', still(SHOP, at('07:02'), at('07:06'), 60)),
  seg('drive', 'roads', '07:06', '07:26', route(SHOP, P1, at('07:06'), at('07:26'))),
  seg('still', 'smoothed', '07:26', '15:30', still(P1, at('07:26'), at('15:30'))),
  seg('drive', 'roads', '15:30', '15:52', route(P1, SHOP, at('15:30'), at('15:52'))),
  seg('still', 'smoothed', '15:52', '16:01', still(SHOP, at('15:52'), at('16:01'), 60))
];
const ana = {
  user_id:'u_ana', name:'Ana Lopez', initials:'AL', group_id:'g_roof', color:'#1d4ed8', group_color:'#2563eb', branch_id:'b_raleigh',
  app:{ installed:true, platform:'android', version:'1.0.10', last_seen_at:iso('16:01') },
  permission:{ current:'ok', timeline:[{ at:iso('07:02'), state:'ok', detail:{ foreground:'granted', background:'granted', precise:true } }] },
  shifts:[{ id:'time_shift_ana_1204', clocked_in_at:iso('07:02'), clocked_out_at:iso('16:01'), breaks:[{ start:iso('12:00'), end:iso('12:30') }] }],
  track:track(anaSegments),
  stops:[stop('st_ana_1', SHOP, '07:02', '07:06', shop), stop('st_ana_2', P1, '07:26', '15:30', proj('p_maple', '14 Maple St'), 60), stop('st_ana_3', SHOP, '15:52', '16:01', shop)],
  visits:[{ project_id:'p_maple', arrived_at:iso('07:26'), left_at:iso('15:30'), source:'geofence' }],
  events:[
    ev('e_ana_1', 'clock_in', '07:02', SHOP, { label:'Clocked in' }),
    ev('e_ana_2', 'visit_start', '07:26', P1, { label:'Arrived at 14 Maple St', project_id:'p_maple' }),
    ev('e_ana_3', 'checklist', '08:10', P1, { label:'Safety checklist done', project_id:'p_maple' }),
    ev('e_ana_4', 'photo', '09:42', P1, { label:'4 photos: tear-off', project_id:'p_maple' }),
    ev('e_ana_5', 'break_start', '12:00', P1, { label:'Started a break' }),
    ev('e_ana_6', 'break_end', '12:30', P1, { label:'Ended the break' }),
    ev('e_ana_7', 'task', '14:55', P1, { label:'Task done: dry-in', project_id:'p_maple' }),
    ev('e_ana_8', 'visit_stop', '15:30', P1, { label:'Left 14 Maple St', project_id:'p_maple' }),
    ev('e_ana_9', 'clock_out', '16:01', SHOP, { label:'Clocked out' })
  ],
  receipts:[]
};

// ---- Ben: same group, peels off to the supplier at 10:15 and comes back --------------------------------------
const benSegments = [
  seg('still', 'smoothed', '07:01', '07:06', still(SHOP, at('07:01'), at('07:06'), 60)),
  seg('drive', 'smoothed', '07:06', '07:26', route(SHOP, P1, at('07:06'), at('07:26'), { noise:6 })),
  seg('still', 'smoothed', '07:26', '10:15', still(P1, at('07:26'), at('10:15'))),
  seg('drive', 'smoothed', '10:15', '10:29', route(P1, DEPOT, at('10:15'), at('10:29'), { legs:2 })),
  seg('still', 'smoothed', '10:29', '10:52', still(DEPOT, at('10:29'), at('10:52'), 120)),
  seg('drive', 'straight', '10:52', '11:05', straight(DEPOT, P1, at('10:52'), at('11:05'), 3)),
  seg('still', 'smoothed', '11:05', '15:31', still(P1, at('11:05'), at('15:31'))),
  seg('drive', 'smoothed', '15:31', '15:53', route(P1, SHOP, at('15:31'), at('15:53'), { noise:6 })),
  seg('still', 'smoothed', '15:53', '16:00', still(SHOP, at('15:53'), at('16:00'), 60))
];
const ben = {
  user_id:'u_ben', name:'Ben Carter', initials:'BC', group_id:'g_roof', color:'#3b82f6', group_color:'#2563eb', branch_id:'b_raleigh',
  app:{ installed:true, platform:'ios', version:'1.0.10', last_seen_at:iso('16:00') },
  permission:{ current:'ok', timeline:[{ at:iso('07:01'), state:'ok', detail:{ foreground:'granted', background:'granted', precise:true } }] },
  shifts:[{ id:'time_shift_ben_1204', clocked_in_at:iso('07:01'), clocked_out_at:iso('16:00'), breaks:[{ start:iso('12:05'), end:iso('12:35') }] }],
  track:track(benSegments),
  stops:[
    stop('st_ben_1', SHOP, '07:01', '07:06', shop),
    stop('st_ben_2', P1, '07:26', '10:15', proj('p_maple', '14 Maple St'), 60),
    stop('st_ben_3', DEPOT, '10:29', '10:52', { kind:'receipt', receipt_id:'rc_ben_1', label:'Home Depot' }, 50),
    stop('st_ben_4', P1, '11:05', '15:31', proj('p_maple', '14 Maple St'), 60),
    stop('st_ben_5', SHOP, '15:53', '16:00', shop)
  ],
  visits:[{ project_id:'p_maple', arrived_at:iso('07:26'), left_at:iso('10:15'), source:'geofence' }, { project_id:'p_maple', arrived_at:iso('11:05'), left_at:iso('15:31'), source:'geofence' }],
  events:[
    ev('e_ben_1', 'clock_in', '07:01', SHOP, { label:'Clocked in' }),
    ev('e_ben_2', 'visit_start', '07:26', P1, { label:'Arrived at 14 Maple St', project_id:'p_maple' }),
    ev('e_ben_3', 'visit_stop', '10:15', P1, { label:'Left 14 Maple St', project_id:'p_maple' }),
    ev('e_ben_4', 'receipt', '10:42', DEPOT, { label:'Bought materials at Home Depot', acc:14, located:'breadcrumb', project_id:'p_maple', ref:{ type:'receipt', id:'rc_ben_1', url:null } }),
    ev('e_ben_5', 'visit_start', '11:05', P1, { label:'Arrived at 14 Maple St', project_id:'p_maple' }),
    ev('e_ben_6', 'break_start', '12:05', P1, { label:'Started a break' }),
    ev('e_ben_7', 'break_end', '12:35', P1, { label:'Ended the break' }),
    ev('e_ben_8', 'note', '13:20', P1, { label:'Note: rotten decking on the north side', project_id:'p_maple', located:'breadcrumb', acc:22, offset_s:140 }),
    ev('e_ben_9', 'visit_stop', '15:31', P1, { label:'Left 14 Maple St', project_id:'p_maple' }),
    ev('e_ben_10', 'clock_out', '16:00', SHOP, { label:'Clocked out' })
  ],
  receipts:[{ id:'rc_ben_1', at:iso('10:42'), vendor:'Home Depot', total_cents:18420, lat:DEPOT.lat, lng:DEPOT.lng, stop_id:'st_ben_3', time_from:'printed', currency:'USD', project_id:'p_maple', url:null }]
};

// ---- Carla: background location denied, so only while the app is open --------------------------------------
const carlaSegments = [
  seg('drive', 'straight', '07:06', '07:13', straight(SHOP, { lat:35.80100, lng:-78.66400 }, at('07:06'), at('07:13'), 4)),
  seg('gap', 'straight', '07:13', '11:32', [[35.80100, -78.66400, at('07:13')], [round(P1.lat + 0.0002), round(P1.lng - 0.0001), at('11:32')]]),
  seg('still', 'smoothed', '11:32', '11:46', still(P1, at('11:32'), at('11:46'), 60)),
  seg('gap', 'straight', '11:46', '15:54', [[round(P1.lat), round(P1.lng), at('11:46')], [round(P1.lat - 0.0001), round(P1.lng + 0.0002), at('15:54')]])
];
const carla = {
  user_id:'u_carla', name:'Carla Diaz', initials:'CD', group_id:'g_roof', color:'#60a5fa', group_color:'#2563eb', branch_id:'b_raleigh',
  app:{ installed:true, platform:'android', version:'1.0.9', last_seen_at:iso('15:54') },
  permission:{ current:'foreground_only', timeline:[
    { at:iso('07:00'), state:'ok', detail:{ foreground:'granted', background:'granted', precise:true } },
    { at:iso('07:13'), state:'foreground_only', detail:{ foreground:'granted', background:'denied', precise:true } }
  ] },
  shifts:[{ id:'time_shift_carla_1204', clocked_in_at:iso('07:00'), clocked_out_at:iso('15:54'), breaks:[] }],
  track:track(carlaSegments, 61),
  stops:[stop('st_carla_1', P1, '11:32', '11:46', proj('p_maple', '14 Maple St'), 60)],
  visits:[{ project_id:'p_maple', arrived_at:iso('11:32'), left_at:iso('15:54'), source:'clock' }],
  events:[
    ev('e_carla_1', 'clock_in', '07:00', SHOP, { label:'Clocked in', acc:11 }),
    ev('e_carla_2', 'permission', '07:13', { lat:35.80100, lng:-78.66400 }, { label:'Background location denied', located:'breadcrumb', acc:35 }),
    ev('e_carla_3', 'photo', '11:40', P1, { label:'2 photos: flashing', project_id:'p_maple' }),
    { id:'e_carla_4', kind:'clock_out', at:iso('15:54'), lat:P1.lat, lng:P1.lng, acc:150, located:'project', label:'Clocked out', project_id:'p_maple' }
  ],
  receipts:[]
};

// ---- Dev: the other group, two projects, phone off for half an hour -----------------------------------------
const devSegments = [
  seg('still', 'smoothed', '07:30', '07:35', still(SHOP, at('07:30'), at('07:35'), 60)),
  seg('drive', 'roads', '07:35', '07:55', route(SHOP, P2, at('07:35'), at('07:55'))),
  seg('still', 'smoothed', '07:55', '11:00', still(P2, at('07:55'), at('11:00'))),
  seg('drive', 'roads', '11:00', '11:27', route(P2, P3, at('11:00'), at('11:27'), { legs:4 })),
  seg('still', 'smoothed', '11:27', '13:10', still(P3, at('11:27'), at('13:10'))),
  seg('gap', 'straight', '13:10', '13:41', [[round(P3.lat), round(P3.lng), at('13:10')], [round(P3.lat + 0.0001), round(P3.lng), at('13:41')]]),
  seg('still', 'smoothed', '13:41', '15:00', still(P3, at('13:41'), at('15:00'))),
  seg('drive', 'roads', '15:00', '15:28', route(P3, SHOP, at('15:00'), at('15:28'))),
  seg('still', 'smoothed', '15:28', '15:35', still(SHOP, at('15:28'), at('15:35'), 60))
];
const dev = {
  user_id:'u_dev', name:'Dev Patel', initials:'DP', group_id:'g_gut', color:'#15803d', group_color:'#16a34a', branch_id:'b_raleigh',
  app:{ installed:true, platform:'android', version:'1.0.10', last_seen_at:iso('15:35') },
  permission:{ current:'ok', timeline:[
    { at:iso('07:30'), state:'ok', detail:{ foreground:'granted', background:'granted', precise:true } },
    { at:iso('13:10'), state:'services_off', detail:{ services_enabled:false } },
    { at:iso('13:41'), state:'ok', detail:{ services_enabled:true } }
  ] },
  shifts:[{ id:'time_shift_dev_1204', clocked_in_at:iso('07:30'), clocked_out_at:iso('15:35'), breaks:[{ start:iso('12:00'), end:iso('12:20') }] }],
  track:track(devSegments),
  stops:[
    stop('st_dev_1', SHOP, '07:30', '07:35', shop),
    stop('st_dev_2', P2, '07:55', '11:00', proj('p_oak', '22 Oak Rd'), 60),
    stop('st_dev_3', P3, '11:27', '15:00', proj('p_birch', '5 Birch Ln'), 60),
    stop('st_dev_4', SHOP, '15:28', '15:35', shop)
  ],
  visits:[{ project_id:'p_oak', arrived_at:iso('07:55'), left_at:iso('11:00'), source:'geofence' }, { project_id:'p_birch', arrived_at:iso('11:27'), left_at:iso('15:00'), source:'geofence' }],
  events:[
    ev('e_dev_1', 'clock_in', '07:30', SHOP, { label:'Clocked in' }),
    ev('e_dev_2', 'visit_start', '07:55', P2, { label:'Arrived at 22 Oak Rd', project_id:'p_oak' }),
    ev('e_dev_3', 'payment', '10:48', P2, { label:'Collected a payment: $1,250.00', project_id:'p_oak' }),
    ev('e_dev_4', 'visit_stop', '11:00', P2, { label:'Left 22 Oak Rd', project_id:'p_oak' }),
    ev('e_dev_5', 'visit_start', '11:27', P3, { label:'Arrived at 5 Birch Ln', project_id:'p_birch' }),
    ev('e_dev_6', 'break_start', '12:00', P3, { label:'Started a break' }),
    ev('e_dev_7', 'break_end', '12:20', P3, { label:'Ended the break' }),
    ev('e_dev_8', 'permission', '13:10', P3, { label:'Location services turned off', located:'breadcrumb', acc:12 }),
    ev('e_dev_9', 'permission', '13:41', P3, { label:'Location services back on' }),
    ev('e_dev_10', 'visit_stop', '15:00', P3, { label:'Left 5 Birch Ln', project_id:'p_birch' }),
    ev('e_dev_11', 'clock_out', '15:35', SHOP, { label:'Clocked out' })
  ],
  receipts:[]
};

// ---- Eli: no app; clocked in on the office tablet ------------------------------------------------------------
const eli = {
  user_id:'u_eli', name:'Eli Brooks', initials:'EB', group_id:'g_gut', color:'#4ade80', group_color:'#16a34a', branch_id:'b_raleigh',
  app:{ installed:false, platform:'', version:'', last_seen_at:null },
  permission:{ current:'no_app', timeline:[] },
  shifts:[{ id:'time_shift_eli_1204', clocked_in_at:iso('07:31'), clocked_out_at:iso('15:36'), breaks:[{ start:iso('12:00'), end:iso('12:30') }] }],
  track:{ distance_m:0, moving_s:0, raw_points:0, kept_points:0, segments:[] },
  stops:[],
  visits:[],
  events:[
    { id:'e_eli_1', kind:'clock_in', at:iso('07:31'), lat:null, lng:null, acc:null, located:'none', label:'Clocked in' },
    { id:'e_eli_2', kind:'photo', at:iso('09:15'), lat:P2.lat, lng:P2.lng, acc:150, located:'project', label:'3 photos: gutters before', project_id:'p_oak' },
    { id:'e_eli_3', kind:'clock_out', at:iso('15:36'), lat:null, lng:null, acc:null, located:'none', label:'Clocked out' }
  ],
  receipts:[]
};

export const trackingDay = {
  ok:true, date:DATE, timezone:'America/New_York',
  terms:{ group:'Crew', groups:'Crews' },
  tracking:{ enabled:true, retention_days:90, geofence_m:150, road_snapping:{ provider:'google_roads', state:'on' } },
  groups:[
    { id:'g_roof', name:'Roofing A', color:'#2563eb', type_id:'gt_crew', member_user_ids:['u_ana', 'u_ben', 'u_carla'], branch_ids:['b_raleigh'] },
    { id:'g_gut', name:'Gutters', color:'#16a34a', type_id:'gt_crew', member_user_ids:['u_dev', 'u_eli'], branch_ids:['b_raleigh'] }
  ],
  branches:[{ id:'b_raleigh', name:'Raleigh' }, { id:'b_durham', name:'Durham' }],
  projects:[
    { id:'p_maple', title:'14 Maple St', address:'14 Maple St, Raleigh, NC', lat:P1.lat, lng:P1.lng, geofence_m:150, assigned_user_ids:['u_ana', 'u_ben', 'u_carla'], branch_id:'b_raleigh', url:null },
    { id:'p_oak', title:'22 Oak Rd', address:'22 Oak Rd, Raleigh, NC', lat:P2.lat, lng:P2.lng, geofence_m:150, assigned_user_ids:['u_dev', 'u_eli'], branch_id:'b_raleigh', url:null },
    { id:'p_birch', title:'5 Birch Ln', address:'5 Birch Ln, Raleigh, NC', lat:P3.lat, lng:P3.lng, geofence_m:120, assigned_user_ids:['u_dev', 'u_eli'], branch_id:'b_raleigh', url:null }
  ],
  people:[ana, ben, carla, dev, eli].map(asServed)
};

// What the server adds to every person (assignee-tracking/service.ts buildTrackingDay).
function asServed(person){
  const dropped = { u_ana:{ accuracy:3, speed:0 }, u_ben:{ accuracy:1, speed:1 }, u_carla:{ accuracy:6, speed:0 } }[person.user_id] || { accuracy:0, speed:0 };
  return { ...person, branch_ids:person.branch_id ? [person.branch_id] : [],
    shifts:person.shifts.map((shift) => ({ ...shift, active:!shift.clocked_out_at, project_id:shift.project_id || '', focus:false })),
    track:{ ...person.track, dropped } };
}

if (String(process.argv[1] || '').replaceAll('\\', '/').endsWith('tests/fixtures/tracking-day.mjs')) {
  process.stdout.write(`${JSON.stringify(trackingDay, null, 1)}\n`);
}
