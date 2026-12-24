// Tests for the schedule and naming code. Run with: node --test
// They read that section straight out of the userscript, so there is no second copy to maintain.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'canvas-module-renamer.user.js'), 'utf8');
const from = source.indexOf('  const DAY_MS');
const to = source.indexOf('  // Canvas API, using the signed-in session');
assert.ok(from > 0 && to > from, 'Could not find the schedule code in the userscript');
const { buildSchedule, formatName, missedName, extractTopic, assignSlots, PRESETS, SCHEDULED } = new Function(
  source.slice(from, to) +
  '\nreturn { buildSchedule, formatName, missedName, extractTopic, assignSlots, PRESETS, SCHEDULED };')();

const MW = [1, 3];
const MWF = [1, 3, 5];
const TTH = [2, 4];
// 2027-01-11 is a Monday.
const schedule = (days, start, end, noClass = [], options = {}) =>
  buildSchedule({ start, end, days, countEmptyWeeks: false, ...options }, noClass);
const off = (first, last = '', reason = '') => ({ from: first, to: last, reason });
/** "week.day m/d", with "x" for a missed day and "BREAK" for a full break week. */
const show = slots => slots.map(s =>
  (s.isBreak ? 'BREAK' + (s.numbered ? s.week : '') : s.week + '.' + s.day + (s.missed ? 'x' : '')) +
  ' ' + (s.date.getUTCMonth() + 1) + '/' + s.date.getUTCDate());
const modules = (...names) => names.map(name => {
  const checked = !name.startsWith('-');
  const current = name.replace(/^-/, '');
  return { current, checked, topic: extractTopic(current) };
});
/** The date each module gets, with "x" for a missed day and "none" if it has no slot. */
const assign = (slots, mods, overrides = {}) => {
  const assigned = assignSlots(slots, mods, overrides);
  return mods.map(m => {
    const s = assigned.get(m);
    return s ? (s.date.getUTCMonth() + 1) + '/' + s.date.getUTCDate() + (s.missed ? 'x' : '') : 'none';
  });
};

// --- Schedule ---------------------------------------------------------------

test('normal schedule includes the start and end dates', () => {
  assert.deepEqual(show(schedule(MW, '2027-01-11', '2027-01-20')), ['1.1 1/11', '1.2 1/13', '2.1 1/18', '2.2 1/20']);
});

test('order of the meeting days does not matter', () => {
  assert.deepEqual(show(schedule([5, 1, 3], '2027-01-11', '2027-01-15')), ['1.1 1/11', '1.2 1/13', '1.3 1/15']);
});

test('Sunday belongs to the week before it', () => {
  assert.deepEqual(show(schedule([0, 1], '2027-01-11', '2027-01-18')), ['1.1 1/11', '1.2 1/17', '2.1 1/18']);
});

test('starting midweek begins at week 1, day 1', () => {
  assert.deepEqual(show(schedule(MW, '2027-01-13', '2027-01-20')), ['1.1 1/13', '2.1 1/18', '2.2 1/20']);
  assert.deepEqual(show(schedule(MWF, '2027-01-15', '2027-01-18')), ['1.1 1/15', '2.1 1/18']);
});

test('a start date after the last meeting day of its week does not lose week 1', () => {
  assert.deepEqual(show(schedule(TTH, '2027-01-15', '2027-01-21')), ['1.1 1/19', '1.2 1/21']);
});

test('a missed day keeps its number', () => {
  assert.deepEqual(show(schedule(MW, '2027-01-11', '2027-01-20', [off('2027-01-18')])),
    ['1.1 1/11', '1.2 1/13', '2.1x 1/18', '2.2 1/20']);
});

test('a holiday in the first week', () => {
  assert.deepEqual(show(schedule(MW, '2027-01-11', '2027-01-18', [off('2027-01-11')])), ['1.1x 1/11', '1.2 1/13', '2.1 1/18']);
});

test('a range must be five days long to be a full break', () => {
  const run = last => show(schedule(MW, '2027-01-18', '2027-01-25', [off('2027-01-18', last)]));
  assert.deepEqual(run('2027-01-21'), ['1.1x 1/18', '1.2x 1/20', '2.1 1/25']);
  for (const last of ['2027-01-22', '2027-01-23', '2027-01-24']) assert.deepEqual(run(last), ['BREAK 1/18', '1.1 1/25']);
});

test('a long range that misses a meeting is not a full break', () => {
  // Wednesday to Sunday: a Mon/Wed/Fri class still meets Monday.
  const range = [off('2027-01-20', '2027-01-24')];
  assert.deepEqual(show(schedule(MWF, '2027-01-18', '2027-01-25', range)), ['1.1 1/18', '1.2x 1/20', '1.3x 1/22', '2.1 1/25']);
});

test('a break spanning two weeks', () => {
  const partial = [off('2027-01-20', '2027-01-26')];
  assert.deepEqual(show(schedule(MW, '2027-01-18', '2027-01-27', partial)), ['1.1 1/18', '1.2x 1/20', '2.1x 1/25', '2.2 1/27']);
  const full = [off('2027-01-18', '2027-01-31')];
  assert.deepEqual(show(schedule(MW, '2027-01-11', '2027-02-01', full)), ['1.1 1/11', '1.2 1/13', 'BREAK 1/18', 'BREAK 1/25', '2.1 2/1']);
});

test('break weeks in the first and second week, with and without numbers', () => {
  const first = [off('2027-01-11', '2027-01-17')];
  const second = [off('2027-01-18', '2027-01-24')];
  assert.deepEqual(show(schedule([1], '2027-01-11', '2027-01-25', first)), ['BREAK 1/11', '1.1 1/18', '2.1 1/25']);
  assert.deepEqual(show(schedule([1], '2027-01-11', '2027-01-25', second)), ['1.1 1/11', 'BREAK 1/18', '2.1 1/25']);
  assert.deepEqual(show(schedule([1], '2027-01-11', '2027-01-25', second, { countEmptyWeeks: true })), ['1.1 1/11', 'BREAK2 1/18', '3.1 1/25']);
});

test('a holiday inside a break does not split the break, in either order', () => {
  const holiday = off('2026-10-12', '2026-10-13', 'Holiday');
  const fallBreak = off('2026-10-12', '2026-10-16', 'Fall break');
  for (const entries of [[holiday, fallBreak], [fallBreak, holiday]]) {
    const slots = schedule(MW, '2026-10-05', '2026-10-19', entries);
    assert.deepEqual(show(slots), ['1.1 10/5', '1.2 10/7', 'BREAK 10/12', '2.1 10/19']);
    assert.equal(slots[2].reason, 'Fall break');
  }
});

test('daylight saving changes do not shift a day', () => {
  assert.deepEqual(show(schedule([0, 1], '2027-03-13', '2027-03-15')), ['1.1 3/14', '2.1 3/15']);
  assert.deepEqual(show(schedule([0, 1], '2027-11-06', '2027-11-08')), ['1.1 11/7', '2.1 11/8']);
});

// --- Assigning modules ------------------------------------------------------

const holidayWeek = () => schedule(MW, '2027-01-11', '2027-01-20', [off('2027-01-18', '', 'MLK Day')]);

test('selected modules are assigned in order and others are left out', () => {
  assert.deepEqual(assign(schedule(MW, '2027-01-11', '2027-01-18'), modules('-Start Here', 'Week 1: A', '-Extra', 'Week 1: B', 'Week 2: C')),
    ['none', '1/11', 'none', '1/13', '1/18']);
});

test('a holiday uses up that day\'s module', () => {
  assert.deepEqual(assign(holidayWeek(), modules('Week 1: A', 'Week 1: B', 'Week 2: C', 'Week 2: D')), ['1/11', '1/13', '1/18x', '1/20']);
});

test('an override stops a holiday from using a module', () => {
  assert.deepEqual(assign(holidayWeek(), modules('Week 1: A', 'Week 1: B', 'Week 2: C'), { '2027-01-18': false }), ['1/11', '1/13', '1/20']);
});

test('an unselected no-class module still covers its missed day', () => {
  assert.deepEqual(assign(holidayWeek(), modules('Week 1: A', 'Week 1: B', '-MLK - no class', 'Week 2: D')), ['1/11', '1/13', '1/18x', '1/20']);
});

test('a full break only uses a module that is marked as one', () => {
  const slots = () => schedule([1], '2027-01-11', '2027-01-25', [off('2027-01-18', '2027-01-22', 'Break')]);
  assert.deepEqual(assign(slots(), modules('Week 1: A', 'Week 2: B')), ['1/11', '1/25']);
  assert.deepEqual(assign(slots(), modules('Week 1: A', 'Spring break - no class', 'Week 2: B')), ['1/11', '1/18x', '1/25']);
  assert.deepEqual(assign(slots(), modules('Week 1: A', 'Week 2: B'), { '2027-01-18': true }), ['1/11', '1/18x']);
});

test('no-class modules in a term with no matching holiday', () => {
  const slots = () => schedule([1], '2027-01-11', '2027-01-25');
  // Break modules and undated ones never take a class day.
  assert.deepEqual(assign(slots(), modules('Week 1: A', 'Spring break - no class', 'Week 2: B')), ['1/11', 'none', '1/18']);
  // A dated one stands for a normal class last term, so it keeps its place.
  assert.deepEqual(assign(slots(), modules('Week 1: A', 'Week 2 Mon 1/18: No class - MLK Day', 'Week 3: B')), ['1/11', '1/18', '1/25']);
});

test('too many or too few modules', () => {
  const slots = schedule([1], '2027-01-11', '2027-01-18');
  assert.deepEqual(assign(slots, modules('Week 1: A', 'Week 2: B', 'Week 3: C')), ['1/11', '1/18', 'none']);
  assert.deepEqual(assign(schedule([1], '2027-01-11', '2027-01-18', [off('2027-01-18')]), modules('Week 1: A')), ['1/11']);
});

// --- Names ------------------------------------------------------------------

test('every built-in format can be read back, so a second run changes nothing', () => {
  for (const [format] of PRESETS) {
    for (const slot of schedule(MWF, '2027-01-11', '2027-12-17', [off('2027-03-08', '2027-03-14', 'Spring Break'), off('2027-05-31', '', 'Memorial Day')])) {
      const name = slot.missed ? missedName(format, slot) : formatName(format, slot, 'Listening');
      const topic = slot.missed ? 'No class - ' + slot.reason : 'Listening';
      assert.ok(SCHEDULED.test(name), name);
      assert.equal(extractTopic(name), topic, name);
    }
  }
});

test('a missing topic leaves no trailing punctuation', () => {
  const [slot] = schedule([1], '2027-01-11', '2027-01-11');
  assert.equal(formatName('Week {week} {weekday} {date}: {topic}', slot, '  '), 'Week 1 Mon 1/11');
});

test('topics are found in older module names', () => {
  const cases = {
    'week 3 day 1 Monday June 23, 2026': '',
    'week 3 day 1 Monday June 23, 2026: Listening': 'Listening',
    'Week 3, Day 1 (Mon 6/23): Nonverbal Communication': 'Nonverbal Communication',
    'Week 12 Day 1 Tues. Sept. 3rd: 5 Tips': '5 Tips',
    'Week 3: Monday Motivation': 'Monday Motivation',
    'Week 3: May traditions': 'May traditions',
    'Start Here': 'Start Here',
  };
  for (const [name, topic] of Object.entries(cases)) assert.equal(extractTopic(name), topic, name);
});

test('a format without a topic', () => {
  const format = 'Week {week} {weekday} {date}';
  const [monday, wednesday] = schedule(MW, '2027-01-11', '2027-01-13', [off('2027-01-13', '', 'Closed')]);
  assert.equal(formatName(format, monday, 'Listening'), 'Week 1 Mon 1/11');
  assert.equal(missedName(format, wednesday), 'Week 1 Wed 1/13: No class - Closed');
  assert.equal(extractTopic('Week 1 Mon 1/11'), '');
});
