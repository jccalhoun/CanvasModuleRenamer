// ==UserScript==
// @name         Canvas Module Renamer
// @namespace    https://github.com/jccalhoun
// @version      1.3.1
// @description  Rename Canvas modules to match a class schedule, with a live preview and undo
// @match        https://ivylearn.ivytech.edu/courses/*
// @grant        GM_getValue
// @grant        GM_setValue
// @downloadURL  https://raw.githubusercontent.com/jccalhoun/CanvasModuleRenamer/main/canvas-module-renamer.user.js
// @run-at       document-idle
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  const DAY_MS = 86400000;
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  const TOKENS = ['week', 'day', 'weekday', 'weekdayfull', 'date', 'longdate', 'year',
    'weekstart', 'weekend', 'topic'];
  const PRESETS = [ // the first one is the default
    ['Week {week} {weekday} {date}: {topic}', 'Week 3 Mon 6/23: Topic'],
    ['Week {week}, Day {day} ({weekday} {date}): {topic}', 'Week 3, Day 1 (Mon 6/23): Topic'],
    ['Week {week}, Day {day}: {topic}', 'Week 3, Day 1: Topic'],
    ['Week {week} ({weekstart}–{weekend}): {topic}', 'Week 3 (6/23–6/29): Topic'],
    ['{weekday} {date}: {topic}', 'Mon 6/23: Topic'],
  ];
  const BREAK_DAYS = 5; // a no-class range this long can be a full break week
  const MAX_RUNS = 10; // rename runs kept per course for undo

  // =========================================================================
  // Schedule and naming. Dates are 'yyyy-mm-dd' text or UTC midnight,
  // so time zones and daylight saving can't shift a day.
  // =========================================================================

  const parseIso = iso => new Date(iso + 'T00:00:00Z');
  const monthDay = d => (d.getUTCMonth() + 1) + '/' + d.getUTCDate();
  const shortDate = d => DAYS[d.getUTCDay()].slice(0, 3) + ' ' + monthDay(d);

  /**
   * Returns one slot per meeting day, in order. A slot with "missed" set is a day
   * the class would normally meet. A week lost to a long break is a single slot.
   */
  function buildSchedule(s, noClass) {
    const start = parseIso(s.start);
    const end = parseIso(s.end);
    const mondayOf = d => new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY_MS);
    const firstMonday = mondayOf(start);
    // If entries overlap, the longest wins, so a holiday inside a break doesn't split the break.
    const length = n => parseIso(n.to || n.from) - parseIso(n.from);
    const longestFirst = noClass.slice().sort((a, b) => length(b) - length(a));
    const weeks = new Map();
    for (let t = start.getTime(); t <= end.getTime(); t += DAY_MS) {
      const date = new Date(t);
      if (!s.days.includes(date.getUTCDay())) continue;
      const iso = date.toISOString().slice(0, 10);
      const off = longestFirst.find(n => iso >= n.from && iso <= (n.to || n.from));
      const key = mondayOf(date).getTime();
      if (!weeks.has(key)) weeks.set(key, []);
      weeks.get(key).push({ date, iso, off });
    }

    const isLong = off => off && off.to && parseIso(off.to) - parseIso(off.from) >= (BREAK_DAYS - 1) * DAY_MS;
    const slots = [];
    let weekCount = 0;
    for (const [key, days] of weeks) {
      const weekStart = new Date(key);
      const weekEnd = new Date(key + 6 * DAY_MS);
      const isBreak = days.every(d => isLong(d.off));
      const numbered = !isBreak || s.countEmptyWeeks;
      if (numbered) weekCount++;
      const week = s.countEmptyWeeks ? Math.round((weekStart - firstMonday) / (7 * DAY_MS)) + 1 : weekCount;
      // Missed days still count, so Wednesday stays Day 2 when Monday is off.
      (isBreak ? days.slice(0, 1) : days).forEach((d, i) => slots.push({
        date: d.date, iso: d.iso, week, day: i + 1, weekStart, weekEnd, isBreak, numbered,
        missed: !!d.off, reason: d.off ? (d.off.reason || '').trim() : '',
      }));
    }
    return slots;
  }

  function formatName(format, meeting, topic) {
    const d = meeting.date;
    const values = {
      week: meeting.week,
      day: meeting.day,
      weekday: DAYS[d.getUTCDay()].slice(0, 3),
      weekdayfull: DAYS[d.getUTCDay()],
      date: monthDay(d),
      longdate: MONTHS[d.getUTCMonth()] + ' ' + d.getUTCDate(),
      year: d.getUTCFullYear(),
      weekstart: monthDay(meeting.weekStart),
      weekend: monthDay(meeting.weekEnd),
      topic: topic.trim(),
    };
    const name = format.replace(/\{(\w+)\}/g, (all, key) => (key in values ? String(values[key]) : all));
    // With no topic, drop the leftover ": " at the end.
    return (values.topic ? name : name.replace(/[\s:,|–—-]+$/, '')).trim();
  }

  /** Name for the module of a day or week with no class. */
  function missedName(format, slot) {
    const label = 'No class' + (slot.reason ? ' - ' + slot.reason : '');
    if (slot.isBreak) {
      const range = monthDay(slot.weekStart) + '–' + monthDay(slot.weekEnd);
      return (slot.numbered ? 'Week ' + slot.week + ' (' + range + ')' : range) + ': ' + label;
    }
    const name = formatName(format, slot, label);
    return format.includes('{topic}') ? name : name + ': ' + label;
  }

  const BREAK = /\b(?:spring|fall|winter|thanksgiving|holiday) break\b/i;
  const isBreakTopic = topic => BREAK.test(topic);
  const isNoClassTopic = topic => /\bno class(?:es)?\b/i.test(topic) || isBreakTopic(topic);

  /**
   * Gives each slot its module, in Canvas order. A missed day uses up the module that
   * would have been taught that day. A full break week only uses a module that is
   * already marked as a break or no class. "overrides" ({ iso: true/false }) wins.
   */
  function assignSlots(slots, modules, overrides) {
    const assigned = new Map();
    const noClass = m => isNoClassTopic(m.topic);
    // A break module, or an undated "no class" one, never takes a real class day.
    const leaveAlone = m => noClass(m) && (isBreakTopic(m.topic) || !SCHEDULED.test(m.current));
    let next = 0;
    slots.forEach(slot => {
      const wanted = slot.missed ? m => m.checked || noClass(m) : m => m.checked && !leaveAlone(m);
      const offset = modules.slice(next).findIndex(wanted);
      const index = offset < 0 ? -1 : next + offset;
      const module = modules[index];
      if (slot.missed) {
        const chosen = overrides[slot.iso];
        slot.usesModule = chosen !== undefined ? chosen : !slot.isBreak || !!(module && noClass(module));
        if (!slot.usesModule) return;
      }
      if (!module) return;
      assigned.set(module, slot);
      slot.filled = true;
      next = index + 1;
    });
    return assigned;
  }

  const WEEKDAY = '(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:day)?\\b\\.?';
  const MONTH = '(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|' +
    'sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b\\.?';
  const DATE = '(?:' + MONTH + '\\s*\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s*\\d{4}\\b)?|' +
    '(?:1[0-2]|0?[1-9])/(?:3[01]|[12]\\d|0?[1-9])(?:/\\d{2,4})?\\b)';
  const PREFIXES = [
    'week\\s*\\d+\\b',
    'day\\s*\\d+\\b',
    '\\([^)]*' + DATE + '[^)]*\\)',
    // A weekday only counts next to a date or separator, so "Monday Motivation" stays a topic.
    WEEKDAY + '(?=\\s*(?:$|[,:|–—-]|' + DATE + '))',
    DATE,
  ].map(p => new RegExp('^' + p, 'i'));
  const SCHEDULED = new RegExp('^\\s*(?:week\\s*\\d+\\b|day\\s*\\d+\\b|(?:' + WEEKDAY + ',?\\s*)?' + DATE + ')', 'i');

  /** Removes the week, day, and date from the front of a module name, leaving the topic. */
  function extractTopic(name) {
    let rest = name.trim();
    for (let found = true; found;) {
      found = false;
      for (const p of PREFIXES) {
        if (p.test(rest)) {
          rest = rest.replace(p, '').replace(/^[\s:,.|–—-]+/, '');
          found = true;
        }
      }
    }
    return rest.trim();
  }

  // =========================================================================
  // Canvas API, using the signed-in session
  // =========================================================================

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  async function canvas(url, method = 'GET', body) {
    const headers = { Accept: 'application/json+canvas-string-ids, application/json' };
    if (method !== 'GET') {
      const cookie = document.cookie.match(/(?:^|;\s*)_csrf_token=([^;]+)/);
      if (!cookie) throw new Error('Could not find the Canvas security token. Reload the page and try again.');
      headers['X-CSRF-Token'] = decodeURIComponent(cookie[1]);
      headers['Content-Type'] = 'application/json';
    }
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(url, {
        method, headers, credentials: 'same-origin', body: body && JSON.stringify(body),
      });
      const text = await response.text();
      if (response.ok) {
        // Canvas puts "while(1);" in front of JSON sent to a browser session.
        let data;
        try {
          data = JSON.parse(text.replace(/^while\(1\);/, ''));
        } catch (e) {
          throw new Error('Canvas sent back a page instead of data. You may be signed out. Reload the page and try again.');
        }
        return { data, link: response.headers.get('Link') || '' };
      }
      const busy = response.status === 429 || response.status >= 500 ||
        (response.status === 403 && /rate limit/i.test(text));
      if (busy && attempt < 4) {
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      const hints = {
        401: 'You may be signed out, or lack permission to edit modules.',
        403: 'You may not have permission to edit modules.',
        404: 'The module may have been deleted.',
        422: 'The page may have expired. Reload it and try again.',
      };
      throw new Error('Canvas error ' + response.status + '. ' + (hints[response.status] || ''));
    }
  }

  const modulesUrl = courseId => location.origin + '/api/v1/courses/' + courseId + '/modules';

  async function getModules(courseId) {
    const all = [];
    let url = modulesUrl(courseId) + '?per_page=100';
    while (url) {
      const { data, link } = await canvas(url);
      all.push(...data);
      const next = link.match(/<([^>]+)>;\s*rel="next"/);
      url = next ? next[1] : null;
    }
    return all.map(m => ({ id: String(m.id), name: m.name }));
  }

  const renameModule = (courseId, id, name) =>
    canvas(modulesUrl(courseId) + '/' + id, 'PUT', { module: { name } });

  // =========================================================================
  // Interface
  // =========================================================================

  const courseId = (location.pathname.match(/^\/courses\/(\d+)/) || [])[1];
  const onModulesPage = /^\/courses\/\d+\/modules\/?$/.test(location.pathname) ||
    document.getElementById('context_modules'); // Modules set as the course home page
  if (!courseId || !onModulesPage) return;

  const SETTINGS_KEY = 'course:' + courseId;
  const HISTORY_KEY = 'history:' + courseId;
  const CALENDARS_KEY = 'calendars';

  /** el('button', { class: 'x', onclick: fn }, 'text', childNode) */
  function el(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [key, value] of Object.entries(props)) {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (key in node && key !== 'list') node[key] = value;
      else if (key === 'class') node.className = value;
      else node.setAttribute(key, value);
    }
    node.append(...children);
    return node;
  }

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font: inherit; color: inherit; }
    [hidden] { display: none !important; }
    .launch, dialog { font: 14px/1.4 "Lato", "Helvetica Neue", Arial, sans-serif; color: #2d3b45; color-scheme: light; }
    button { cursor: pointer; border: 1px solid #c7cdd1; border-radius: 4px; background: #f5f5f5; padding: 7px 12px; }
    button:hover:not(:disabled) { background: #e8eaec; }
    button:disabled { opacity: .55; cursor: default; }
    button.primary { background: #0b6b3a; border-color: #0b6b3a; color: #fff; font-weight: 700; }
    button.primary:hover:not(:disabled) { background: #08542d; }
    button.link { border: 0; background: none; color: #0b6b3a; text-decoration: underline; padding: 4px 0; }
    :focus-visible { outline: 2px solid #0b6b3a; outline-offset: 2px; }
    .launch { position: fixed; right: 20px; bottom: 20px; z-index: 900; box-shadow: 0 2px 8px #0004; padding: 10px 16px; }
    dialog { width: min(1280px, 96vw); height: 92vh; max-width: none; max-height: none; padding: 0; border: 0; border-radius: 8px; background: #fff; overflow: hidden; }
    dialog[open] { display: flex; flex-direction: column; }
    dialog::backdrop { background: #0008; }
    header, footer { display: flex; align-items: center; gap: 12px; padding: 12px 20px; flex: none; }
    header { border-bottom: 1px solid #c7cdd1; }
    footer { border-top: 1px solid #c7cdd1; flex-wrap: wrap; }
    h2 { font-size: 18px; font-weight: 700; margin: 0; flex: 1; }
    h3 { font-weight: 700; margin: 0 0 6px; }
    .body { display: flex; flex: 1; min-height: 0; }
    aside { width: 372px; flex: none; overflow-y: auto; padding: 16px 20px; background: #f7f8f8; border-right: 1px solid #c7cdd1; }
    main { flex: 1; min-width: 0; overflow: auto; }
    section { margin-bottom: 22px; }
    label { display: block; }
    input[type=text], input[type=date], select { width: 100%; padding: 6px 8px; border: 1px solid #8b969e; border-radius: 4px; background: #fff; }
    .pair { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
    .days { display: flex; gap: 4px; }
    .days button { flex: 1; padding: 7px 0; background: #fff; }
    .days button[aria-pressed=true] { background: #0b6b3a; border-color: #0b6b3a; color: #fff; font-weight: 700; }
    .off { padding: 8px; margin-top: 8px; background: #fff; border: 1px solid #c7cdd1; border-radius: 4px; }
    .off .pair { margin-bottom: 6px; }
    .off .last { display: flex; gap: 6px; }
    .check { display: flex; gap: 8px; align-items: flex-start; margin-top: 8px; }
    .check input { margin: 3px 0 0; }
    .hint { font-size: 12.5px; color: #55636d; margin: 5px 0 0; overflow-wrap: anywhere; }
    .row { display: flex; gap: 6px; margin-top: 8px; }
    .missed { margin: 10px 0; padding: 4px 10px 10px; background: #fff8e6; border: 1px solid #e3cf98; border-radius: 4px; }
    tr.missed-row { background: #fff8e6; } tr.missed-row .status { color: #7a5200; font-weight: 700; }
    input:read-only { background: transparent; border-color: #c7cdd1; color: #55636d; }
    .transfer { gap: 16px; border-top: 1px solid #c7cdd1; padding-top: 6px; }
    table { width: 100%; border-collapse: collapse; }
    th { position: sticky; top: 0; z-index: 1; background: #fff; text-align: left; font-weight: 700; padding: 10px 8px; box-shadow: inset 0 -1px #c7cdd1; }
    td { padding: 6px 8px; border-bottom: 1px solid #e4e7e9; vertical-align: middle; overflow-wrap: anywhere; }
    th:first-child, td:first-child { width: 44px; padding-left: 16px; }
    td.current { width: 27%; } td.topic { width: 26%; } td.status { width: 125px; }
    tr.off-row td.current, tr.off-row td.status { color: #55636d; }
    tr.ready { background: #eef8f1; } tr.problem { background: #fdeeee; }
    tr.ready .status { color: #0b6b3a; } tr.problem .status { color: #a3200d; font-weight: 700; }
    .messages { flex: 1 1 320px; }
    .messages p { margin: 0; } .messages p + p { margin-top: 3px; }
    .count { font-weight: 700; } .warn { color: #a3200d; }
    .empty { padding: 40px; text-align: center; color: #55636d; }
    @media (max-width: 900px) {
      .body { flex-direction: column; overflow: auto; } aside { width: auto; border-right: 0; overflow: visible; } main { overflow: visible; }
    }`;

  // --- State ---------------------------------------------------------------

  let settings = null;
  let calendars = [];
  let rows = [];          // { id, current, topic, checked, newName, + table cells }
  let pending = null;     // 'apply' or 'undo' while waiting for confirmation
  let busy = false;
  let pageIsStale = false; // names on the Canvas page no longer match
  let notice = null;       // { text, bad } result of the last action

  function loadStored() {
    settings = Object.assign({
      start: '', end: '', days: [], calendarId: '', format: PRESETS[0][0],
      countEmptyWeeks: false, missed: {},
    }, GM_getValue(SETTINGS_KEY, {}));
    calendars = GM_getValue(CALENDARS_KEY, []);
    if (!calendars.some(c => c.id === settings.calendarId)) settings.calendarId = '';
  }

  function saveSettings() {
    GM_setValue(SETTINGS_KEY, settings);
    recalculate();
  }

  function saveCalendars() {
    GM_setValue(CALENDARS_KEY, calendars);
    recalculate();
  }

  const calendar = () => calendars.find(c => c.id === settings.calendarId);
  const lastRun = () => GM_getValue(HISTORY_KEY, []).slice(-1)[0];

  // --- Settings panel ------------------------------------------------------

  const startInput = el('input', { type: 'date', oninput: e => { settings.start = e.target.value; saveSettings(); } });
  const endInput = el('input', { type: 'date', oninput: e => { settings.end = e.target.value; saveSettings(); } });
  const dayButtons = [1, 2, 3, 4, 5, 6, 0].map(day => el('button', {
    type: 'button', 'aria-label': DAYS[day],
    onclick: e => {
      const on = !settings.days.includes(day);
      settings.days = on ? settings.days.concat(day) : settings.days.filter(d => d !== day);
      e.currentTarget.setAttribute('aria-pressed', on);
      saveSettings();
    },
  }, DAYS[day].slice(0, 2)));
  dayButtons.forEach((b, i) => { b.day = [1, 2, 3, 4, 5, 6, 0][i]; });

  const calendarSelect = el('select', {
    'aria-label': 'No-class calendar',
    onchange: e => { settings.calendarId = e.target.value; saveSettings(); renderCalendar(); },
  });
  const calendarBox = el('div');
  const importInput = el('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: importCalendars });
  const exportButton = el('button', { type: 'button', class: 'link', onclick: exportCalendars }, 'Export calendars');
  const importButton = el('button', { type: 'button', class: 'link', onclick: () => importInput.click() }, 'Import calendars');

  function exportCalendars() {
    const data = { type: 'canvas-module-renamer-calendars', version: 1, calendars };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    el('a', { href: url, download: 'module-renamer-calendars.json' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  /** Checks an exported file and returns clean calendars, or throws. */
  function parseCalendars(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { data = null; }
    if (!data || data.type !== 'canvas-module-renamer-calendars' || !Array.isArray(data.calendars)) {
      throw new Error('That is not a calendar file exported from this script.');
    }
    // JavaScript turns 2026-02-31 into March 3, so check that the date survives a round trip.
    const isDate = v => v === '' || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(parseIso(v)) &&
      parseIso(v).toISOString().slice(0, 10) === v);
    return data.calendars.map(c => {
      if (!c || typeof c.id !== 'string' || !c.id || typeof c.name !== 'string' || !Array.isArray(c.dates)) {
        throw new Error('The calendar file is damaged.');
      }
      return {
        id: c.id,
        name: c.name,
        dates: c.dates.map(d => {
          const item = { from: (d && d.from) || '', to: (d && d.to) || '', reason: String((d && d.reason) || '') };
          if (!isDate(item.from) || !isDate(item.to)) throw new Error('The calendar file has an invalid date.');
          return item;
        }),
      };
    });
  }

  /** Adds imported calendars. One with the same ID or name replaces the copy here. */
  async function importCalendars() {
    const file = importInput.files[0];
    if (!file) return;
    let result;
    try {
      const incoming = parseCalendars(await file.text());
      const match = c => calendars.find(x => x.id === c.id) || calendars.find(x => x.name.trim() === c.name.trim());
      const content = c => JSON.stringify([c.name, c.dates.map(d => [d.from, d.to || '', d.reason || ''])]);
      const replaced = incoming.filter(c => match(c) && content(match(c)) !== content(c));
      if (!replaced.length || confirm('Importing will replace these calendars on this computer:\n\n' +
        replaced.map(c => match(c).name).join('\n') + '\n\nContinue?')) {
        let added = 0;
        incoming.forEach(c => {
          const old = match(c);
          if (old) {
            old.name = c.name;
            old.dates = c.dates;
          } else {
            calendars.push(c);
            added++;
          }
        });
        saveCalendars();
        renderCalendar();
        result = { text: 'Import finished: ' + added + ' added, ' + replaced.length + ' replaced, ' +
          (incoming.length - added - replaced.length) + ' already up to date.', bad: false };
      }
    } catch (e) {
      result = { text: 'Import failed. ' + e.message, bad: true };
    }
    importInput.value = ''; // lets the same file be chosen again
    notice = result || null;
    renderFooter();
  }

  const missedBox = el('div', { class: 'missed', hidden: true });
  let missedShown = '';

  /** Lists missed class days, with a choice for whether each one uses up a module. */
  function renderMissed(slots) {
    const missed = slots.filter(s => s.missed);
    const label = s => (s.isBreak ? 'Week of ' + monthDay(s.weekStart) : shortDate(s.date)) + (s.reason ? ' – ' + s.reason : '');
    const signature = JSON.stringify(missed.map(s => [s.iso, label(s)]));
    if (signature !== missedShown) { // rebuild only when needed, so focus isn't lost
      missedShown = signature;
      missedBox.replaceChildren(el('p', { class: 'hint' }, 'Missed class days. Checked: uses up a module. Unchecked: this course has no module for it.'),
        ...missed.map(s => el('label', { class: 'check' }, el('input', {
          type: 'checkbox',
          onchange: e => { settings.missed = Object.assign({}, settings.missed, { [s.iso]: e.target.checked }); saveSettings(); },
        }), el('span', {}, label(s)))));
    }
    missedBox.querySelectorAll('input').forEach((box, i) => { box.checked = missed[i].usesModule; });
    missedBox.hidden = !missed.length;
  }

  const formatSelect = el('select', {
    'aria-label': 'Name format',
    onchange: e => {
      const custom = e.target.value === 'custom';
      formatInput.hidden = formatHint.hidden = !custom;
      if (!custom) settings.format = e.target.value;
      formatInput.value = settings.format;
      saveSettings();
      if (custom) formatInput.focus();
    },
  }, ...PRESETS.map(([value, label]) => el('option', { value }, label)), el('option', { value: 'custom' }, 'Custom…'));
  const formatInput = el('input', {
    type: 'text', 'aria-label': 'Custom name format', style: 'margin-top:8px',
    oninput: e => { settings.format = e.target.value; saveSettings(); },
  });
  const formatHint = el('p', { class: 'hint' }, 'You can use ' + TOKENS.map(t => '{' + t + '}').join(' '));

  const emptyWeeks = el('input', { type: 'checkbox', onchange: e => { settings.countEmptyWeeks = e.target.checked; saveSettings(); } });

  function renderSettings() {
    startInput.value = settings.start;
    endInput.value = settings.end;
    dayButtons.forEach(b => b.setAttribute('aria-pressed', settings.days.includes(b.day)));
    const preset = PRESETS.some(p => p[0] === settings.format);
    formatSelect.value = preset ? settings.format : 'custom';
    formatInput.value = settings.format;
    formatInput.hidden = formatHint.hidden = preset;
    emptyWeeks.checked = settings.countEmptyWeeks;
    renderCalendar();
  }

  function renderCalendar() {
    calendarSelect.replaceChildren(el('option', { value: '' }, 'None'),
      ...calendars.map(c => el('option', { value: c.id }, c.name || 'Untitled')));
    calendarSelect.value = settings.calendarId;

    exportButton.disabled = !calendars.length;
    const cal = calendar();
    const addCalendar = el('button', {
      type: 'button', class: 'link',
      onclick: () => {
        const created = { id: 'c' + Date.now(), name: 'New calendar', dates: [{ from: '', to: '', reason: '' }] };
        calendars.push(created);
        settings.calendarId = created.id;
        saveCalendars();
        saveSettings();
        renderCalendar();
        calendarBox.querySelector('input').select();
      },
    }, '+ New calendar');
    if (!cal) {
      calendarBox.replaceChildren(addCalendar);
      return;
    }

    const nameInput = el('input', {
      type: 'text', value: cal.name,
      oninput: e => {
        cal.name = e.target.value;
        calendarSelect.selectedOptions[0].textContent = cal.name || 'Untitled';
        saveCalendars();
      },
    });
    const field = (item, key, label, type) => el('label', {}, el('span', { class: 'hint' }, label), el('input', {
      type, value: item[key] || '', oninput: e => { item[key] = e.target.value; saveCalendars(); },
    }));
    const items = cal.dates.map(item => el('div', { class: 'off' },
      el('div', { class: 'pair' }, field(item, 'from', 'No class', 'date'), field(item, 'to', 'Through (optional)', 'date')),
      el('div', { class: 'last' },
        el('input', {
          type: 'text', value: item.reason || '', placeholder: 'Reason (optional)', 'aria-label': 'Reason',
          oninput: e => { item.reason = e.target.value; saveCalendars(); },
        }),
        el('button', {
          type: 'button', 'aria-label': 'Remove this date',
          onclick: () => { cal.dates = cal.dates.filter(d => d !== item); saveCalendars(); renderCalendar(); },
        }, '✕'))));
    calendarBox.replaceChildren(
      el('label', { style: 'margin-top:8px' }, el('span', { class: 'hint' }, 'Calendar name'), nameInput),
      ...items,
      el('div', { class: 'row', style: 'justify-content:space-between' },
        el('button', {
          type: 'button', class: 'link',
          onclick: () => {
            cal.dates.push({ from: '', to: '', reason: '' });
            saveCalendars();
            renderCalendar();
            [...calendarBox.querySelectorAll('.off')].pop().querySelector('input').focus();
          },
        }, '+ Add date'),
        addCalendar,
        el('button', {
          type: 'button', class: 'link',
          onclick: () => {
            if (!confirm('Delete the calendar "' + cal.name + '"? Any course using it will have no holidays set.')) return;
            calendars = calendars.filter(c => c !== cal);
            settings.calendarId = '';
            saveCalendars();
            saveSettings();
            renderCalendar();
          },
        }, 'Delete')));
  }

  // --- Module table --------------------------------------------------------

  const tbody = el('tbody');
  const selectAll = el('input', {
    type: 'checkbox', 'aria-label': 'Select all modules',
    onchange: e => {
      rows.forEach(r => { r.checked = r.box.checked = e.target.checked; });
      recalculate();
    },
  });
  const table = el('table', {}, el('thead', {}, el('tr', {},
    el('th', {}, selectAll), el('th', {}, 'Current name'), el('th', {}, 'Topic'),
    el('th', {}, 'New name'), el('th', {}, 'Status'))), tbody);
  const emptyMessage = el('p', { class: 'empty' }, 'Loading modules…');

  function makeRow(module) {
    const scheduled = SCHEDULED.test(module.name);
    const row = { id: module.id, current: module.name, newName: '', error: '' };
    row.topic = scheduled ? extractTopic(module.name) : module.name;
    row.checked = scheduled || isNoClassTopic(row.topic);
    row.box = el('input', {
      type: 'checkbox', checked: row.checked, 'aria-label': 'Rename ' + module.name,
      onchange: e => { row.checked = e.target.checked; recalculate(); },
    });
    row.topicInput = el('input', {
      type: 'text', value: row.topic, 'aria-label': 'Topic for ' + module.name,
      oninput: e => { row.topic = e.target.value; recalculate(); },
      onpaste: e => pasteTopics(e, row),
    });
    row.currentCell = el('td', { class: 'current' }, row.current);
    row.newCell = el('td');
    row.statusCell = el('td', { class: 'status' });
    row.tr = el('tr', {}, el('td', {}, row.box), row.currentCell,
      el('td', { class: 'topic' }, row.topicInput), row.newCell, row.statusCell);
    return row;
  }

  /** Pasting several lines fills one topic per selected module, starting here. */
  function pasteTopics(event, row) {
    const lines = event.clipboardData.getData('text').replace(/\r/g, '').replace(/\n+$/, '').split('\n');
    if (lines.length < 2 || row.topicInput.readOnly) return;
    event.preventDefault();
    const targets = rows.slice(rows.indexOf(row)).filter(r => r === row || (r.checked && !(r.slot && r.slot.missed)));
    lines.slice(0, targets.length).forEach((line, i) => {
      targets[i].topic = targets[i].topicInput.value = line.trim();
    });
    recalculate();
    if (lines.length > targets.length) {
      notice = { text: (lines.length - targets.length) + ' pasted lines did not fit and were left out.', bad: true };
      renderFooter();
    }
  }

  /** Reloads names from Canvas, keeping edits for modules whose name hasn't changed. */
  async function refreshRows() {
    const known = new Map(rows.map(r => [r.id, r]));
    rows = (await getModules(courseId)).map(m => {
      const old = known.get(m.id);
      return old && old.current === m.name ? old : makeRow(m);
    });
    tbody.replaceChildren(...rows.map(r => r.tr));
    table.hidden = !rows.length;
    emptyMessage.hidden = !!rows.length;
    emptyMessage.textContent = 'This course has no modules yet.';
  }

  // --- Live preview --------------------------------------------------------

  let summary = { count: '', warnings: [] };

  function settingsProblem() {
    if (!settings.start || !settings.end) return 'Choose a start and end date.';
    const span = parseIso(settings.end) - parseIso(settings.start);
    if (span < 0) return 'The end date is before the start date.';
    if (span > 370 * DAY_MS) return 'The dates are more than a year apart. Check the years.';
    if (!settings.days.length) return 'Choose the days the class meets.';
    if (!settings.format.trim()) return 'Enter a name format.';
    const unknown = (settings.format.match(/\{[^}]*\}/g) || []).filter(t => !TOKENS.includes(t.slice(1, -1)));
    if (unknown.length) return 'Unknown placeholder in the name format: ' + unknown.join(', ');
    return '';
  }

  /** Recalculates every name. Runs after each edit, so the table is always current. */
  function recalculate() {
    pending = null;
    notice = null;
    rows.forEach(r => { r.newName = ''; r.error = ''; });
    const warnings = [];
    const selected = rows.filter(r => r.checked);
    const problem = settingsProblem();
    let slots = [];
    let assigned = new Map();

    if (!problem) {
      const dates = calendar() ? calendar().dates : [];
      const usable = dates.filter(d => d.from && (!d.to || d.to >= d.from));
      if (dates.some(d => (d.to && d.to < d.from) || (!d.from && (d.to || d.reason)))) {
        warnings.push('A no-class entry has a missing or out-of-order date and is being ignored.');
      }
      slots = buildSchedule(settings, usable);
      assigned = assignSlots(slots, rows, settings.missed);
      for (const [r, slot] of assigned) {
        if (r.checked) r.newName = slot.missed ? missedName(settings.format, slot) : formatName(settings.format, slot, r.topic);
      }

      const toMove = [...assigned].filter(([r, slot]) => slot.missed && r.checked && !isNoClassTopic(r.topic));
      if (toMove.length) {
        warnings.push('Skipped, so move the content in Canvas: ' +
          toMove.map(([r, slot]) => '“' + (r.topic || r.current) + '” (' + shortDate(slot.date) + ')').join(', '));
      }
      const nowMeets = [...assigned].filter(([r, slot]) => !slot.missed && isNoClassTopic(r.topic));
      if (nowMeets.length) {
        warnings.push('Marked “no class” but the class meets that day, so change the topic: ' +
          nowMeets.map(([r, slot]) => shortDate(slot.date)).join(', '));
      }
      const extra = selected.filter(r => !assigned.has(r) && !isNoClassTopic(r.topic)).length;
      if (extra) warnings.push(extra + ' selected module' + (extra === 1 ? ' has' : 's have') + ' no class date and will not be renamed.');
      const unused = slots.filter(s => !s.missed && !s.filled);
      if (unused.length && selected.length) {
        warnings.push('Class dates with no module: ' + unused.map(s => shortDate(s.date)).join(', '));
      }
      const names = selected.map(r => r.newName).filter(Boolean);
      if (new Set(names).size < names.length) {
        warnings.push('Some new names are identical. For one module per week, choose only one meeting day.');
      }
      const usesTopic = settings.format.includes('{topic}');
      const losing = usesTopic ? 0 : [...assigned].filter(([r, slot]) => r.checked && !slot.missed && r.topic.trim()).length;
      if (losing) {
        warnings.push('This format has no {topic}, so ' + plural(losing) + ' will lose the topic from the name.');
      }
      const first = slots.find(s => !s.missed);
      const sample = usesTopic && first && formatName(settings.format, first, 'Sample');
      if (sample && (!SCHEDULED.test(sample) || extractTopic(sample) !== 'Sample')) {
        warnings.push('This format works now, but next term you will need to select the modules and fix the topics by hand. Starting with the week or date and ending with {topic} avoids that.');
      }
    }
    renderMissed(slots);

    rows.forEach(r => {
      r.slot = assigned.get(r);
      r.topicInput.readOnly = !!(r.checked && r.slot && r.slot.missed);
    });
    rows.forEach(r => {
      if (!r.checked) {
        r.state = 'off-row';
        r.status = r.slot ? 'Not selected, but covers ' + shortDate(r.slot.date) : 'Not selected';
      }
      else if (problem) r.state = '', r.status = '';
      else if (!r.newName && isNoClassTopic(r.topic)) r.state = 'off-row', r.status = 'Left alone: no matching break';
      else if (!r.newName) r.state = 'problem', r.status = 'No class date';
      else if (r.newName === r.current) r.state = 'off-row', r.status = 'Already correct';
      else if (r.slot.missed) r.state = 'missed-row', r.status = 'No class';
      else r.state = 'ready', r.status = 'Will rename';
    });
    summary = {
      count: problem || selected.length + ' modules selected • ' + slots.filter(s => !s.missed).length + ' class meetings',
      warnings,
    };
    renderResults();
  }

  function renderResults() {
    rows.forEach(r => {
      r.tr.className = r.error ? 'problem' : r.state;
      r.currentCell.textContent = r.current;
      r.newCell.textContent = r.newName;
      r.statusCell.textContent = r.error || r.status;
    });
    const count = rows.filter(r => r.checked).length;
    selectAll.checked = count > 0 && count === rows.length;
    selectAll.indeterminate = count > 0 && count < rows.length;
    renderFooter();
  }

  // --- Footer: messages, apply, undo ---------------------------------------

  const messages = el('div', { class: 'messages', role: 'status' });
  const applyButton = el('button', { type: 'button', class: 'primary', onclick: () => ask('apply') });
  const undoButton = el('button', { type: 'button', onclick: () => ask('undo') }, 'Undo last rename');
  const yesButton = el('button', { type: 'button', class: 'primary', onclick: () => run(pending === 'undo' ? undo : apply) });
  const noButton = el('button', { type: 'button', onclick: () => { pending = null; renderFooter(); applyButton.focus(); } }, 'Cancel');

  const toRename = () => rows.filter(r => r.checked && r.newName && r.newName !== r.current);
  const plural = n => n + ' module' + (n === 1 ? '' : 's');

  function renderFooter(progress) {
    const p = (text, cls = '') => el('p', { class: cls }, text);
    const last = lastRun();
    if (progress) messages.replaceChildren(p(progress, 'count'));
    else if (pending === 'apply') messages.replaceChildren(p('Rename ' + plural(toRename().length) + ' in Canvas?', 'count'));
    else if (pending === 'undo') {
      messages.replaceChildren(p('Restore the old names of ' + plural(last.items.length) + ' from ' +
        new Date(last.time).toLocaleString() + '?', 'count'));
    } else {
      messages.replaceChildren(...(notice ? [p(notice.text, notice.bad ? 'count warn' : 'count')] : []),
        p(summary.count, 'count'), ...summary.warnings.map(w => p('⚠ ' + w, 'warn')));
    }
    applyButton.textContent = 'Rename ' + plural(toRename().length);
    applyButton.disabled = busy || !toRename().length;
    undoButton.disabled = busy || !last;
    applyButton.hidden = undoButton.hidden = !!pending;
    yesButton.textContent = pending === 'undo' ? 'Yes, restore' : 'Yes, rename';
    yesButton.disabled = noButton.disabled = busy;
    yesButton.hidden = noButton.hidden = !pending;
    closeButton.disabled = refreshButton.disabled = busy;
    body.inert = busy;
  }

  function ask(what) {
    pending = what;
    renderFooter();
    yesButton.focus();
  }

  async function run(action) {
    busy = true;
    renderFooter('Checking Canvas…');
    let result;
    try {
      result = await action();
    } catch (e) {
      console.error('[Module Renamer]', e);
      result = { text: 'Stopped: ' + e.message, bad: true };
    }
    busy = false;
    pending = null;
    const errors = rows.map(r => r.error);
    recalculate();
    rows.forEach((r, i) => { r.error = errors[i]; });
    notice = result;
    renderResults();
  }

  const liveNames = async () => new Map((await getModules(courseId)).map(m => [m.id, m.name]));

  async function apply() {
    const todo = toRename();
    rows.forEach(r => { r.error = ''; });
    const live = await liveNames();
    const entry = { time: Date.now(), items: [] };
    const history = GM_getValue(HISTORY_KEY, []);
    let done = 0;
    for (const [i, row] of todo.entries()) {
      renderFooter('Renaming ' + (i + 1) + ' of ' + todo.length + '…');
      if (live.get(row.id) !== row.current) {
        row.error = live.has(row.id) ? 'Skipped: changed in Canvas' : 'Skipped: deleted';
        continue;
      }
      // Saved before sending, so undo still works if the tab closes partway.
      entry.items.push({ id: row.id, oldName: row.current, newName: row.newName });
      GM_setValue(HISTORY_KEY, history.concat(entry).slice(-MAX_RUNS));
      try {
        await renameModule(courseId, row.id, row.newName);
        row.current = row.newName;
        pageIsStale = true;
        done++;
      } catch (e) {
        row.error = 'Failed: ' + e.message;
      }
    }
    if (done < entry.items.length) {
      // Drop renames that never happened, so Undo doesn't offer an empty batch.
      // If Canvas can't be reached, keep them all: some may have gone through.
      try {
        const now = await liveNames();
        entry.items = entry.items.filter(item => now.get(item.id) !== item.oldName);
        GM_setValue(HISTORY_KEY, entry.items.length ? history.concat(entry).slice(-MAX_RUNS) : history);
      } catch (e) {
        console.warn('[Module Renamer] Could not recheck names after a failed rename.', e);
      }
    }
    const failed = todo.length - done;
    return {
      text: 'Renamed ' + plural(done) + '.' + (failed ? ' ' + plural(failed) + ' not renamed. See the Status column.' : ''),
      bad: failed > 0,
    };
  }

  async function undo() {
    const history = GM_getValue(HISTORY_KEY, []);
    const entry = history.pop();
    const live = await liveNames();
    const retry = [];
    let done = 0;
    let changed = 0;
    for (const [i, item] of entry.items.entries()) {
      renderFooter('Restoring ' + (i + 1) + ' of ' + entry.items.length + '…');
      if (live.get(item.id) === item.oldName) continue; // never renamed, or already restored
      if (live.get(item.id) !== item.newName) {
        changed++;
        continue;
      }
      try {
        await renameModule(courseId, item.id, item.oldName);
        const row = rows.find(r => r.id === item.id);
        if (row) row.current = item.oldName;
        pageIsStale = true;
        done++;
      } catch (e) {
        retry.push(item);
      }
    }
    if (retry.length) history.push({ time: entry.time, items: retry });
    GM_setValue(HISTORY_KEY, history);
    return {
      text: 'Restored ' + plural(done) + '.' +
        (changed ? ' ' + plural(changed) + ' skipped because they were changed or deleted since.' : '') +
        (retry.length ? ' ' + plural(retry.length) + ' failed. You can run undo again.' : ''),
      bad: changed + retry.length > 0,
    };
  }

  // --- Dialog --------------------------------------------------------------

  const refreshButton = el('button', {
    type: 'button',
    onclick: () => run(async () => {
      await refreshRows();
      rows.forEach(r => { r.error = ''; });
      return { text: 'Loaded the latest names from Canvas.', bad: false };
    }),
  }, 'Refresh from Canvas');
  const closeButton = el('button', { type: 'button', onclick: () => dialog.close() }, 'Close');
  const body = el('div', { class: 'body' },
    el('aside', {},
      el('section', {}, el('h3', {}, 'Class schedule'),
        el('div', { class: 'pair' },
          el('label', {}, el('span', { class: 'hint' }, 'Start date'), startInput),
          el('label', {}, el('span', { class: 'hint' }, 'End date'), endInput)),
        el('p', { class: 'hint' }, 'Meets on'),
        el('div', { class: 'days' }, ...dayButtons)),
      el('section', {}, el('h3', {}, 'No-class days'), calendarSelect,
        el('p', { class: 'hint' }, 'Calendars are shared by all your courses. The choice is saved for each course.'),
        calendarBox, missedBox,
        el('div', { class: 'row transfer' }, exportButton, importButton, importInput)),
      el('section', {}, el('h3', {}, 'Name format'), formatSelect, formatInput, formatHint),
      el('section', {}, el('h3', {}, 'Numbering'),
        el('label', { class: 'check' }, emptyWeeks, el('span', {}, 'Give full break weeks a week number')))),
    el('main', {}, table, emptyMessage));
  const dialog = el('dialog', {
    'aria-label': 'Rename modules',
    oncancel: e => { if (busy) e.preventDefault(); },
    onclose: () => { if (pageIsStale) location.reload(); },
  }, el('header', {}, el('h2', {}, 'Rename modules'), refreshButton, closeButton), body,
  el('footer', {}, messages, undoButton, applyButton, noButton, yesButton));

  async function open() {
    loadStored();
    renderSettings();
    table.hidden = !rows.length;
    recalculate();
    dialog.showModal();
    try {
      await refreshRows();
      recalculate();
    } catch (e) {
      console.error('[Module Renamer]', e);
      emptyMessage.hidden = false;
      emptyMessage.textContent = 'Could not load the modules. ' + e.message;
    }
  }

  window.addEventListener('beforeunload', e => { if (busy) e.preventDefault(); });

  const host = el('div', { id: 'module-renamer-host' });
  // Canvas has single-key shortcuts on this page (such as D to delete a module).
  // Keep typing in this panel from reaching them.
  ['keydown', 'keypress', 'keyup'].forEach(type => host.addEventListener(type, e => e.stopPropagation()));
  host.attachShadow({ mode: 'open' }).append(el('style', {}, CSS),
    el('button', { type: 'button', class: 'launch primary', onclick: open }, 'Rename modules'), dialog);
  document.body.append(host);
})();
