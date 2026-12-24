# Canvas Module Renamer

A userscript that renames the modules in a Canvas course to match your class schedule. It adds a **Rename modules** button to the course's Modules page, where you set your class dates and see every new name before anything changes.

| Before | After |
| --- | --- |
| week 1 day 1 Monday June 23, 2026: Introductions | Week 1 Mon 1/11: Introductions |
| week 1 day 2 Wednesday June 25, 2026: Listening | Week 1 Wed 1/13: Listening |
| week 2 day 1 Monday June 30, 2026: Emotions | Week 2 Mon 1/18: No class - MLK Day |

**This script only changes module names.** It doesn't move, delete, or publish anything. When a module becomes "No class," its content is still in it until you move it in Canvas.

It was written for Ivy Tech Community College, but it can work at other schools that use Canvas. See [Using it at another school](#using-it-at-another-school).

## Features

- Works out module names from the start date, end date, and days the class meets
- Handles holidays and break weeks
- Updates the preview as you type
- Keeps each module's topic and replaces only the week, day, and date
- Can undo the last rename
- Uses your existing Canvas login, with no API token

## Install

1. Install a userscript manager. The script was written for [Violentmonkey](https://violentmonkey.github.io/).
2. Open [canvas-module-renamer.user.js](https://raw.githubusercontent.com/jccalhoun/CanvasModuleRenamer/main/canvas-module-renamer.user.js) and confirm the install.
3. If you aren't at Ivy Tech, [add your school's Canvas address](#using-it-at-another-school).
4. Open the Modules page of a course you teach. The button is at the bottom right.

You need permission to edit modules in the course. Try it on a sandbox or unpublished course first.

## Use

1. Click **Rename modules**.
2. Set the start date, end date, and meeting days.
3. Under **No-class days**, create a calendar and add your holidays. You can use the same calendar in all your courses.
4. Choose a name format.
5. Check the preview. Edit any topics, and uncheck modules you don't want renamed.
6. Click **Rename**, then confirm. The page reloads when you close the panel.

Modules are matched to class dates in the order they appear in Canvas. Those with names that start with a week, day, or date are selected for you. Others, such as "Start Here," are left alone unless you check them.

To fill in many topics at once, copy a list with one topic per line and paste it into a topic box. It fills down the selected modules, passing over any that are marked as no class.

### Missed class days

**A single day off** uses up the module for that day, which is renamed "No class." The other modules keep their usual dates. The script lists the skipped modules so you know which ones to empty.

**A full week off** only uses a module if you already have one for it, such as "Spring break - no class." Otherwise, naming continues after the break. Enter the break as one range of at least five days.

If no-class entries overlap, the longest one is used.

**Numbering:** a full break week doesn't get a week number unless you turn that on under **Numbering**. A missed day still counts as a day, so if Monday is off, Wednesday is still day 2.

If the script guesses wrong, change it in the **Missed class days** list. Uncheck a day if the course has no module for it.

A skipped module's topic is no longer in its name. If you copy the course later, you'll need to type the topic back in.

### Name formats

Pick a format from the list, or choose **Custom** and use these placeholders:

| Placeholder | Example |
| --- | --- |
| `{week}` | 3 |
| `{day}` | 1 (first class day of that week) |
| `{weekday}` | Mon |
| `{weekdayfull}` | Monday |
| `{date}` | 6/23 |
| `{longdate}` | June 23 |
| `{year}` | 2026 |
| `{weekstart}` | 6/23 (Monday of that week) |
| `{weekend}` | 6/29 (Sunday of that week) |
| `{topic}` | Listening |

Start a custom format with the week or date and end it with `{topic}`. That lets the script find the topic again next term.

**Names without topics:** leave a module's topic box empty and its name ends after the date, such as "Week 3 Mon 6/23." To leave topics out of every name, use a custom format without `{topic}`, such as `Week {week} {weekday} {date}`. The script warns you if that would remove topics your modules already have.

### Undo

**Undo last rename** puts back the names from your last rename in that course. You can use it again to go back further, up to 10 renames. It skips any module that was renamed again or deleted in Canvas since then, so it may restore only some of them.

### Where your settings are saved

Settings, calendars, and undo history are stored by the userscript manager in your browser. They aren't sent anywhere. To use your calendars on another computer, click **Export calendars**, then import the file there. Course settings and undo history don't transfer.

## Using it at another school

You only have to change one thing: the Canvas address where the script runs. Everything else uses the address of the page you're on.

First, open a Canvas course and look at the address, for example `https://yourschool.instructure.com/courses/12345`. Replace the course number with `*` to get your match rule:

```
https://yourschool.instructure.com/courses/*
```

Some schools use their own address, such as `https://canvas.yourschool.edu/courses/*`. Then use one of these options.

**Option 1: Add it in the userscript manager.** In Violentmonkey, open the script's editor, go to its **Settings** tab, and add your rule under the `@match` rules. This leaves the code alone.

**Option 2: Edit the script.** Change this line near the top, then save:

```js
// @match        https://ivylearn.ivytech.edu/courses/*
```

To cover more than one address, add another `@match` line for each.

Also delete the `@downloadURL` line, or an automatic update from this repo could replace your edits. If you fork the repo to share your own version, point that line at your fork instead.

Reload the Modules page, and the button should appear.

### Optional changes

These are only needed if your school does things differently. All of them are in `canvas-module-renamer.user.js`.

**Default name format.** The first entry in `PRESETS` is the default for new courses. Each entry has the format, then the example shown in the list.

**Length of a break.** `BREAK_DAYS` is the shortest range that can count as a full break week. The default is 5.

**Names of breaks.** `BREAK` lists the words that mark a break module: spring, fall, winter, thanksgiving, and holiday. To add "reading break," for example, add `reading|`:

```js
const BREAK = /\b(?:reading|spring|fall|winter|thanksgiving|holiday) break\b/i;
```

**Day/month dates (23/6 instead of 6/23).** Make both changes, so the script can write the dates and recognize them later.

1. Replace the `monthDay` line with:

   ```js
   const monthDay = d => d.getUTCDate() + '/' + (d.getUTCMonth() + 1);
   ```

2. In the `DATE` pattern, replace `(?:1[0-2]|0?[1-9])/(?:3[01]|[12]\\d|0?[1-9])` with:

   ```
   (?:3[01]|[12]\\d|0?[1-9])/(?:1[0-2]|0?[1-9])
   ```

**A word other than "Week," such as "Unit."**

1. In `PRESETS`, change `Week` to `Unit`.
2. In `missedName`, change `'Week '` to `'Unit '`.
3. In `PREFIXES` and `SCHEDULED`, change `week\\s*` to `unit\\s*`.

After that, modules that start with "Week" are no longer selected automatically.

**Another language.** Translate `DAYS` and `MONTHS`, and update the `WEEKDAY`, `MONTH`, `PREFIXES`, `SCHEDULED`, `BREAK`, and `isNoClassTopic` patterns to match. Short weekday names are the first three letters of each entry in `DAYS`.

## Troubleshooting

- **The button doesn't appear.** Check that the match rule fits your Canvas address, that the script is turned on, and that you're on the Modules page. If Modules is your course home page, try the Modules link in the course menu.
- **"Canvas error 401" or "403."** You may be signed out, or you may not have permission to edit modules in that course.
- **"Canvas error 422."** Reload the page and try again.
- **A module says "Skipped: changed in Canvas."** Its name changed after you opened the panel. Click **Refresh from Canvas** to load the new name, then rename again.
- **Some modules weren't renamed.** The Status column shows why. Fix the problem, then click **Rename** again. Only the remaining modules are changed.
- **The names are off by one class.** Look for a module that is checked but shouldn't be, or a wrong choice in **Missed class days**.

## Tests

The schedule and naming code has tests that run without Canvas. With [Node.js](https://nodejs.org/) 20 or later:

```
node --test
```

## License

[MIT](LICENSE)

This project isn't affiliated with Instructure or Ivy Tech Community College.
