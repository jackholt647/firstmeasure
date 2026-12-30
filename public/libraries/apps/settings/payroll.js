/* public/libraries/apps/settings/payroll.js
 *
 * Payroll's settings (GP-743). Four places: who is paid what (`who`), the pay plans, rules and splits it comes from
 * (`plans`), the pay schedules (`days`), and pay run approval, overtime and forgotten clock-outs (`hours`). Opening
 * something slides its editor in, with what a change does to real people worked out beside it as it is typed.
 *
 *   FirstMatePayrollSettings.mount(host, options) -> { refresh(), destroy(), unsaved(), discard(anchor), show(at), fill(draft), context() }
 *     orgId, branchId, showToast(title, message, ok), onBack
 *     embedded     inside something that already names the page (Payroll's settings window, a widget)
 *     routed       the page's route holds the open schedule (settingsEntity); off in a window, where `scheduleId` opens one
 *     at           what to open with: a place, or `schedule:<id>`, `plan:<id>`, `rule:<id>`, `split:<id>`, `pay:<type>:<id>`
 *     onPlace      told what is on screen when that changes: { at, name }
 *   FirstMatePayrollSettings.open(body, options) -> the same, with the assistant beside them where the person has it: they
 *     are the one widget of the agentic flow `payroll_settings` (config library flow_template; docs/architecture/flows.md).
 *     The assistant works them: its payroll_settings_fill opens a place or an editor and fills it in, unsaved (`fill`).
 *   payDates(recurrence, from, through), describeRecurrence(recurrence), scheduleChoicesFrom(existing, picked, from)
 *
 * Built from Payroll's shared pieces (payroll/core.js); every formula, input and limit waits behind Advanced.
 */
(function(root){
  'use strict';
  const APP = root.__APP || {};
  // Payroll's shared pieces, taken when settings are mounted: this file may load before them.
  let core = null;
  const fill = (words, values) => String(words ?? '').replace(/\{(\w+)\}/g, (match, name) => (values?.[name] != null ? String(values[name]) : match));
  const t = (key, fallback, values) => { const readable = fill(fallback, values); return globalThis.PlatformLanguage?.text?.('payroll', key, readable, values) ?? readable; };
  const tip = (words) => (words ? ` data-fm-tooltip="${esc(words)}"` : '');
  // Kinds of earning, parameter types and periods are published by the server (payroll.pay_rule_vocabulary, with
  // their labels) and filled in when the vocabulary loads. Until then only the catch-all is offered.
  let EARNING_KINDS = [['*', 'All earnings']];
  let PAY_RULE_KINDS = [];
  // What every kind is called, offered or not: a kind switched off (commission, piece rate) is no longer offered, but a
  // rule or schedule choice that already uses it is still shown by its name and kept as it is.
  let EARNING_KIND_LABELS = {};
  let PAY_PERIODS = [];
  let PARAMETER_TYPES = [];
  // Weekday and month names in the reader's language. 2023 began on a Sunday.
  const dateName = (date, options) => new Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { timeZone:'UTC', ...options }).format(date);
  const weekdayName = (day, style = 'long') => dateName(new Date(Date.UTC(2023, 0, 1 + Number(day))), { weekday:style });
  const monthName = (month, style = 'long') => dateName(new Date(Date.UTC(2023, Number(month), 1)), { month:style });
  const SEVEN = [0, 1, 2, 3, 4, 5, 6];
  const COMMON_TIMEZONES = [
    'America/Los_Angeles', 'America/Denver', 'America/Phoenix', 'America/Chicago',
    'America/New_York', 'America/Anchorage', 'Pacific/Honolulu', 'UTC'
  ];
  const CADENCE_KEYS = ['frequency', 'interval', 'weekday', 'weekdays', 'day', 'days', 'nth_weekdays', 'months', 'adjust', 'anchor_date'];
  const CADENCE_UNITS = ['day', 'week', 'month', 'quarter', 'year'];
  const WEEKEND_ADJUSTMENTS = [['none'], ['previous_weekday'], ['next_weekday']];
  const POSITIONS = [1, 2, 3, 4, 5, -1, -2, -3, -4, -5];
  // What happens to a change in an earning after part of it has been in a pay run (schedule metadata.correction_policy).
  const CORRECTION_CHOICES = { increase:[['next_run'], ['off_cycle'], ['hold']], decrease:[['hold'], ['next_run'], ['off_cycle']] };
  const CORRECTION_DEFAULTS = { increase:'next_run', decrease:'hold' };
  // The shared condition operators and the collections a rule can select from are published by the server
  // (payroll.pay_rule_vocabulary and payroll.pay_rule_sources) and loaded with the rules; no copy is kept here.
  // An operator is [id, label, the kind of value it takes].
  let CONDITION_OPERATORS = [];
  let PAY_SOURCES = [];
  const humanized = (id) => String(id || '').replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());
  function applyVocabulary(vocabulary){
    if (!vocabulary || typeof vocabulary !== 'object') return;
    const labels = vocabulary.labels && typeof vocabulary.labels === 'object' ? vocabulary.labels : {};
    const named = (ids, group) => (Array.isArray(ids) ? ids : []).map((id) => [String(id), String(labels[group]?.[id] || humanized(id))]);
    if (labels.earning_kinds && typeof labels.earning_kinds === 'object') EARNING_KIND_LABELS = { ...labels.earning_kinds };
    if (Array.isArray(vocabulary.schedule_earning_kinds)) EARNING_KINDS = named(vocabulary.schedule_earning_kinds, 'earning_kinds');
    if (Array.isArray(vocabulary.earning_kinds)) PAY_RULE_KINDS = named(vocabulary.earning_kinds, 'earning_kinds');
    if (Array.isArray(vocabulary.periods)) PAY_PERIODS = named(vocabulary.periods, 'periods');
    if (Array.isArray(vocabulary.parameter_types)) PARAMETER_TYPES = named(vocabulary.parameter_types, 'parameter_types');
    if (Array.isArray(vocabulary.operators)) CONDITION_OPERATORS = vocabulary.operators.map((operator) => [text(operator?.id), text(operator?.label, operator?.id), text(operator?.value, 'one')]).filter(([id]) => id);
  }
  let mountSequence = 0;
  // Who is paid what, as last read: opened again, the page is there at once and then brought up to date.
  const overviews = new Map();

  const esc =(value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'
  }[char]));
  const text = (...values) => {
    for (const value of values) {
      const result = String(value ?? '').trim();
      if (result) return result;
    }
    return '';
  };
  const object = (value) => value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const array = (value) => Array.isArray(value) ? value : [];
  const rows = (value, ...keys) => {
    for (const key of keys) {
      if (Array.isArray(value?.[key])) return value[key];
    }
    return Array.isArray(value) ? value : [];
  };
  const localToday = () => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  };
  function parseDay(value){
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(value).slice(0, 10));
    if (!match) return null;
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
    return Number.isFinite(date.getTime()) ? date : null;
  }
  const dayKey = (date) => date.toISOString().slice(0, 10);
  const addDays = (date, days) => {
    const next = new Date(date.getTime());
    next.setUTCDate(next.getUTCDate() + days);
    return next;
  };
  function formatDay(value, options){
    const date = parseDay(value);
    if (!date) return text(value);
    try {
      return new Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { timeZone:'UTC', ...(options || { month:'short', day:'numeric', year:'numeric' }) }).format(date);
    } catch(e) { return text(value); }
  }
  /* 1st, 2nd, 3rd: the ending a number takes, as the reader's language counts. */
  function ordinal(value){
    const n = Math.abs(Math.trunc(Number(value) || 0)), tail = n % 100;
    const ending = tail >= 11 && tail <= 13 ? 0 : n % 10;
    return ending === 1 ? t('cfg_nth_st', '{n}st', { n }) : ending === 2 ? t('cfg_nth_nd', '{n}nd', { n }) : ending === 3 ? t('cfg_nth_rd', '{n}rd', { n }) : t('cfg_nth_th', '{n}th', { n });
  }
  const joinList = (items) => items.length <= 1 ? text(items[0]) : t('cfg_list_and', '{list} and {last}', { list:items.slice(0, -1).join(', '), last:items[items.length - 1] });
  const uniqueNumbers = (value, min, max) => [...new Set(array(value).map((entry) => Math.trunc(Number(entry))).filter((entry) => Number.isFinite(entry) && entry >= min && entry <= max))];
  const monthDayOrder = (day) => day > 0 ? day : 100 + day;
  const monthDayLabel = (day) => day > 0 ? t('cfg_the_day', 'the {nth}', { nth:ordinal(day) }) : day === -1 ? t('cfg_the_last_day', 'the last day') : t('cfg_the_day_to_last', 'the {nth} to last day', { nth:ordinal(day) });
  const positionName = (nth) => nth > 0 ? ordinal(nth) : nth === -1 ? t('cfg_last', 'last') : t('cfg_nth_to_last', '{nth} to last', { nth:ordinal(nth) });
  const positionLabel = (position) => t('cfg_the_weekday', 'the {nth} {weekday}', { nth:positionName(position.nth), weekday:weekdayName(position.weekday) });
  const optionsMarkup = (entries, selected) => entries.map(([value, label]) => `<option value="${esc(value)}" ${String(value) === String(selected) ? 'selected' : ''}>${esc(label)}</option>`).join('');
  const clampNumber = (value, min, max, fallback = min) => {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  };
  const lowerFirst = (words) => words.charAt(0).toLowerCase() + words.slice(1);

  // Everything goes through PayrollAPI, which Payroll loads with this file.
  function payrollClient(orgId){
    const call = (read) => { const api = root.PayrollAPI; return api?.schedules && api?.pay ? Promise.resolve().then(() => read(api)) : Promise.reject(new Error('Payroll is not available here.')); };
    return {
      listSchedules:(options = {}) => call((api) => api.schedules.list(orgId, options)),
      createSchedule:(payload) => call((api) => api.schedules.create(orgId, payload)),
      updateSchedule:(scheduleId, payload) => call((api) => api.schedules.update(orgId, scheduleId, payload)),
      archiveSchedule:(scheduleId, revision) => call((api) => api.schedules.archive(orgId, scheduleId, revision)),
      // The organization's pay default: the pay rules everyone starts from and which schedule the company pays on.
      organizationDefault:() => call((api) => api.pay.default(orgId, { type:'organization', id:orgId })),
      saveDefault:(payload) => call((api) => api.pay.saveDefault(orgId, payload)),
      vocabulary:() => call((api) => typeof api.pay.vocabulary === 'function' ? api.pay.vocabulary(orgId) : null).catch(() => null),
      // Whether pay runs need approval (payroll.configuration settings, payroll.settings.save).
      settings:() => call((api) => api.published.read(orgId, 'configuration').then((value) => value?.settings || null)).catch(() => null),
      saveSettings:(payload) => call((api) => api.published.invoke(orgId, 'payroll.settings.save', payload)),
      // Commission and piece-rate pay are organization switches (payroll.payKinds.set, run as the person).
      setPayKinds:(payload) => call((api) => api.published.invoke(orgId, 'payroll.payKinds.set', payload)),
      // Who is paid what today, and what is missing (payroll.pay_overview); what a forgotten clock-out does (payroll.time_rules).
      overview:() => call((api) => api.published.read(orgId, 'pay_overview')),
      timeRules:() => call((api) => api.published.read(orgId, 'time_rules')).catch(() => null),
      saveTimeRules:(payload) => call((api) => api.published.invoke(orgId, 'payroll.timeRules.save', payload))
    };
  }

  // ---- Pay days: a recurrence, its dates and its words ----------------------------------------------------

  function payDates(recurrenceValue, fromValue, throughValue){
    const from = parseDay(fromValue);
    const through = parseDay(throughValue);
    if (!from || !through || from > through) return [];
    const recurrence = object(recurrenceValue);
    const frequency = text(recurrence.frequency);
    const numbers = (value) => array(value).map((entry) => Math.trunc(Number(entry))).filter(Number.isFinite);
    const daysBetween = (left, right) => Math.round((right.getTime() - left.getTime()) / 86400000);
    const anchor = parseDay(recurrence.anchor_date);
    const months = new Set(numbers(recurrence.months));
    const interval = Math.max(1, Math.trunc(Number(recurrence.interval || 0)) || (frequency === 'biweekly' ? 2 : 1));
    const adjust = text(recurrence.adjust);
    const start = addDays(from, -3);
    const end = addDays(through, 3);
    const dates = new Set();
    const add = (date) => {
      if (months.size && !months.has(date.getUTCMonth() + 1)) return;
      const weekday = date.getUTCDay();
      const moved = weekday !== 0 && weekday !== 6 ? date
        : adjust === 'previous_weekday' ? addDays(date, weekday === 6 ? -1 : -2)
          : adjust === 'next_weekday' ? addDays(date, weekday === 6 ? 2 : 1) : date;
      if (moved >= from && moved <= through) dates.add(dayKey(moved));
    };
    if (frequency === 'daily') {
      for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
        if (interval === 1 || (anchor && ((daysBetween(anchor, cursor) % interval) + interval) % interval === 0)) add(cursor);
      }
    } else if (frequency === 'weekly' || frequency === 'biweekly') {
      const weekdays = new Set(numbers(recurrence.weekdays).length ? numbers(recurrence.weekdays) : [Math.max(0, Math.min(6, Math.floor(Number(recurrence.weekday || 0))))]);
      const weekOf = (date) => addDays(date, -date.getUTCDay());
      const anchorWeek = anchor ? weekOf(anchor) : null;
      for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
        if (!weekdays.has(cursor.getUTCDay())) continue;
        const weeks = anchorWeek ? Math.round(daysBetween(anchorWeek, weekOf(cursor)) / 7) : 0;
        if (interval === 1 || !anchorWeek || ((weeks % interval) + interval) % interval === 0) add(cursor);
      }
    } else {
      const step = interval * (frequency === 'quarterly' ? 3 : frequency === 'yearly' ? 12 : 1);
      const anchorMonth = anchor ? anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() : 0;
      const positions = array(recurrence.nth_weekdays).map((entry) => ({ nth:Math.trunc(Number(object(entry).nth)), weekday:Math.trunc(Number(object(entry).weekday)) }))
        .filter((entry) => entry.nth && entry.weekday >= 0 && entry.weekday <= 6);
      const listed = numbers(recurrence.days).length ? numbers(recurrence.days) : recurrence.day !== undefined ? [Math.trunc(Number(recurrence.day))] : [];
      const days = [...new Set(listed.length || positions.length ? listed : frequency === 'semi_monthly' ? [1, 15] : [1])].filter((day) => day !== 0);
      const monthCursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
      const finalMonth = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
      for (; monthCursor <= finalMonth; monthCursor.setUTCMonth(monthCursor.getUTCMonth() + 1)) {
        const year = monthCursor.getUTCFullYear();
        const month = monthCursor.getUTCMonth();
        if (frequency === 'yearly') {
          const years = year - (anchor ? anchor.getUTCFullYear() : 0);
          if (((years % interval) + interval) % interval !== 0 || (!months.size && month !== (anchor ? anchor.getUTCMonth() : 0))) continue;
        } else {
          const index = year * 12 + month - anchorMonth;
          if (step > 1 && ((index % step) + step) % step !== 0) continue;
        }
        const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
        for (const day of days) add(new Date(Date.UTC(year, month, Math.max(1, Math.min(last, Math.floor(day > 0 ? day : last + 1 + day))))));
        for (const position of positions) {
          const matches = Array.from({ length:last }, (_value, offset) => new Date(Date.UTC(year, month, offset + 1))).filter((date) => date.getUTCDay() === position.weekday);
          const chosen = position.nth > 0 ? matches[position.nth - 1] : matches[matches.length + position.nth];
          if (chosen) add(chosen);
        }
      }
    }
    return [...dates].sort();
  }

  function nextPayDates(recurrence, fromValue, count){
    const from = parseDay(fromValue);
    if (!from) return [];
    let found = [];
    for (const horizon of [120, 800, 4000, 20000]) {
      found = payDates(recurrence, dayKey(from), dayKey(addDays(from, horizon)));
      if (found.length >= count) break;
    }
    return found.slice(0, count);
  }

  function cadenceFromRecurrence(value){
    const recurrence = object(value);
    const frequency = text(recurrence.frequency, 'weekly');
    const unit = frequency === 'daily' ? 'day' : frequency === 'quarterly' ? 'quarter' : frequency === 'yearly' ? 'year' : (frequency === 'weekly' || frequency === 'biweekly') ? 'week' : 'month';
    const monthBased = unit === 'month' || unit === 'quarter' || unit === 'year';
    const weekdays = uniqueNumbers(recurrence.weekdays, 0, 6);
    const positions = array(recurrence.nth_weekdays).map((entry) => ({ nth:Math.trunc(Number(object(entry).nth)), weekday:Math.trunc(Number(object(entry).weekday)) }))
      .filter((entry) => entry.nth && entry.nth >= -5 && entry.nth <= 5 && entry.weekday >= 0 && entry.weekday <= 6);
    const listed = uniqueNumbers(array(recurrence.days).length ? recurrence.days : recurrence.day === undefined ? [] : [recurrence.day], -31, 31).filter((day) => day !== 0);
    const extras = { ...recurrence };
    CADENCE_KEYS.forEach((key) => { delete extras[key]; });
    return {
      unit,
      interval:Math.round(clampNumber(recurrence.interval || (frequency === 'biweekly' ? 2 : 1), 1, 52, 1)),
      weekdays:weekdays.length ? weekdays : [Math.round(clampNumber(recurrence.weekday ?? 5, 0, 6, 5))],
      days:listed.length || positions.length || !monthBased ? listed : frequency === 'semi_monthly' ? [1, 15] : [1],
      positions,
      months:uniqueNumbers(recurrence.months, 1, 12),
      adjust:WEEKEND_ADJUSTMENTS.some(([id]) => id === recurrence.adjust) ? recurrence.adjust : 'none',
      anchor:parseDay(recurrence.anchor_date) ? text(recurrence.anchor_date).slice(0, 10) : '',
      extras
    };
  }

  function recurrenceFromCadence(cadence){
    const interval = Math.round(clampNumber(cadence.interval, 1, 52, 1));
    const recurrence = { ...object(cadence.extras) };
    const months = [...new Set(cadence.months)].sort((left, right) => left - right);
    if (cadence.unit === 'day') {
      recurrence.frequency = 'daily';
      if (interval > 1) recurrence.interval = interval;
    } else if (cadence.unit === 'week') {
      const weekdays = [...new Set(cadence.weekdays)].sort((left, right) => left - right);
      if (!weekdays.length) throw new Error(t('cfg_err_weekday', 'Choose at least one weekday to pay on.'));
      // Every two weeks keeps its own name, which already means an interval of two.
      recurrence.frequency = interval === 2 ? 'biweekly' : 'weekly';
      if (weekdays.length === 1) recurrence.weekday = weekdays[0];
      else recurrence.weekdays = weekdays;
      if (interval > 2) recurrence.interval = interval;
    } else {
      const days = [...new Set(cadence.days)].sort((left, right) => monthDayOrder(left) - monthDayOrder(right));
      const positions = cadence.positions.filter((position, index, all) => all.findIndex((other) => other.nth === position.nth && other.weekday === position.weekday) === index);
      if (!days.length && !positions.length) throw new Error(t('cfg_err_month_day', 'Choose a day of the month, or a position such as the 3rd Thursday.'));
      if (cadence.unit === 'year' && !months.length) throw new Error(t('cfg_err_year_month', 'Choose the month a yearly schedule pays in.'));
      const twiceMonthly = cadence.unit === 'month' && interval === 1 && days.length === 2 && !positions.length;
      recurrence.frequency = cadence.unit === 'quarter' ? 'quarterly' : cadence.unit === 'year' ? 'yearly' : twiceMonthly ? 'semi_monthly' : 'monthly';
      if (days.length === 1 && !positions.length) recurrence.day = days[0];
      else if (days.length) recurrence.days = days;
      if (positions.length) recurrence.nth_weekdays = positions.map((position) => ({ nth:position.nth, weekday:position.weekday }));
      if (interval > 1) recurrence.interval = interval;
    }
    if (months.length && (months.length < 12 || cadence.unit === 'year')) recurrence.months = months;
    if (cadence.adjust && cadence.adjust !== 'none') recurrence.adjust = cadence.adjust;
    if (interval > 1) {
      if (!parseDay(cadence.anchor)) throw new Error(t('cfg_err_anchor', 'Choose the date to count from.'));
      recurrence.anchor_date = cadence.anchor;
    } else if (cadence.unit === 'quarter' && parseDay(cadence.anchor)) {
      // With no skipped quarters the anchor only says which months the quarters fall on.
      recurrence.anchor_date = cadence.anchor;
    }
    return recurrence;
  }

  function cadencePreset(cadence){
    if (cadence.months.length) return '';
    if (cadence.unit === 'week') return cadence.interval === 1 ? 'weekly' : cadence.interval === 2 ? 'biweekly' : '';
    if (cadence.unit !== 'month' || cadence.interval !== 1) return '';
    return cadence.days.length === 2 && !cadence.positions.length ? 'twice_monthly' : 'monthly';
  }

  function quarterMonths(cadence){
    const first = (parseDay(cadence.anchor)?.getUTCMonth() || 0) % 3;
    return [0, 3, 6, 9].map((offset) => first + offset);
  }
  // A recurrence in plain language. `brief` leaves out the anchor and the weekend rule, for tight spaces.
  function recurrenceSummary(value, options = {}){
    if (!text(object(value).frequency)) return t('cfg_payroll_schedule', 'Payroll schedule');
    const cadence = cadenceFromRecurrence(value);
    const count = cadence.interval;
    const days = joinList([...cadence.weekdays].sort((left, right) => left - right).map((day) => weekdayName(day)));
    const on = joinList([
      ...[...cadence.days].sort((left, right) => monthDayOrder(left) - monthDayOrder(right)).map(monthDayLabel),
      ...cadence.positions.map(positionLabel)
    ]) || monthDayLabel(1);
    const names = (list, style) => joinList([...list].sort((left, right) => left - right).map((month) => monthName(month - 1, style)));
    let summary = '';
    if (cadence.unit === 'day') summary = count === 1 ? t('cfg_every_day', 'Every day') : t('cfg_every_days', 'Every {count} days', { count });
    else if (cadence.unit === 'week') summary = count === 1 ? t('cfg_weekly_on', 'Weekly on {days}', { days }) : count === 2 ? (cadence.weekdays.length === 1 ? t('cfg_every_other', 'Every other {days}', { days }) : t('cfg_every_other_week', 'Every other week on {days}', { days })) : t('cfg_every_weeks', 'Every {count} weeks on {days}', { count, days });
    else if (cadence.unit === 'month') summary = count === 1 ? t('cfg_monthly_on', 'Monthly on {days}', { days:on }) : t('cfg_every_months', 'Every {count} months on {days}', { count, days:on });
    else if (cadence.unit === 'quarter') summary = count === 1 ? t('cfg_quarterly_on', 'Quarterly on {days} ({months})', { days:on, months:names(quarterMonths(cadence).map((month) => month + 1), 'short') }) : t('cfg_every_quarters', 'Every {count} quarters on {days}', { count, days:on });
    else {
      const months = names(cadence.months.length ? cadence.months : [(parseDay(cadence.anchor)?.getUTCMonth() || 0) + 1]);
      summary = count === 1 ? t('cfg_yearly_on', 'Yearly in {months} on {days}', { months, days:on }) : t('cfg_every_years', 'Every {count} years in {months} on {days}', { count, months, days:on });
    }
    if (cadence.months.length && cadence.unit !== 'year') summary = t('cfg_only_in', '{when}, only in {months}', { when:summary, months:names(cadence.months, 'short') });
    if (options.brief) return summary;
    if (count > 1 && cadence.anchor) summary = t('cfg_counting_from', '{when}, counting from {date}', { when:summary, date:formatDay(cadence.anchor) });
    if (cadence.adjust === 'previous_weekday') summary = t('cfg_moves_before', '{when}. A pay day on a weekend moves to the Friday before', { when:summary });
    if (cadence.adjust === 'next_weekday') summary = t('cfg_moves_after', '{when}. A pay day on a weekend moves to the Monday after', { when:summary });
    return summary;
  }

  function correctionPolicy(schedule){
    const policy = object(object(schedule?.metadata).correction_policy);
    const pick = (direction) => CORRECTION_CHOICES[direction].some(([id]) => id === policy[direction]) ? policy[direction] : CORRECTION_DEFAULTS[direction];
    return { increase:pick('increase'), decrease:pick('decrease') };
  }

  function ruleKindChoices(draft){
    const kind = text(draft?.saved_kind);
    return !kind || PAY_RULE_KINDS.some(([id]) => id === kind) ? PAY_RULE_KINDS : [...PAY_RULE_KINDS, [kind, EARNING_KIND_LABELS[kind] || humanized(kind)]];
  }

  function applyCadencePreset(cadence, preset){
    cadence.months = [];
    cadence.interval = preset === 'biweekly' ? 2 : 1;
    if (preset === 'weekly' || preset === 'biweekly') {
      cadence.unit = 'week';
      if (!cadence.weekdays.length) cadence.weekdays = [5];
    } else {
      cadence.unit = 'month';
      cadence.positions = [];
      cadence.days = preset === 'twice_monthly' ? [1, 15] : [1];
    }
  }
  // An anchor is only asked for when periods are skipped; start it on the next pay day the pattern would have anyway.
  function ensureCadenceAnchor(cadence){
    if (cadence.interval <= 1 || parseDay(cadence.anchor)) return;
    let first = '';
    try { first = nextPayDates(recurrenceFromCadence({ ...cadence, interval:1, anchor:'' }), localToday(), 1)[0] || ''; } catch(e) {}
    cadence.anchor = first || localToday();
    cadence.anchorDrawn = cadence.anchor;
  }

  function timezoneOptions(current){
    const browserZone = browserTimezone();
    return [...new Set([current, browserZone, ...COMMON_TIMEZONES].filter(Boolean))]
      .map((zone) => `<option value="${esc(zone)}"></option>`).join('');
  }

  function browserTimezone(){
    try { return Intl.DateTimeFormat(globalThis.PlatformLanguage?.formatLocale?.()).resolvedOptions().timeZone || ''; } catch(e) { return ''; }
  }

  function schedulePayload(form, existing = {}){
    const recurrence = recurrenceFromCadence(form._cadence || cadenceFromRecurrence(existing.recurrence));
    const defaults = correctionPolicy(existing);
    const correction = (direction) => {
      const chosen = text(form.querySelector(`[data-correction-${direction}]`)?.value, defaults[direction]);
      return CORRECTION_CHOICES[direction].some(([id]) => id === chosen) ? chosen : defaults[direction];
    };
    const name = text(form.querySelector('[data-schedule-name]')?.value);
    if (!name) throw new Error(t('cfg_err_schedule_name', 'Enter a schedule name.'));
    const timezone = text(form.querySelector('[data-schedule-timezone]')?.value);
    if (!timezone) throw new Error(t('cfg_err_timezone', 'Enter an IANA timezone.'));
    return {
      name,
      // Saving an archived schedule brings it back, as it does a plan, a rule and a split.
      status:'active',
      currency:text(existing.currency, 'USD'),
      timezone,
      recurrence,
      delay:{
        periods:Math.round(clampNumber(form.querySelector('[data-delay-periods]')?.value, 0, 26, 0)),
        days:Math.round(clampNumber(form.querySelector('[data-delay-days]')?.value, 0, 365, 0))
      },
      timing_basis:text(form.querySelector('[data-schedule-timing]')?.value, 'worked'),
      clawback_cap_percent:clampNumber(form.querySelector('[data-schedule-clawback]')?.value, 0, 100, 100),
      metadata:{ ...object(existing.metadata), correction_policy:{ ...object(object(existing.metadata).correction_policy), increase:correction('increase'), decrease:correction('decrease') } },
      ...(Number(existing.revision || 0) > 0 ? { expected_revision:Number(existing.revision) } : {})
    };
  }

  // ---- When people are paid: schedule choices on the organization's pay default (docs/architecture/pay-rules.md) ----

  const CHOICE_FIELDS = ['effective_from', 'effective_through', 'earning_kind', 'schedule_id', 'timing_basis', 'clawback_cap_percent', 'note'];
  const ENTRY_FIELDS = ['kind', 'plan_id', 'rule_id', 'params', 'replacement_rule_id', 'effective_from', 'effective_through', 'note'];
  const DISTRIBUTION_FIELDS = ['effective_from', 'mode', 'method', 'shares', 'split_rule_id', 'params'];
  // What a save takes back of a stored row: its own fields, without the stamps the server adds.
  const pick = (value, keys) => {
    const out = {};
    keys.forEach((key) => { if (value?.[key] !== undefined && value[key] !== null && value[key] !== '') out[key] = value[key]; });
    return out;
  };
  const dayBeforeKey = (day) => dayKey(addDays(parseDay(day), -1));
  const choiceKind = (choice) => text(choice?.earning_kind, '*');

  // The choice for one kind of earning in effect on a day: the latest to start that has not ended.
  function choiceOn(choices, kind, date){
    return array(choices).filter((choice) => choiceKind(choice) === kind && text(choice.effective_from) <= date && (!text(choice.effective_through) || date <= text(choice.effective_through)))
      .sort((left, right) => text(left.effective_from).localeCompare(text(right.effective_from))).pop() || null;
  }

  // The choices to save so that, from a day, each kind in `picked` is paid on the schedule named ('' for no choice of
  // its own). A choice that was in effect is ended the day before rather than rewritten, so what was true stays on record.
  function scheduleChoicesFrom(existing, picked, from){
    let next = array(existing).map((choice) => ({ ...pick(choice, CHOICE_FIELDS), earning_kind:choiceKind(choice) }));
    Object.entries(object(picked)).forEach(([kind, scheduleId]) => {
      if (text(choiceOn(next, kind, from)?.schedule_id) === text(scheduleId)) return;
      next = next.filter((choice) => !(choice.earning_kind === kind && choice.effective_from >= from));
      next.forEach((choice) => {
        if (choice.earning_kind === kind && choice.effective_from < from && (!choice.effective_through || choice.effective_through >= from)) choice.effective_through = dayBeforeKey(from);
      });
      if (text(scheduleId)) next.push({ effective_from:from, earning_kind:kind, schedule_id:text(scheduleId) });
    });
    return next.sort((left, right) => left.effective_from.localeCompare(right.effective_from) || left.earning_kind.localeCompare(right.earning_kind));
  }

  // ---- Pay rules, pay plans and split rules: working copies and what is saved (docs/architecture/pay-rules.md) ----

  // The version in effect on a day: the latest that starts on or before it.
  function versionOn(versions, date){
    let found = null;
    for (const version of array(versions)) {
      if (text(version?.effective_from) <= date && (!found || text(version.effective_from) >= text(found.effective_from))) found = version;
    }
    return found;
  }

  function versionInfo(item){
    const versions = [...array(item?.versions)].sort((left, right) => text(left?.effective_from).localeCompare(text(right?.effective_from)));
    const day = localToday();
    const current = versionOn(versions, day);
    const upcoming = versions.filter((version) => text(version?.effective_from) > day);
    return { versions, current, upcoming, shown:current || upcoming[0] || null };
  }
  // Values typed into a plain text box: true and false, numbers, quoted or bracketed JSON, otherwise the text itself.
  function looseParse(value){
    const raw = text(value);
    if (raw === 'true') return true;
    if (raw === 'false') return false;
    if (/^-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) return Number(raw);
    if (/^["\[{]/.test(raw)) { try { return JSON.parse(raw); } catch(e) {} }
    return raw;
  }

  function looseFormat(value){
    if (value === undefined || value === null) return '';
    if (typeof value === 'string') return looseParse(value) === value ? value : JSON.stringify(value);
    return typeof value === 'object' ? JSON.stringify(value) : String(value);
  }
  const isPlainValue = (value) => ['string', 'number', 'boolean'].includes(typeof value);
  const operatorEntry = (id) => CONDITION_OPERATORS.find(([operator]) => operator === id);
  // The operators to offer, with the one a condition already uses even when the list could not be loaded.
  const operatorChoices = (current) => [...CONDITION_OPERATORS.map(([id, label]) => [id, label]), ...(current && !operatorEntry(current) ? [[current, current.replace(/_/g, ' ')]] : [])];
  const sourceFor = (input) => PAY_SOURCES.find((source) => source.provider === text(input?.provider) && source.export === text(input?.export)) || null;
  const parameterTypeOf = (declared, value) => {
    if (PARAMETER_TYPES.some(([id]) => id === declared?.type)) return declared.type;
    const sample = declared?.default !== undefined ? declared.default : value;
    return typeof sample === 'boolean' ? 'boolean' : typeof sample === 'string' ? 'text' : typeof sample === 'number' ? 'number' : '';
  };
  // A filter as editable rows when it is one flat group; null when it nests and has to be edited as JSON.
  function flatWhere(where){
    if (where === undefined || where === null) return { match:'all', rules:[] };
    if (typeof where !== 'object' || Array.isArray(where) || !Array.isArray(where.rules)) return null;
    if (Object.keys(where).some((key) => key !== 'match' && key !== 'rules')) return null;
    const flat = where.rules.every((rule) => rule && typeof rule === 'object' && !Array.isArray(rule) && typeof rule.field === 'string'
      && Object.keys(rule).every((key) => ['field', 'operator', 'value'].includes(key))
      && (rule.value === undefined || isPlainValue(rule.value) || (Array.isArray(rule.value) && rule.value.every(isPlainValue))));
    if (!flat) return null;
    return {
      match:where.match === 'any' ? 'any' : 'all',
      rules:where.rules.map((rule) => ({ field:rule.field, operator:text(rule.operator, 'equals'), value:Array.isArray(rule.value) ? rule.value.map(looseFormat).join(', ') : looseFormat(rule.value) }))
    };
  }

  function whereText(where){
    const group = object(where);
    const rules = array(group.rules);
    if (!rules.length) return 'every row';
    return rules.map((rule) => Array.isArray(rule?.rules)
      ? `(${whereText(rule)})`
      : `${text(rule?.field)} ${operatorEntry(rule?.operator)?.[1] || text(rule?.operator)}${rule?.value === undefined ? '' : ` ${Array.isArray(rule.value) ? rule.value.map(looseFormat).join(', ') : looseFormat(rule.value)}`}`
    ).join(group.match === 'any' ? ' or ' : ' and ');
  }

  function blankRuleInput(primary = false){
    return { name:'', provider:'payroll', export:'', args:[], date:'', limit:'', primary, whereMode:CONDITION_OPERATORS.length ? 'rules' : 'json', match:'all', rules:[], whereJson:'' };
  }

  function ruleInputDraft(name, value){
    const input = object(value);
    const flat = flatWhere(input.where);
    return {
      name,
      provider:text(object(input.source).provider),
      export:text(object(input.source).export),
      args:Object.entries(object(object(input.source).args)).map(([key, entry]) => ({ key, value:looseFormat(entry) })),
      date:text(input.date),
      limit:input.limit === undefined ? '' : String(input.limit),
      primary:input.primary === true,
      whereMode:flat && CONDITION_OPERATORS.length ? 'rules' : 'json',
      match:flat?.match || 'all',
      rules:flat?.rules || [],
      whereJson:flat && CONDITION_OPERATORS.length ? '' : input.where === undefined ? '' : JSON.stringify(input.where, null, 2)
    };
  }
  // The form's working copy of a rule, started from one of its versions. A new version takes effect today unless changed.
  function ruleDraft(rule, version){
    const definition = object(version?.definition);
    const fresh = !rule;
    return {
      id:text(rule?.id),
      revision:Number(rule?.revision || 0),
      status:text(rule?.status, 'active'),
      name:text(rule?.name),
      description:text(rule?.description),
      effective_from:localToday(),
      based_on:text(version?.effective_from),
      grain:text(definition.grain, 'record'),
      period:text(definition.period, 'week'),
      week_starts:Math.round(clampNumber(definition.week_starts ?? 1, 0, 6, 1)),
      always:definition.always === true,
      timezone:text(definition.timezone),
      kind:text(definition.kind, fresh ? (PAY_RULE_KINDS[0]?.[0] || 'commission') : 'commission'),
      saved_kind:fresh ? '' : text(definition.kind, 'commission'),
      earned_at:text(definition.earned_at),
      project:text(definition.project),
      inputs:fresh ? [blankRuleInput(true)] : Object.entries(object(definition.inputs)).map(([name, input]) => ruleInputDraft(name, input)),
      parameters:Object.entries(object(definition.parameters)).map(([key, parameter]) => ({
        key,
        label:text(parameter?.label),
        type:parameterTypeOf(parameter) || 'number',
        default:parameter?.default === undefined ? '' : String(parameter.default)
      })),
      code:String(definition.code ?? '')
    };
  }

  function ruleInputWhere(input, label){
    if (input.whereMode === 'json') {
      const raw = text(input.whereJson);
      if (!raw) return undefined;
      try { return JSON.parse(raw); } catch(e) { throw new Error(t('cfg_err_json', '{input}: the filter is not valid JSON.', { input:label })); }
    }
    const rules = input.rules.filter((rule) => text(rule.field)).map((rule) => {
      const kind = operatorEntry(rule.operator)?.[2] || 'one';
      if (kind === 'none') return { field:text(rule.field), operator:rule.operator };
      if (text(rule.value) === '') throw new Error(t('cfg_err_value', '{input}: give {field} a value to compare with.', { input:label, field:text(rule.field) }));
      // A token such as $members.keys stands for a whole list and is sent as written.
      if (kind === 'list' && /^\$[A-Za-z_.]+$/.test(text(rule.value))) return { field:text(rule.field), operator:rule.operator, value:text(rule.value) };
      if (kind === 'list') return { field:text(rule.field), operator:rule.operator, value:text(rule.value).split(',').map((entry) => entry.trim()).filter(Boolean).map(looseParse) };
      if (kind === 'number') {
        if (!Number.isFinite(Number(rule.value))) throw new Error(t('cfg_err_number', '{input}: {field} needs a number.', { input:label, field:text(rule.field) }));
        return { field:text(rule.field), operator:rule.operator, value:Number(rule.value) };
      }
      return { field:text(rule.field), operator:rule.operator, value:kind === 'time' ? text(rule.value) : looseParse(rule.value) };
    });
    return rules.length ? { ...(input.match === 'any' ? { match:'any' } : {}), rules } : undefined;
  }
  // The declared parameters of a pay rule or split rule draft. Throws a sentence the form can show.
  function parameterDefinitions(draft){
    const nameRule = /^[a-z][a-z0-9_]{0,59}$/;
    const parameters = {};
    draft.parameters.forEach((parameter) => {
      const key = text(parameter.key);
      if (!key && !text(parameter.label) && text(parameter.default) === '') return;
      if (!nameRule.test(key)) throw new Error(t('cfg_err_param_name', 'Number {name}: name it with lowercase letters, digits and underscores, starting with a letter.', { name:key || text(parameter.label) }));
      if (parameters[key]) throw new Error(t('cfg_err_param_twice', 'Two numbers are named {name}.', { name:key }));
      const raw = text(parameter.default);
      let fallback;
      if (parameter.type === 'boolean') fallback = raw === 'true' ? true : raw === 'false' ? false : undefined;
      else if (parameter.type === 'text') fallback = raw === '' ? undefined : raw;
      else if (raw !== '') {
        if (!Number.isFinite(Number(raw))) throw new Error(t('cfg_err_param_number', '{name} takes a number.', { name:text(parameter.label, key) }));
        fallback = Number(raw);
        if ((parameter.type === 'cents' || parameter.type === 'basis_points') && !Number.isInteger(fallback)) throw new Error(t('cfg_err_param_decimals', '{name} takes at most two decimals.', { name:text(parameter.label, key) }));
      }
      const type = PARAMETER_TYPES.some(([id]) => id === parameter.type) ? parameter.type : 'number';
      parameters[key] = { ...(text(parameter.label) ? { label:text(parameter.label) } : {}), type, ...(fallback === undefined ? {} : { default:fallback }) };
    });
    return parameters;
  }
  // The definition the API stores for a working copy. Throws a sentence the form can show.
  function ruleDefinition(draft){
    const nameRule = /^[a-z][a-z0-9_]{0,59}$/;
    const pathRule = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
    const record = draft.grain !== 'period';
    const inputs = {};
    draft.inputs.forEach((input, index) => {
      const name = text(input.name);
      const label = t('cfg_input_n', 'Input {name}', { name:name || index + 1 });
      if (!nameRule.test(name)) throw new Error(t('cfg_err_input_name', '{input}: name it with lowercase letters, digits and underscores, starting with a letter.', { input:label }));
      if (inputs[name]) throw new Error(t('cfg_err_input_twice', 'Two inputs are named {name}.', { name }));
      if (!text(input.provider) || !text(input.export)) throw new Error(t('cfg_err_source', '{input}: choose what it reads.', { input:label }));
      const args = {};
      input.args.forEach((entry) => { if (text(entry.key)) args[text(entry.key)] = looseParse(entry.value); });
      const where = ruleInputWhere(input, label);
      const date = text(input.date);
      if (date && !pathRule.test(date)) throw new Error(t('cfg_err_date_field', '{input}: the date field is a path such as clocked_out_at.', { input:label }));
      const limit = text(input.limit) ? Math.round(Number(input.limit)) : 0;
      if (text(input.limit) && !(limit >= 1 && limit <= 5000)) throw new Error(t('cfg_err_limit', '{input}: the row limit is between 1 and 5000.', { input:label }));
      inputs[name] = {
        source:{ provider:text(input.provider), export:text(input.export), ...(Object.keys(args).length ? { args } : {}) },
        ...(where === undefined ? {} : { where }),
        ...(date ? { date } : {}),
        ...(limit ? { limit } : {}),
        ...(record && input.primary ? { primary:true } : {})
      };
    });
    if (Object.keys(inputs).length > 8) throw new Error(t('cfg_err_inputs', 'A rule reads at most eight inputs.'));
    const parameters = parameterDefinitions(draft);
    if (!String(draft.code || '').trim()) throw new Error(t('cfg_err_formula', 'Write the formula.'));
    const definition = { grain:record ? 'record' : 'period' };
    if (record) {
      if (Object.values(inputs).filter((input) => input.primary).length !== 1) throw new Error(t('cfg_err_primary', 'Mark exactly one input as the one each earning comes from.'));
      if (!pathRule.test(text(draft.earned_at))) throw new Error(t('cfg_err_earned', 'Name the field of that input that holds the date the earning was earned.'));
      definition.earned_at = text(draft.earned_at);
      if (text(draft.project)) {
        if (!pathRule.test(text(draft.project))) throw new Error(t('cfg_err_project', 'The project field is a dot path such as project_id.'));
        definition.project = text(draft.project);
      }
    } else {
      if (!PAY_PERIODS.some(([id]) => id === draft.period)) throw new Error(t('cfg_err_period', 'Choose the period this rule pays by.'));
      definition.period = draft.period;
      if (draft.period === 'week') definition.week_starts = Math.round(clampNumber(draft.week_starts, 0, 6, 1));
      if (draft.always) definition.always = true;
      else if (!Object.values(inputs).some((input) => input.date)) throw new Error(t('cfg_err_period_date', 'A rule that pays by period needs an input with a date field, or to pay every period.'));
    }
    if (text(draft.timezone)) definition.timezone = text(draft.timezone);
    definition.kind = PAY_RULE_KINDS.some(([id]) => id === draft.kind) || (draft.kind && draft.kind === draft.saved_kind) ? draft.kind : (PAY_RULE_KINDS[0]?.[0] || 'commission');
    definition.inputs = inputs;
    definition.parameters = parameters;
    definition.code = String(draft.code);
    return definition;
  }

  function effectiveDate(draft){
    const day = text(draft.effective_from);
    if (!parseDay(day)) throw new Error(t('cfg_err_date', 'Choose the date this version takes effect.'));
    return day;
  }

  function rulePayload(draft){
    const name = text(draft.name);
    if (!name) throw new Error(t('cfg_err_rule_name', 'Name the pay rule.'));
    const definition = ruleDefinition(draft);
    return {
      ...(draft.id ? { id:draft.id } : {}),
      name,
      description:text(draft.description),
      effective_from:effectiveDate(draft),
      definition,
      ...(draft.id && draft.revision > 0 ? { expected_revision:draft.revision } : {})
    };
  }

  function planDraft(plan, version){
    return {
      id:text(plan?.id),
      revision:Number(plan?.revision || 0),
      status:text(plan?.status, 'active'),
      name:text(plan?.name),
      description:text(plan?.description),
      effective_from:localToday(),
      based_on:text(version?.effective_from),
      rules:array(version?.rules).map((reference) => ({ rule_id:text(reference?.rule_id), params:{ ...object(reference?.params) } })).filter((reference) => reference.rule_id)
    };
  }

  function planPayload(draft){
    const name = text(draft.name);
    if (!name) throw new Error(t('cfg_err_plan_name', 'Name the pay plan.'));
    if (draft.rules.length > 64) throw new Error(t('cfg_err_plan_rules', 'A plan holds at most 64 rules.'));
    return {
      ...(draft.id ? { id:draft.id } : {}),
      name,
      description:text(draft.description),
      effective_from:effectiveDate(draft),
      rules:draft.rules.map((reference) => ({ rule_id:reference.rule_id, ...(Object.keys(reference.params).length ? { params:reference.params } : {}) })),
      ...(draft.id && draft.revision > 0 ? { expected_revision:draft.revision } : {})
    };
  }
  const EARNING_TOKENS = ['$earning.project_id', '$earning.unit', '$earning.rule_id', '$earning.record.'];
  const SPLIT_STARTER_CODE = '// Equal weights for every member. Return { [member.key]: weight } or { weight, reason }.\nreturn Object.fromEntries(members.map((member) => [member.key, 1]));';
  function blankSplitInput(){
    return { ...blankRuleInput(false), member:'', matches:[], window:{ on:false, start:'', end:'', from:'day', days:'' } };
  }

  function splitInputDraft(name, value){
    const input = object(value);
    const window = object(input.window);
    return {
      ...ruleInputDraft(name, value),
      member:text(input.member),
      matches:Object.entries(object(input.match)).map(([field, token]) => ({ field, token:text(token) })),
      window:{ on:!!input.window, start:text(window.start), end:text(window.end), from:window.any_time_before ? 'any' : window.days_before !== undefined ? 'days' : 'day', days:window.days_before === undefined ? '' : String(window.days_before) }
    };
  }
  // The form's working copy of a split rule, started from one of its versions.
  function splitDraft(rule, version){
    const definition = object(version?.definition);
    return {
      id:text(rule?.id),
      revision:Number(rule?.revision || 0),
      status:text(rule?.status, 'active'),
      name:text(rule?.name),
      description:text(rule?.description),
      effective_from:localToday(),
      based_on:text(version?.effective_from),
      inputs:Object.entries(object(definition.inputs)).map(([name, input]) => splitInputDraft(name, input)),
      parameters:Object.entries(object(definition.parameters)).map(([key, parameter]) => ({
        key,
        label:text(parameter?.label),
        type:parameterTypeOf(parameter) || 'number',
        default:parameter?.default === undefined ? '' : String(parameter.default)
      })),
      code:rule ? String(definition.code ?? '') : SPLIT_STARTER_CODE
    };
  }
  // The definition the API stores for a split rule's working copy. Throws a sentence the form can show.
  function splitDefinition(draft){
    const nameRule = /^[a-z][a-z0-9_]{0,59}$/;
    const pathRule = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;
    const tokenRule = /^\$earning\.(?:project_id|unit|rule_id|record\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*)$/;
    const inputs = {};
    draft.inputs.forEach((input, index) => {
      const name = text(input.name);
      const label = t('cfg_input_n', 'Input {name}', { name:name || index + 1 });
      if (!nameRule.test(name)) throw new Error(t('cfg_err_input_name', '{input}: name it with lowercase letters, digits and underscores, starting with a letter.', { input:label }));
      if (inputs[name]) throw new Error(t('cfg_err_input_twice', 'Two inputs are named {name}.', { name }));
      if (!text(input.provider) || !text(input.export)) throw new Error(t('cfg_err_source', '{input}: choose what it reads.', { input:label }));
      const args = {};
      input.args.forEach((entry) => { if (text(entry.key)) args[text(entry.key)] = looseParse(entry.value); });
      const where = ruleInputWhere(input, label);
      const limit = text(input.limit) ? Math.round(Number(input.limit)) : 0;
      if (text(input.limit) && !(limit >= 1 && limit <= 5000)) throw new Error(t('cfg_err_limit', '{input}: the row limit is between 1 and 5000.', { input:label }));
      const member = text(input.member);
      if (member && !pathRule.test(member)) throw new Error(t('cfg_err_member', '{input}: the member field is a path such as assignee_key.', { input:label }));
      const match = {};
      input.matches.filter((entry) => text(entry.field) || text(entry.token)).forEach((entry) => {
        if (!pathRule.test(text(entry.field))) throw new Error(t('cfg_err_match_field', '{input}: name the row field that must equal something about the earning.', { input:label }));
        if (!tokenRule.test(text(entry.token))) throw new Error(t('cfg_err_match_token', '{input}: compare {field} with $earning.project_id, $earning.unit, $earning.rule_id or $earning.record.<field>.', { input:label, field:text(entry.field) }));
        match[text(entry.field)] = text(entry.token);
      });
      if (Object.keys(match).length > 4) throw new Error(t('cfg_err_matches', '{input}: an input matches on at most four fields.', { input:label }));
      let window;
      if (input.window.on) {
        if (!pathRule.test(text(input.window.start))) throw new Error(t('cfg_err_window_start', '{input}: name the field holding when each row starts.', { input:label }));
        if (text(input.window.end) && !pathRule.test(text(input.window.end))) throw new Error(t('cfg_err_window_end', '{input}: the end field is a path such as until.', { input:label }));
        window = { start:text(input.window.start), ...(text(input.window.end) ? { end:text(input.window.end) } : {}) };
        if (input.window.from === 'any') window.any_time_before = true;
        else if (input.window.from === 'days') {
          const days = Math.round(Number(input.window.days));
          if (!(text(input.window.days) !== '' && days >= 0 && days <= 3660)) throw new Error(t('cfg_err_window_days', '{input}: say how many days before the earned day the window starts (0 to 3660).', { input:label }));
          window.days_before = days;
        }
      }
      inputs[name] = {
        source:{ provider:text(input.provider), export:text(input.export), ...(Object.keys(args).length ? { args } : {}) },
        ...(where === undefined ? {} : { where }),
        ...(limit ? { limit } : {}),
        ...(member ? { member } : {}),
        ...(Object.keys(match).length ? { match } : {}),
        ...(window ? { window } : {})
      };
    });
    if (Object.keys(inputs).length > 8) throw new Error(t('cfg_err_split_inputs', 'A split rule reads at most eight inputs.'));
    const parameters = parameterDefinitions(draft);
    if (!String(draft.code || '').trim()) throw new Error(t('cfg_err_split_formula', 'Write the formula under Advanced.'));
    return { inputs, parameters, code:String(draft.code) };
  }

  function splitPayload(draft){
    const name = text(draft.name);
    if (!name) throw new Error(t('cfg_err_split_name', 'Name the split rule.'));
    const definition = splitDefinition(draft);
    return {
      ...(draft.id ? { id:draft.id } : {}),
      name,
      description:text(draft.description),
      effective_from:effectiveDate(draft),
      definition,
      ...(draft.id && draft.revision > 0 ? { expected_revision:draft.revision } : {})
    };
  }
  const controlValue = (scope, selector, current) => {
    const control = scope?.querySelector(selector);
    if (!control) return current;
    return control.type === 'checkbox' || control.type === 'radio' ? control.checked : control.value;
  };
  // Which collection an input reads, as the form shows it: one picked from the published list, or one named by hand.
  function pickedSource(block, current){
    const typed = { provider:controlValue(block, '[data-in="provider"]', current.provider), export:controlValue(block, '[data-in="export"]', current.export) };
    const picked = controlValue(block, '[data-in="source"]', undefined);
    if (picked === undefined) return { ...typed, custom:current.custom === true };
    if (picked === '__custom__') return { ...typed, custom:true };
    const source = PAY_SOURCES.find((entry) => entry.id === picked);
    return source ? { provider:source.provider, export:source.export, custom:false } : { provider:'', export:'', custom:false };
  }
  /* The numbers a rule asks for: what each is set to (typed as a person writes it: dollars, percent) and, under
     Advanced, its label, name and type. The draft holds them as they are stored: cents, basis points. */
  function collectParameters(form, current){
    return current.map((parameter, index) => {
      const next = { ...parameter };
      const value = form.querySelector(`[data-rule-param="${index}"] [data-p="default"]`);
      if (value) {
        const raw = text(value.value), scaled = ['cents', 'basis_points'].includes(value.dataset.paramType);
        // Cents to the sixth decimal: a third decimal typed is still there to be refused, a rounding error is not.
        next.default = scaled && raw !== '' && Number.isFinite(Number(raw)) ? String(Math.round(Number(raw) * 1e8) / 1e6) : raw;
      }
      const more = form.querySelector(`[data-rule-param-more="${index}"]`);
      ['key', 'label', 'type'].forEach((name) => { next[name] = controlValue(more, `[data-p="${name}"]`, next[name]); });
      return next;
    });
  }
  // Reads what is on screen back into the working copy, so the form can be drawn again without losing typing.
  function collectRuleDraft(form, draft){
    ['name', 'description', 'effective_from', 'grain', 'period', 'timezone', 'kind', 'earned_at', 'project', 'code'].forEach((key) => { draft[key] = controlValue(form, `[data-rule="${key}"]`, draft[key]); });
    draft.week_starts = Number(controlValue(form, '[data-rule="week_starts"]', draft.week_starts));
    draft.always = controlValue(form, '[data-rule="always"]', draft.always) === true;
    draft.inputs = [...form.querySelectorAll('[data-rule-input]')].map((block, index) => {
      const current = draft.inputs[index] || blankRuleInput();
      return {
        name:controlValue(block, '[data-in="name"]', current.name),
        ...pickedSource(block, current),
        date:controlValue(block, '[data-in="date"]', current.date),
        limit:controlValue(block, '[data-in="limit"]', current.limit),
        primary:controlValue(block, '[data-in="primary"]', current.primary) === true,
        whereMode:current.whereMode,
        match:controlValue(block, '[data-in="match"]', current.match),
        whereJson:controlValue(block, '[data-in="whereJson"]', current.whereJson),
        rules:current.whereMode === 'json' ? current.rules : [...block.querySelectorAll('[data-in-cond]')].map((row) => ({ field:controlValue(row, '[data-c="field"]', ''), operator:controlValue(row, '[data-c="operator"]', 'equals'), value:controlValue(row, '[data-c="value"]', '') })),
        args:[...block.querySelectorAll('[data-in-arg]')].map((row) => ({ key:controlValue(row, '[data-a="key"]', ''), value:controlValue(row, '[data-a="value"]', '') }))
      };
    });
    draft.parameters = collectParameters(form, draft.parameters);
    return draft;
  }

  function collectSplitDraft(form, draft){
    ['name', 'description', 'effective_from', 'code'].forEach((key) => { draft[key] = controlValue(form, `[data-split="${key}"]`, draft[key]); });
    draft.inputs = [...form.querySelectorAll('[data-rule-input]')].map((block, index) => {
      const current = draft.inputs[index] || blankSplitInput();
      return {
        ...current,
        name:controlValue(block, '[data-in="name"]', current.name),
        ...pickedSource(block, current),
        limit:controlValue(block, '[data-in="limit"]', current.limit),
        primary:false, date:'',
        match:controlValue(block, '[data-in="match"]', current.match),
        whereJson:controlValue(block, '[data-in="whereJson"]', current.whereJson),
        rules:current.whereMode === 'json' ? current.rules : [...block.querySelectorAll('[data-in-cond]')].map((row) => ({ field:controlValue(row, '[data-c="field"]', ''), operator:controlValue(row, '[data-c="operator"]', 'equals'), value:controlValue(row, '[data-c="value"]', '') })),
        args:[...block.querySelectorAll('[data-in-arg]')].map((row) => ({ key:controlValue(row, '[data-a="key"]', ''), value:controlValue(row, '[data-a="value"]', '') })),
        member:controlValue(block, '[data-in="member"]', current.member),
        matches:[...block.querySelectorAll('[data-in-match]')].map((row) => ({ field:controlValue(row, '[data-m="field"]', ''), token:controlValue(row, '[data-m="token"]', '') })),
        window:{
          on:controlValue(block, '[data-in="window_on"]', current.window.on) === true,
          start:controlValue(block, '[data-in="window_start"]', current.window.start),
          end:controlValue(block, '[data-in="window_end"]', current.window.end),
          from:controlValue(block, '[data-in="window_from"]', current.window.from),
          days:controlValue(block, '[data-in="window_days"]', current.window.days)
        }
      };
    });
    draft.parameters = collectParameters(form, draft.parameters);
    return draft;
  }
  function collectPlanDraft(form, draft){
    ['name', 'description', 'effective_from'].forEach((key) => { draft[key] = controlValue(form, `[data-plan="${key}"]`, draft[key]); });
    draft.rules = [...form.querySelectorAll('[data-plan-rule]')].filter((row) => row.querySelector('[data-plan-include]')?.checked).map((row) => {
      const params = {};
      row.querySelectorAll('[data-plan-param]').forEach((control) => {
        const raw = text(control.value);
        if (raw === '') return;
        const type = control.dataset.paramType;
        const value = type === 'boolean' ? raw === 'true' : type === 'number' ? Number(raw) : type === 'cents' || type === 'basis_points' ? Math.round(Number(raw) * 100) : type === 'text' ? raw : looseParse(raw);
        if (['number', 'cents', 'basis_points'].includes(type) && !Number.isFinite(value)) return;
        params[control.dataset.planParam] = typeof value === 'object' ? raw : value;
      });
      return { rule_id:text(row.dataset.planRule), params };
    });
    return draft;
  }

  // ---- A rule in plain words ------------------------------------------------------------------------------

  const money = (cents, currency) => { const words = core.money(Math.abs(Number(cents) || 0), currency); return Number(cents) < 0 ? `\u2212${words}` : words; };
  // Whole amounts lose their cents: $28/hr, $27.50/hr.
  const moneyWords = (cents, currency) => (Number(cents) % 100 ? money(cents, currency) : core.moneyShort(cents, currency));
  const signedMoney = (cents, currency) => (Number(cents) > 0 ? `+${money(cents, currency)}` : money(cents, currency));
  const paramLabel = (declared, key) => text(declared?.label, humanized(key));

  /*
   * What a rule pays, read from what it declares: the label, type and value of each number it asks for, and when it is
   * earned. "Share of contract" at 1000 basis points, earned at `completed_at`, is "10% of contract when completed".
   * A number with no value is each person's own. Returns { pay, more }: the pay itself, then what else shapes it.
   */
  function ruleWords(rule, set, currency, day = localToday()){
    const definition = object((versionOn(rule?.versions, day) || versionInfo(rule).shown)?.definition);
    const declared = object(definition.parameters), given = object(set);
    const values = [...new Set([...Object.keys(declared), ...Object.keys(given)])].map((key) => ({ label:paramLabel(declared[key], key), type:parameterTypeOf(declared[key], given[key]), value:given[key] ?? declared[key]?.default }));
    const main = values.find((entry) => entry.type === 'cents' || entry.type === 'basis_points');
    const amount = (entry) => (entry.type === 'cents' ? moneyWords(entry.value, currency) : `${Number(entry.value) / 100}%`);
    let pay = text(rule?.name, rule?.id), what = '';
    if (main) {
      const share = /^share of (.+)$/i.exec(main.label)?.[1], per = /\bper (.+)$/i.exec(main.label)?.[1];
      what = lowerFirst(text(share, per));
      if (main.value === undefined) pay = t('cfg_words_own', '{what} set per person', { what:main.label });
      else if (definition.kind === 'hourly') pay = t('cfg_words_hour', '{amount}/hr', { amount:amount(main) });
      else if (share) pay = t('cfg_words_share', '{amount} of {what}', { amount:amount(main), what });
      else if (per) pay = t('cfg_words_per', '{amount} per {what}', { amount:amount(main), what });
      else pay = t('cfg_words_amount', '{amount} {what}', { amount:amount(main), what:lowerFirst(main.label) });
    }
    if (definition.grain === 'period') {
      if (!['hourly', 'salary'].includes(definition.kind)) pay = t('cfg_words_each', '{pay} each {period}', { pay, period:lowerFirst(text(PAY_PERIODS.find(([id]) => id === definition.period)?.[1], definition.period)) });
    } else {
      const when = lowerFirst(humanized(text(definition.earned_at).split('.').pop().replace(/_at$/, '')));
      const said = when.split(' ').some((word) => word.length > 4 && what.includes(word));
      if (when && !said) pay = t('cfg_words_when', '{pay} when {what}', { pay, what:when });
    }
    const more = values.filter((entry) => entry !== main && entry.value !== undefined && entry.value !== false).map((entry) => {
      const after = /\bhours before (.+)$/i.exec(entry.label)?.[1], times = /^(.+) multiplier$/i.exec(entry.label)?.[1];
      if (entry.value === true) return entry.label;
      if (after) return t('cfg_words_after', '{what} after {hours}\u00a0h', { what:lowerFirst(after), hours:entry.value });
      if (times) return t('cfg_words_times', '{what} \u00d7{times}', { what:lowerFirst(times), times:entry.value });
      return t('cfg_words_is', '{what}: {value}', { what:lowerFirst(entry.label), value:entry.type === 'cents' || entry.type === 'basis_points' ? amount(entry) : looseFormat(entry.value) });
    });
    return { pay, more };
  }
  const KIND_ICONS = { hourly:'fa-clock', salary:'fa-calendar-check', commission:'fa-percent', piece_rate:'fa-ruler-combined', reimbursement:'fa-receipt', adjustment:'fa-scale-balanced' };
  const kindOfRule = (rule) => text(object(versionInfo(rule).shown?.definition).kind, 'commission');

  // ---- Markup every place and editor shares ---------------------------------------------------------------

  const icon = (name) => core.ui.icon(name);
  const switchMarkup = (attrs, on, disabled = false) => `<span class="fmp-switch"><input type="checkbox" role="switch" ${attrs}${on ? ' checked' : ''}${disabled ? ' disabled' : ''}><i aria-hidden="true"></i></span>`;
  /* A label over its control. `why` explains it on hover. */
  const field = (label, control, { why = '', wide = false } = {}) => `<label class="fmp-set-field${wide ? ' wide' : ''}"><span${tip(why)}>${esc(label)}${why ? icon('fa-circle-info') : ''}</span>${control}</label>`;
  const select = (attrs, choices, value, label = '') => `<span class="pp-select"><select class="pp-input" ${attrs}${label ? ` aria-label="${esc(label)}"` : ''}>${optionsMarkup(choices, value)}</select><i class="fas fa-chevron-down" aria-hidden="true"></i></span>`;
  const input = (attrs, value, placeholder = '') => `<input class="pp-input" ${attrs} value="${esc(value)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}>`;
  const chip = (attr, value, label, on, extra = '') => `<button type="button" class="fmp-chip${extra ? ` ${extra}` : ''}" ${attr}="${esc(value)}" aria-pressed="${on ? 'true' : 'false'}">${esc(label)}</button>`;
  const remove = (attrs, label) => core.ui.iconButton({ label, icon:'fa-xmark', attrs });
  /* A part that opens and closes: which ones are open is a Set its owner keeps, so drawing again leaves them as they are. */
  const fold = (open, id, label, inner, { count = 0, attrs = '' } = {}) => `<section class="fmp-set-fold" data-key="fold-${esc(id)}" ${attrs}><button type="button" class="fmp-fold" data-fold="${esc(id)}" aria-expanded="${open.has(id)}">${icon('fa-chevron-right')}<span>${esc(label)}</span>${count ? `<b class="fmp-count">${count}</b>` : ''}</button><div class="fmp-folded${open.has(id) ? ' open' : ''}"${open.has(id) ? '' : ' inert'}><div>${inner}</div></div></section>`;
  function toggleFold(button, open){
    const id = button.dataset.fold, on = !open.has(id);
    if (on) open.add(id); else open.delete(id);
    button.setAttribute('aria-expanded', String(on));
    button.nextElementSibling.classList.toggle('open', on);
    button.nextElementSibling.inert = !on;
  }
  /* A pay day as a leaf of a calendar. */
  const leaf = (date, first) => `<span class="fmp-leaf${first ? ' first' : ''}" data-key="${esc(date)}" data-pay-date="${esc(date)}"${tip(formatDay(date, { weekday:'long', month:'long', day:'numeric', year:'numeric' }))}><small>${esc(formatDay(date, { month:'short' }))}</small><b>${esc(formatDay(date, { day:'numeric' }))}</b><small>${esc(formatDay(date, { weekday:'short' }))}</small></span>`;

  const correctionLabel = (id, direction) => ({
    next_run:direction === 'increase' ? t('cfg_correct_pay', 'Pay it on the next run') : t('cfg_correct_take', 'Take it back on the next run'),
    off_cycle:t('cfg_correct_off_cycle', 'Ask for an off-cycle run'), hold:t('cfg_correct_hold', 'Hold it for review')
  })[id];
  const adjustLabel = (id) => ({ none:t('cfg_weekend_none', 'That day'), previous_weekday:t('cfg_weekend_before', 'Friday before'), next_weekday:t('cfg_weekend_after', 'Monday after') })[id];
  const unitLabel = (unit, many) => ({
    day:many ? t('cfg_days', 'days') : t('cfg_day', 'day'), week:many ? t('cfg_weeks', 'weeks') : t('cfg_week', 'week'), month:many ? t('cfg_months', 'months') : t('cfg_month', 'month'),
    quarter:many ? t('cfg_quarters', 'quarters') : t('cfg_quarter', 'quarter'), year:many ? t('cfg_years', 'years') : t('cfg_year', 'year')
  })[unit];

  // ---- The pay schedule editor's pattern --------------------------------------------------------------------

  /* The controls for when a schedule pays. Every one edits the working copy and this is drawn again. */
  function cadenceMarkup(cadence){
    const unit = cadence.unit, monthBased = ['month', 'quarter', 'year'].includes(unit);
    const preset = cadence.custom ? '' : cadencePreset(cadence), custom = !preset;
    const line = (label, inner, key = '') => `<div class="fmp-set-line"${key ? ` data-key="${key}"` : ''}><span>${esc(label)}</span><div>${inner}</div></div>`;
    const presets = [['weekly', t('cfg_weekly', 'Every week')], ['biweekly', t('cfg_biweekly', 'Every two weeks')], ['twice_monthly', t('cfg_twice_monthly', 'Twice a month')], ['monthly', t('cfg_monthly', 'Once a month')]];
    const quarterStart = (parseDay(cadence.anchor)?.getUTCMonth() || 0) % 3;
    const endDays = cadence.days.filter((day) => day < -1).sort((left, right) => right - left);
    // Weekdays never fall on a weekend, so nothing is asked about one.
    const weekends = unit !== 'week' || cadence.weekdays.some((day) => day === 0 || day === 6) || cadence.adjust !== 'none';
    const anchor = cadence.interval > 1 ? `<span class="fmp-set-date" data-patch-opaque data-key="${esc(cadence.anchorDrawn || cadence.anchor)}">${input(`type="date" data-cadence-anchor aria-label="${esc(t('cfg_anchor', 'Counting from'))}"`, cadence.anchor)}</span>` : '';
    return `<div class="fmp-set-chips" data-key="presets" role="group" aria-label="${esc(t('cfg_how_often', 'How often'))}">${presets.map(([id, label]) => chip('data-cadence-preset', id, label, preset === id)).join('')}${chip('data-cadence-custom', '1', t('cfg_custom', 'Custom'), custom)}</div>
      ${custom ? line(t('cfg_every', 'Every'), `${input(`type="number" min="1" max="52" step="1" data-cadence-interval aria-label="${esc(t('cfg_how_many', 'How many'))}"`, cadence.interval)}${select('data-cadence-unit', CADENCE_UNITS.map((id) => [id, unitLabel(id, cadence.interval > 1)]), unit, t('cfg_unit', 'Unit'))}`, 'every') : ''}
      ${anchor ? line(t('cfg_anchor', 'Counting from'), anchor, 'anchor') : ''}
      ${unit === 'week' ? line(t('cfg_pay_on', 'Pay on'), `<div class="fmp-set-week">${SEVEN.map((day) => `<button type="button" data-cadence-weekday="${day}" aria-pressed="${cadence.weekdays.includes(day)}" aria-label="${esc(weekdayName(day))}">${esc(weekdayName(day, 'short'))}</button>`).join('')}</div>`, 'weekdays') : ''}
      ${unit === 'quarter' && cadence.interval === 1 ? line(t('cfg_quarters_in', 'Quarters'), select('data-cadence-quarter', [0, 1, 2].map((first) => [first, [0, 3, 6, 9].map((offset) => monthName(first + offset, 'short')).join(', ')]), quarterStart, t('cfg_quarters_in', 'Quarters')), 'quarter') : ''}
      ${unit === 'year' ? line(t('cfg_in_months', 'In'), monthsMarkup(cadence), 'months') : ''}
      ${monthBased ? line(t('cfg_pay_on', 'Pay on'), `<div class="fmp-set-month">${Array.from({ length:31 }, (_value, index) => `<button type="button" data-cadence-day="${index + 1}" aria-pressed="${cadence.days.includes(index + 1)}"${index > 27 ? tip(t('cfg_short_month', 'A shorter month pays on its last day')) : ''}>${index + 1}</button>`).join('')}<button type="button" class="last" data-cadence-day="-1" aria-pressed="${cadence.days.includes(-1)}">${esc(t('cfg_last_day', 'Last day'))}</button></div>
        ${endDays.length ? `<div class="fmp-set-chips">${endDays.map((day) => chip('data-cadence-day', day, t('cfg_before_last', '{count} before the last', { count:-day - 1 }), true)).join('')}</div>` : ''}
        ${cadence.positions.map((position, index) => `<div class="fmp-set-position" data-cadence-position="${index}">${select('data-cadence-nth', POSITIONS.map((nth) => [nth, positionName(nth)]), position.nth, t('cfg_which_one', 'Which one'))}${select('data-cadence-position-weekday', SEVEN.map((day) => [day, weekdayName(day)]), position.weekday, t('cfg_weekday', 'Weekday'))}${remove('data-cadence-remove-position', t('cfg_remove', 'Remove'))}</div>`).join('')}
        <div class="fmp-set-adds">${cadence.positions.length < 12 ? core.ui.button({ label:t('cfg_add_position', 'A weekday, such as the 3rd Thursday'), icon:'fa-plus', tone:'quiet', attrs:'data-cadence-add-position' }) : ''}${custom ? `<span class="fmp-set-before">${input(`type="number" min="1" max="30" step="1" data-cadence-end-offset aria-label="${esc(t('cfg_days_before_last', 'Days before the last day'))}"`, '', '2')}${core.ui.button({ label:t('cfg_add_before_last', 'days before the last day'), icon:'fa-plus', tone:'quiet', attrs:'data-cadence-add-end-day' })}</span>` : ''}</div>`, 'days') : ''}
      ${custom && unit !== 'year' ? line(t('cfg_only_in_months', 'Only in'), monthsMarkup(cadence), 'months') : ''}
      ${weekends ? line(t('cfg_on_weekend', 'On a weekend'), `<div class="fmp-set-chips">${WEEKEND_ADJUSTMENTS.map(([id]) => chip('data-cadence-adjust', id, adjustLabel(id), cadence.adjust === id)).join('')}</div>`, 'weekend') : ''}`;
  }
  const monthsMarkup = (cadence) => `<div class="fmp-set-year">${Array.from({ length:12 }, (_value, index) => `<button type="button" data-cadence-month="${index + 1}" aria-pressed="${cadence.months.includes(index + 1)}">${esc(monthName(index, 'short'))}</button>`).join('')}</div>`;

  /* What the pattern comes out as: its words and its next six pay days. */
  function outcomeMarkup(cadence){
    let recurrence;
    try { recurrence = recurrenceFromCadence(cadence); }
    catch (error) { return `<p class="fmp-set-said bad" data-cadence-summary>${esc(error.message)}</p>`; }
    const dates = nextPayDates(recurrence, localToday(), 6);
    return `<div class="fmp-set-leaves" data-cadence-preview aria-label="${esc(t('cfg_next_pay_days', 'Next pay days'))}">${dates.length ? dates.map((date, index) => leaf(date, !index)).join('') : esc(t('cfg_no_pay_days', 'No pay days coming up'))}</div><p class="fmp-set-said" data-cadence-summary>${esc(recurrenceSummary(recurrence, { brief:true }))}</p>`;
  }

  function onCadenceClick(cadence, button){
    const data = button.dataset;
    const toggle = (list, value) => list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
    if (data.cadencePreset) { cadence.custom = false; applyCadencePreset(cadence, data.cadencePreset); ensureCadenceAnchor(cadence); }
    else if (data.cadenceCustom) cadence.custom = true;
    else if (data.cadenceWeekday !== undefined) cadence.weekdays = toggle(cadence.weekdays, Number(data.cadenceWeekday));
    else if (data.cadenceDay !== undefined) cadence.days = toggle(cadence.days, Number(data.cadenceDay));
    else if (data.cadenceMonth !== undefined) cadence.months = toggle(cadence.months, Number(data.cadenceMonth));
    else if (data.cadenceAdjust) cadence.adjust = data.cadenceAdjust;
    else if (data.cadenceAddEndDay !== undefined) {
      const offset = Math.round(Number(button.parentElement.querySelector('[data-cadence-end-offset]').value) || 2);
      if (offset >= 1 && offset <= 30 && !cadence.days.includes(-offset - 1)) cadence.days = [...cadence.days, -offset - 1];
    }
    else if (data.cadenceAddPosition !== undefined) cadence.positions = [...cadence.positions, { nth:3, weekday:4 }];
    else if (data.cadenceRemovePosition !== undefined) { const index = Number(button.closest('[data-cadence-position]').dataset.cadencePosition); cadence.positions = cadence.positions.filter((_position, at) => at !== index); }
    else return false;
    return true;
  }
  function onCadenceChange(cadence, control){
    if (control.matches('[data-cadence-interval]')) { cadence.custom = true; cadence.interval = Math.round(clampNumber(control.value, 1, 52, 1)); ensureCadenceAnchor(cadence); }
    else if (control.matches('[data-cadence-unit]')) {
      const before = cadence.unit;
      cadence.custom = true;
      cadence.unit = CADENCE_UNITS.includes(control.value) ? control.value : 'week';
      if (cadence.unit === 'week' && !cadence.weekdays.length) cadence.weekdays = [5];
      if (['month', 'quarter', 'year'].includes(cadence.unit) && !cadence.days.length && !cadence.positions.length) cadence.days = [1];
      if (before === 'year' && cadence.unit !== 'year') cadence.months = [];
      if (cadence.unit === 'year' && !cadence.months.length) cadence.months = [1];
      // A quarterly anchor only names the quarter months; it means nothing to another unit.
      if (cadence.interval === 1) cadence.anchor = '';
      ensureCadenceAnchor(cadence);
    }
    else if (control.matches('[data-cadence-anchor]')) cadence.anchor = parseDay(control.value) ? control.value : '';
    else if (control.matches('[data-cadence-quarter]')) { const first = Math.round(clampNumber(control.value, 0, 2, 0)); cadence.anchor = first ? `${localToday().slice(0, 4)}-0${first + 1}-01` : ''; }
    else if (control.matches('[data-cadence-nth],[data-cadence-position-weekday]')) {
      const row = control.closest('[data-cadence-position]'), position = cadence.positions[Number(row.dataset.cadencePosition)];
      if (position) { position.nth = Number(row.querySelector('[data-cadence-nth]').value); position.weekday = Number(row.querySelector('[data-cadence-position-weekday]').value); }
    }
    else return false;
    return true;
  }

  // ---- The pay plan, pay rule and split rule editors' parts -------------------------------------------------

  /* One number a rule asks for, typed as people write it. `fallback` is what applies while it is empty. */
  function valueControl(type, value, attrs, { fallback, label = '' } = {}){
    const shown = (raw) => (raw === undefined || raw === '' ? '' : ['cents', 'basis_points'].includes(type) && Number.isFinite(Number(raw)) ? String(Number(raw) / 100) : type === 'loose' ? looseFormat(raw) : String(raw));
    const all = `${attrs} data-param-type="${esc(type)}" aria-label="${esc(label)}"`;
    if (type === 'boolean') return select(all, [['', fallback === undefined ? t('cfg_not_set', 'Not set') : t('cfg_usual_value', 'Usual: {value}', { value:fallback ? t('cfg_yes', 'Yes') : t('cfg_no', 'No') })], ['true', t('cfg_yes', 'Yes')], ['false', t('cfg_no', 'No')]], value === undefined ? '' : String(value));
    const own = input(`${['cents', 'basis_points'].includes(type) ? 'type="number" step="0.01"' : type === 'number' ? 'type="number" step="any"' : 'type="text"'} ${all}`, shown(value), fallback === undefined ? t('cfg_per_person', 'Per person') : shown(fallback));
    return type === 'cents' ? `<span class="fmp-set-unit before"><i aria-hidden="true">${esc(currencySign())}</i>${own}</span>` : type === 'basis_points' ? `<span class="fmp-set-unit after">${own}<i aria-hidden="true">%</i></span>` : own;
  }
  let currency = 'USD';
  const currencySign = () => { try { return new Intl.NumberFormat(globalThis.PlatformLanguage?.formatLocale?.() || undefined, { style:'currency', currency, currencyDisplay:'narrowSymbol' }).formatToParts(0).find((part) => part.type === 'currency')?.value || currency; } catch (_) { return currency; } };

  /* The numbers of a rule, as the people who use it see them. */
  const numbersMarkup = (draft) => draft.parameters.map((parameter, index) => `<div class="fmp-set-line" data-rule-param="${index}" data-key="param-${index}"><span>${esc(text(parameter.label, humanized(parameter.key), t('cfg_new_number', 'New number')))}</span><div>${valueControl(parameter.type, parameter.type === 'boolean' && parameter.default === '' ? undefined : parameter.default, 'data-p="default"', { label:text(parameter.label, parameter.key) })}</div></div>`).join('');
  /* The same numbers as the formula sees them. */
  const parametersMarkup = (draft) => `<h4>${esc(t('cfg_numbers', 'Numbers it asks for'))}</h4>${draft.parameters.map((parameter, index) => `<div class="fmp-set-grid three" data-rule-param-more="${index}" data-key="more-${index}">${field(t('cfg_label', 'Label'), input('data-p="label" maxlength="200"', parameter.label))}${field(t('cfg_formula_name', 'Name in the formula'), input('data-p="key" spellcheck="false" maxlength="60" class="code"', parameter.key, 'rate_bps'))}${field(t('cfg_type', 'Type'), select('data-p="type" data-pay-rerender', PARAMETER_TYPES, parameter.type))}${remove('data-rule-remove-param', t('cfg_remove', 'Remove'))}</div>`).join('')}
    <div class="fmp-set-adds">${core.ui.button({ label:t('cfg_add_number', 'Add a number'), icon:'fa-plus', tone:'quiet', attrs:'data-rule-add-param' })}</div>`;

  /* One declared input, said in a line; opening it shows its fields. A split's input also says whom each row is about and which rows belong to an earning. */
  function inputMarkup(entry, index, open, record, split){
    const source = sourceFor(entry), named = !!(text(entry.provider) && text(entry.export));
    const custom = !PAY_SOURCES.length || entry.custom === true || (!source && named);
    // A collection is picked from what the server publishes as selectable; one that is not listed can still be named.
    const sources = [['', t('cfg_choose', 'Choose')], ...PAY_SOURCES.map((item) => [item.id, `${text(item.export).replace(/_/g, ' ')} (${item.provider})`]), ['__custom__', t('cfg_other_collection', 'Another published collection')]];
    const takes = array(source?.args), needs = array(source?.required_args);
    const about = [text(source?.description), source?.needs_args ? t('cfg_needs_options', 'Needs: {options}.', { options:joinList(needs) }) : takes.length ? t('cfg_takes_options', 'Options it takes: {options}.', { options:joinList(takes) }) : ''].filter(Boolean).join(' ');
    const fields = `list="cfgFields${index}" spellcheck="false"`;
    const conditions = entry.whereMode === 'json'
      ? `<textarea class="pp-input code" data-in="whereJson" spellcheck="false" aria-label="${esc(t('cfg_filter', 'Which rows'))}">${esc(entry.whereJson)}</textarea>${CONDITION_OPERATORS.length ? core.ui.button({ label:t('cfg_as_rows', 'Edit as rows'), icon:'fa-list', tone:'quiet', attrs:'data-in-where-mode="rules"' }) : ''}`
      : `${entry.rules.map((rule) => { const kind = operatorEntry(rule.operator)?.[2] || 'one'; return `<div class="fmp-set-grid three" data-in-cond>${input(`data-c="field" ${fields} aria-label="${esc(t('cfg_field', 'Field'))}"`, rule.field, 'assignee_key')}${select('data-c="operator" data-pay-rerender', operatorChoices(rule.operator), rule.operator, t('cfg_condition', 'Condition'))}${kind === 'none' ? '<span></span>' : input(`data-c="value" spellcheck="false" aria-label="${esc(kind === 'list' ? t('cfg_values', 'Values, comma separated') : t('cfg_value', 'Value'))}"`, rule.value, kind === 'time' ? 'now-30d' : '$payee.key')}${remove('data-in-remove-cond', t('cfg_remove', 'Remove'))}</div>`; }).join('')}
        <div class="fmp-set-adds">${core.ui.button({ label:t('cfg_add_condition', 'Add a condition'), icon:'fa-plus', tone:'quiet', attrs:'data-in-add-cond' })}${entry.rules.length > 1 ? select('data-in="match"', [['all', t('cfg_match_all', 'All of them')], ['any', t('cfg_match_any', 'Any of them')]], entry.match, t('cfg_match', 'How conditions combine')) : ''}${core.ui.button({ label:t('cfg_as_json', 'Edit as JSON'), icon:'fa-code', tone:'quiet', attrs:'data-in-where-mode="json"' })}</div>`;
    const summary = named ? `${text(entry.export).replace(/_/g, ' ')}${entry.rules.length ? ` \u00b7 ${t('cfg_conditions_count', '{count} conditions', { count:entry.rules.length })}` : ''}` : '';
    return `<div class="fmp-set-input" data-rule-input="${index}" data-key="input-${index}">
      <div class="fmp-set-input-head"><button type="button" class="fmp-fold" data-fold="input-${index}" aria-expanded="${open}">${icon('fa-chevron-right')}<b>${esc(text(entry.name, t('cfg_input_n', 'Input {name}', { name:index + 1 })))}</b><small>${esc(summary)}</small></button><div class="fmp-folded${open ? ' open' : ''}"${open ? '' : ' inert'}><div class="fmp-set-inner">
        <div class="fmp-set-grid">${field(t('cfg_formula_name', 'Name in the formula'), input('data-in="name" spellcheck="false" maxlength="60"', entry.name, 'projects'))}${PAY_SOURCES.length ? field(t('cfg_collection', 'Reads'), select('data-in="source" data-pay-rerender', sources, custom ? '__custom__' : text(source?.id)), { why:about }) : ''}${custom ? `${field(t('cfg_published_by', 'Published by'), input('data-in="provider" spellcheck="false"', entry.provider, 'payroll'))}${field(t('cfg_collection_name', 'Collection'), input('data-in="export" spellcheck="false"', entry.export, 'project_records'))}` : ''}${field(t('cfg_row_limit', 'Most rows'), input('type="number" min="1" max="5000" step="1" data-in="limit"', entry.limit, t('cfg_default', 'Default')))}${split ? '' : field(t('cfg_date_field', 'Date field'), input(`data-in="date" ${fields}`, entry.date, record ? t('cfg_optional', 'Optional') : 'clocked_out_at'), { why:record ? '' : t('cfg_date_field_why', 'Rows are grouped into periods by this date. Without one the input arrives whole as shared.') })}</div>
        <datalist id="cfgFields${index}">${array(source?.fields).map((name) => `<option value="${esc(name)}"></option>`).join('')}</datalist>
        ${!split && record ? `<label class="fmp-set-check"><input type="radio" name="cfgPrimary" data-in="primary"${entry.primary ? ' checked' : ''}><span>${esc(t('cfg_primary', 'One earning per row'))}</span></label>` : ''}
        <h4${tip(t('cfg_filter_why', '$payee.key, $payee.type and $payee.id stand for the payee; $members.keys and $members.ids for the members of a group.'))}>${esc(t('cfg_filter', 'Which rows'))}${icon('fa-circle-info')}</h4>${conditions}
        ${split ? splitInputMarkup(entry, index, fields) : ''}
        <h4>${esc(t('cfg_options', 'Options'))}</h4>${entry.args.map((arg) => `<div class="fmp-set-grid two" data-in-arg>${input(`data-a="key" spellcheck="false" aria-label="${esc(t('cfg_option', 'Option'))}"`, arg.key, 'facts')}${input(`data-a="value" spellcheck="false" aria-label="${esc(t('cfg_value', 'Value'))}"`, arg.value, 'true')}${remove('data-in-remove-arg', t('cfg_remove', 'Remove'))}</div>`).join('')}
        <div class="fmp-set-adds">${core.ui.button({ label:t('cfg_add_option', 'Add an option'), icon:'fa-plus', tone:'quiet', attrs:'data-in-add-arg' })}${core.ui.button({ label:t('cfg_remove_input', 'Remove this input'), icon:'fa-trash-can', tone:'quiet', attrs:'data-rule-remove-input' })}</div>
      </div></div></div>
    </div>`;
  }
  function splitInputMarkup(entry, index, fields){
    const window = entry.window;
    return `<h4${tip(t('cfg_member_why', 'The field naming the member (organization_user:<id>) a row is about. Rows about anyone who did not share the earning are left out.'))}>${esc(t('cfg_member', 'Member field'))}${icon('fa-circle-info')}</h4>${input(`data-in="member" ${fields} aria-label="${esc(t('cfg_member', 'Member field'))}"`, entry.member, 'assignee_key')}
      <h4${tip(t('cfg_matches_why', 'Each row field must equal that value of the earning, such as the job it was earned on. An earning without that value gets no rows.'))}>${esc(t('cfg_matches', 'Rows of the same earning'))}${icon('fa-circle-info')}</h4>${entry.matches.map((match) => `<div class="fmp-set-grid two" data-in-match>${input(`data-m="field" ${fields} aria-label="${esc(t('cfg_field', 'Field'))}"`, match.field, 'project_id')}${input(`data-m="token" list="cfgEarningTokens" spellcheck="false" aria-label="${esc(t('cfg_equals_earning', 'Equals the earning\u2019s'))}"`, match.token, '$earning.project_id')}${remove('data-in-remove-match', t('cfg_remove', 'Remove'))}</div>`).join('')}
      ${entry.matches.length < 4 ? `<div class="fmp-set-adds">${core.ui.button({ label:t('cfg_add_match', 'Match a field'), icon:'fa-plus', tone:'quiet', attrs:'data-in-add-match' })}</div>` : ''}
      <label class="fmp-set-check"${tip(t('cfg_window_why', 'A row is in when the span from its start to its end touches the window. With an end field each row also carries the exact seconds inside it.'))}>${switchMarkup('data-in="window_on" data-pay-rerender', window.on)}<span>${esc(t('cfg_window', 'Only rows that touch the earned day'))}</span></label>
      ${window.on ? `<div class="fmp-set-grid">${field(t('cfg_window_start', 'Start field'), input(`data-in="window_start" ${fields}`, window.start, 'from'))}${field(t('cfg_window_end', 'End field'), input(`data-in="window_end" ${fields}`, window.end, t('cfg_optional', 'Optional')))}${field(t('cfg_window_from', 'The window starts'), select('data-in="window_from" data-pay-rerender', [['day', t('cfg_window_day', 'When the earned day starts')], ['days', t('cfg_window_days', 'Some days before')], ['any', t('cfg_window_any', 'At any time before')]], window.from))}${window.from === 'days' ? field(t('cfg_window_count', 'Days before'), input('type="number" min="0" max="3660" step="1" data-in="window_days"', window.days)) : ''}</div>` : ''}`;
  }
  const inputsMarkup = (draft, open, record, split) => `<h4>${esc(t('cfg_inputs', 'What it reads'))}</h4>${draft.inputs.map((entry, index) => inputMarkup(entry, index, open.has(`input-${index}`), record, split)).join('')}
    ${draft.inputs.length < 8 ? `<div class="fmp-set-adds">${core.ui.button({ label:t('cfg_add_input', 'Add an input'), icon:'fa-plus', tone:'quiet', attrs:'data-rule-add-input' })}</div>` : ''}`;
  const formulaMarkup = (attrs, code, why, placeholder = '') => `<h4${tip(why)}>${esc(t('cfg_formula', 'Formula'))}${icon('fa-circle-info')}</h4><textarea class="pp-input code tall" ${attrs} spellcheck="false" autocapitalize="off" autocomplete="off" aria-label="${esc(t('cfg_formula', 'Formula'))}" placeholder="${esc(placeholder)}">${esc(code)}</textarea>`;

  function ruleAdvanced(draft, open){
    const record = draft.grain !== 'period';
    const always = `<label class="fmp-set-check"${tip(t('cfg_always_why', 'Even when nothing happened in it, as a salary does'))}>${switchMarkup('data-rule="always"', draft.always)}<span>${esc(t('cfg_always', 'Pay every period'))}</span></label>`;
    return `<div class="fmp-set-grid">${field(t('cfg_kind', 'Kind of pay'), select('data-rule="kind"', ruleKindChoices(draft), draft.kind))}${field(t('cfg_grain', 'Worked out'), select('data-rule="grain" data-pay-rerender', [['record', t('cfg_grain_record', 'Once per record')], ['period', t('cfg_grain_period', 'Once per period')]], record ? 'record' : 'period'))}
      ${record ? `${field(t('cfg_earned_at', 'Earned-date field'), input('data-rule="earned_at" spellcheck="false"', draft.earned_at, 'sold_at'), { why:t('cfg_earned_at_why', 'Holds the day it was earned. A row without it has not been earned yet.') })}${field(t('cfg_project', 'Project field'), input('data-rule="project" spellcheck="false"', draft.project, 'project_id'))}`
    : `${field(t('cfg_period', 'Period'), select('data-rule="period" data-pay-rerender', PAY_PERIODS, draft.period), { why:t('cfg_period_why', 'Earned on the last day of the period, once that day is over') })}${draft.period === 'week' ? field(t('cfg_week_starts', 'Weeks start on'), select('data-rule="week_starts"', SEVEN.map((day) => [day, weekdayName(day)]), draft.week_starts)) : ''}`}
      ${field(t('cfg_timezone', 'Time zone'), input('list="cfgZones" data-rule="timezone"', draft.timezone, t('cfg_timezone_schedule', 'The pay schedule\u2019s')))}</div>${record ? '' : always}<datalist id="cfgZones">${timezoneOptions(draft.timezone)}</datalist>
      ${parametersMarkup(draft)}${inputsMarkup(draft, open, record, false)}
      ${formulaMarkup('data-rule="code"', draft.code, record ? t('cfg_formula_record_why', 'Runs once per record. It sees unit { record, earned_at }, params, payee and shared. Return whole cents, { amount_cents, key?, description?, details? }, a list of those, or null for nothing. If it throws, that record is left unresolved, never paid as zero.') : t('cfg_formula_period_why', 'Runs once per period. It sees unit { period: { key, from, through }, rows: { input: [...] } }, params, payee and shared. Return whole cents, { amount_cents, key?, description?, details? }, a list of those, or null for nothing. If it throws, that period is left unresolved, never paid as zero.'), 'return Math.round(unit.record.contract_cents * params.rate_bps / 10000);')}`;
  }
  const splitAdvanced = (draft, open) => `<datalist id="cfgEarningTokens">${EARNING_TOKENS.map((token) => `<option value="${esc(token)}"></option>`).join('')}</datalist>${parametersMarkup(draft)}${inputsMarkup(draft, open, false, true)}
    ${formulaMarkup('data-split="code"', draft.code, t('cfg_formula_split_why', 'Runs once per earning. It sees earning { rule_id, unit, project_id, earned_on, record or period, line }, members [{ key, id, name }], rows (each input\u2019s rows for this earning), params and group. Return { [member.key]: weight } or { weight, reason, details }. A member left out or given 0 gets nothing. If it throws, the earning is left unresolved, never divided as zero.'))}`;

  /* The first day a version applies to. A past day is allowed, and said. */
  function startsMarkup(kind, draft, item, drawn){
    const day = text(draft.effective_from), replaces = array(item?.versions).some((version) => text(version?.effective_from) === day);
    const past = parseDay(day) && day < localToday();
    return `<div class="fmp-set-line" data-key="starts"><span>${esc(t('cfg_starts', 'Starts'))}</span><div><span class="fmp-set-date" data-patch-opaque data-key="${esc(drawn)}">${input(`type="date" data-${kind}="effective_from" data-pay-rerender aria-label="${esc(t('cfg_starts', 'Starts'))}"`, drawn)}</span>${past ? core.ui.status({ label:t('cfg_backdated', 'Backdated'), tone:'warn', tooltip:t('cfg_backdated_why', 'What was earned from that day is worked out again, and any difference is posted as a correction. Nothing already paid is changed.') }).replace('<span', '<span data-backdated') : ''}${replaces ? core.ui.status({ label:t('cfg_replaces', 'Replaces that version'), tone:'info' }) : ''}</div></div>`;
  }
  function historyMarkup(item, based){
    const info = versionInfo(item);
    return `<ul class="fmp-set-history">${[...info.versions].reverse().map((version) => {
      const from = text(version.effective_from), state = version === info.current ? [t('cfg_in_effect', 'In effect'), 'ok'] : from > localToday() ? [t('cfg_upcoming', 'Upcoming'), 'info'] : [t('cfg_past', 'Past'), 'muted'];
      const who = text(version.entered_by_name) ? t('cfg_entered_by', 'Entered {date} by {name}', { date:formatDay(version.entered_at), name:version.entered_by_name }) : version.entered_at ? t('cfg_entered', 'Entered {date}', { date:formatDay(version.entered_at) }) : '';
      return `<li><b>${esc(formatDay(from))}</b>${core.ui.status({ label:state[0], tone:state[1] })}<small>${esc(who)}</small>${from === based ? `<span class="fmp-muted">${esc(t('cfg_shown', 'Shown'))}</span>` : core.ui.button({ label:t('cfg_use_version', 'Use these values'), tone:'quiet', attrs:`data-pay-base="${esc(from)}"` })}</li>`;
    }).join('')}</ul>`;
  }

  // ---- What a change does to real people --------------------------------------------------------------------

  const face = (person, size = 26) => core.kit()?.avatar?.({ name:person.name, photoUrl:person.photo, id:person.id }, { size, square:person.square }) || '';
  function previewMarkup(preview, people, who = '', { had = false } = {}){
    if (preview.waiting) return core.ui.state({ icon:'fa-user-clock', title:t('cfg_preview_waiting', 'Not complete yet') }).replace('<div', `<div${tip(preview.waiting)}`);
    if (preview.error) return core.ui.state({ icon:'fa-triangle-exclamation', title:preview.error, retry:true });
    if (!preview.result) return `<div class="fmp-set-working"><p class="fmp-set-said">${icon('fa-circle-notch fa-spin')}${esc(t('cfg_working', 'Working out what changes'))}</p>${who || core.ui.skeleton(5)}</div>`;
    const result = object(preview.result), reached = Number(result.payee_count || 0), changes = Number(result.difference_count || 0);
    // Roles it is given to can have nobody in them yet: they stay listed.
    // A change that starts today moves nothing earned before it: what it would have come to over the last month says more.
    if (!had && !changes && !Number(result.unresolved_count || 0) && preview.had && (reached || who)) {
      const before = object(preview.had);
      return `<div data-pay-preview-summary><p class="fmp-set-said">${esc(t('cfg_nothing_earned', 'Nothing already earned changes.'))}</p>${before.working ? `<p class="fmp-set-said">${icon('fa-circle-notch fa-spin')}${esc(t('cfg_working_had', 'Comparing with the last 30 days'))}</p>` : Number(before.difference_count || 0) ? `<div data-pay-preview-had><h3 class="after">${esc(t('cfg_had_it', 'Had it been so for the last 30 days'))}</h3>${previewMarkup({ result:before }, people, '', { had:true })}</div>` : ''}</div>${before.working || Number(before.difference_count || 0) ? '' : who}`;
    }
    if (!reached) return `<div data-pay-preview-summary>${who ? `<p class="fmp-set-said">${esc(t('cfg_no_earnings', 'No earnings change'))}</p>${who}` : core.ui.state({ icon:'fa-user-plus', title:t('cfg_preview_nobody', 'Nobody is paid by this yet') })}</div>`;
    const held = Number(result.held_count || 0), stuck = Number(result.unresolved_count || 0);
    const flags = had ? '' : [
      held ? core.ui.status({ label:t('cfg_preview_held', '{count} held for review', { count:held }), tone:'warn', tooltip:t('cfg_preview_held_why', 'Already in a pay run, so the change waits for a decision') }) : '',
      stuck ? core.ui.status({ label:t('cfg_preview_stuck', '{count} not worked out', { count:stuck }), tone:'danger' }) : '',
      result.truncated ? core.ui.status({ label:t('cfg_preview_first', 'First 200 people'), tone:'muted' }) : ''
    ].join('');
    const known = (id, name) => ({ id, name:text(name, people[id]?.name, id), photo:people[id]?.photo });
    const rows = array(result.payees).slice(0, 25).map((entry) => {
      const id = text(entry.payee?.id), own = `${text(entry.payee?.type)}:${id}`, unresolved = array(entry.unresolved);
      // A group's split moves pay between its members: each has a row of their own under the group.
      const lines = new Map();
      array(entry.differences).forEach((difference) => { const key = text(difference.payee, own); if (!lines.has(key)) lines.set(key, []); lines.get(key).push(difference); });
      const top = Math.max(1, ...[...lines.values()].flatMap((list) => [sumOf(list, 'without_change_cents'), sumOf(list, 'target_cents')]));
      const row = (key, list, name) => {
        const before = sumOf(list, 'without_change_cents'), after = sumOf(list, 'target_cents'), pays = [...new Set(list.map((difference) => text(difference.pay_date)).filter(Boolean))];
        const detail = list.slice(0, 6).map((difference) => t('cfg_preview_line', '{unit}: {before} to {after}', { unit:text(difference.project_title, difference.unit), before:money(difference.without_change_cents, currency), after:money(difference.target_cents, currency) }) + (difference.handling === 'hold' ? ` (${t('cfg_held', 'held for review')})` : difference.pay_date ? `, ${t('cfg_paid_on', 'paid {date} on {schedule}', { date:formatDay(difference.pay_date), schedule:text(difference.schedule_name) })}` : '')).join('\n');
        return `<div class="fmp-set-change"${tip(detail)}><span class="who">${face({ ...known(key.split(':').slice(1).join(':'), name), square:key.startsWith('organization_connection') })}<b>${esc(known(key.split(':').slice(1).join(':'), name).name)}</b></span><span class="sum">${money(before, currency)} ${icon('fa-arrow-right')} <b>${money(after, currency)}</b></span><i class="bar" aria-hidden="true" style="--was:${Math.round(before / top * 100)}%;--now:${Math.round(after / top * 100)}%"></i><small>${pays.length && !had ? esc(t('cfg_paid_when', 'Paid {dates}', { dates:pays.slice(0, 2).map((date) => formatDay(date, { month:'short', day:'numeric' })).join(', ') })) : ''}</small><em class="${after < before ? 'less' : ''}">${esc(signedMoney(after - before, currency))}</em></div>`;
      };
      const members = [...lines.keys()].some((key) => key !== own);
      return `<li data-pay-preview-payee="${esc(own)}" data-key="${esc(own)}">${members || !lines.size ? `<div class="fmp-set-change alone"><span class="who">${face({ ...known(id, entry.payee_name), square:entry.payee?.type === 'organization_connection' })}<b>${esc(known(id, entry.payee_name).name)}</b></span></div>` : ''}${[...lines].map(([key, list]) => row(key, list, key === own ? entry.payee_name : '')).join('')}${unresolved.length ? core.ui.status({ label:t('cfg_not_worked_out', 'Not worked out'), tone:'danger', tooltip:text(unresolved[0].reason) }) : ''}${array(result.payees).length === 1 && !members && array(entry.differences).length > 1 ? earningsMarkup(entry.differences) : ''}${samplesMarkup(entry.samples, known)}</li>`;
    }).join('');
    const more = array(result.payees).length - 25;
    // One person had it been so: their row says it all.
    const figures = had && reached === 1 ? '' : `<div class="fmp-set-figures"${had ? '' : ' data-pay-preview-summary'}>${reached > 1 || !had ? core.ui.figure({ label:t('cfg_people', 'People'), value:String(had ? array(result.payees).length : reached) }) : ''}${had ? '' : core.ui.figure({ label:t('cfg_earnings_changed', 'Earnings changed'), value:String(changes) })}${core.ui.figure({ label:t('cfg_total_change', 'In total'), value:changes ? signedMoney(result.change_cents, currency) : t('cfg_no_change', 'No change') })}</div>`;
    return `${figures}${flags ? `<div class="fmp-set-flags">${flags}</div>` : ''}
      ${rows ? `<ul class="fmp-set-changes">${rows}</ul>` : `<div class="fmp-set-still">${who}</div>`}${more > 0 ? `<p class="fmp-muted">${esc(t('cfg_and_more', 'and {count} more', { count:more }))}</p>` : ''}`;
  }
  /* One person's earnings, each before and after: a week's hours and its overtime are one line, in the order they were earned. */
  function earningsMarkup(differences){
    const units = new Map();
    array(differences).forEach((difference) => { const key = text(difference.unit_label, difference.project_title, difference.unit), found = units.get(key) || { at:text(difference.earned_on, difference.unit), was:0, now:0 }; found.was += Number(difference.without_change_cents) || 0; found.now += Number(difference.target_cents) || 0; units.set(key, found); });
    const all = [...units].sort(([, left], [, right]) => left.at.localeCompare(right.at)), shown = all.slice(-8);
    return `<ul class="fmp-set-earnings">${all.length > shown.length ? `<li class="fmp-muted">${esc(t('cfg_earlier', '{count} earlier', { count:all.length - shown.length }))}</li>` : ''}${shown.map(([label, unit]) => `<li><span>${esc(label)}</span><span class="sum">${money(unit.was, currency)} ${icon('fa-arrow-right')} <b>${money(unit.now, currency)}</b></span></li>`).join('')}</ul>`;
  }
  const sumOf = (list, key) => list.reduce((total, entry) => total + (Number(entry[key]) || 0), 0);
  /* How a split would divide a group's latest earnings: a bar per member, with why on hover. */
  function samplesMarkup(samples, known){
    return array(samples).map((sample) => Object.entries(object(sample.lines)).map(([key, line]) => {
      const total = Number(line.total_weight || 0);
      const shares = array(line.shares).map((share) => { const person = known(share.id), part = total ? Math.round(Number(share.weight || 0) / total * 1000) / 10 : 0; return `<div class="fmp-set-share"${tip(share.reason)}>${face(person, 22)}<b>${esc(person.name)}</b><span>${part}%</span><em>${money(share.cents, currency)}</em><i aria-hidden="true" style="--part:${part}%"></i></div>`; }).join('');
      return `<div class="fmp-set-sample" data-split-sample="${esc(sample.unit)}:${esc(key)}"><header><span>${esc(formatDay(sample.earned_on))}</span><b>${money(line.amount_cents, currency)}</b></header>${shares || `<p class="fmp-muted">${esc(t('cfg_nobody_shares', 'Nobody would get a share'))}</p>`}</div>`;
    }).join('')).join('');
  }

  // ---- The page --------------------------------------------------------------------------------------------

  function mount(host, options = {}){
    if (!host) return null;
    if (host._firstMatePayrollSettings?.destroy) return host._firstMatePayrollSettings;
    core = root.FirstMatePayrollCore;
    core.ensureStyles();
    host.dataset.payrollSettingsMounted = '1';
    const orgId = text(options.orgId, APP.userOrgId);
    const toast = typeof options.showToast === 'function' ? options.showToast : (() => {});
    const onBack = typeof options.onBack === 'function' ? options.onBack : null;
    const embedded = options.embedded === true;
    const routeTab = text(options.routeTab, 'company_settings');
    // In a window over an app (Payroll's gear, AppChrome.settingsModal) the page's route stays the app's: opening a
    // schedule changes nothing in it, and options.scheduleId names the one to open with.
    const routed = options.routed !== false;
    const routeHandlerId = text(options.routeHandlerId, `payroll-settings-view:${routeTab}:${++mountSequence}`);
    const client = payrollClient(orgId);
    const { ui } = core;
    let destroyed = false, unregisterRoute = null, working = false, timer = 0;
    const state = {
      loading:true, error:'', section:'who',
      // What the lists need besides the schedules: the words for kinds of pay, and who is paid on which schedule.
      words:false, company:false,
      schedules:[],
      // The organization's pay default, which holds the schedule the company pays on; null until it has loaded.
      orgDefault:null, whenError:'', whenPicked:{}, whenFrom:'', whenDrawn:'', whenSaid:null,
      payrollSettings:null, payKinds:[],
      pay:{ loaded:false, error:'', rules:[], plans:[], splits:[], setups:[], defaults:[], people:{} },
      overview:overviews.get(orgId) || null, overviewError:'', time:null,
      // In who is paid: the lists shown whole, and the name looked for. In pay days: the month shown first.
      all:new Set(), query:'', month:0,
      open:new Set(), fresh:''
    };

    // Inside the settings window this fills it: the window's own padding and scrolling would frame every page twice.
    const windowBody = host.closest('.fm-settings-modal-body');
    windowBody?.classList.add('fmp-set-window');
    host.innerHTML = '<div class="fmp fmp-set"><div class="fmp-set-pages"></div></div>';
    const rootEl = host.firstElementChild;
    const pages = ui.slides(rootEl.firstElementChild);
    pages.first.innerHTML = '<div class="fmp-set-bar"></div><main></main>';
    const main = pages.first.lastElementChild, bar = pages.first.firstElementChild;
    let editor = null, formId = 0;

    const saved = (message) => toast(t('cfg_saved', 'Saved'), message, true);
    const failed = (error, message) => toast(message, text(error?.message), false);
    // Payroll's screens read their settings again (rates, schedules, whether a run needs approval).
    const tellPayroll = () => root.dispatchEvent(new Event('fm:payroll:settings'));

    // ---- Reads ----------------------------------------------------------------------------------------------

    const payItem = (kind, id) => (kind === 'plan' ? state.pay.plans : kind === 'split' ? state.pay.splits : state.pay.rules).find((item) => item.id === id) || null;
    const byName = (items) => [...items].sort((left, right) => (left.status === 'archived') - (right.status === 'archived') || text(left.name).localeCompare(text(right.name)));
    const activeSchedules = () => byName(state.schedules).filter((schedule) => schedule.status !== 'archived');

    async function loadSchedules(){
      const result = await client.listSchedules({ includeArchived:true });
      state.schedules = rows(result, 'schedules').map((item) => ({ ...object(item) }));
      currency = text(state.schedules.find((schedule) => schedule.status !== 'archived')?.currency, 'USD');
    }
    // The company's schedule choice fails on its own: schedules can still be edited without it.
    async function loadOrganizationDefault(){
      try {
        const value = object(await client.organizationDefault());
        state.whenError = '';
        state.orgDefault = { ...value, entries:array(value.entries), schedules:array(value.schedules) };
      } catch (error) { state.orgDefault = null; state.whenError = text(error?.message, t('cfg_default_failed', 'The company\u2019s pay schedule could not be loaded.')); }
    }
    async function loadVocabulary(){
      const vocabulary = await client.vocabulary();
      if (!vocabulary) return;
      state.payKinds = array(vocabulary.pay_kinds);
      applyVocabulary(vocabulary);
    }
    /* The schedules draw first; the rest is filled in as it comes. */
    // Plans, rules and splits fail on their own, so one place never hides another.
    async function loadPay(){
      const pay = root.PayrollAPI?.pay;
      const optional = (read) => typeof read === 'function' ? Promise.resolve().then(() => read(orgId)).catch(() => null) : Promise.resolve(null);
      try {
        if (typeof pay?.rules !== 'function' || typeof pay?.plans !== 'function') throw new Error(t('cfg_pay_unavailable', 'Pay plans are not available here.'));
        const [rules, plans, sources, splits, setups, defaults, directory] = await Promise.all([pay.rules(orgId), pay.plans(orgId), optional(pay.ruleSources), optional(pay.splitRules), optional(pay.setups), optional(pay.defaults), optional((id) => root.PayrollAPI.published?.read?.(id, 'directory'))]);
        PAY_SOURCES = array(sources).map((source) => ({ ...object(source), id:text(source?.id, `${text(source?.provider)}.${text(source?.export)}`) })).filter((source) => source.provider && source.export);
        const listed = (value, ...keys) => rows(value, ...keys).map((item) => ({ ...object(item) })).filter((item) => item.id);
        const users = [...array(directory?.users), ...array(directory?.resource_groups), ...array(directory?.connections)].map((user) => [text(user.id), { name:text(user.name, user.display_name, [user.first_name, user.last_name].filter(Boolean).join(' '), user.id), photo:text(user.photo_url, user.avatar_url) }]);
        Object.assign(state.pay, { rules:listed(rules, 'rules', 'pay_rules'), plans:listed(plans, 'plans', 'pay_plans'), splits:listed(splits, 'split_rules', 'pay_split_rules'), setups:array(setups), defaults:array(defaults), people:Object.fromEntries(users), groups:array(directory?.resource_groups), loaded:true, error:'' });
      } catch (error) { state.pay.error = text(error?.message, t('cfg_pay_failed', 'Pay plans could not be loaded.')); }
    }
    async function loadOverview(){
      try { state.overview = object(await client.overview()); state.overviewError = ''; overviews.set(orgId, state.overview); }
      catch (error) { if (!state.overview) state.overviewError = text(error?.message, t('cfg_overview_failed', 'Who is paid could not be loaded.')); }
    }
    async function load(){
      if (destroyed || !orgId) { state.loading = false; draw(); return; }
      state.error = '';
      // Payroll has usually read the schedules already.
      const known = array(core.store(orgId).get('schedules'));
      if (state.loading && known.length) { state.schedules = known.map((item) => ({ ...object(item) })); state.loading = false; draw(); }
      const again = () => { if (!destroyed && !state.loading) draw(); };
      const words = loadVocabulary().then(() => { state.words = true; });
      const rest = [
        Promise.all([loadPay(), words]).then(again),
        loadOverview().then(again),
        client.timeRules().then((value) => { state.time = value ? object(value) : null; again(); }),
        Promise.all([loadOrganizationDefault(), words, client.settings().then((value) => { state.payrollSettings = value; })]).then(() => { state.company = true; again(); })
      ];
      try { await loadSchedules(); }
      catch (error) { if (!state.schedules.length) state.error = text(error?.message, t('cfg_load_failed', 'Payroll settings could not be loaded.')); }
      if (destroyed) return;
      state.loading = false;
      draw();
      if (wanted && !editor) show(wanted);
      wanted = '';
      await Promise.all(rest);
    }
    // The schedule a link asked for, opened once.
    let wanted = text(options.at) || (routed ? text(object(root.Portal?.navigation?.read?.()).settingsEntity) : text(options.scheduleId));

    // ---- Pay days ---------------------------------------------------------------------------------------------

    /* How the company uses a schedule today: its default, or the kinds of earning it pays. */
    function scheduleUse(scheduleId){
      const today = localToday(), stored = array(state.orgDefault?.schedules);
      const known = [...EARNING_KINDS, ...Object.entries(EARNING_KIND_LABELS).filter(([kind]) => !EARNING_KINDS.some(([id]) => id === kind))];
      const kinds = known.filter(([kind]) => choiceOn(stored, kind, today)?.schedule_id === scheduleId);
      if (!kinds.length) return '';
      return `<span class="fmp-tag" data-schedule-use>${esc(kinds.some(([kind]) => kind === '*') ? t('cfg_default_schedule', 'Default') : kinds.map(([, label]) => label).join(', '))}</span>`;
    }
    // Each schedule keeps its colour on the calendar and in the list.
    const DOTS = ['--primary-readable,#d93025', '--fm-success,#067647', '--fm-warning,#b54708', '--fm-info,#175cd3'];
    const dotOf = (scheduleId) => `var(${DOTS[Math.max(0, activeSchedules().findIndex((schedule) => schedule.id === scheduleId)) % DOTS.length]})`;
    const paidOn = (scheduleId) => array(state.overview?.schedules).find((schedule) => schedule.id === scheduleId)?.payees || [];
    function scheduleRow(schedule){
      const archived = schedule.status === 'archived', next = archived ? '' : nextPayDates(schedule.recurrence, localToday(), 1)[0];
      return `<li data-key="${esc(schedule.id)}"><button type="button" class="fmp-set-row schedule${archived ? ' archived' : ''}${state.fresh === schedule.id ? ' fresh' : ''}" data-select-schedule="${esc(schedule.id)}">
        <i class="fmp-dot" aria-hidden="true" style="--dot:${archived ? 'var(--fm-text-4,#98a2b3)' : dotOf(schedule.id)}"></i><span class="name"><b>${esc(schedule.name)}</b><small>${esc(recurrenceSummary(schedule.recurrence, { brief:true }))}</small></span>${scheduleUse(schedule.id)}${facesOf(paidOn(schedule.id))}
        ${next ? `<span class="next" data-pay-date="${esc(next)}"${tip(t('cfg_next_pay_day', 'Next pay day'))}>${esc(formatDay(next, { weekday:'short', month:'short', day:'numeric' }))}</span>` : ''}${icon('fa-chevron-right')}</button></li>`;
    }
    /* Two months with every pay day in them, in its schedule's colour. */
    function calendarMarkup(){
      const today = localToday(), schedules = activeSchedules(), start = parseDay(today);
      const months = [0, 1].map((step) => new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + state.month + step, 1)));
      const first = (() => { try { const info = new Intl.Locale(globalThis.PlatformLanguage?.formatLocale?.() || navigator.language); return (info.getWeekInfo?.() || info.weekInfo)?.firstDay % 7 || 0; } catch (_) { return 0; } })();
      const from = dayKey(months[0]), through = dayKey(new Date(Date.UTC(months[1].getUTCFullYear(), months[1].getUTCMonth() + 1, 0)));
      const days = new Map();
      schedules.forEach((schedule) => payDates(schedule.recurrence, from, through).forEach((date) => days.set(date, [...(days.get(date) || []), schedule])));
      const month = (date) => {
        const count = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(), lead = (date.getUTCDay() - first + 7) % 7;
        return `<div class="fmp-cal-month" data-key="${esc(dayKey(date))}"><h4>${esc(dateName(date, { month:'long', ...(date.getUTCFullYear() === start.getUTCFullYear() ? {} : { year:'numeric' }) }))}</h4><div class="fmp-cal-grid">${SEVEN.map((day) => `<small>${esc(weekdayName((day + first) % 7, 'narrow'))}</small>`).join('')}${'<span></span>'.repeat(lead)}${Array.from({ length:count }, (_value, index) => {
          const key = dayKey(addDays(date, index)), paid = days.get(key) || [];
          return `<span class="${[paid.length ? 'pay' : '', key < today ? 'past' : '', key === today ? 'today' : ''].filter(Boolean).join(' ')}"${paid.length ? ` data-calendar-day="${esc(key)}" data-of="${esc(paid.map((schedule) => schedule.id).join(' '))}" style="--dot:${dotOf(paid[0].id)}"${tip(paid.map((schedule) => schedule.name).join(', '))}` : ''}>${index + 1}${paid.length > 1 ? `<i aria-hidden="true">${paid.slice(0, 4).map((schedule) => `<u style="--dot:${dotOf(schedule.id)}"></u>`).join('')}</i>` : ''}</span>`;
        }).join('')}</div></div>`;
      };
      return `<section class="fmp-set-card fmp-cal" data-key="calendar" aria-label="${esc(t('cfg_pay_days', 'Pay days'))}">${ui.iconButton({ label:t('cfg_month_back', 'Earlier'), icon:'fa-chevron-left', attrs:'data-month="-1"' })}${months.map(month).join('')}${ui.iconButton({ label:t('cfg_month_on', 'Later'), icon:'fa-chevron-right', attrs:'data-month="1"' })}</section>`;
    }
    const whenFrom = () => (parseDay(state.whenFrom) ? state.whenFrom : localToday());
    /* Which schedule pays whom: one for everyone, and any kind of pay that has its own. */
    function whenMarkup(){
      const stored = array(state.orgDefault?.schedules), from = whenFrom(), active = activeSchedules();
      const scheduleName = (id) => text(state.schedules.find((schedule) => schedule.id === id)?.name, t('cfg_gone_schedule', 'A schedule that no longer exists'));
      const row = (kind, label, fallback) => {
        const current = choiceOn(stored, kind, from);
        const picked = kind in state.whenPicked ? state.whenPicked[kind] : text(current?.schedule_id);
        const choices = [['', fallback], ...active.map((schedule) => [schedule.id, schedule.name]), ...(picked && !active.some((schedule) => schedule.id === picked) ? [[picked, t('cfg_archived_name', '{name} (archived)', { name:scheduleName(picked) })]] : [])];
        const later = stored.filter((choice) => choiceKind(choice) === kind && text(choice.effective_from) > from).sort((left, right) => text(left.effective_from).localeCompare(text(right.effective_from)))[0];
        // A choice that has been ended says what follows it, or the change would not show until its day.
        const next = later ? [scheduleName(later.schedule_id), later.effective_from] : current?.effective_through ? [fallback, core.addDays(current.effective_through, 1)] : null;
        const since = [
          current ? t('cfg_when_since', 'On {schedule} since {date}', { schedule:scheduleName(current.schedule_id), date:formatDay(current.effective_from) }) : '',
          current?.timing_basis === 'completed' ? t('cfg_when_completed', 'counted when the job is completed') : current?.timing_basis ? t('cfg_when_worked', 'counted when the work is done') : '',
          current?.clawback_cap_percent != null ? t('cfg_when_cap', 'at most {percent}% of a check taken back', { percent:Number(current.clawback_cap_percent) }) : ''
        ].filter(Boolean).join(', ');
        return `<div class="fmp-set-line${kind === '*' ? ' main' : ''}" data-when-kind="${esc(kind)}" data-key="when-${esc(kind)}"><span${tip(since)}>${esc(label)}</span><div>${select(`data-when-schedule${state.orgDefault ? '' : ' disabled'}`, choices, picked, t('cfg_schedule_for', 'Pay schedule for {kind}', { kind:lowerFirst(label) }))}${next ? `<small>${esc(t('cfg_when_later', '{schedule} from {date}', { schedule:next[0], date:formatDay(next[1]) }))}</small>` : ''}</div></div>`;
      };
      // A kind no longer offered keeps its row while the company still has a choice for it, so nothing is dropped unseen.
      const off = Object.entries(EARNING_KIND_LABELS).filter(([kind]) => kind !== '*' && !EARNING_KINDS.some(([id]) => id === kind) && stored.some((choice) => choiceKind(choice) === kind));
      const kinds = [...EARNING_KINDS.filter(([kind]) => kind !== '*'), ...off];
      const own = kinds.filter(([kind]) => text(choiceOn(stored, kind, from)?.schedule_id)).length;
      const changed = whenChanged(), past = from < localToday();
      return `<form class="fmp-set-when" data-when-form data-key="when" novalidate>
        ${state.whenError ? `<p class="fmp-set-said bad">${esc(state.whenError)}</p>` : ''}
        ${row('*', t('cfg_everyone', 'Everyone'), t('cfg_not_chosen', 'Not chosen yet'))}
        ${fold(state.open, 'kinds', t('cfg_other_kinds', 'Another schedule for one kind of pay'), kinds.map(([kind, label]) => row(kind, label, t('cfg_same', 'Same as everyone'))).join(''), { count:own })}
        <div class="fmp-folded${changed ? ' open' : ''}"${changed ? '' : ' inert'}><div><div class="fmp-set-save"><span>${esc(t('cfg_from', 'From'))}</span><span class="fmp-set-date" data-patch-opaque data-key="${esc(state.whenDrawn || from)}">${input(`type="date" required data-when-from aria-label="${esc(t('cfg_from', 'From'))}"`, state.whenDrawn || from)}</span>${past ? ui.status({ label:t('cfg_backdated', 'Backdated'), tone:'warn', tooltip:t('cfg_when_past_why', 'What is already on a pay run stays on the schedule it was posted on') }) : ''}<span class="fmp-set-do">${ui.button({ label:t('cancel', 'Cancel'), tone:'quiet', attrs:'data-when-cancel' })}<button type="submit" class="fmp-btn primary"><span>${esc(t('save', 'Save'))}</span></button></span></div></div></div>
      </form>`;
    }
    const whenChanged = () => {
      if (!state.orgDefault) return false;
      const stored = state.orgDefault.schedules, from = whenFrom();
      return JSON.stringify(scheduleChoicesFrom(stored, state.whenPicked, from)) !== JSON.stringify(scheduleChoicesFrom(stored, {}, from));
    };
    function approvalMarkup(){
      if (!state.payrollSettings) return '';
      const on = state.payrollSettings.approval_required !== false;
      return `<label class="fmp-set-switch" data-approval-setting data-key="approval"${tip(on ? t('cfg_approval_on_tip', 'The people you name approve each pay run before it is submitted or paid') : t('cfg_approval_off_tip', 'A pay run can be submitted and paid as soon as it is drafted'))}><span>${esc(t('cfg_approval', 'Pay runs need approval'))}</span>${switchMarkup('data-approval-required', on)}</label>`;
    }
    /* A titled part of a place, and what adds to it. */
    const card = (key, title, body, { action = '', attrs = '' } = {}) => `<section class="fmp-set-card" data-key="${key}" ${attrs}><header><h3>${esc(title)}</h3>${action}</header>${body}</section>`;
    const adds = (label, attrs) => ui.button({ label, icon:'fa-plus', attrs });
    function schedulesMarkup(){
      const live = activeSchedules(), archived = byName(state.schedules).filter((schedule) => schedule.status === 'archived');
      const approval = state.payrollSettings ? `<section class="fmp-set-card" data-key="approval">${approvalMarkup()}</section>` : '';
      if (!state.schedules.length) return ui.state({ icon:'fa-calendar-plus', title:t('cfg_no_schedules', 'No pay schedules yet'), action:ui.button({ label:t('cfg_new_schedule', 'New schedule'), icon:'fa-plus', tone:'primary', attrs:'data-add-schedule' }) }) + approval;
      return (live.length ? calendarMarkup() : '') + card('schedules', t('cfg_schedules', 'Pay schedules'), `<ul class="fmp-set-list">${live.map(scheduleRow).join('')}</ul>${archived.length ? fold(state.open, 'archived-schedules', t('cfg_archived', 'Archived'), `<ul class="fmp-set-list">${archived.map(scheduleRow).join('')}</ul>`, { count:archived.length }) : ''}`, { action:adds(t('cfg_new_schedule', 'New schedule'), 'data-add-schedule') })
        + card('when', t('cfg_paid_when', 'Who is paid when'), state.company ? whenMarkup() : ui.skeletonRows(1)) + approval;
    }

    // ---- Who is paid what ---------------------------------------------------------------------------------------

    const keyOf = (ref) => `${text(ref?.type)}:${text(ref?.id)}`;
    const personOf = (payee) => ({ id:text(payee?.id), name:text(payee?.name, state.pay.people[payee?.id]?.name, payee?.id), photo:state.pay.people[payee?.id]?.photo, square:payee?.type === 'organization_connection' });
    const rowOf = (key) => array(state.overview?.people).find((row) => keyOf(row.payee) === key) || null;
    const groupOf = (key) => array(state.overview?.groups).find((group) => group.id === key) || null;
    const usualOf = (key) => array(state.overview?.defaults).find((entry) => keyOf(entry.subject) === key) || null;
    const earnedWords = (cents) => (Number(cents) ? money(cents, currency) : '\u2013');
    /* Whose faces: up to four, and how many there are. */
    function facesOf(keys){
      const people = array(keys).map((key) => rowOf(key)?.payee).filter(Boolean).map(personOf);
      return people.length && core.kit()?.stack ? core.kit().stack(people.map((person) => ({ ...person, photoUrl:person.photo })), people.length, { label:people.slice(0, 20).map((person) => person.name).join(', ') + (people.length > 20 ? ` +${people.length - 20}` : '') }) : '';
    }
    /* What someone is paid, in words: their own figures stand out from what everyone in their role gets; a missing one says so. */
    const lineWords = (line) => { const rule = payItem('rule', line.rule_id); return array(line.missing).length ? t('cfg_no_what', 'No {what}', { what:lowerFirst(line.missing[0]) }) : rule ? ruleWords(rule, line.params, currency).pay : line.name; };
    const payWords = (lines) => array(lines).map((line) => `<span class="${array(line.missing).length ? 'bad' : line.own ? 'own' : ''}"${line.own ? tip(t('cfg_own_figure', 'Their own, not the usual')) : ''}>${esc(lineWords(line))}</span>`).join('');
    const gapWords = (gap) => (gap.kind === 'amount' ? t('cfg_no_what', 'No {what}', { what:lowerFirst(text(gap.what, t('cfg_amount', 'amount'))) }) : gap.kind === 'schedule' ? t('cfg_no_pay_day', 'No pay day') : Number(gap.count) === 1 ? t('cfg_one_unresolved', '1 earning not worked out') : t('cfg_many_unresolved', '{count} earnings not worked out', { count:gap.count }));
    const gapAction = (gap) => (gap.kind === 'amount' ? t('cfg_set_what', 'Set {what}', { what:lowerFirst(text(gap.what, t('cfg_amount', 'amount'))) }) : gap.kind === 'schedule' ? t('cfg_choose_pay_day', 'Choose a pay day') : t('cfg_look', 'Look'));
    function personRow(row){
      const key = keyOf(row.payee), person = personOf(row.payee), others = array(row.other_schedules), when = [text(row.schedule?.name), ...others.map((entry) => entry.name)].filter(Boolean);
      return `<li data-key="${esc(key)}"><button type="button" class="fmp-who-row${state.fresh === `pay:${key}` ? ' fresh' : ''}" data-pay-of="${esc(key)}" data-pay-name="${esc(person.name)}"${canPay() ? '' : ' disabled'}>${face(person, 30)}<b>${esc(person.name)}</b><span class="pay">${payWords(row.pay) || `<span>${esc(row.group?.name || '')}</span>`}</span><span class="when"${when.length > 1 ? tip([text(row.schedule?.name), ...others.map((entry) => `${EARNING_KIND_LABELS[entry.earning_kind] || humanized(entry.earning_kind)}: ${entry.name}`)].join('\n')) : ''}>${esc(when[0] || '')}${when.length > 1 ? ` +${when.length - 1}` : ''}</span><em>${row.pay.length ? esc(earnedWords(row.earned_cents)) : ''}</em>${icon('fa-chevron-right')}</button></li>`;
    }
    const FEW = 8;
    function groupMarkup(group, matches){
      const rowsIn = array(group.payees).map(rowOf).filter((row) => row && matches(row));
      if (!rowsIn.length) return '';
      const key = text(group.id, 'none'), usual = usualOf(key), open = canPay() && group.subject && group.subject.type !== 'organization';
      const all = state.query || state.all.has(key) || rowsIn.length <= FEW + 1, shown = all ? rowsIn : rowsIn.slice(0, FEW);
      const title = `<span class="tile">${icon(SUBJECT_ICONS[group.subject?.type] || 'fa-user')}</span><b>${esc(text(group.subject?.name, t('cfg_people', 'People')))}</b><span class="pay">${array(usual?.pay).length ? payWords(usual.pay) : open ? `<span>${esc(t('cfg_no_usual', 'No usual pay'))}</span>` : ''}</span>`;
      return `<section class="fmp-who-group" data-key="group-${esc(key)}" data-pay-group="${esc(key)}">${open ? `<button type="button" class="fmp-who-head${state.fresh === `pay:${key}` ? ' fresh' : ''}" data-pay-of="${esc(key)}" data-pay-name="${esc(group.subject.name)}"${tip(t('cfg_usual_pay_tip', 'What everyone in it is paid, unless they have their own'))}>${title}<em>${esc(earnedWords(group.earned_cents))}</em>${icon('fa-chevron-right')}</button>` : `<div class="fmp-who-head">${title}<em>${esc(earnedWords(group.earned_cents))}</em></div>`}
        <ul>${shown.map(personRow).join('')}</ul>${shown.length < rowsIn.length ? ui.button({ label:t('cfg_show_more', 'Show {count} more', { count:rowsIn.length - shown.length }), tone:'quiet', attrs:`data-show-all="${esc(key)}"` }) : ''}</section>`;
    }
    function needsMarkup(people){
      const needs = people.filter((row) => array(row.gaps).length);
      return needs.length ? `<section class="fmp-set-card fmp-set-needs" data-key="needs" data-pay-needs><ul>${needs.slice(0, 6).map((row) => {
        const key = keyOf(row.payee), person = personOf(row.payee), gap = row.gaps[0];
        return `<li data-key="${esc(key)}">${face(person, 30)}<b>${esc(person.name)}</b><span${tip(text(gap.reason))}>${row.gaps.map((entry) => `<span>${esc(gapWords(entry))}</span>`).join('')}</span>${canPay() ? ui.button({ label:gapAction(gap), attrs:`data-pay-of="${esc(key)}" data-pay-name="${esc(person.name)}" data-pay-gap="${esc(gap.kind)}"` }) : ''}</li>`;
      }).join('')}</ul>${needs.length > 6 ? `<p class="fmp-muted">${esc(t('cfg_and_more', 'and {count} more', { count:needs.length - 6 }))}</p>` : ''}</section>` : '';
    }
    function whoMarkupAll(){
      const waiting = payReady() || (state.overview ? '' : state.overviewError ? ui.state({ icon:'fa-triangle-exclamation', title:state.overviewError, retry:true }) : `<section class="fmp-set-card">${ui.skeletonRows(7, { lead:true })}</section>`);
      if (waiting) return waiting;
      const people = array(state.overview.people), paid = people.filter((row) => array(row.pay).length), rest = people.filter((row) => !array(row.pay).length && row.payee.type !== 'resource_group');
      const query = state.query.toLowerCase(), matches = (row) => !query || `${row.payee.name} ${row.group?.name || ''}`.toLowerCase().includes(query);
      const listed = new Set(array(state.overview.groups).map((group) => group.id)), others = array(state.overview.defaults).filter((entry) => !listed.has(keyOf(entry.subject)) && entry.subject.type !== 'organization');
      const groups = array(state.overview.groups).map((group) => groupMarkup(group, matches)).join(''), idle = rest.filter(matches);
      if (!paid.length) state.open.add('unpaid');
      const otherRow = (entry) => { const key = keyOf(entry.subject); return `<li data-key="${esc(key)}"><button type="button" class="fmp-who-row role${state.fresh === `pay:${key}` ? ' fresh' : ''}" data-pay-of="${esc(key)}" data-pay-name="${esc(entry.subject.name)}"><span class="tile">${icon(SUBJECT_ICONS[entry.subject.type] || 'fa-users')}</span><b>${esc(entry.subject.name)}</b><span class="pay">${payWords(entry.pay)}</span><span class="when">${esc(text(entry.schedule?.name))}</span><em></em>${icon('fa-chevron-right')}</button></li>`; };
      return `${needsMarkup(people)}<section class="fmp-set-card fmp-set-people" data-key="people" data-pay-people><header><h3>${esc(!paid.length ? t('cfg_nobody_paid', 'Nobody is paid yet') : paid.length === 1 ? t('cfg_paid_one', '1 person paid') : t('cfg_paid_count', '{count} people paid', { count:paid.length }))}</h3>${people.length > 12 ? ui.search({ value:state.query, label:t('cfg_find_person', 'Find someone'), attrs:'data-who-search' }) : ''}${paid.length ? `<small>${esc(t('cfg_last_30', 'Last 30 days'))}</small>` : ''}</header>${groups || (paid.length && query ? `<p class="fmp-muted">${esc(t('cfg_nobody_found', 'Nobody by that name is paid here'))}</p>` : '')}
        ${idle.length ? fold(query ? new Set(['unpaid']) : state.open, 'unpaid', t('cfg_not_paid', 'Not paid'), `<ul>${idle.map(personRow).join('')}</ul>`, { count:idle.length }) : ''}${others.length && !query && canPay() ? fold(state.open, 'other-roles', t('cfg_other_roles', 'Roles and types nobody paid has'), `<ul>${others.map(otherRow).join('')}</ul>`, { count:others.length }) : ''}</section>`;
    }

    // ---- Hours and approval ---------------------------------------------------------------------------------------

    /* What happens to a shift nobody ended: each a choice of a few, saved as it is made. */
    const feet = () => /-(US|LR|MM)\b/i.test(globalThis.PlatformLanguage?.formatLocale?.() || navigator.language || '');
    const farWords = (meters) => (!meters ? t('cfg_never', 'Never') : feet() ? (meters >= 1500 ? t('cfg_miles', '{count} mi', { count:Math.round(meters / 160.9) / 10 }) : t('cfg_feet', '{count} ft', { count:(Math.round(meters * 3.281 / 100) * 100).toLocaleString() })) : meters >= 1000 ? t('cfg_km', '{count} km', { count:meters / 1000 }) : t('cfg_meters', '{count} m', { count:meters }));
    function timeMarkup(){
      const time = state.time;
      if (!time || !time.time_clock) return '';
      const among = (list, value) => [...new Set([...list, Number(value)])].sort((left, right) => left - right);
      const hoursOf = (value) => (value ? t('cfg_hours_count', '{count} hours', { count:value }) : t('cfg_never', 'Never'));
      const minutesOf = (value) => (!value ? t('cfg_never', 'Never') : value < 60 || value % 60 ? t('cfg_minutes_count', '{count} minutes', { count:value }) : value === 60 ? t('cfg_one_hour', '1 hour') : t('cfg_hours_count', '{count} hours', { count:value / 60 }));
      const row = (key, label, list, words, why = '', after = '') => `<div class="fmp-set-line wide" data-key="${key}" data-time-row="${key}"><span${tip(why)}>${esc(label)}</span><div>${select(`data-time-rule="${key}"`, (list || []).map((value) => [value, words(value)]), time[key], label)}${after}</div></div>`;
      const trusts = time.auto_accept === 'location';
      return card('clock', t('cfg_forgot', 'When someone forgets to clock out'), [
        row('reminder_after_schedule_minutes', t('cfg_remind_after', 'Remind them after their day ends'), among([0, 15, 30, 60, 120], time.reminder_after_schedule_minutes), minutesOf, t('cfg_remind_after_why', 'Counted from the end of what they were scheduled for')),
        row('reminder_hours', t('cfg_remind_hours', 'Remind them once a shift reaches'), among([0, 8, 9, 10, 12, 14, 16], time.reminder_hours), hoursOf),
        row('auto_clock_out_hours', t('cfg_auto_close', 'Close the shift at'), among([0, 12, 14, 16, 20, 24], time.auto_clock_out_hours), hoursOf, t('cfg_auto_close_why', 'They are then asked when they stopped. Nothing is paid until that is settled.')),
        `<div class="fmp-set-line wide" data-key="auto_accept" data-time-row="auto_accept"><span${tip(t('cfg_accept_why', 'The time they say they stopped, for a shift that was closed for them'))}>${esc(t('cfg_accept', 'The stop time they give'))}</span><div>${select('data-time-rule="auto_accept"', [['never', t('cfg_accept_never', 'Waits for approval')], ...(time.location_tracking || trusts ? [['location', t('cfg_accept_location', 'Counts when their location agrees')]] : [])], time.auto_accept, t('cfg_accept', 'The stop time they give'))}${trusts ? select('data-time-rule="tolerance_minutes"', among([5, 10, 15, 30, 60], time.tolerance_minutes).map((value) => [value, t('cfg_within', 'within {span}', { span:minutesOf(value) })]), time.tolerance_minutes, t('cfg_tolerance', 'How close it has to be')) : ''}</div></div>`,
        time.location_tracking ? row('far_from_job_meters', t('cfg_far', 'Point out a punch this far from the job'), among([0, 150, 300, 800, 1600], time.far_from_job_meters), farWords) : ''
      ].join(''), { attrs:'data-time-rules' });
    }
    function hoursPlace(){
      const waiting = payReady();
      if (waiting) return waiting;
      const hidden = hiddenByKind(), hourly = byName(state.pay.rules).filter((rule) => rule.status !== 'archived' && !hidden.rules.has(rule.id) && kindOfRule(rule) === 'hourly' && Object.entries(object(object(versionInfo(rule).shown?.definition).parameters)).some(([key, declared]) => /overtime/i.test(`${key} ${text(declared?.label)}`)));
      const overtime = (rule) => { const { more } = ruleWords(rule, {}, currency); return itemRow('rule', rule, 'fa-business-time', `<small>${more.map((entry) => `<span>${esc(entry)}</span>`).join('')}</small>`); };
      return `${hourly.length ? card('overtime', t('cfg_overtime', 'Overtime'), `<ul class="fmp-set-list">${hourly.map(overtime).join('')}</ul>`) : ''}${timeMarkup()}` || ui.state({ icon:'fa-clock', title:t('cfg_no_hours', 'Nobody is paid by the hour') });
    }

    async function saveWhen(){
      if (!whenChanged()) return;
      await write(async () => {
        // Pressed twice: the first has saved it.
        if (!whenChanged()) return;
        const from = whenFrom(), current = object(state.orgDefault);
        const next = scheduleChoicesFrom(current.schedules, state.whenPicked, from);
        // The organization default also holds pay rules everyone starts from; they are sent back exactly as they were.
        await client.saveDefault({
          subject:{ type:'organization', id:orgId },
          entries:array(current.entries).map((entry) => pick(entry, ENTRY_FIELDS)),
          ...(array(current.distribution).length ? { distribution:current.distribution.map((entry) => pick(entry, DISTRIBUTION_FIELDS)) } : {}),
          schedules:next,
          ...(Number(current.revision || 0) > 0 ? { expected_revision:Number(current.revision) } : {})
        });
        Object.assign(state, { whenPicked:{}, whenFrom:'', whenDrawn:'' });
        await loadOrganizationDefault();
        saved(t('cfg_when_saved', 'From {date}', { date:formatDay(from) }));
      });
    }
    /* A write from a list: said when it fails. One at a time, and one asked for meanwhile waits its turn: a switch
       tapped twice ends up where it was left. The page is drawn from what is true once the last is done. */
    let writes = Promise.resolve(), waiting = 0;
    function write(work){
      waiting += 1;
      working = true;
      rootEl.classList.add('fmp-busy');
      writes = writes.then(async () => {
        try { await work(); tellPayroll(); }
        catch (error) { failed(error, t('not_done', 'That did not work')); }
        waiting -= 1;
        if (waiting) return;
        working = false;
        rootEl.classList.remove('fmp-busy');
        if (!destroyed) draw();
      });
      return writes;
    }

    // ---- Pay plans, rules and splits ----------------------------------------------------------------------------

    const inEffect = (entry, day) => text(entry?.effective_from) <= day && (!text(entry?.effective_through) || day <= text(entry.effective_through));
    const SUBJECT_ICONS = { organization:'fa-globe', role:'fa-id-badge', group_type:'fa-users', company_type:'fa-building' };
    /* Who a plan, rule or split pays today: the roles and types it is the usual pay of, then the people given it or
       their own figures in it. Each: { name, icon | person, set (their own figures, by rule) }. */
    function paidBy(kind, id){
      const day = localToday(), active = (entries) => array(entries).filter((entry) => inEffect(entry, day));
      const own = kind === 'plan' ? array(versionInfo(payItem('plan', id)).shown?.rules).map((reference) => reference.rule_id) : kind === 'rule' ? [id] : [];
      // Someone's own figure in a rule only says which plan they are on when that rule is in no other.
      const plansOf = (rule) => state.pay.plans.filter((plan) => plan.status !== 'archived' && array(versionInfo(plan).shown?.rules).some((reference) => reference.rule_id === rule));
      const only = own.filter((rule) => (kind === 'plan' ? plansOf(rule).every((plan) => plan.id === id) : plansOf(rule).length < 2));
      const splitNow = (list) => array(list).filter((entry) => text(entry.effective_from) <= day).sort((left, right) => text(left.effective_from).localeCompare(text(right.effective_from))).pop()?.split_rule_id;
      const given = (item) => kind === 'split' ? splitNow(item.distribution) === id : active(item.entries).some((entry) => kind === 'plan' ? entry.kind === 'plan' && entry.plan_id === id : entry.kind === 'add' && entry.rule_id === id);
      const set = (item) => Object.fromEntries(active(item.entries).filter((entry) => ['override', 'add'].includes(entry.kind) && entry.params && own.includes(entry.rule_id)).map((entry) => [entry.rule_id, entry.params]));
      return [
        ...state.pay.defaults.filter(given).map((item) => ({ name:text(item.subject_name, item.subject?.id), subject:item.subject, icon:SUBJECT_ICONS[item.subject?.type] || 'fa-users', set:set(item) })),
        ...state.pay.setups.filter((item) => given(item) || (kind !== 'split' && only.some((rule) => set(item)[rule]))).map((item) => { const who = object(item.payee), known = object(state.pay.people[who.id]); return { name:text(who.name, known.name, who.id), payee:who, person:{ id:who.id, name:text(who.name, known.name, who.id), photo:known.photo, square:who.type === 'organization_connection' }, set:set(item) }; }).sort((left, right) => left.name.localeCompare(right.name))
      ];
    }
    const whoTag = (who) => { const names = who.map((entry) => entry.name); return names.length ? `<span class="fmp-tag"${names.length > 1 ? tip(names.join(', ')) : ''}>${esc(names[0])}${names.length > 1 ? ` +${names.length - 1}` : ''}</span>` : ''; };
    function itemRow(kind, item, name, lines, extra = ''){
      const info = versionInfo(item), archived = item.status === 'archived', key = `${kind}:${item.id}`;
      const next = info.current ? info.upcoming[0] : info.shown;
      return `<li data-key="${esc(key)}" data-pay-card="${esc(key)}"${archived ? ' data-archived' : ''}><div class="fmp-set-row${archived ? ' archived' : ''}${state.fresh === key ? ' fresh' : ''}">
        <button type="button" class="open" data-pay-edit="${esc(key)}" aria-label="${esc(text(item.name, item.id))}"></button>
        <span class="tile">${icon(name)}</span><span class="name"><b${tip(text(item.description))}>${esc(text(item.name, item.id))}</b>${lines}</span>
        ${next && !archived ? `<span class="fmp-tag info">${esc(t('cfg_changes_on', 'Changes {date}', { date:formatDay(next.effective_from, { month:'short', day:'numeric' }) }))}</span>` : ''}${extra}
        ${ui.iconButton({ label:t('cfg_options_for', 'Options for {name}', { name:text(item.name, item.id) }), icon:'fa-ellipsis-vertical', attrs:`data-pay-menu="${esc(key)}"` })}</div></li>`;
    }
    const wordsLine = ({ pay, more }) => `<small><strong>${esc(pay)}</strong>${more.map((entry) => `<span>${esc(entry)}</span>`).join('')}</small>`;
    function planRow(plan){
      const references = array(versionInfo(plan).shown?.rules);
      const lines = references.map((reference) => { const rule = payItem('rule', reference.rule_id); return rule ? wordsLine(ruleWords(rule, reference.params, currency)) : `<small class="bad">${esc(t('cfg_gone_rule', 'A rule that no longer exists'))}</small>`; }).join('') || `<small>${esc(t('cfg_no_pay', 'Pays nothing yet'))}</small>`;
      const kinds = [...new Set(references.map((reference) => kindOfRule(payItem('rule', reference.rule_id))))];
      return itemRow('plan', plan, kinds.length === 1 ? KIND_ICONS[kinds[0]] || 'fa-money-bill' : 'fa-layer-group', lines, paidWords(plan));
    }
    /* Who a plan pays today and what it came to; before anyone is, whose usual pay it is. */
    function paidWords(plan){
      const view = array(state.overview?.plans).find((entry) => entry.id === plan.id), faces = facesOf(view?.payees);
      return faces ? `${faces}<em class="earned"${tip(t('cfg_last_30', 'Last 30 days'))}>${esc(earnedWords(view.earned_cents))}</em>` : whoTag(paidBy('plan', plan.id));
    }
    const ruleRow = (rule) => itemRow('rule', rule, KIND_ICONS[kindOfRule(rule)] || 'fa-calculator', wordsLine(ruleWords(rule, {}, currency)));
    const listOf = (id, items, draw, empty) => { const live = items.filter((item) => item.status !== 'archived'), gone = items.filter((item) => item.status === 'archived'); return `${live.length ? `<ul class="fmp-set-list">${live.map(draw).join('')}</ul>` : empty}${gone.length ? fold(state.open, `archived-${id}`, t('cfg_archived', 'Archived'), `<ul class="fmp-set-list">${gone.map(draw).join('')}</ul>`, { count:gone.length }) : ''}`; };
    const payReady = () => (state.pay.loaded && state.words ? '' : state.pay.error ? ui.state({ icon:'fa-triangle-exclamation', title:state.pay.error, retry:true }) : `<section class="fmp-set-card">${ui.skeletonRows(5, { lead:true })}</section>`);

    // A rule of a kind the company has switched off (commission, piece rate) is not offered: it is left out of the
    // list unless it still pays someone, and a plan made only of such rules goes with it. Nothing is deleted.
    function hiddenByKind(){
      const off = new Set(state.payKinds.filter((item) => !item.enabled).map((item) => text(item.kind)));
      const paying = new Set(state.payKinds.flatMap((item) => array(item.rules_paying).map((rule) => text(rule.id))));
      const rules = new Set(state.pay.rules.filter((rule) => !paying.has(rule.id) && array(rule.versions).length > 0 && array(rule.versions).every((version) => off.has(text(object(version?.definition).kind, 'commission')))).map((rule) => rule.id));
      const plans = new Set(state.pay.plans.filter((plan) => { const ids = array(plan.versions).flatMap((version) => array(version?.rules).map((reference) => text(reference?.rule_id))); return ids.length > 0 && ids.every((id) => rules.has(id)); }).map((plan) => plan.id));
      return { rules, plans };
    }
    /* Kinds of pay the company offers. Off hides the kind wherever pay is set up; it never stops a rule that already
       pays it, and those rules are named (docs/architecture/pay-rules.md, Kinds of pay offered). */
    function payKindsMarkup(){
      if (!state.payKinds.length) return '';
      return card('kinds', t('cfg_kinds_title', 'Kinds of pay'), state.payKinds.map((item) => {
        const paying = array(item.rules_paying), warn = !item.enabled && paying.length;
        return `<label class="fmp-set-switch"><span>${esc(text(EARNING_KIND_LABELS[item.kind], humanized(item.kind)))}</span>${warn ? `<i class="fas fa-triangle-exclamation" data-pay-kind-warn aria-hidden="true"${tip(t('cfg_kind_still_paid', 'Still paid by {rules}', { rules:paying.map((rule) => text(rule.name, rule.id)).join(', ') }))}></i>` : ''}${switchMarkup(`data-pay-kind="${esc(item.kind)}"`, item.enabled)}</label>`;
      }).join(''), { attrs:'data-pay-kinds' });
    }
    function plansMarkup(){
      const waiting = payReady();
      if (waiting) return waiting;
      const hidden = hiddenByKind(), rules = byName(state.pay.rules.filter((rule) => !hidden.rules.has(rule.id)));
      const empty = ui.state({ icon:'fa-layer-group', title:t('cfg_no_plans', 'No pay plans yet'), action:ui.button({ label:t('cfg_new_plan', 'New plan'), icon:'fa-plus', tone:'primary', attrs:'data-pay-new="plan"' }) });
      return card('plans', t('cfg_pay_plans', 'Pay plans'), listOf('plans', byName(state.pay.plans.filter((plan) => !hidden.plans.has(plan.id))), planRow, empty), { action:adds(t('cfg_new_plan', 'New plan'), 'data-pay-new="plan"'), attrs:'data-pay-list="plans"' })
        + splitsMarkup() + `<section class="fmp-set-card folds" data-key="rules">${fold(state.open, 'rules', t('cfg_rules', 'Pay rules'), `${listOf('rules', rules, ruleRow, '')}<div class="fmp-set-adds">${ui.button({ label:t('cfg_new_rule', 'New rule'), icon:'fa-plus', tone:'quiet', attrs:'data-pay-new="rule"' })}</div>`, { count:rules.filter((rule) => rule.status !== 'archived').length, attrs:'data-pay-list="rules"' })}</section>${payKindsMarkup()}`;
    }
    const splitSource = (name) => ({ time_shifts:t('cfg_from_hours', 'hours clocked'), work_roster:t('cfg_from_roster', 'who was on the job') })[name] || name.replace(/_/g, ' ');
    function splitsMarkup(){
      const row = (split) => {
        const definition = object(versionInfo(split).shown?.definition);
        const by = Object.values(object(definition.inputs)).map((entry) => splitSource(text(object(entry?.source).export))).filter(Boolean);
        return itemRow('split', split, 'fa-people-arrows', `<small><span>${esc(text(split.description) || (by.length ? t('cfg_split_by', 'From {what}', { what:joinList([...new Set(by)]) }) : t('cfg_split_people', 'From who is in the group')))}</span></small>`, whoTag(paidBy('split', split.id)));
      };
      return card('splits', t('cfg_splits_title', 'How groups share'), listOf('splits', byName(state.pay.splits), row, `<p class="fmp-muted">${esc(t('cfg_no_splits', 'Groups share equally'))}</p>`), { action:adds(t('cfg_new_split', 'New split'), 'data-pay-new="split"'), attrs:'data-pay-list="splits"' });
    }

    // ---- Drawing the lists --------------------------------------------------------------------------------------

    const SECTIONS = () => [{ id:'who', icon:'fa-user-group', label:t('cfg_who', 'Who\u2019s paid'), count:array(state.overview?.people).filter((row) => array(row.gaps).length).length }, { id:'plans', icon:'fa-layer-group', label:t('cfg_pay_plans', 'Pay plans') }, { id:'days', icon:'fa-calendar-day', label:t('cfg_pay_days', 'Pay days') }, { id:'hours', icon:'fa-clock', label:t('cfg_hours', 'Hours') }];
    const PLACES = { who:() => whoMarkupAll(), plans:() => plansMarkup(), days:() => schedulesMarkup(), hours:() => hoursPlace() };
    /* What is on screen, said to whoever asked (the assistant's suggestions follow it). */
    let placed = '', filling = false;
    function tellPlace(){
      // Someone by their first name, as people speak of them; a role, a type or a plan by its whole one.
      const person = editor?.kind === 'pay' && /^organization_user:/.test(editor.item.id), at = !editor ? state.section : editor.kind === 'pay' && !person ? 'role' : text(editor.kind);
      const name = !editor ? '' : person ? text(editor.item.name).split(/\s+/)[0] : text(editor.item?.name), key = `${at}|${name}|${editor?.item?.id || ''}`;
      if (key === placed) return;
      const first = !placed;
      placed = key;
      if (!first) options.onPlace?.({ at:editor && !editor.item ? `new_${at}` : at, name, filled:filling || !!editor?.filled });
    }
    function draw(){
      if (destroyed) return;
      drawBar();
      ui.patch(main, `<div data-key="${state.loading ? 'loading' : state.section}" class="fmp-set-place">${!orgId ? ui.state({ icon:'fa-building-circle-exclamation', title:t('cfg_no_org', 'Choose an organization first') }) : state.loading ? `<section class="fmp-set-card">${ui.skeletonRows(7, { lead:true })}</section>` : state.error ? ui.state({ icon:'fa-triangle-exclamation', title:state.error, retry:true }) : PLACES[state.section]()}</div>`);
    }
    const backButton = () => ui.iconButton({ label:t('back', 'Back'), icon:'fa-arrow-left', attrs:'data-pay-close' });
    const editorBar = (ed) => `${backButton()}<strong>${esc(ed.title)}</strong><span class="fmp-gap"></span>${ed.menu ? ui.iconButton({ label:t('cfg_more', 'More'), icon:'fa-ellipsis-vertical', attrs:'data-editor-menu' }) : ''}<button type="submit" class="fmp-btn primary"><span>${esc(ed.archived ? t('restore', 'Restore') : t('save', 'Save'))}</span></button>`;
    /* The three places; an editor has a bar of its own, with Back and Save. */
    function drawBar(){
      const row = editor?.form.querySelector('.fmp-set-bar');
      if (row) ui.patch(row, editorBar(editor));
      ui.patch(bar, `${onBack ? ui.iconButton({ label:t('cfg_back_to_payroll', 'Back to payroll'), icon:'fa-arrow-left', attrs:'data-payroll-settings-back data-key="back"' }) : ''}${embedded ? '' : `<h2 data-key="title">${esc(t('settings_title', 'Payroll settings'))}</h2>`}${ui.segments(SECTIONS(), state.section, { attr:'data-pay-section', label:t('settings_title', 'Payroll settings') })}`);
      tellPlace();
    }

    // ---- Editors ------------------------------------------------------------------------------------------------

    /*
     * An editor is a page of its own over the list. `spec`: title, attrs (what its form is), item, draft, name(draft) and
     * its placeholders, fields(ed) and side(ed) markup, collect(form), snapshot(ed) (what tells whether anything
     * changed), save(ed), menu(ed) items, changed(ed) once it is drawn, closed().
     */
    function edit(spec){
      const below = editor;
      pages.push((el) => {
        const ed = editor = { ...spec, el, below, formId:`fmpSetForm${++formId}`, open:new Set(spec.open), gone:false, saving:false, drawn:text(spec.draft?.effective_from) };
        el.innerHTML = `<form class="fmp-set-editor" id="${esc(ed.formId)}" ${spec.attrs} novalidate>
          <div class="fmp-set-bar">${editorBar(ed)}</div>
          <div class="fmp-folded" data-part="error" inert><div><p class="fmp-set-said bad" data-form-status role="alert"></p></div></div>
          <div class="fmp-folded" data-part="note" inert><div><p class="fmp-set-note"></p></div></div>
          <div class="fmp-set-cols ${esc(spec.layout || '')}"><div class="fields">${spec.head}<div data-part="fields"></div>${spec.rest || ''}</div>${spec.layout === 'alone' ? '' : `<aside data-part="side" ${spec.sideAttrs || ''} aria-live="polite"></aside>`}</div></form>`;
        const form = ed.form = el.firstElementChild;
        ed.part = (name) => el.querySelector(`[data-part="${name}"]`);
        ed.redraw = () => { ed.collect?.(form); ui.patch(ed.part('fields'), ed.fields(ed)); };
        ed.say = (message) => { const box = ed.part('error'); if (message) form.querySelector('[data-form-status]').textContent = message; box.classList.toggle('open', !!message); box.inert = !message; };
        ed.note = (words) => { const box = ed.part('note'); if (words) box.querySelector('p').textContent = words; box.classList.toggle('open', !!words); box.inert = !words; };
        ed.begin?.(ed);
        ui.patch(ed.part('fields'), ed.fields(ed));
        ed.before = ed.snapshot(ed);
        ed.changed?.(ed);
        form.addEventListener('submit', (event) => { event.preventDefault(); submit(ed); });
        form.addEventListener('click', (event) => onEditorClick(ed, event));
        form.addEventListener('input', (event) => { ed.say(''); ed.input?.(ed, event.target); });
        form.addEventListener('change', (event) => { ed.change?.(ed, event.target); });
        setTimeout(() => { const name = form.querySelector('.fmp-x-name'); if (!ed.gone && name && !text(name.value)) name.focus({ preventScroll:true }); }, 300);
        return () => { ed.gone = true; ed.stop?.(); };
      });
      drawBar();
    }
    const backOf = (ed) => ed.form.querySelector('[data-pay-close]');
    function close(){
      const ed = editor;
      if (!ed) return;
      editor = ed.below;
      ed.gone = true;
      ed.closed?.();
      pages.back();
      drawBar();
    }
    const changed = (ed) => !ed.saving && ed.snapshot(ed) !== ed.before;
    const discard = (anchor) => ui.confirm(anchor, { title:t('discard_changes', 'Discard your changes?'), confirmLabel:t('discard', 'Discard'), tone:'danger', align:'start' });
    async function leave(anchor){
      const ed = editor;
      if (!ed || ed.saving) return;
      if (changed(ed) && !await discard(anchor || backOf(ed))) return;
      if (editor === ed) close();
    }
    async function submit(ed){
      if (ed.saving) return;
      ed.say('');
      // Nothing was changed: no version of it is made.
      if (ed.known && !changed(ed)) { close(); return; }
      ed.saving = working = true;
      ed.form.classList.add('fmp-busy');
      try { await ed.save(ed); if (!destroyed && editor === ed) close(); tellPayroll(); }
      catch (error) {
        const said = text(error?.message, t('not_done', 'That did not work'));
        // Closed while it was being saved: the page is gone, so it is said over whatever is there now.
        if (destroyed || ed.gone) failed(error, t('not_done', 'That did not work')); else if (error?.code !== 'preview_required') { ed.say(said); ed.el.scrollTo({ top:0, behavior:'smooth' }); }
      }
      ed.saving = working = false;
      ed.form.classList.remove('fmp-busy');
    }
    function onEditorClick(ed, event){
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      if (button.dataset.payClose !== undefined) leave(button);
      else if (button.dataset.fold) toggleFold(button, ed.open);
      else if (button.dataset.payOf) openPayOf(button.dataset.payOf, button.dataset.payName);
      else if (button.dataset.editorMenu !== undefined) ui.menu(button, { align:'end', items:ed.menu(ed), onSelect:(item) => { item.run(button); } });
      else ed.click?.(ed, button);
    }
    const headMarkup = (kind, draft, name, about) => `<input class="fmp-x-name" data-${kind}="name" value="${esc(draft.name)}" maxlength="200" aria-label="${esc(t('file_name', 'Name'))}" placeholder="${esc(name)}">${about ? aboutMarkup(kind, draft) : ''}`;
    const aboutMarkup = (kind, draft) => `<textarea class="fmp-set-about-line" rows="1" data-${kind}="description" maxlength="2000" aria-label="${esc(t('cfg_description', 'Description'))}" placeholder="${esc(t('cfg_description', 'Description'))}">${esc(draft.description)}</textarea>`;

    // ---- A pay schedule -------------------------------------------------------------------------------------------

    function openSchedule(scheduleId, { sync = '' } = {}){
      const schedule = state.schedules.find((item) => item.id === scheduleId) || null, existing = schedule || {};
      if (!schedule && scheduleId) return;
      const cadence = cadenceFromRecurrence(object(existing.recurrence)), corrections = correctionPolicy(existing), delay = object(existing.delay);
      cadence.anchorDrawn = cadence.anchor;
      const timezone = text(existing.timezone, browserTimezone(), 'UTC');
      const open = new Set();
      const timing = text(existing.timing_basis, 'worked');
      const outcome = (ed) => ui.patch(ed.part('side'), outcomeMarkup(cadence));
      const changed = (ed) => { ed.say(''); ed.redraw(); outcome(ed); };
      edit({
        kind:'schedule', item:schedule, title:schedule ? t('cfg_schedule', 'Pay schedule') : t('cfg_new_schedule', 'New schedule'), known:!!schedule && schedule.status !== 'archived', archived:schedule?.status === 'archived', open, layout:'schedule',
        attrs:`data-schedule-form data-schedule-id="${esc(text(existing.id, '__new__'))}"`,
        head:`<input class="fmp-x-name" data-schedule-name value="${esc(existing.name)}" maxlength="200" aria-label="${esc(t('file_name', 'Name'))}" placeholder="${esc(t('cfg_schedule_name', 'Name, such as Weekly payroll'))}">`,
        rest:fold(open, 'advanced', t('cfg_advanced', 'Advanced'), `<div class="fmp-set-grid">
          ${field(t('cfg_timing', 'Pay counts'), select('data-schedule-timing', [['worked', t('cfg_timing_worked', 'When the work is done')], ['completed', t('cfg_timing_completed', 'When the job is completed')]], timing))}
          ${field(t('cfg_later_periods', 'Pay days held back'), input('type="number" min="0" max="26" data-delay-periods', Number(delay.periods || 0)), { why:t('cfg_later_periods_why', 'With 1, this week\u2019s work is paid on next week\u2019s pay day') })}
          ${field(t('cfg_later_days', 'Extra days held back'), input('type="number" min="0" max="365" data-delay-days', Number(delay.days || 0)))}
          ${field(t('cfg_paid_up', 'If paid work goes up'), select('data-correction-increase', CORRECTION_CHOICES.increase.map(([id]) => [id, correctionLabel(id, 'increase')]), corrections.increase), { why:t('cfg_correct_why', 'After it was in a pay run. What was already paid is never edited.') })}
          ${field(t('cfg_paid_down', 'If paid work goes down'), select('data-correction-decrease', CORRECTION_CHOICES.decrease.map(([id]) => [id, correctionLabel(id, 'decrease')]), corrections.decrease), { why:t('cfg_correct_why', 'After it was in a pay run. What was already paid is never edited.') })}
          ${field(t('cfg_cap', 'Most taken back per check'), `<span class="fmp-set-unit after">${input('type="number" min="0" max="100" step="0.01" data-schedule-clawback', Number(existing.clawback_cap_percent ?? 100))}<i aria-hidden="true">%</i></span>`)}
          ${field(t('cfg_timezone', 'Time zone'), input('list="cfgZones" data-schedule-timezone', timezone, 'America/New_York'))}<datalist id="cfgZones">${timezoneOptions(timezone)}</datalist></div>`),
        fields:() => cadenceMarkup(cadence),
        begin:(ed) => { ed.form._cadence = cadence; outcome(ed); },
        snapshot:(ed) => { try { return JSON.stringify(schedulePayload(ed.form, existing)); } catch (_) { return JSON.stringify([cadence, controlValue(ed.form, '[data-schedule-name]')]); } },
        click:(ed, button) => { if (onCadenceClick(cadence, button)) changed(ed); },
        change:(ed, control) => {
          if (onCadenceChange(cadence, control)) return changed(ed);
          // What the box shows is what is saved: a number outside its limits becomes the nearest one here, not on Save.
          if (control.matches('[data-delay-periods],[data-delay-days],[data-schedule-clawback]')) {
            const usual = control.matches('[data-schedule-clawback]') ? 100 : 0, kept = clampNumber(control.value === '' ? usual : control.value, 0, Number(control.max), usual);
            control.value = String(control.matches('[data-schedule-clawback]') ? kept : Math.round(kept));
          }
        },
        fill(ed, values){
          const set = (selector, value) => { const control = ed.form.querySelector(selector); if (control && value !== undefined) control.value = value; };
          set('[data-schedule-name]', values.name); set('[data-schedule-timing]', values.timing_basis); set('[data-delay-periods]', values.delay_periods); set('[data-delay-days]', values.delay_days); set('[data-schedule-clawback]', values.clawback_cap_percent);
          if (values.recurrence) { const next = cadenceFromRecurrence(values.recurrence); Object.keys(cadence).forEach((key) => { delete cadence[key]; }); Object.assign(cadence, next, { anchorDrawn:next.anchor }); }
          if (['timing_basis', 'delay_periods', 'delay_days', 'clawback_cap_percent'].some((key) => values[key] !== undefined) && !ed.open.has('advanced')) { const button = ed.form.querySelector('[data-fold="advanced"]'); if (button) toggleFold(button, ed.open); }
          changed(ed);
        },
        menu:schedule && schedule.status !== 'archived' ? (ed) => [{ id:'archive', label:t('cfg_archive', 'Archive'), icon:'fa-box-archive', tone:'danger', run:(anchor) => archiveSchedule(ed, schedule, anchor) }] : null,
        async save(ed){
          const payload = schedulePayload(ed.form, existing);
          let id = scheduleId;
          if (schedule) await client.updateSchedule(id, payload);
          else { const result = await client.createSchedule(payload); id = text(result?.schedule?.id, result?.id); }
          await Promise.all([loadSchedules(), loadOverview()]);
          state.fresh = id;
          draw();
          saved(payload.name);
        },
        closed:() => syncRoute('', 'replace')
      });
      if (sync) syncRoute(scheduleId, sync);
    }
    async function archiveSchedule(ed, schedule, anchor){
      if (!await ui.confirm(anchor, { title:t('cfg_archive_schedule', 'Archive {name}? Past pay runs stay.', { name:schedule.name }), confirmLabel:t('cfg_archive', 'Archive'), tone:'danger' })) return;
      await write(async () => { await client.archiveSchedule(schedule.id, Number(schedule.revision || 0)); await loadSchedules(); toast(t('cfg_archived', 'Archived'), schedule.name, true); if (editor === ed) close(); });
    }
    function syncRoute(scheduleId, history){
      if (!routed || root.Portal?.navigation?.applying) return;
      root.Portal?.navigation?.[history]?.({ tab:routeTab, ...(routeTab === 'company_settings' ? { sub:'payroll' } : { payrollView:'settings' }), settingsView:null, settingsEntity:text(scheduleId) || null }, { source:'payroll-schedule-selection', ownedKeys:['settingsEntity'] });
    }

    // ---- A pay plan, a pay rule, a split ----------------------------------------------------------------------------

    /* Who it pays today, and what each is paid by it: what the page shows until something is changed. */
    function whoMarkup(kind, item){
      const who = paidBy(kind, item.id), plan = kind === 'plan' ? array(versionInfo(item).shown?.rules) : [{ rule_id:item.id }];
      const plans = kind === 'rule' ? state.pay.plans.filter((entry) => entry.status !== 'archived' && array(versionInfo(entry).shown?.rules).some((reference) => reference.rule_id === item.id)) : [];
      const rowsNow = [
        ...plans.map((entry) => ({ name:text(entry.name), icon:'fa-layer-group', set:{ [item.id]:array(versionInfo(entry).shown.rules).find((reference) => reference.rule_id === item.id).params } })), ...who
      ].map((entry) => {
        const words = kind === 'split' ? [] : !plan.some((reference) => entry.set[reference.rule_id]) && plan.length > 1 ? [t('cfg_usual_rates', 'As set here')] : plan.map((reference) => ruleWords(payItem('rule', reference.rule_id), { ...object(reference.params), ...object(entry.set[reference.rule_id]) }, currency).pay);
        const inside = `<span class="who">${entry.person ? face(entry.person) : `<span class="tile">${icon(entry.icon)}</span>`}<b>${esc(entry.name)}</b></span><span>${words.map((line) => `<span>${esc(line)}</span>`).join('')}</span>`;
        const id = payOf(entry);
        return `<li data-key="${esc(id || entry.name)}">${id ? `<button type="button" data-pay-of="${esc(id)}" data-pay-name="${esc(entry.name)}"${tip(t('cfg_change_theirs', 'Change what {name} is paid', { name:entry.name }))}>${inside}${icon('fa-chevron-right')}</button>` : `<div>${inside}</div>`}</li>`;
      }).join('');
      return rowsNow ? `<h3>${esc(kind === 'split' ? t('cfg_shared_by', 'Shared this way by') : t('cfg_who_it_pays', 'Who it pays'))}</h3><ul class="fmp-set-who">${rowsNow}</ul>` : ui.state({ icon:'fa-user-plus', title:t('cfg_preview_nobody', 'Nobody is paid by this yet') });
    }
    /* Their own figures are changed where they are seen: the People editor for a role, a type or a person, as a page over
       this one. It shows what a change does before it saves it. */
    const canPay = () => core.allows('setup.change') && !!root.FirstMatePeople?.compensationPanel;
    const payOf = (entry) => { const of = object(entry.subject || entry.payee); return canPay() && of.id && of.type !== 'organization' ? `${of.type}:${of.id}` : ''; };
    const monthAgo = () => text(state.overview?.earned_from) || dayKey(addDays(parseDay(localToday()), -29));
    /* A plan or rule as if this version had started a month ago; not where another version came in since. */
    const versionAgo = (item) => (body) => { const from = monthAgo(); return text(body.effective_from) >= localToday() && !array(item?.versions).some((version) => text(version.effective_from) > from) ? { ...body, effective_from:from } : null; };
    /* Someone's pay as if what changes on `day` had changed a month ago. */
    function setupAgo(body, day){
      const from = monthAgo();
      if (day < localToday()) return null;
      const entries = array(body.entries).map((entry) => ({ ...entry, ...(entry.effective_from === day ? { effective_from:from } : {}), ...(entry.effective_through === dayBeforeKey(day) ? { effective_through:dayBeforeKey(from) } : {}) })).filter((entry) => !entry.effective_through || entry.effective_from <= entry.effective_through);
      return JSON.stringify(entries) === JSON.stringify(body.entries) ? null : { ...body, entries };
    }
    /* What is different, in words: each amount before and after, and the pay day. */
    function changesOf(was, now){
      const rules = [...new Set([...was.rules, ...now.rules].map((line) => line.rule_id))].map((id) => [was, now].map((view) => view.rules.find((line) => line.rule_id === id))).filter(([before, after]) => JSON.stringify(before?.params) !== JSON.stringify(after?.params));
      const none = t('cfg_not_paid_word', 'not paid'), scheduleName = (id) => text(state.schedules.find((schedule) => schedule.id === id)?.name, t('cfg_none', 'None'));
      const kinds = [...new Set([...Object.keys(was.schedules), ...Object.keys(now.schedules)])].filter((kind) => was.schedules[kind] !== now.schedules[kind]);
      const row = (label, before, after) => `<li><span>${esc(label)}</span><span class="sum">${esc(before)} ${icon('fa-arrow-right')} <b>${esc(after)}</b></span></li>`;
      const said = (line) => { const { pay, more } = ruleWords(payItem('rule', line.rule_id), line.params, currency); return { pay, more:more.join(', ') }; };
      const list = [...rules.map(([before, after]) => { const one = before && said(before), two = after && said(after), name = text(payItem('rule', (before || after).rule_id)?.name); return one && two && one.pay === two.pay ? row(name, one.more, two.more) : row(name, one?.pay || none, two?.pay || none); }), ...kinds.map((kind) => row(kind === '*' ? t('cfg_paid_on_label', 'Paid on') : EARNING_KIND_LABELS[kind] || humanized(kind), scheduleName(was.schedules[kind]), scheduleName(now.schedules[kind])))];
      return list.length ? `<ul class="fmp-set-diff" data-pay-diff>${list.join('')}</ul>` : '';
    }
    /* What an earning is for: its job, or the week or month it covers. */
    function unitWords(difference){
      const period = object(versionInfo(payItem('rule', difference.rule_id)).shown?.definition).period, date = parseDay(difference.unit);
      return text(difference.project_title) || (!date ? text(difference.unit) : period === 'week' ? t('cfg_week_of', 'Week of {date}', { date:formatDay(difference.unit, { month:'short', day:'numeric' }) }) : formatDay(difference.unit, { month:'short', day:'numeric' }));
    }
    function openPayOf(key, name, { gap = '' } = {}){
      const at = key.indexOf(':'), type = key.slice(0, at), id = key.slice(at + 1), group = type === 'resource_group' ? state.pay.groups.find((item) => item.id === id) : null;
      const members = array(group?.members).map((member) => ({ id:text(member.user_id), name:text(state.pay.people[text(member.user_id)]?.name) }));
      const person = !['role', 'group_type', 'company_type'].includes(type), pay = root.PayrollAPI?.pay || {};
      name = text(name, rowOf(key)?.payee.name, usualOf(key)?.subject.name, groupOf(key)?.subject?.name, state.pay.people[id]?.name, id);
      let panel = null;
      // One person's preview has the shape of everyone's, so it is shown the same way.
      const run = (org, body) => (body.payee ? pay.previewSetup(org, body).then((result) => { const differences = array(result?.differences).map((difference) => ({ ...difference, unit_label:unitWords(difference), change_cents:difference.delta_cents, without_change_cents:difference.posted_cents })), unresolved = array(result?.unresolved); return { payee_count:1, difference_count:differences.length, change_cents:result?.total_delta_cents, held_count:differences.filter((difference) => difference.handling === 'hold').length, unresolved_count:unresolved.length, payees:differences.length || unresolved.length ? [{ payee:body.payee, payee_name:name, differences, unresolved }] : [] }; }) : pay.previewDefault(org, body));
      edit({
        kind:'pay', item:{ id:key, name }, title:name, layout:'pay', known:true, attrs:`data-pay-of-form="${esc(key)}"`, sideAttrs:'data-pay-preview-result', head:'<div class="fmp-p-editor in"><div data-pay-of-body></div></div>',
        fields:() => '', collect:() => {}, snapshot:() => { if (!panel?.dirty()) return ''; try { return JSON.stringify(panel.payload()); } catch (error) { return error.message; } },
        begin:(ed) => {
          panel = root.FirstMatePeople.compensationPanel.mount(ed.form.querySelector('[data-pay-of-body]'), { orgId, branchId:text(options.branchId, 'default'), readOnly:false, bare:true, known:{ rules:state.pay.rules, plans:state.pay.plans, splitRules:state.pay.splits, schedules:state.schedules }, onChange:() => { ed.say(''); ed.preview?.(); },
            entity:{ ...(person ? { kind:type } : { home:{ kind:type, id } }), id, key, name, ...(group ? { traits:{ has_members:true }, members } : {}) } });
          previewer(ed, () => panel.payload(), run, { idle:() => idleMarkup(key, person), before:(body) => setupAgo(body, panel.view().from), lead:() => (ed.was ? changesOf(ed.was, panel.view()) : '') });
          panel.ready.then(() => { ed.was = panel.view(); });
          const stop = ed.stop;
          ed.stop = () => { stop(); panel?.destroy?.(); };
          // Come to for something missing: the box it goes in is ready to be typed in.
          if (gap) panel.ready.then(() => setTimeout(() => { if (ed.gone) return; const box = ed.form.querySelector(gap === 'schedule' ? '[data-comp-schedule-pick]' : '.pp-comp-row.missing [data-comp-param]'); box?.focus({ preventScroll:true }); box?.scrollIntoView({ block:'nearest', behavior:'smooth' }); }, 320));
        },
        fill:(ed, values) => panel.ready.then(() => { if (!ed.gone) panel.apply(values); }),
        async save(ed){
          await panel.save({ unseen:true });
          // Their pay rules are asked again, so what was missing is worked out now; everyone in a role follows on the next refresh.
          if (person && core.allows('earnings.refresh') && pay.refreshEarnings) await Promise.resolve(pay.refreshEarnings(orgId, [{ type, id }])).catch(() => null);
          await Promise.all([loadPay(), loadOverview()]);
          state.fresh = `pay:${key}`;
          draw();
          ed.below?.preview?.(0);
          saved(name);
        }
      });
    }
    /* Beside someone's pay before it is changed: what it came to and when it is next paid; beside a role's, its people. */
    function idleMarkup(key, person){
      const row = rowOf(key), of = groupOf(key);
      if (person) {
        const next = row && array(state.overview?.schedules).filter((schedule) => [row.schedule?.id, ...array(row.other_schedules).map((entry) => entry.id)].includes(schedule.id)).map((schedule) => schedule.next_pay_date).filter(Boolean).sort()[0];
        const role = row?.group && row.group.type !== 'organization' ? keyOf(row.group) : '', usual = role ? usualOf(role) : null;
        return `<div class="fmp-set-figures">${ui.figure({ label:t('cfg_last_30', 'Last 30 days'), value:earnedWords(row?.earned_cents) })}${next ? ui.figure({ label:t('cfg_next_pay_day', 'Next pay day'), value:formatDay(next, { weekday:'short', month:'short', day:'numeric' }) }) : ''}</div>${role && canPay() ? `<h3>${esc(t('cfg_usual_pay', 'Usual pay'))}</h3><ul class="fmp-set-who"><li><button type="button" data-pay-of="${esc(role)}" data-pay-name="${esc(row.group.name)}"><span class="who"><span class="tile">${icon(SUBJECT_ICONS[row.group.type] || 'fa-users')}</span><b>${esc(row.group.name)}</b></span><span>${array(usual?.pay).map((line) => `<span>${esc(lineWords(line))}</span>`).join('') || esc(t('cfg_none', 'None'))}</span>${icon('fa-chevron-right')}</button></li></ul>` : ''}`;
      }
      const people = array(of?.payees).map(rowOf).filter(Boolean);
      return people.length ? `<h3>${esc(t('cfg_who_it_pays', 'Who it pays'))}</h3><ul class="fmp-set-who">${people.map((entry) => { const id = keyOf(entry.payee), who = personOf(entry.payee); return `<li data-key="${esc(id)}"><button type="button" data-pay-of="${esc(id)}" data-pay-name="${esc(who.name)}"${tip(t('cfg_change_theirs', 'Change what {name} is paid', { name:who.name }))}><span class="who">${face(who)}<b>${esc(who.name)}</b></span><span>${array(entry.pay).map((line) => `<span>${esc(lineWords(line))}</span>`).join('')}</span>${icon('fa-chevron-right')}</button></li>`; }).join('')}</ul>` : ui.state({ icon:'fa-user-plus', title:t('cfg_preview_nobody', 'Nobody is paid by this yet') });
    }

    /* Works out what saving would change, as the form is filled in: one at a time, the latest form last. Nothing is
       saved. It reads everyone's earnings, which can take a while, so nothing is worked out until something is changed. */
    const noLead = () => '';
    /* `before(body)` is the same change as if it had started a month ago, or null: asked for when it moves nothing earned yet. */
    function previewer(ed, payload, run, { before = () => null, lead = noLead, idle = () => `${whoMarkup(ed.kind, ed.item)}${ed.example || ''}` } = {}){
      const side = ed.part('side'), preview = { idle:!!ed.item, waiting:'', error:'', result:null };
      let clock = 0, busy = false, again = false, asked = '';
      const untouched = () => !!ed.item && ed.before !== undefined && ed.snapshot(ed) === ed.before;
      const show = () => { side.classList.remove('stale'); ui.patch(side, `<div data-key="${preview.idle ? 'who' : 'change'}">${preview.idle ? '' : lead()}${preview.idle ? idle() : previewMarkup(preview, state.pay.people, ed.item ? idle() : '')}</div>`); };
      ed.shown = () => { if (preview.idle) show(); };
      async function go(){
        if (ed.gone) return;
        if (untouched()) { Object.assign(preview, { idle:true, waiting:'', error:'', result:null }); asked = ''; show(); return; }
        let wanted;
        try { ed.collect(ed.form); wanted = payload(); }
        catch (error) { Object.assign(preview, { idle:false, waiting:error.message, error:'', result:null }); asked = ''; show(); return; }
        const key = JSON.stringify(wanted);
        if (key === asked && !preview.error) { side.classList.remove('stale'); return; }
        if (busy) { again = true; return; }
        busy = true;
        if (preview.idle || preview.waiting || preview.error) { Object.assign(preview, { idle:false, waiting:'', error:'' }); show(); }
        const asIf = before(wanted), month = asIf ? Promise.resolve().then(() => run(orgId, asIf)).catch(() => null) : null;
        const result = await Promise.resolve().then(() => { if (typeof run !== 'function') throw new Error(t('cfg_preview_unavailable', 'A preview is not available here.')); return run(orgId, wanted); }).then((value) => ({ value }), (error) => ({ error:text(error?.message, t('cfg_preview_failed', 'This could not be worked out.')) }));
        busy = false;
        if (ed.gone) return;
        if (again || untouched()) { again = false; go(); return; }
        const compare = month && result.value && !Number(result.value.difference_count || 0) && !Number(result.value.unresolved_count || 0);
        Object.assign(preview, { result:result.value || null, error:result.error || '', had:compare ? { working:true } : null });
        asked = key;
        show();
        if (!compare) return;
        busy = true;
        const had = await month;
        busy = false;
        if (ed.gone) return;
        if (again || untouched()) { again = false; go(); return; }
        preview.had = object(had);
        show();
      }
      show();
      ed.preview = (delay = 900) => {
        clearTimeout(clock);
        // What is changed is said at once; what it comes to follows.
        if (lead !== noLead && !untouched()) { if (preview.idle) preview.idle = false; show(); }
        if (preview.result) side.classList.add('stale'); clock = setTimeout(go, delay);
      };
      ed.stop = () => clearTimeout(clock);
    }

    function planFields(ed){
      const { draft, item } = ed, included = new Map(draft.rules.map((reference) => [reference.rule_id, reference.params]));
      included.forEach((params, id) => ed.kept.set(id, params));
      const row = (id) => {
        const rule = payItem('rule', id), on = included.has(id), params = included.get(id) || ed.kept.get(id) || {};
        const name = text(rule?.name, id);
        if (!rule) return `<li class="fmp-set-rule on" data-plan-rule="${esc(id)}" data-key="${esc(id)}"><label class="fmp-set-switch"><span class="tile">${icon('fa-triangle-exclamation')}</span><span class="name"><b>${esc(name)}</b><small class="bad">${esc(t('cfg_gone_rule', 'A rule that no longer exists'))}</small></span>${switchMarkup('data-plan-include', on)}</label></li>`;
        const definition = object((versionOn(rule.versions, text(draft.effective_from)) || versionInfo(rule).shown)?.definition), declared = object(definition.parameters);
        const lines = [...new Set([...Object.keys(declared), ...Object.keys(params)])].map((key) => {
          const type = parameterTypeOf(declared[key], params[key]) || 'loose', label = paramLabel(declared[key], key);
          return `<div class="fmp-set-line"><span${tip(declared[key] ? '' : t('cfg_gone_number', 'The rule no longer asks for this. Clear it to remove it.'))}>${esc(label)}</span><div>${valueControl(type, params[key], `data-plan-param="${esc(key)}"`, { fallback:declared[key]?.default, label })}</div></div>`;
        }).join('');
        return `<li class="fmp-set-rule${on ? ' on' : ''}" data-plan-rule="${esc(id)}" data-key="${esc(id)}"><label class="fmp-set-switch"><span class="tile">${icon(KIND_ICONS[text(definition.kind, 'commission')] || 'fa-calculator')}</span><span class="name"><b${tip(text(rule.description))}>${esc(name)}</b>${wordsLine(ruleWords(rule, params, currency, text(draft.effective_from)))}</span>${switchMarkup('data-plan-include', on)}</label>${lines ? `<div class="fmp-folded${on ? ' open' : ''}"${on ? '' : ' inert'}><div>${lines}</div></div>` : ''}</li>`;
      };
      // What it pays, then what it could pay as well: where each is, it stays while the plan is open.
      const first = ed.order.filter((id) => !ed.off.has(id)), more = ed.order.filter((id) => ed.off.has(id));
      const rowsOf = (ids, key) => `<ul class="fmp-set-rules" data-key="${key}">${ids.map(row).join('')}</ul>`;
      const list = `${first.length ? rowsOf(first, 'rules') : ''}${more.length ? fold(ed.open, 'more', t('cfg_more_ways', 'More ways to pay'), rowsOf(more, 'more-rules'), { count:more.length }) : ''}`;
      return `<h3 data-key="pays">${esc(t('cfg_pays', 'Pays'))}</h3>${list || `<div data-key="none">${ui.button({ label:t('cfg_new_rule', 'New rule'), icon:'fa-plus', attrs:'data-rule-first' })}</div>`}
        ${startsMarkup('plan', draft, item, ed.drawn)}${item ? fold(ed.open, 'history', t('cfg_history', 'History'), historyMarkup(item, draft.based_on), { count:versionInfo(item).versions.length }) : ''}`;
    }
    /* The rule as it is being written, in words. */
    function draftWords(draft){
      const parameters = Object.fromEntries(draft.parameters.filter((parameter) => text(parameter.key)).map((parameter) => { const raw = text(parameter.default), value = raw === '' ? undefined : parameter.type === 'boolean' ? raw === 'true' : parameter.type === 'text' ? raw : Number(raw); return [parameter.key, { label:parameter.label, type:parameter.type, ...(value === undefined || Number.isNaN(value) ? {} : { default:value }) }]; }));
      return ruleWords({ name:text(draft.name), versions:[{ effective_from:'0000-01-01', definition:{ ...draft, parameters } }] }, {}, currency);
    }
    function writtenFields(ed){
      const { draft, item, kind } = ed, said = kind === 'rule' && draft.parameters.length ? draftWords(draft) : null;
      return `${said ? `<div class="fmp-set-words" data-key="words">${wordsLine(said)}</div>` : ''}${numbersMarkup(draft)}${startsMarkup(kind, draft, item, ed.drawn)}
        ${fold(ed.open, 'advanced', t('cfg_advanced', 'Advanced'), `${kind === 'rule' ? ruleAdvanced(draft, ed.open) : splitAdvanced(draft, ed.open)}`, { attrs:`data-${kind}-advanced` })}
        ${item ? fold(ed.open, 'history', t('cfg_history', 'History'), historyMarkup(item, draft.based_on), { count:versionInfo(item).versions.length }) : ''}`;
    }
    /* Adding, removing and reshaping what a rule or a split reads and asks for. */
    function changeWritten(ed, button){
      const { draft, kind } = ed, data = button.dataset;
      const at = (selector, name) => { const row = button.closest(selector); return name ? Number(row?.dataset[name]) : [...(button.closest('[data-rule-input]') || ed.form).querySelectorAll(selector)].indexOf(row); };
      const inputAt = Number(button.closest('[data-rule-input]')?.dataset.ruleInput);
      ed.collect(ed.form);
      const entry = draft.inputs[inputAt];
      const from = (index) => { for (const open of [...ed.open]) if (/^input-\d+$/.test(open)) { const was = Number(open.slice(6)); ed.open.delete(open); if (was !== index) ed.open.add(`input-${was > index ? was - 1 : was}`); } };
      if (data.ruleAddInput !== undefined) { if (draft.inputs.length < 8) { draft.inputs.push(kind === 'split' ? blankSplitInput() : blankRuleInput(draft.grain !== 'period' && !draft.inputs.some((item) => item.primary))); ed.open.add(`input-${draft.inputs.length - 1}`); } }
      else if (data.ruleRemoveInput !== undefined) { draft.inputs.splice(inputAt, 1); from(inputAt); }
      else if (data.inAddMatch !== undefined) entry.matches.push({ field:'', token:'$earning.project_id' });
      else if (data.inRemoveMatch !== undefined) entry.matches.splice(at('[data-in-match]'), 1);
      else if (data.inAddCond !== undefined) entry.rules.push({ field:'', operator:'equals', value:'' });
      else if (data.inRemoveCond !== undefined) entry.rules.splice(at('[data-in-cond]'), 1);
      else if (data.inAddArg !== undefined) entry.args.push({ key:'', value:'' });
      else if (data.inRemoveArg !== undefined) entry.args.splice(at('[data-in-arg]'), 1);
      else if (data.ruleAddParam !== undefined) draft.parameters.push({ key:'', label:'', type:'number', default:'' });
      else if (data.ruleRemoveParam !== undefined) draft.parameters.splice(at('[data-rule-param-more]', 'ruleParamMore'), 1);
      else if (data.inWhereMode) {
        try {
          const where = ruleInputWhere(entry, t('cfg_filter', 'Which rows'));
          if (data.inWhereMode === 'json') Object.assign(entry, { whereMode:'json', whereJson:where === undefined ? '' : JSON.stringify(where, null, 2) });
          else { const flat = flatWhere(where); if (!flat) throw new Error(t('cfg_nested', 'This filter has groups in it, so it stays as JSON.')); Object.assign(entry, { whereMode:'rules', match:flat.match, rules:flat.rules, whereJson:'' }); }
        } catch (error) { ed.say(error.message); return; }
      }
      else return;
      ed.say('');
      ui.patch(ed.part('fields'), ed.fields(ed));
      ed.preview();
    }

    const draftOf = { plan:planDraft, rule:ruleDraft, split:splitDraft };
    const NOUN = { plan:() => [t('cfg_plan', 'Pay plan'), t('cfg_new_plan', 'New plan'), t('cfg_plan_name', 'Name, such as Estimator')], rule:() => [t('cfg_rule', 'Pay rule'), t('cfg_new_rule', 'New rule'), t('cfg_rule_name', 'Name, such as Commission when sold')], split:() => [t('cfg_split', 'Split'), t('cfg_new_split', 'New split'), t('cfg_split_name', 'Name, such as By hours on the job')] };
    function openPay(kind, id = '', copy = false){
      const source = payItem(kind, id), item = copy ? null : source, pay = root.PayrollAPI?.pay || {};
      const draft = draftOf[kind](source, versionInfo(source).shown);
      if (copy) Object.assign(draft, { id:'', revision:0, status:'active', based_on:'', name:t('cfg_copy_of', 'Copy of {name}', { name:draft.name }) });
      const collect = { plan:collectPlanDraft, rule:collectRuleDraft, split:collectSplitDraft }[kind];
      const payloadOf = { plan:planPayload, rule:rulePayload, split:splitPayload }[kind];
      const [one, fresh, example] = NOUN[kind]();
      const payload = (ed) => {
        const out = payloadOf(ed.draft);
        const gone = kind === 'plan' && ed.draft.rules.find((reference) => !payItem('rule', reference.rule_id));
        if (gone) throw new Error(t('cfg_err_gone_rule', 'Turn off {rule}. That rule no longer exists.', { rule:gone.rule_id }));
        return out;
      };
      const listed = hiddenByKind().rules;
      edit({
        kind, item, draft, known:!!item && item.status !== 'archived', archived:item?.status === 'archived', title:item ? one : fresh, attrs:`data-pay-form="${kind}"`, sideAttrs:'data-pay-preview-result', layout:'pay',
        // A new rule or split is nothing without its formula, so it starts with Advanced open.
        open:kind !== 'plan' && !source ? ['advanced', 'input-0'] : [],
        head:headMarkup(kind, draft, example, true),
        fields:kind === 'plan' ? planFields : writtenFields,
        kept:new Map(),
        // A plan that pays nothing yet shows every way there is.
        off:new Set(kind === 'plan' && draft.rules.length ? state.pay.rules.map((rule) => rule.id).filter((ruleId) => !draft.rules.some((reference) => reference.rule_id === ruleId)) : []),
        order:kind === 'plan' ? [...new Set([...draft.rules.map((reference) => reference.rule_id), ...byName(state.pay.rules).filter((rule) => rule.status !== 'archived' && !listed.has(rule.id)).map((rule) => rule.id)])] : [],
        collect:(form) => collect(form, draft),
        begin:(ed) => previewer(ed, () => payload(ed), { plan:pay.previewPlan, rule:pay.previewRule, split:pay.previewSplitRule }[kind], { before:kind === 'split' ? undefined : versionAgo(item) }),
        changed:(ed) => {
          if (!item) { ed.preview(300); return; }
          // A split is easiest to read on something real: the latest earning a group shared this way.
          if (kind !== 'split' || typeof pay.previewSplitRule !== 'function') return;
          Promise.resolve().then(() => pay.previewSplitRule(orgId, payload(ed))).then((result) => { const known = (who, called) => ({ id:who, name:text(called, state.pay.people[who]?.name, who), photo:state.pay.people[who]?.photo }), entry = array(result?.payees).find((one) => array(one.samples).length); if (entry && !ed.gone) { ed.example = `<h3 class="after">${esc(t('cfg_example', 'Its latest'))}</h3>${samplesMarkup(entry.samples.slice(0, 1), known)}`; ed.shown(); } }).catch(() => {});
        },
        snapshot:(ed) => { ed.collect(ed.form); return JSON.stringify({ ...draft, based_on:'' }); },
        input:(ed) => { if (kind !== 'split') ed.redraw(); ed.preview(); },
        change:(ed, control) => {
          if (kind === 'rule' && control.matches('[data-pay-rerender]')) { ed.collect(ed.form); if (draft.grain !== 'period' && draft.inputs.length && !draft.inputs.some((entry) => entry.primary)) draft.inputs[0].primary = true; ui.patch(ed.part('fields'), ed.fields(ed)); }
          else if (control.matches('[data-pay-rerender],[data-plan-include]')) ed.redraw();
          ed.preview();
        },
        click:(ed, button) => {
          if (button.dataset.act === 'retry') ed.preview(0);
          else if (button.dataset.ruleFirst !== undefined) { close(); openPay('rule'); }
          else if (button.dataset.payBase) {
            const version = array(item?.versions).find((entry) => text(entry?.effective_from) === button.dataset.payBase);
            ed.collect(ed.form);
            Object.assign(draft, { ...draftOf[kind](item, version), name:draft.name, description:draft.description, effective_from:draft.effective_from });
            ed.kept.clear();
            ui.patch(ed.part('fields'), ed.fields(ed));
            ed.preview(0);
          }
          else if (kind !== 'plan') changeWritten(ed, button);
        },
        fill(ed, values){
          ed.collect(ed.form);
          const day = text(values.effective_from, draft.effective_from);
          if (values.definition) Object.assign(draft, draftOf[kind]({ id:draft.id, revision:draft.revision, status:draft.status, name:draft.name, description:draft.description }, { effective_from:draft.based_on, definition:values.definition }));
          Object.assign(draft, { effective_from:day }, values.name ? { name:values.name } : {}, values.description ? { description:values.description } : {});
          ed.drawn = day;
          if (values.params) draft.parameters.forEach((parameter) => { if (values.params[parameter.key] !== undefined) parameter.default = String(values.params[parameter.key]); });
          if (kind === 'plan' && values.rules) {
            draft.rules = values.rules.map((reference) => ({ rule_id:text(reference.rule_id), params:{ ...object(reference.params) } }));
            draft.rules.forEach((reference) => { ed.off.delete(reference.rule_id); if (!ed.order.includes(reference.rule_id)) ed.order.push(reference.rule_id); });
          }
          [['name', draft.name], ['description', draft.description]].forEach(([key, value]) => { const control = ed.form.querySelector(`[data-${kind}="${key}"]`); if (control) control.value = value; });
          ui.patch(ed.part('fields'), ed.fields(ed));
          ed.preview(0);
        },
        menu:item ? () => itemActions(kind, item) : null,
        async save(ed){
          ed.collect(ed.form);
          const out = payload(ed), run = { plan:pay.savePlan, rule:pay.saveRule, split:pay.saveSplitRule }[kind];
          if (typeof run !== 'function') throw new Error(t('cfg_pay_unavailable', 'Pay plans are not available here.'));
          const result = await run(orgId, out);
          if (kind === 'rule') state.open.add('rules');
          state.fresh = `${kind}:${text(result?.id, out.id)}`;
          await Promise.all([loadPay(), loadOverview()]);
          draw();
          saved(t('cfg_saved_from', '{name}, from {date}', { name:out.name, date:formatDay(out.effective_from) }));
        }
      });
    }
    function itemActions(kind, item){
      const again = (copy) => { if (editor) close(); openPay(kind, item.id, copy); };
      return [
        ...(editor ? [] : [{ id:'edit', label:item.status === 'archived' ? t('cfg_restore', 'Edit and restore') : t('edit', 'Edit'), icon:'fa-pen', run:() => again(false) }]),
        { id:'copy', label:t('duplicate', 'Duplicate'), icon:'fa-copy', run:() => again(true) },
        ...(item.status === 'archived' ? [] : [{ id:'archive', label:t('cfg_archive', 'Archive'), icon:'fa-box-archive', tone:'danger', run:(anchor) => archivePay(kind, item, anchor) }])
      ];
    }
    async function archivePay(kind, item, anchor){
      const name = text(item.name, item.id), pay = root.PayrollAPI?.pay || {};
      const title = kind === 'split' ? t('cfg_archive_split', 'Archive {name}? Groups that use it keep it.', { name }) : t('cfg_archive_pay', 'Archive {name}? Anyone paid by it stays on it.', { name });
      if (!await ui.confirm(anchor, { title, confirmLabel:t('cfg_archive', 'Archive'), tone:'danger' })) return;
      await write(async () => {
        await { plan:pay.archivePlan, rule:pay.archiveRule, split:pay.archiveSplitRule }[kind](orgId, item.id, Number(item.revision || 0) || undefined);
        await loadPay();
        toast(t('cfg_archived', 'Archived'), name, true);
        if (editor) close();
      });
    }

    // ---- Shown and filled in from elsewhere ---------------------------------------------------------------------------

    function goTo(section){
      if (!PLACES[section] || section === state.section) return;
      state.section = section; state.fresh = ''; pages.first.scrollTop = 0;
      draw();
    }
    const placeOf = { schedule:'days', plan:'plans', rule:'plans', split:'plans', pay:'who' };
    /* A place, or one thing in its editor: `days`, `plan:estimator`, `pay:role:crew`. An id alone is a pay schedule's (older links). */
    function show(at, { gap = '' } = {}){
      const asked = text(at);
      if (state.loading) { wanted = asked; return true; }
      const cutAt = asked.indexOf(':'), kind = cutAt < 0 ? '' : asked.slice(0, cutAt), id = cutAt < 0 ? '' : asked.slice(cutAt + 1);
      if (PLACES[asked]) { if (editor && !changed(editor)) close(); goTo(asked); return true; }
      const open = placeOf[kind] ? kind : 'schedule', target = placeOf[kind] ? id : asked;
      goTo(placeOf[open]);
      // Plans, rules, splits and people's pay are read after the schedules.
      // Someone's pay is told with what they earned and by the name their role has, which the overview knows.
      const read = () => open === 'schedule' || (state.pay.loaded && state.words && (open !== 'pay' || !!state.overview || !!state.overviewError));
      const go = () => { if (destroyed) return; if (open === 'schedule') openSchedule(target); else if (open === 'pay') { if (canPay() && target) openPayOf(target, '', { gap }); } else if (!target || payItem(open, target)) openPay(open, target); };
      once(read, go);
      return true;
    }
    function once(ready, work, tries = 100){ if (destroyed || !tries) return; if (ready()) work(); else setTimeout(() => once(ready, work, tries - 1), 100); }
    /*
     * The assistant's payroll_settings_fill: `{ place?, open?, id?, values?, note? }`. It shows the place, or opens the
     * thing and fills it in as if typed: nothing is saved, and what it does to people's pay is worked out beside it.
     * Something the person has changed in another editor is left as it is, under this one.
     */
    function fill(draft){
      const asked = object(draft), open = placeOf[text(asked.open)] ? text(asked.open) : '', id = text(asked.id);
      if (!open) return show(text(asked.place, 'who'));
      once(() => !state.loading && state.pay.loaded && state.words && (open !== 'pay' || !!state.overview || !!state.overviewError), () => {
        const same = editor && text(editor.kind) === open && text(editor.item?.id) === id;
        if (!same) {
          filling = Object.keys(object(asked.values)).length > 0;
          if (editor && (editor.filled || !changed(editor))) close();
          if (!editor) goTo(placeOf[open]);
          if (open === 'schedule') openSchedule(id); else if (open === 'pay') openPayOf(id, ''); else openPay(open, id);
          filling = false;
        }
        const ed = editor;
        if (!ed || text(ed.kind) !== open) return;
        ed.note(text(asked.note));
        const values = object(asked.values);
        if (!Object.keys(values).length) return;
        const before = marks(ed);
        ed.filled = { names:new Set(open === 'schedule' ? state.schedules.map((item) => item.id) : ['plan', 'rule', 'split'].includes(open) ? listFor(open).map((item) => item.id) : []), revision:revisionOf(open, id) };
        Promise.resolve(ed.fill(ed, values)).then(() => { if (!ed.gone) light(ed, before); });
      });
      return true;
    }
    const listFor = (kind) => ({ plan:state.pay.plans, rule:state.pay.rules, split:state.pay.splits })[kind] || [];
    const revisionOf = (kind, id) => Number((kind === 'schedule' ? state.schedules.find((item) => item.id === id) : kind === 'pay' ? [...state.pay.setups, ...state.pay.defaults].find((item) => keyOf(item.payee || item.subject) === id) : payItem(kind, id))?.revision || 0);
    /* What a form says, control by control, so what was filled in can be pointed at. */
    const marks = (ed) => new Map([...ed.form.querySelectorAll('input,select,textarea,[aria-pressed]')].map((control) => [control, control.matches('[aria-pressed]') ? control.getAttribute('aria-pressed') : control.type === 'checkbox' ? String(control.checked) : control.value]));
    function light(ed, before){
      const now = marks(ed);
      now.forEach((value, control) => {
        if (before.get(control) === value) return;
        const line = control.closest('.fmp-set-rule,.fmp-set-line,.fmp-set-field,[data-key="presets"]') || control;
        if (line.closest('[data-pay-of-body]')) return;
        line.classList.remove('fmp-filled'); void line.offsetWidth; line.classList.add('fmp-filled');
      });
      ed.form.querySelector('.fmp-filled')?.scrollIntoView({ block:'nearest', behavior:'smooth' });
    }
    /* What it filled in and has since saved for the person: its form is done with. */
    function settled(){
      const ed = editor;
      if (!ed?.filled) return;
      const kind = text(ed.kind), id = text(ed.item?.id);
      const made = id ? (revisionOf(kind, id) > ed.filled.revision ? id : '') : text((kind === 'schedule' ? state.schedules : listFor(kind)).find((item) => !ed.filled.names.has(item.id))?.id);
      if (!made) return;
      state.fresh = kind === 'schedule' ? made : `${kind}:${made}`;
      if (kind === 'rule') state.open.add('rules');
      close();
    }

    // ---- What people do on the lists ----------------------------------------------------------------------------------

    function onListClick(event){
      const button = event.target.closest('button');
      if (!button || button.disabled) return;
      const data = button.dataset;
      if (data.payrollSettingsBack !== undefined) onBack?.();
      else if (data.fold) toggleFold(button, state.open);
      else if (data.paySection) goTo(data.paySection);
      else if (data.payOf) openPayOf(data.payOf, data.payName, { gap:data.payGap });
      else if (data.showAll) { state.all.add(data.showAll); draw(); }
      else if (data.month) { state.month += Number(data.month); draw(); }
      else if (data.addSchedule !== undefined) openSchedule('');
      else if (data.selectSchedule) openSchedule(data.selectSchedule, { sync:'push' });
      else if (data.payNew) openPay(data.payNew);
      else if (data.payEdit) { const [kind, ...id] = data.payEdit.split(':'); openPay(kind, id.join(':')); }
      else if (data.payMenu) { const [kind, ...id] = data.payMenu.split(':'), item = payItem(kind, id.join(':')); if (item) ui.menu(button, { align:'end', items:itemActions(kind, item), onSelect:(choice) => { choice.run(button); } }); }
      else if (data.whenCancel !== undefined) { Object.assign(state, { whenPicked:{}, whenFrom:'', whenDrawn:'' }); draw(); }
      else if (data.act === 'retry') { if (state.section === 'days' || state.error) { state.loading = true; draw(); load(); } else { state.pay.error = state.overviewError = ''; draw(); Promise.all([loadPay(), loadOverview()]).then(draw); } }
    }
    // Over a pay schedule, its days stand out on the calendar.
    const pointed = (event) => { const id = event.target.closest?.('[data-select-schedule]')?.dataset.selectSchedule || ''; main.querySelectorAll('[data-calendar-day]').forEach((day) => day.classList.toggle('dim', !!id && !day.dataset.of.split(' ').includes(id))); };
    ['pointerover', 'focusin', 'pointerleave', 'focusout'].forEach((type) => pages.first.addEventListener(type, pointed));
    pages.first.addEventListener('input', (event) => { if (event.target.matches('[data-who-search]')) { state.query = event.target.value.trim(); draw(); } });
    pages.first.addEventListener('click', onListClick);
    pages.first.addEventListener('submit', (event) => { event.preventDefault(); if (event.target.matches('[data-when-form]') && event.target.querySelector('[data-when-from]').reportValidity()) saveWhen(); });
    pages.first.addEventListener('change', (event) => {
      const control = event.target;
      if (control.matches('[data-when-schedule]')) { state.whenPicked[control.closest('[data-when-kind]').dataset.whenKind] = text(control.value); draw(); }
      // The day it starts decides what counts as the current choice, so the rows are drawn again for it.
      else if (control.matches('[data-when-from]')) { if (parseDay(control.value)) { state.whenDrawn = state.whenDrawn || whenFrom(); state.whenFrom = control.value; draw(); } }
      else if (control.matches('[data-approval-required]')) {
        const approval_required = control.checked;
        write(async () => { state.payrollSettings = await client.saveSettings({ approval_required, expected_revision:Number(state.payrollSettings?.revision || 0) }); });
      } else if (control.matches('[data-time-rule]')) {
        const key = control.dataset.timeRule, value = key === 'auto_accept' ? control.value : Number(control.value);
        state.time = { ...state.time, [key]:value };
        write(async () => { try { state.time = object(await client.saveTimeRules({ [key]:value })); } catch (error) { state.time = await client.timeRules(); throw error; } });
      } else if (control.matches('[data-pay-kind]')) {
        const kinds = { [control.dataset.payKind]:control.checked };
        write(async () => { await client.setPayKinds(kinds); await loadVocabulary(); });
      }
    });
    // Escape belongs to an open menu, then to the editor (back to where it came from, asking first), and only then to the
    // window these settings are in. The portal closes its window from the document, so this hears the key before it does.
    const onEscape = (event) => {
      if (event.key !== 'Escape' || event.defaultPrevented || !rootEl.isConnected) return;
      const over = window.Portal?.modals?.top?.()?.el;
      if (over && !over.contains(rootEl)) return;
      if (document.querySelector('.pp-layer')) return;
      if (!editor || (event.target !== document.body && !event.target.contains?.(rootEl) && !rootEl.contains(event.target))) return;
      event.preventDefault(); event.stopPropagation(); leave();
    };
    window.addEventListener('keydown', onEscape, true);

    // Changed elsewhere (the assistant, another page): read again quietly; what is being edited is left alone.
    const updated = () => { if (working || destroyed) return; clearTimeout(timer); timer = setTimeout(async () => { if (working || destroyed) return; await Promise.all([loadSchedules().catch(() => null), loadOrganizationDefault(), loadPay(), loadOverview(), loadVocabulary().catch(() => null), client.timeRules().then((value) => { if (value) state.time = object(value); }), client.settings().then((value) => { if (value) state.payrollSettings = value; })]); if (working || destroyed) return; settled(); draw(); editor?.shown?.(); }, 400); };
    root.addEventListener('fm:payroll:updated', updated);

    if (routed) unregisterRoute = root.Portal?.navigation?.registerHandler?.(routeHandlerId, {
      priority:450,
      apply:(route) => {
        const active = routeTab === 'company_settings'
          ? route.tab === 'company_settings' && route.sub === 'payroll'
          : route.tab === routeTab && route.payrollView === 'settings';
        if (!active || state.loading) return;
        const wanted = text(route.settingsEntity), shown = text(editor?.form?.dataset.scheduleId);
        if (wanted === shown) return;
        if (editor) close();
        if (wanted) openSchedule(wanted);
      }
    });

    const controller = {
      destroy(){
        destroyed = true;
        clearTimeout(timer);
        unregisterRoute?.();
        root.removeEventListener('fm:payroll:updated', updated);
        window.removeEventListener('keydown', onEscape, true);
        pages.destroy();
        host.replaceChildren();
        windowBody?.classList.remove('fmp-set-window');
        delete host.dataset.payrollSettingsMounted;
        delete host._firstMatePayrollSettings;
      },
      refresh:() => load(),
      /** Reads again what may have been changed elsewhere; what is being edited is left alone. */
      reload:updated,
      /** What is on screen, for the assistant: the place, and what is open in its editor. */
      context:() => ({ settings_fill:true, settings_place:state.section, settings_tab:SECTIONS().find((item) => item.id === state.section)?.label || '', ...(editor ? { settings_open:text(editor.kind, 'schedule'), settings_open_name:text(editor.item?.name, editor.form?.querySelector('.fmp-x-name')?.value, editor.title), settings_open_id:text(editor.item?.id, editor.form?.dataset.scheduleId), unsaved_changes:changed(editor), filled_by_assistant:!!editor.filled } : {}) }),
      show, fill,
      /** Something typed is not saved, in an editor (or one under it) or in who is paid on which schedule. */
      unsaved(){ for (let ed = editor; ed; ed = ed.below) if (changed(ed)) return true; return whenChanged(); },
      /** Asks at `anchor`; resolves true when it may go. */
      discard
    };
    host._firstMatePayrollSettings = controller;
    draw();
    load();
    return controller;
  }

  // ---- With the assistant beside them --------------------------------------------------------------------------

  const FLOW_ID = 'payroll_settings';
  const flowsUrl = '/libraries/flows/agentic.js?v=20261230-gp743a';
  function assistantHere(){
    try { return root.Portal?.can?.('apps.assistant') !== false && typeof root.PlatformAssistant?.workspace === 'function'; } catch (_) { return false; }
  }
  function flowPlayer(){
    if (root.FirstMateAgenticFlow?.open) return Promise.resolve(root.FirstMateAgenticFlow);
    return new Promise((resolve, reject) => {
      const tag = document.createElement('script');
      tag.src = flowsUrl;
      tag.onload = () => (root.FirstMateAgenticFlow?.open ? resolve(root.FirstMateAgenticFlow) : reject(new Error('The assistant could not be loaded.')));
      tag.onerror = () => reject(new Error('The assistant could not be loaded.'));
      document.head.append(tag);
    });
  }
  /** The flow read ahead, so the assistant is there with the settings. Null where it is not to be had. */
  const warm = (orgId) => (assistantHere() ? flowPlayer().then((player) => player.preload(text(orgId, APP.userOrgId), FLOW_ID).then((flow) => (flow ? player : null))) : Promise.resolve(null)).catch(() => null);

  /* The settings are drawn at once, with the assistant's side kept free; it comes in when it is ready, and they move into
     its workspace as they are. Without it they have the whole window. */
  function open(body, options = {}){
    const orgId = text(options.orgId, APP.userOrgId), pane = document.createElement('div');
    pane.className = text(options.className);
    pane.dataset.payrollSettingsHost = '';
    let flow = null, closed = false;
    if (!assistantHere()) { body.append(pane); return mount(pane, options); }
    const box = document.createElement('div');
    box.className = 'fmp-set-beside waiting';
    box.append(pane);
    body.append(box);
    // What the assistant offers follows what is open: the flow's own words for it (its widget's config, config library).
    let offers = {}, answered = false;
    // Of what the assistant filled in itself, its own reply says what could be next (save it).
    const onPlace = ({ at, name, filled }) => { if (filled && answered) return; const words = array((filled && offers.filled) || offers[at]).map((line) => fill(text(line), { name })); flow?.suggest?.(words); };
    const settings = mount(pane, { ...options, onPlace });
    // On a phone the player's own header is the window's: it also switches between the conversation and the settings.
    const headed = (on) => body.closest('.fm-settings-modal')?.classList.toggle('fmp-set-phone', on);
    const alone = () => { if (closed) return; box.classList.remove('waiting'); if (!box.contains(pane)) box.append(pane); };
    warm(orgId).then((player) => {
      if (closed) return;
      if (!player) { alone(); return; }
      flow = player.open(box, {
        orgId, flowId:FLOW_ID, title:t('settings_title', 'Payroll settings'), fast:true, open:'settings', paneFirst:true, style:{ chat_side:'left', chat_width:30 },
        widgets:{ settings:{ phone:'pane', mount(el, ctx){ offers = object(object(ctx?.widget?.config).suggestions); el.append(pane); box.classList.remove('waiting'); return { refresh:() => settings.reload() }; } } },
        getContext:() => settings.context(),
        // What it filled in is shown first; then everything is read again, Payroll itself under the window too.
        onReply:(message) => {
          const draft = array(object(message?.data).renders).filter((render) => render?.type === 'payroll_settings_draft').at(-1);
          answered = array(object(message?.data).suggested_replies).length > 0;
          if (draft) { flow?.show?.('settings'); settings.fill(draft); }
          root.dispatchEvent(new Event('fm:payroll:updated'));
        },
        onError:() => { const failed = flow; flow = null; box.append(pane); failed?.close?.(); headed(false); alone(); }
      });
      headed(!!box.querySelector(':scope > .fmaf.is-phone'));
    }).catch((error) => { console.warn('[payroll-settings] the assistant could not open', error); alone(); });
    return { ...settings, back:() => !!flow?.back?.(), destroy(){ closed = true; settings.destroy(); try { flow?.close({ quiet:true }); } catch (_) {} box.remove(); } };
  }

  // payDates and describeRecurrence are exposed so tests can hold them against the server's payrollPayDates.
  // scheduleChoicesFrom is exposed so what the schedule panel saves can be held against the server's schema.
  root.FirstMatePayrollSettings = { mount, open, warm, payDates, describeRecurrence:recurrenceSummary, scheduleChoicesFrom };
})(window);
