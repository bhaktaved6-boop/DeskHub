/* DeskHub front end. Talks to Python through window.pywebview.api. */
(() => {
  "use strict";

  // ---------------------------------------------------------------- helpers
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const uid = () => Math.random().toString(36).slice(2, 10);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const fromKey = (k) => { const [y, m, d] = k.split("-").map(Number); return new Date(y, m - 1, d); };
  const todayKey = () => keyOf(new Date());
  const addDays = (k, n) => { const d = fromKey(k); d.setDate(d.getDate() + n); return keyOf(d); };
  const shortDate = (k) => fromKey(k).toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const ICON = {
    check: '<svg viewBox="0 0 24 24"><path d="M5 12l5 5 9-10"/></svg>',
    x: '<svg viewBox="0 0 24 24"><path d="M7 7l10 10M17 7L7 17"/></svg>',
    repeat: '<svg viewBox="0 0 24 24"><path d="M17 2l3 3-3 3M4 11V9a4 4 0 014-4h12M7 22l-3-3 3-3M20 13v2a4 4 0 01-4 4H4"/></svg>',
    play: '<svg viewBox="0 0 24 24"><path d="M7 5l12 7-12 7z"/></svg>',
    plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  };
  const ACCENTS = ["#e8a964", "#7cc4a4", "#8fb8ff", "#c49bff", "#ff8fa3", "#e6d36b"];
  const DOW = ["M", "T", "W", "T", "F", "S", "S"]; // Python weekday(): 0 = Monday

  // ---------------------------------------------------------------- bridge
  // On Android, phone/bridge.js provides window.pywebview.api and sets DESKHUB_PHONE.
  const PHONE = !!window.DESKHUB_PHONE;
  const hasPy = () => !!(window.pywebview && window.pywebview.api);
  const fallback = {
    load_state: () => JSON.parse(localStorage.getItem("deskhub") || "{}"),
    save_state: (s) => localStorage.setItem("deskhub", JSON.stringify(s)),
    list_plugins: () => [],
    shortcut_folder: () => ({ items: [] }),
    open: (t) => { window.open(t); return { ok: true }; },
    plugin_storage: (id) => JSON.parse(localStorage.getItem("dh-plugin-" + id) || "{}"),
    plugin_storage_set: (id, d) => localStorage.setItem("dh-plugin-" + id, JSON.stringify(d)),
    plugin_call: () => ({ ok: false }),
  };
  const api = new Proxy({}, {
    get: (_, name) => async (...args) => {
      if (hasPy()) return window.pywebview.api[name](...args);
      return fallback[name] ? fallback[name](...args) : null; // plain-browser preview
    },
  });

  // ---------------------------------------------------------------- state
  let state;
  const defaults = () => ({
    version: 1,
    settings: { accent: ACCENTS[0], glass: 0.55, h24: false, showSeconds: true, carryOver: true, windowsNotifications: true, collectDesktop: true, disabledPlugins: [] },
    todos: {}, events: {}, routines: [],
    shortcuts: PHONE ? [] : [
      { id: uid(), name: "Recycle Bin", target: "shell:RecycleBinFolder", icon: "🗑️" },
      { id: uid(), name: "Explorer", target: "explorer.exe", icon: "📁" },
      { id: uid(), name: "Downloads", target: "%USERPROFILE%\\Downloads", icon: "⬇️" },
      { id: uid(), name: "Settings", target: "ms-settings:", icon: "⚙️" },
    ],
    automations: [{
      id: uid(), name: "Morning kickoff", enabled: false,
      trigger: { type: "daily", time: "08:30", days: [0, 1, 2, 3, 4] },
      actions: [{ type: "notify", value: "Good morning! Take a look at today's plan." }, { type: "todo", value: "Review today's plan" }],
    }],
  });
  let saveTimer;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => api.save_state(state), 250); };

  let selected = todayKey();
  let viewMonth = new Date(); viewMonth.setDate(1);
  let lastToday = todayKey();
  let editingShortcuts = false;
  let hotkey = null;
  let raised = false;
  let quickHotkey = null;
  let folderItems = [];
  let activeGroup = "All";

  // Plugins that show tasks/events listen with ctx.on("dh:data", fn) to redraw when those change.
  let dataPing = null;
  const pingPlugins = () => {
    clearTimeout(dataPing);
    dataPing = setTimeout(() => {
      for (const arr of Object.values(listeners)) for (const l of arr) if (l.event === "dh:data") { try { l.fn(); } catch (e) { console.error(e); } }
    }, 50);
  };
  const renderAll = () => { renderCalendar(); renderDay(); renderUpcoming(); pingPlugins(); };

  // ---------------------------------------------------------------- clock
  function tickClock() {
    const now = new Date();
    const s = state.settings;
    let h = now.getHours(), ampm = "";
    if (!s.h24) { ampm = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; }
    $("#time").textContent = `${s.h24 ? pad(h) : h}:${pad(now.getMinutes())}`;
    $("#sec").textContent = s.showSeconds ? pad(now.getSeconds()) : "";
    $("#ampm").textContent = ampm;
    $("#date").textContent = now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    const hr = now.getHours();
    $("#greeting").textContent = hr < 5 ? "Burning the midnight oil" : hr < 12 ? "Good morning" : hr < 17 ? "Good afternoon" : hr < 22 ? "Good evening" : "Good night";
    $("#dayBar").style.width = `${((hr * 60 + now.getMinutes()) / 1440) * 100}%`;
    const tk = keyOf(now);
    if (tk !== lastToday) { // midnight rollover
      if (selected === lastToday) selected = tk;
      lastToday = tk;
      ensureToday(); renderAll();
    }
  }

  // ---------------------------------------------------------------- todos
  function ensureToday() {
    const t = todayKey();
    const list = (state.todos[t] = state.todos[t] || []);
    if (state.settings.carryOver) {
      // A missed weekly task moves along only until its next one arrives, so they never pile up.
      const newest = {};
      for (const [k, items] of Object.entries(state.todos)) for (const it of items) {
        if (k <= t && isWeekly(it) && (it.from || k) > (newest[it.repeat.series] || "")) newest[it.repeat.series] = it.from || k;
      }
      for (const [k, items] of Object.entries(state.todos)) {
        if (k >= t) continue;
        const keep = [];
        for (const it of items) {
          if (!it.done && isWeekly(it) && (it.from || k) < newest[it.repeat.series]) it.missed = true;
          if (!it.done && !it.routine && !it.missed) list.push({ ...it, carried: true, from: it.from || k });
          else keep.push(it);
        }
        if (keep.length) state.todos[k] = keep; else delete state.todos[k];
      }
    }
    for (const r of state.routines) {
      if (!list.some((it) => it.routine === r.id)) list.push({ id: uid(), text: r.text, done: false, routine: r.id });
    }
    extendMonthly();
    extendWeekly();
    save();
  }

  // Monthly items are ordinary tasks and events, made a year ahead, that share
  // repeat: { every: "month", day, series }. Their ids come from the series and month, so the PC and
  // phone make identical copies and sync never doubles them.
  const MONTHS_AHEAD = 12;
  const monthlyDate = (y, m, day) => keyOf(new Date(y, m, Math.min(day, new Date(y, m + 1, 0).getDate()))); // the 31st becomes the 30th or 28th
  function extendMonthly() {
    const now = new Date(), end = now.getFullYear() * 12 + now.getMonth() + MONTHS_AHEAD;
    for (const bucket of [state.todos, state.events]) {
      const last = {};
      for (const [k, items] of Object.entries(bucket)) for (const it of items) {
        if (it.repeat && it.repeat.every === "month" && (!last[it.repeat.series] || k > last[it.repeat.series].k)) last[it.repeat.series] = { k, it };
      }
      for (const { k, it } of Object.values(last)) {
        const from = fromKey(k);
        for (let n = from.getFullYear() * 12 + from.getMonth() + 1; n <= end; n++) {
          const date = monthlyDate(Math.floor(n / 12), n % 12, it.repeat.day);
          const copy = { id: `${it.repeat.series}-${date.slice(0, 7)}`, text: it.text, repeat: { ...it.repeat } };
          if (bucket === state.todos) Object.assign(copy, { done: false, due: date }); else copy.time = it.time || "";
          (bucket[date] = bucket[date] || []).push(copy);
        }
      }
    }
  }
  function addMonthly(bucket, date, item) {
    const series = uid();
    (bucket[date] = bucket[date] || []).push({ ...item, id: `${series}-${date.slice(0, 7)}`, repeat: { every: "month", day: item.day || fromKey(date).getDate(), series } });
    delete bucket[date][bucket[date].length - 1].day;
    extendMonthly(); save(); renderAll();
  }
  // Weekly items work the same way, with repeat: { every: "week", days, series } (days: 0 = Monday).
  // Their tasks have no due date, so they don't crowd the deadline lists.
  const isWeekly = (it) => !!it.repeat && it.repeat.every === "week";
  const weekday = (k) => (fromKey(k).getDay() + 6) % 7;
  const dayName = (d, style) => new Date(2024, 0, 1 + d).toLocaleDateString(undefined, { weekday: style }); // Jan 1 2024 was a Monday
  const daysLabel = (days) => days.length === 7 ? "every day" : days.join() === "0,1,2,3,4" ? "weekdays" : days.map((d) => dayName(d, "short")).join(", ");
  const repeatTag = (it) => `<span class="tag">↻ ${isWeekly(it) ? daysLabel(it.repeat.days) : "monthly"}</span>`;
  function extendWeekly() {
    const now = new Date(), end = keyOf(new Date(now.getFullYear() + 1, now.getMonth(), now.getDate()));
    for (const bucket of [state.todos, state.events]) {
      const last = {};
      for (const [k, items] of Object.entries(bucket)) for (const it of items) {
        if (isWeekly(it) && (!last[it.repeat.series] || k > last[it.repeat.series].k)) last[it.repeat.series] = { k, it };
      }
      for (const { k, it } of Object.values(last)) {
        for (let date = addDays(k, 1); date <= end; date = addDays(date, 1)) {
          if (!it.repeat.days.includes(weekday(date))) continue;
          const copy = { id: `${it.repeat.series}-${date}`, text: it.text, repeat: { ...it.repeat } };
          if (bucket === state.todos) copy.done = false; else copy.time = it.time || "";
          (bucket[date] = bucket[date] || []).push(copy);
        }
      }
    }
  }
  function addWeekly(bucket, date, days, item) {
    const series = uid();
    (bucket[date] = bucket[date] || []).push({ ...item, id: `${series}-${date}`, repeat: { every: "week", days, series } });
    extendWeekly(); save(); renderAll();
  }
  // Remove one month or day, or this one and everything after it. Earlier ones stay, but no longer repeat.
  function deleteMonthly(bucket, date, item) {
    const drop = (k, test) => { bucket[k] = bucket[k].filter((x) => !test(x)); if (!bucket[k].length) delete bucket[k]; };
    const weekly = isWeekly(item);
    const inSeries = (x) => x.repeat && x.repeat.series === item.repeat.series;
    openModal(`
      <h3>${esc(item.text)}</h3>
      <p class="hint">This repeats ${weekly ? `every week (${daysLabel(item.repeat.days)})` : "every month"}. What should be deleted?</p>
      <div class="modal-foot"><button class="btn" id="rm-cancel">Cancel</button>
        <div><button class="btn" id="rm-one">Only this ${weekly ? "one" : "month"}</button> <button class="btn primary" id="rm-all">This and all later</button></div></div>`, (el) => {
      $("#rm-cancel", el).onclick = closeModal;
      $("#rm-one", el).onclick = () => { drop(date, (x) => x.id === item.id); save(); renderAll(); closeModal(); };
      $("#rm-all", el).onclick = () => {
        for (const k of Object.keys(bucket)) {
          if (k >= date) drop(k, inSeries); else for (const x of bucket[k]) if (inSeries(x)) delete x.repeat;
        }
        save(); renderAll(); closeModal(); toast(`Removed this one and all later ${weekly ? "ones" : "months"}`);
      };
    });
  }

  function addTodo(text, date = selected) {
    text = String(text || "").trim();
    if (!text) return;
    (state.todos[date] = state.todos[date] || []).push({ id: uid(), text, done: false });
    save(); renderAll();
  }

  function parseEvent(text) {
    let m = text.match(/^(\d{1,2}):(\d{2})\s*(am|pm)?\s+(.+)$/i), h, min, ap, name;
    if (m) [, h, min, ap, name] = m;
    else {
      m = text.match(/^(\d{1,2})\s*(am|pm)\s+(.+)$/i);
      if (!m) return null;
      [, h, ap, name] = m; min = "00";
    }
    h = Number(h);
    if (ap) { ap = ap.toLowerCase(); if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0; }
    if (h > 23 || Number(min) > 59) return null;
    return { time: `${pad(h)}:${min}`, text: name.trim() };
  }

  // Quick add: "lab report due Friday", "3pm dentist tomorrow", "pay tuition jan 5", "call mom in 3 days".
  // A time makes it an event; a date without a time makes it a task due that day; neither: a task for today.
  function parseQuickAdd(raw) {
    let s = " " + String(raw || "").trim() + " ";
    const base = new Date(); base.setHours(0, 0, 0, 0);
    const shift = (n) => { const d = new Date(base); d.setDate(d.getDate() + n); return d; };
    const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    let date = null, time = null, due = /\b(due|by|before)\b/i.test(s);
    const take = (re, fn) => { const m = s.match(re); if (!m) return false; const r = fn(m); if (r === false) return false; s = s.replace(m[0], " "); return true; };

    take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)\b/i, (m) => {
      let h = Number(m[1]); const ap = m[3][0].toLowerCase();
      if (h > 12) return false;
      if (ap === "p" && h < 12) h += 12; if (ap === "a" && h === 12) h = 0;
      time = `${pad(h)}:${m[2] || "00"}`;
    }) || take(/\s(?:at\s+)?(\d{1,2}):(\d{2})\b/, (m) => {
      if (Number(m[1]) > 23 || Number(m[2]) > 59) return false;
      time = `${pad(Number(m[1]))}:${m[2]}`;
    }) || take(/\s(noon)\b/i, () => { time = "12:00"; });

    take(/\s(today|tonight)\b/i, () => { date = shift(0); }) ||
    take(/\s(tomorrow|tmrw|tmr)\b/i, () => { date = shift(1); }) ||
    take(/\sin\s+(\d{1,3})\s+(day|days|week|weeks)\b/i, (m) => { date = shift(Number(m[1]) * (/week/i.test(m[2]) ? 7 : 1)); }) ||
    take(/\snext\s+week\b/i, () => { date = shift(7); }) ||
    // A written-out date beats a weekday name
    take(/\s(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/i, (m) => {
      const d = new Date(base.getFullYear(), MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), Number(m[2]));
      if (d < base) d.setFullYear(d.getFullYear() + 1);
      date = d;
    }) ||
    take(/\s(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, (m) => {
      const y = m[3] ? (m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])) : base.getFullYear();
      const d = new Date(y, Number(m[1]) - 1, Number(m[2]));
      if (!m[3] && d < base) d.setFullYear(d.getFullYear() + 1);
      date = d;
    }) ||
    take(/\s(?:(next|this)\s+)?(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)(?:day|nesday|urday|sday)?\b/i, (m) => {
      const want = DAYS.indexOf(m[2].slice(0, 3).toLowerCase());
      date = shift((want - base.getDay() + 7) % 7 || 7); // the coming one, never today
    });
    // "Friday Jan 8": the date decides, so the day name is just extra. ("SAT prep Jan 12" keeps its SAT.)
    if (date) s = s.replace(/\s(?:on\s+)?(?:sun|mon|tues|wednes|thurs|fri|satur)day\b,?/i, " ");

    let text = s.replace(/\s(due|by|before|on|at)\s*(?=\s|$)/gi, " ").replace(/\s+/g, " ").trim().replace(/[,;:\-]+$/, "").trim();
    if (!text) return null;
    text = text[0].toUpperCase() + text.slice(1);
    const key = keyOf(date || base);
    if (time) return { kind: "event", text, date: key, time, dated: !!date };
    return { kind: "task", text, due: date ? key : null, date: key, hasDue: !!date || due, dated: !!date };
  }
  function previewQuickAdd() {
    const p = parseQuickAdd($("#qaInput").value), box = $("#qaPreview");
    if (!p) { box.classList.remove("show"); return; }
    const d = new Date(p.date + "T00:00");
    const rel = p.date === todayKey() ? "Today" : p.date === keyOf(new Date(Date.now() + 864e5)) ? "Tomorrow" : d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    const when = p.kind === "event" ? `${rel}, ${fmtTime(p.time)}` : p.due ? `Due ${rel}` : "Today";
    box.innerHTML = `<span class="qa-kind">${p.kind === "event" ? "Event" : "Task"}</span><span>${esc(p.text)}</span><span class="qa-when">${esc(when)}</span>`;
    box.classList.add("show");
  }
  function openQuickAdd() {
    closeSheets(); closeSpotlight();
    $("#qaInput").value = ""; previewQuickAdd();
    $("#quickAdd").classList.add("open");
    setTimeout(() => $("#qaInput").focus({ preventScroll: true }), 60);
  }
  function closeQuickAdd() {
    if (!$("#quickAdd").classList.contains("open")) return;
    $("#quickAdd").classList.remove("open");
    $("#qaInput").blur();
    if (raised) { raised = false; api.lower_window(); }
  }
  function submitQuickAdd() {
    const p = parseQuickAdd($("#qaInput").value);
    if (!p) return;
    if (p.kind === "event") {
      (state.events[p.date] = state.events[p.date] || []).push({ id: uid(), text: p.text, time: p.time });
    } else {
      (state.todos[p.date] = state.todos[p.date] || []).push({ id: uid(), text: p.text, done: false, due: p.due });
    }
    save(); renderAll();
    toast(`Added ${p.kind}: ${p.text}`);
    closeQuickAdd();
  }

  const fmtTime = (t) => {
    if (!t) return "All day";
    if (state.settings.h24) return t;
    const [h, m] = t.split(":").map(Number);
    return `${h % 12 || 12}:${pad(m)} ${h >= 12 ? "PM" : "AM"}`;
  };

  // ---------------------------------------------------------------- Tell DeskHub (command box)
  // A sentence goes to the first plugin that understands it (ctx.command), otherwise to the
  // calendar or task list. interpret() only works out what would happen; nothing changes until run().
  // Returns null (empty), { error }, { ask, options } when several items fit, or { kind, text, when?, run() }.
  // run() may return a message, or false to say nothing.
  const commands = {}; // plugin id -> [{ examples, parse }]
  const CORE_EXAMPLES = ["add dentist to my calendar Friday 3pm", "remind me to pay tuition Jan 5", "add stretch to my tasks every day", "add gym to my calendar every Tuesday and Thursday at 5pm", "add pay rent to my tasks on the 1st of every month"];
  const relDay = (k) => k === todayKey() ? "Today" : k === addDays(todayKey(), 1) ? "Tomorrow" : fromKey(k).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });

  // Things people say that parseQuickAdd doesn't know: time ranges, "at 3", "the 5th".
  function tidyWhen(s, isEvent) {
    let until = "";
    s = s.replace(/\b(?:from\s+)?(\d{1,2})(:\d{2})?\s*(am|pm)?\s*(?:-|–|to|until|till)\s*(\d{1,2})(:\d{2})?\s*(am|pm)\b/i, (m, h1, m1, a1, h2, m2, a2) => {
      const a = Number(h1) % 12, b = Number(h2) % 12;
      const ap = a1 || (a > b ? (/pm/i.test(a2) ? "am" : "pm") : a2); // "11-1pm" starts in the morning
      until = `${Number(h2)}${m2 || ""} ${a2.toUpperCase()}`;
      return `${h1}${m1 || ""}${ap}`;
    });
    if (isEvent && !/\d\s*(am|pm)\b|\d:\d{2}|\bnoon\b/i.test(s)) {
      s = s.replace(/\bat\s+(\d{1,2})(?=\s|$)/i, (m, h) => (Number(h) >= 1 && Number(h) <= 12 ? `at ${h}${Number(h) >= 8 && Number(h) < 12 ? "am" : "pm"}` : m));
    }
    s = s.replace(/\b(?:on\s+)?the\s+(\d{1,2})(?:st|nd|rd|th)\b/i, (m, n) => {
      const now = new Date(), day = Number(n);
      for (let i = day >= now.getDate() ? 0 : 1; i < 13; i++) {
        const d = new Date(now.getFullYear(), now.getMonth() + i, day);
        if (day >= 1 && d.getDate() === day) return `${d.getMonth() + 1}/${day}/${d.getFullYear()}`; // skips months without that day
      }
      return m;
    });
    return { s, until };
  }
  // For plugins: pull a date out of a sentence. { text, date: "YYYY-MM-DD" or null }
  const splitDate = (raw) => {
    const p = parseQuickAdd(tidyWhen("x " + raw, false).s);
    if (!p) return { text: raw, date: null };
    return { text: p.text.replace(/^x\s*/i, ""), date: p.kind === "event" || p.due ? p.date : null };
  };

  // Pull a weekly repeat out of a sentence: "every Monday", "every Tuesday and Thursday", "on Mondays",
  // "every weekday", "every Monday through Friday", "every week on Friday".
  // Returns null, or { s: the rest, days } where days is empty when only "every week" was said.
  const DAY_RE = "(?:mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?|sun)(?:days?)?\\b", FULL_DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days?\\b", PLURAL_DAY = "(?:mon|tues|wednes|thurs|fri|satur|sun)days\\b";
  const dayList = (day) => `${day}(?:\\s*(?:-|–|to\\b|through\\b|thru\\b)\\s*${day}|(?:\\s*(?:,\\s*and\\b|,|&|\\/|\\+|and\\b)\\s*(?:(?:every|each)\\s+)?${day})*)`;
  function takeWeekly(s) {
    const dayNo = (x) => ["mo", "tu", "we", "th", "fr", "sa", "su"].indexOf(x.slice(0, 2).toLowerCase());
    let found = null;
    const take = (re) => { s = s.replace(new RegExp(re, "i"), (all, d) => { found = d || "week"; return " "; }); return !!found; };
    const REP = "(?:\\b(?:repeat(?:s|ing)?|on)\\s+)?", WEEK = "(?:\\b(?:every|each)\\s+week\\b|\\bweekly\\b(?=\\s*(?:$|,|\\d|(?:on|at|from|starting|beginning)\\b))|\\bweekly\\s+(?=" + FULL_DAY + "))"; // "weekly quiz" is a name, not a repeat
    take(`${REP}\\b(?:every|each)\\s+(weekdays?\\b|weekends?\\b|${dayList(DAY_RE)})`) || take(`(?:\\bon\\s+)?\\b(weekdays\\b|weekends\\b|${dayList(PLURAL_DAY)})`);
    if (found) s = s.replace(new RegExp(REP + WEEK, "i"), " ");
    else if (take(REP + WEEK)) { found = null; take(`\\bon\\s+(${dayList(DAY_RE)})`) || take(`\\b(${dayList(FULL_DAY)})`); found = found || "week"; }
    if (!found) return null;
    let days = [];
    if (/^weekday/i.test(found)) days = [0, 1, 2, 3, 4];
    else if (/^weekend/i.test(found)) days = [5, 6];
    else if (found !== "week") {
      days = found.match(new RegExp(`\\b${DAY_RE}`, "gi")).map(dayNo);
      if (/-|–|\b(to|through|thru)\b/i.test(found)) { const [a, b] = days; days = []; for (let d = a; ; d = (d + 1) % 7) { days.push(d); if (d === b) break; } }
    }
    return { s: s.replace(/^\s*to\s+/i, ""), days: [...new Set(days)].sort() };
  }

  function interpretCore(s) {
    let kind = null, dest = null, m;
    // Where to: "... to my calendar", "... on the to-do list"
    s = s.replace(/\s+(?:to|on|onto|in|into)\s+(?:my\s+|the\s+)?(calendar|schedule|events?|exams?|deadlines?|to-?\s?dos?(?:\s+list)?|tasks?(?:\s+list)?)(?=\s|$)/i, (all, d) => { dest = d.toLowerCase(); return " "; });
    if (dest) kind = /^(cal|sch|ev|ex)/.test(dest) ? "event" : "task";
    // What to do: "add", "schedule", "remind me to"
    if ((m = s.match(/^\s*(?:schedule|book)\s+(.+)$/i))) { s = m[1]; kind = kind || "event"; }
    else if ((m = s.match(/^\s*remind\s+me\s+(?:to\s+|about\s+)?(.+)$/i))) s = m[1];
    else s = s.replace(/^\s*(?:add|put|create|make|new)\s+/i, "");
    if ((m = s.match(/^\s*(?:an?\s+)?(?:new\s+)?(event|task|to-?do|reminder)\b\s*(?:called|named|for|to|:)?\s+(.+)$/i))) { kind = kind || (/event/i.test(m[1]) ? "event" : "task"); s = m[2]; }

    const MONTHLY = /\b(?:repeat(?:s|ing)?\s+)?(?:of\s+)?(?:(?:every|each)\s+month|monthly)\b/i, monthly = MONTHLY.test(s);
    let lastDay = false;
    if (monthly) {
      s = s.replace(/\b(?:on\s+)?(?:the\s+)?last\s+day\b/i, () => { lastDay = true; return " "; }).replace(MONTHLY, " ").replace(/\b(?:starting|beginning)\b/i, " ");
      if (lastDay) { const d = new Date(); s += ` ${d.getMonth() + 1}/${new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()}`; }
    }
    const daily = /\b(every\s?day|daily)\b/i.test(s);
    if (daily) s = s.replace(/\b(every\s?day|daily)\b/i, " ");
    const weekly = monthly || daily || /\b(?:every|each)\s+(?:other|first|second|third|fourth|last|\d)/i.test(s) ? null : takeWeekly(s);
    if (weekly) s = weekly.s;
    else if (/\b(?:every|each)\s+(other|first|second|third|fourth|last|week|year|mon|tue|wed|thu|fri|sat|sun|\d)/i.test(s)) return { error: "Things can repeat every week or every month, and tasks can repeat every day. Other repeats aren't available yet." };

    let { s: tidy, until } = tidyWhen(s, kind !== "task");
    if (weekly) {
      const DATE = "(?:today|tonight|tomorrow|tmrw|tmr|next\\s+week|in\\s+\\d+\\s+(?:days?|weeks?)|(?:jan|feb|mar|apr|may|jun|jul|aug|sept?|oct|nov|dec)[a-z]*\\.?\\s+\\d{1,2}|\\d{1,2}\\/\\d{1,2})";
      if (new RegExp(`\\b(?:until|till?|through|thru|ending|ends)\\s+(?:on\\s+)?(?:${DATE}|${DAY_RE}|the\\s+end|(?:next\\s+)?(?:january|february|march|april|may|june|july|august|september|october|november|december)\\b)`, "i").test(tidy)) return { error: "Weekly repeats can't stop on a date yet. Leave that part out, then delete the later ones when it's over." };
      const START = /\b(?:starting|beginning)(?:\s+(?:from|on))?\b/i, mdy = (k) => { const d = fromKey(k); return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`; };
      tidy = tidy.replace(new RegExp(`${START.source}\\s+(?:next\\s+|this\\s+)?(${DAY_RE})`, "i"), (all, d) => ` ${mdy(splitDate(d.slice(0, 3)).date)} `).replace(START, " ");
      // With the days known, give parseQuickAdd a date, or it would read the SAT in "SAT prep" as Saturday.
      if (weekly.days.length && !new RegExp(`\\b${DATE}`, "i").test(tidy)) tidy += ` ${mdy(todayKey())}`;
    }
    const p = parseQuickAdd(tidy);
    if (!p) return { error: "What should I add?" };
    let text = p.text.replace(/^(an?|the)\s+(?=\S)/i, "");
    text = text[0].toUpperCase() + text.slice(1);
    if (daily) {
      if (kind === "event" || p.kind === "event") return { error: "Calendar events can repeat on set days, but not every day. Try “every weekday”, or leave out the time to add it as a daily task." };
      return { kind: "Daily task", text, when: "Every day", run: () => {
        const r = { id: uid(), text }; state.routines.push(r); ensureToday(); renderAll();
        return `Added daily task: ${text}`;
      } };
    }
    let days, first = p.date; // weekly: the first matching day on or after the date given
    if (weekly) {
      days = weekly.days.length ? weekly.days : [weekday(p.date)];
      while (!days.includes(weekday(first))) first = addDays(first, 1);
    }
    if (dest && dest.startsWith("deadline") && !p.due && p.kind !== "event") return { error: "When is it due? Add a date, like “Jan 20”." };
    if (dest && dest.startsWith("exam") && !/\b(exam|midterm|final|finals|test|quiz)\b/i.test(text)) text += " exam";
    // A time only fits on an event, unless they asked for the task list: then it stays in the text.
    if (kind === "event" || (p.kind === "event" && kind !== "task")) {
      const time = p.time || "", name = until ? `${text} (until ${until})` : text;
      if (weekly) return { kind: "Calendar", text: name, when: `${daysLabel(days)}, ${fmtTime(time)} · from ${relDay(first)}`, run: () => {
        addWeekly(state.events, first, days, { text: name, time });
        return `Added to your calendar every week (${daysLabel(days)}) from ${relDay(first)}: ${name}`;
      } };
      return { kind: "Calendar", text: name, when: `${relDay(p.date)}, ${fmtTime(time)}${monthly ? " · monthly" : ""}`, run: () => {
        if (monthly) { addMonthly(state.events, p.date, { text: name, time, day: lastDay ? 31 : 0 }); return `Added to your calendar every month from ${relDay(p.date)}: ${name}`; }
        (state.events[p.date] = state.events[p.date] || []).push({ id: uid(), text: name, time });
        save(); renderAll();
        return `Added to your calendar: ${name}, ${relDay(p.date)}${time ? " " + fmtTime(time) : ""}`;
      } };
    }
    const due = p.kind === "event" ? p.date : p.due;
    if (p.kind === "event") text += ` (${fmtTime(p.time)})`;
    if (weekly) return { kind: "Weekly task", text, when: `${daysLabel(days)} · from ${relDay(first)}`, run: () => {
      addWeekly(state.todos, first, days, { text, done: false });
      return `Added weekly task (${daysLabel(days)}) from ${relDay(first)}: ${text}`;
    } };
    if (monthly) {
      const first = due || todayKey();
      return { kind: "Monthly task", text, when: `From ${relDay(first)}`, run: () => {
        addMonthly(state.todos, first, { text, done: false, due: first, day: lastDay ? 31 : 0 });
        return `Added monthly task from ${relDay(first)}: ${text}`;
      } };
    }
    return { kind: "Task", text, when: due ? `Due ${relDay(due)}` : "Today", run: () => {
      const day = due || todayKey();
      (state.todos[day] = state.todos[day] || []).push({ id: uid(), text, done: false, due: due || null });
      save(); renderAll();
      return `Added task: ${text}${due ? `, due ${relDay(due)}` : ""}`;
    } };
  }
  // ---- Changing what's already there: "move dentist to 4pm", "rename gym to yoga", "delete gym on Friday"
  const EDIT_EXAMPLES = ["move dentist to 4pm", "delete gym on Friday"];
  let tellPick = null; // id of the item tapped when a sentence fits several
  const words = (s) => String(s || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  // Events keep an end time in their name, "Lab (until 5 PM)"; tasks keep a time, "Pay rent (3:00 PM)".
  function splitName(type, text) {
    const m = text.match(type === "events" ? /^(.+) \(until ([^)]+)\)$/i : /^(.+) \((\d{1,2}:\d{2}(?: [AP]M)?)\)$/i);
    return m ? { name: m[1], at: m[2] } : { name: text, at: "" };
  }
  const itemWhen = ({ type, date, it }) => type === "events" ? `${relDay(date)}, ${fmtTime(it.time)}` : it.routine ? "Every day" : it.due ? `Due ${relDay(it.due)}` : relDay(date);

  // The day and time in a phrase, plus whatever words are left over.
  function readWhen(raw) {
    const s = raw.trim(), t = tidyWhen("x " + (/^\d{1,2}$/.test(s) ? "at " + s : s), true);
    const p = parseQuickAdd(t.s);
    return { text: p.text.replace(/^x(?=\s|$)\s*/i, ""), date: p.dated ? p.date : null, time: p.time || null, until: t.until };
  }

  // Items a phrase like "the 3pm gym on Friday" could mean, best matches only, soonest first.
  function findItems(raw) {
    let only = null;
    const q = raw.replace(/\s+(?:from|on|in|off)\s+(?:my\s+|the\s+)?(calendar|schedule|to-?\s?dos?(?:\s+list)?|tasks?(?:\s+list)?)(?=\s|$)/i, (m, d) => { only = /^[cs]/i.test(d) ? "events" : "todos"; return " "; })
      .trim().replace(/^(?:the|my|an?)\s+/i, "");
    const today = todayKey(), pool = [];
    for (const type of ["events", "todos"]) for (const [date, items] of Object.entries(state[type])) for (const it of items) {
      if (date >= today || (type === "todos" && !it.done && !it.routine && !it.missed)) pool.push({ type, date, it });
    }
    pool.sort((a, b) => a.date.localeCompare(b.date) || (a.it.time || "").localeCompare(b.it.time || ""));

    const search = (text, w = {}) => {
      const want = words(text);
      if (!want.length && !w.date && !w.time) return [];
      const dates = [w.date];
      if (w.date === addDays(today, 7) && !/\b(next|week)\b|\d+\s*days/i.test(q)) dates.push(today); // on a Friday, "Friday" can be today
      const vague = !/\d\s*[ap]m?\b|:\d{2}|\bnoon\b/i.test(q); // "at 6" fits 6 AM and 6 PM
      const score = ({ type, date, it }) => {
        if (only && type !== only) return 0;
        if (w.date && !dates.includes(date)) return 0;
        const { name, at } = splitName(type, it.text);
        if (w.time) {
          if (type === "todos" ? at !== fmtTime(w.time) : !it.time || (vague ? Number(it.time.slice(0, 2)) % 12 !== Number(w.time.slice(0, 2)) % 12 || it.time.slice(3) !== w.time.slice(3) : it.time !== w.time)) return 0;
        }
        const has = words(name);
        if (has.join(" ") === want.join(" ")) return 3;
        if (want.every((x) => has.includes(x))) return 2;
        return want.every((x) => has.some((y) => y === x || (x.length > 2 && y.startsWith(x)))) ? 1 : 0;
      };
      const scored = pool.map((c) => ({ c, n: score(c) })).filter((x) => x.n);
      const open = scored.filter((x) => !x.c.it.done), from = open.length ? open : scored;
      const top = Math.max(...from.map((x) => x.n)), seen = new Set();
      return from.filter((x) => x.n === top).map((x) => x.c).filter(({ it }) => { // a repeating item counts once: its next date
        if (!it.repeat) return true;
        if (seen.has(it.repeat.series)) return false;
        return !!seen.add(it.repeat.series);
      });
    };
    const dated = (text) => { const w = readWhen(text.replace(/\bfrom\b/gi, "on")); return w.date || w.time ? search(w.text, w) : []; };
    let hits = search(q); // names first, so "SAT prep" isn't read as Saturday
    if (!hits.length) hits = dated(q);
    if (!hits.length) { // "the gym event"
      const bare = q.replace(/\b(event|task|to-?do|reminder)\b/i, (m) => { only = only || (/event/i.test(m) ? "events" : "todos"); return " "; }).trim();
      if (bare && bare !== q) { hits = search(bare); if (!hits.length) hits = dated(bare); }
    }
    const picked = hits.find((h) => h.it.id === tellPick);
    return picked ? [picked] : hits;
  }
  const whichOne = (kind, hits) => ({ kind, ask: `Which one? ${hits.length > 6 ? `${hits.length} match, so add the day or more of the name.` : "Pick it, then press Enter."}`,
    options: hits.slice(0, 6).map((h) => ({ id: h.it.id, label: `${h.it.text} · ${itemWhen(h)}` })) });
  const noMatch = (q) => ({ error: `Nothing on your calendar or tasks matches “${q}”. To add it instead, start with “add”.` });
  // Synced items are rewritten by whoever sent them.
  const syncNote = (it) => (it.extId ? ` It came from ${it.source === "claude" ? "Claude" : it.source || "a sync"}, so the next sync may put it back.` : "");

  function dropItem(type, id) {
    for (const [k, items] of Object.entries(state[type])) {
      const i = items.findIndex((x) => x.id === id);
      if (i < 0) continue;
      const [it] = items.splice(i, 1);
      if (!items.length) delete state[type][k];
      return it;
    }
    return null;
  }

  function interpretDelete(s) {
    const m = s.match(/^(delete|remove|erase|cancel|get rid of)\s+(.+)$/i);
    if (!m) return null;
    const hits = findItems(m[2]);
    if (!hits.length) {
      if (/^(cancel|get)/i.test(m[1])) return null; // "cancel gym membership Friday" is a task to add
      return /^(all|every|everything)\b/i.test(m[2]) ? { error: "I can only delete one thing at a time." } : noMatch(m[2]);
    }
    if (hits.length > 1) return whichOne("Delete", hits);
    const { type, date, it } = hits[0];
    return { kind: "Delete", text: it.text, when: it.routine ? "Stops repeating every day" : itemWhen(hits[0]) + (it.repeat ? " · repeats" : ""), run: () => {
      if (it.repeat) { deleteMonthly(state[type], date, it); return false; } // it asks, then says what it did
      if (it.routine) state.routines = state.routines.filter((r) => r.id !== it.routine);
      dropItem(type, it.id); save(); renderAll();
      return `Deleted ${it.text}${it.routine ? ". It won't repeat any more." : `, ${itemWhen(hits[0])}.`}${syncNote(it)}`;
    } };
  }

  // What an item becomes. ch: { text?, date?, time?, until? }; anything left out stays as it is.
  function changed({ type, date, it }, ch) {
    const next = { ...it }, { name, at } = splitName(type, it.text);
    let end = at;
    if (type === "events") {
      if (ch.time) {
        next.time = ch.time;
        const e = at.match(/^(\d{1,2})(?::(\d{2}))? ([AP])M$/i);
        if (ch.until) end = ch.until;
        else if (e && it.time) { // the end moves along with the start
          const mins = (t) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };
          const n = ((Number(e[1]) % 12 + (/p/i.test(e[3]) ? 12 : 0)) * 60 + Number(e[2] || 0) + mins(ch.time) - mins(it.time) + 1440) % 1440;
          end = `${Math.floor(n / 60) % 12 || 12}${n % 60 ? ":" + pad(n % 60) : ""} ${n >= 720 ? "PM" : "AM"}`;
        }
      }
      next.text = (ch.text || name) + (end ? ` (until ${end})` : "");
    } else {
      if (ch.time) end = fmtTime(ch.time);
      next.text = (ch.text || name) + (end ? ` (${end})` : "");
      if (ch.date) { next.due = ch.date; delete next.carried; delete next.from; }
    }
    // Moved to another month, or off its weekday: it's on its own from now on.
    if (it.repeat && ch.date && ch.date !== date && (it.repeat.every !== "month" || ch.date.slice(0, 7) !== date.slice(0, 7))) { delete next.repeat; next.id = uid(); }
    return { type, date: ch.date || date, it: next };
  }
  function applyChange(target, ch) {
    const next = changed(target, ch), items = state[target.type][target.date] || [], i = items.findIndex((x) => x.id === target.it.id);
    if (i < 0) return;
    if (next.date === target.date) { items[i] = next.it; return; }
    dropItem(target.type, target.it.id);
    (state[target.type][next.date] = state[target.type][next.date] || []).push(next.it);
  }
  function changeRepeating(target, ch) {
    const { type, date, it } = target, monthly = it.repeat.every === "month", one = monthly ? "month" : "one";
    openModal(`
      <h3>${esc(it.text)}</h3>
      <p class="hint">This repeats every ${monthly ? "month" : "week"}. What should change?</p>
      <div class="modal-foot"><button class="btn" id="ch-cancel">Cancel</button>
        <div><button class="btn" id="ch-one">Only this ${one}</button> <button class="btn primary" id="ch-all">This and all later</button></div></div>`, (el) => {
      const done = (msg) => { save(); renderAll(); closeModal(); toast(msg); };
      $("#ch-cancel", el).onclick = closeModal;
      $("#ch-one", el).onclick = () => { applyChange(target, ch); done(`Changed only this ${one}`); };
      $("#ch-all", el).onclick = () => {
        const day = monthly && ch.date ? fromKey(ch.date).getDate() : null, all = [];
        for (const [k, items] of Object.entries(state[type])) for (const x of items) if (k >= date && x.repeat && x.repeat.series === it.repeat.series) all.push({ type, date: k, it: x });
        for (const t of all) {
          const d = fromKey(t.date);
          if (day) t.it.repeat = { ...t.it.repeat, day };
          applyChange(t, day ? { ...ch, date: monthlyDate(d.getFullYear(), d.getMonth(), day) } : ch);
        }
        done(`Changed this one and all later ${monthly ? "months" : "ones"}`);
      };
    });
  }

  function interpretEdit(s) {
    const m = s.match(/^(move|reschedule|postpone|push|shift|change|update|rename)\s+(.+)$/i);
    if (!m) return null;
    const verb = m[1].toLowerCase(), rest = m[2];
    // Names can hold a "to" as well ("move talk to mom to Friday"), so try each one, last first.
    const cuts = [...rest.matchAll(verb === "rename" || verb === "change" || verb === "update" ? /\s+to\s+/gi : /\s+(?:to|for|until|till)\s+/gi)].reverse();
    let missed = null;
    for (const c of cuts) {
      const what = rest.slice(0, c.index), to = rest.slice(c.index + c[0].length).trim();
      const w = verb === "rename" ? { text: to } : readWhen(to);
      if (w.text && verb !== "rename" && verb !== "change") continue; // "move couch to garage" is a task to add
      const hits = findItems(what);
      if (!hits.length) { if (!w.text || verb === "rename") missed = missed || what; continue; }
      if (hits.length > 1) return whichOne(w.text ? "Rename" : "Move", hits);
      const target = hits[0], { type, it } = target;
      const ch = { date: w.date, time: w.time, until: w.until, text: w.text ? w.text[0].toUpperCase() + w.text.slice(1) : null };
      if (it.routine && (ch.date || ch.time)) return { error: `“${it.text}” repeats every day, so it can't move. You can rename or delete it.` };
      const next = changed(target, ch), moved = ch.date || ch.time;
      const was = itemWhen(target), will = itemWhen(next);
      const when = (was === will ? was : `${was} → ${will}`) + (it.repeat && !next.it.repeat ? " · this one only" : "");
      return { kind: ch.text ? (moved ? "Change" : "Rename") : "Move", text: next.it.text === it.text ? it.text : `${it.text} → ${next.it.text}`, when, run: () => {
        if (next.it.repeat) { changeRepeating(target, ch); return false; }
        applyChange(target, ch);
        if (it.routine) for (const r of state.routines) if (r.id === it.routine) r.text = next.it.text;
        save(); renderAll();
        return (moved ? `Moved ${next.it.text} to ${itemWhen(next).replace(/^Due /, "")}.` : `Renamed to ${next.it.text}.`) + syncNote(it);
      } };
    }
    if (missed) return noMatch(missed);
    if (/^(reschedule|postpone)$/.test(verb) && !cuts.length && findItems(rest).length) return { error: "Move it to when? Try “to Friday” or “to 4pm”." };
    return null;
  }

  function interpret(raw) {
    const s = String(raw || "").trim().replace(/^(?:hey\s+|ok\s+)?deskhub[,:]?\s+/i, "").replace(/^(?:please|can you|could you)\s+/i, "").replace(/[.!?]+$/, "").replace(/\s+please$/i, "").trim();
    if (!s) return null;
    if (/^(add|put|create|make|new|schedule|book|remind me)(\s+to)?$/i.test(s)) return { error: "What should I add?" };
    if (/^(delete|remove|erase|cancel|move|reschedule|postpone|rename)$/i.test(s)) return { error: `${s[0].toUpperCase()}${s.slice(1).toLowerCase()} what?` };
    if (/^(delete|remove|clear)\b.*\b(notes?|subscriptions?|classes)$/i.test(s) && !findItems(s.replace(/^\S+\s*/, "")).length) return { error: "I can only delete events and tasks here. Delete that from its own card." };
    if (/^clear\b.*\b(calendar|schedule|tasks?|to-?dos?)$/i.test(s)) return { error: "I can only delete one thing at a time." };
    const gone = interpretDelete(s); // before the plugins, so "delete ..." can never add anything
    if (gone) return gone;
    for (const p of plugins) for (const c of commands[p.id] || []) {
      try { const r = c.parse(s, { splitDate }); if (r) return { kind: p.name, ...r }; } catch (e) { console.error(p.id, e); }
    }
    const edit = interpretEdit(s);
    if (edit) return edit;
    // "add x to games": a plugin by name that has nothing to add to, or is switched off
    const named = plugins.find((p) => new RegExp(`\\s(?:to|in|into|on)\\s+(?:my\\s+|the\\s+)?${p.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s+(?:card|plug-?in))?$`, "i").test(s));
    if (named) return { error: !pluginEnabled(named.id) ? `${named.name} is turned off. Turn it on in Plugins first.` : commands[named.id] ? `I didn't get that. Try “${commands[named.id][0].examples[0]}”.` : `${named.name} fills itself in, so nothing can be added to it here.` };
    return rateGuess(s, interpretCore(s));
  }

  // ---- looser wording: Claude rewords what the box misses into phrases it knows
  // Off until you add your own API key in Settings. The rewording goes back through interpret(),
  // so Claude can only do what the box can do, and you see the result before anything changes.
  const CLAUDE_MODEL = "claude-opus-5-6";
  let claude = null; // { on, tail }, or null where it isn't available
  let asking = null; // the text Claude is working on
  let asked = null; // its answer: { text, commands, error }
  const loadClaude = async () => { try { claude = await api.claude_status(); } catch { claude = null; } };

  // Anything the core parser doesn't recognize becomes a task or event, word for word. Mark those
  // guesses: "plain" ("buy milk") is probably right, "unsure" probably isn't what was meant.
  function rateGuess(s, r) {
    if (!r || r.error) return r;
    const leftover = /\b(?:mornings?|afternoons?|evenings?|midnight|o['’]?clock|half past|quarter (?:to|past)|weekends?|next (?:month|year)|(?:day|week) (?:after|before)|every|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|in (?:an?|a couple|a few|\d+) (?:hours?|days?|weeks?|months?))\b/i;
    const chatty = /^(?:i|i['’]?(?:m|ve|ll|d)|we|we['’]?(?:re|ve|ll)|there['’]?s|it|it['’]?s|he|she|they|don['’]?t|let['’]?s|what|when|how|is|are|do|did|will|would|should|need|gotta|got|have|want|so|oh|also|actually)\s/i;
    const changed = /\b(?:went (?:up|down)|goes (?:up|down)|moved|is now|instead|costs?|(?:pushed|moved|bumped) (?:back|up|to)|postponed|rescheduled|delayed|cancell?ed|called off|no longer|not going|anymore)\b/i;
    const direct = /^(?:add|put|create|make|new|schedule|book|remind\s+me)\b|\b(?:to|on|onto|in|into)\s+(?:my|the)\s+(?:calendar|schedule|to-?\s?do|tasks?)\b/i;
    if (leftover.test(r.text)) return { ...r, guess: "unsure" };
    if (direct.test(s)) return r;
    return { ...r, guess: chatty.test(s) || changed.test(s) || s.split(/\s+/).length > 9 ? "unsure" : "plain" };
  }
  // Would Enter ask Claude about this? Not for something barely started.
  const missed = (v, r) => !!r && (r.error || r.guess === "unsure") && v.trim().split(/\s+/).length > 2;

  async function askClaude(text) {
    if (asking) return;
    asking = text; asked = null; previewTell();
    const phrases = [...CORE_EXAMPLES, ...EDIT_EXAMPLES, "move gym from Friday to Monday", "rename gym to yoga", "add study group to my calendar Jan 5 6pm to 8pm", "add book club to my calendar every month on the 5th at 6pm", ...plugins.flatMap((p) => (commands[p.id] || []).flatMap((c) => c.examples || []))];
    const now = new Date();
    let r;
    try {
      r = await api.claude_ask({
        model: CLAUDE_MODEL, max_tokens: 4000,
        betas: ["server-side-fallback-2026-07-01"], fallbacks: "default", // another Claude model answers if a safety check misfires
        system: `You reword what someone typed into DeskHub, a personal planner, as commands its simple parser understands. The parser only knows phrasings like these:
${phrases.map((x) => `- ${x}`).join("\n")}

Copy the shape of the closest example and change only the details. Return one command per thing they asked for, usually just one.
- Something that happens at a time or place (an appointment, class, meeting, party) goes to "my calendar". Something they have to do goes to "my tasks", with its due date if they gave one.
- Work out relative dates yourself from the current date, and write them like "Jan 5", or "1/5/2028" if more than 11 months away. Write times like "3pm" or "3:30pm". If they gave an hour without am or pm, choose the likelier one. For a vague time such as "in the afternoon", leave the time out and keep the words in the name.
- To move, rename or delete something they already have, call it by the one or two words most likely to be in its name, plus its day if they gave one. You can't see their calendar or tasks, and DeskHub finds the item.
- Keep names short and in their words, without dates in them. Never add details they didn't give.
- If no phrasing above can do what they want, or something essential is missing, leave it out of commands and say what is wrong in problem, in one short plain sentence addressed to them. Otherwise problem is "".`,
        messages: [{ role: "user", content: `It is ${now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", year: "numeric" })}, ${now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}.\n\nThey typed: ${text}` }],
        output_config: { effort: "low", format: { type: "json_schema", schema: {
          type: "object", additionalProperties: false, required: ["commands", "problem"],
          properties: { commands: { type: "array", items: { type: "string" } }, problem: { type: "string" } },
        } } },
      });
    } catch (e) { r = { ok: false, error: `Couldn't ask Claude: ${e.message || e}` }; }
    asking = null;
    if (!r || !r.ok) asked = { text, commands: [], error: (r && r.error) || "Couldn't ask Claude." };
    else {
      const all = r.data.commands || [], read = all.map((c) => interpret(c)), ok = all.filter((c, i) => read[i] && !read[i].error), bad = read.find((x) => x && x.error);
      asked = { text, commands: ok, error: r.data.problem || (bad ? bad.error : ok.length ? "" : "DeskHub can't do that yet.") };
    }
    previewTell();
  }

  const tellRow = (r) => `<span class="qa-kind">${esc(r.kind)}</span><span class="tell-text">${esc(r.text)}</span>${r.when ? `<span class="qa-when">${esc(r.when)}</span>` : ""}`;
  const tellAsk = (r) => `<span class="qa-kind">${esc(r.kind)}</span><span class="tell-text">${esc(r.ask)}</span>${r.options.map((o) => `<button type="button" class="chip" data-pick="${esc(o.id)}">${esc(o.label)}</button>`).join("")}`;
  // The preview when Claude is involved, or null to show the usual one.
  function claudePreview(v, r) {
    if (!r) return null;
    const asIs = r.error ? "" : `<button type="button" class="chip" data-asis>Add it as typed</button>`;
    if (asking === v) return `<span class="tell-note">Asking Claude…</span>`;
    if (asked && asked.text === v) {
      const rows = asked.commands.map((c) => interpret(c)).filter((x) => x && !x.error);
      return rows.map((x) => `<div class="tell-item">${x.ask ? tellAsk(x) : tellRow(x)}</div>`).join("") + (asked.error ? `<span class="tell-err">${esc(asked.error)}</span>` : "")
        + (rows.length ? `<span class="tell-note">Claude's reading. Press Enter to go ahead.</span>` : "") + asIs;
    }
    if (!claude) return null;
    if (missed(v, r)) {
      if (claude.on) return `${r.error ? `<span class="tell-err">${esc(r.error)}</span>` : ""}<span class="tell-note">Press Enter to ask Claude what this means.</span>${asIs}`;
      if (r.error) return `<span class="tell-err">${esc(r.error)}</span><button type="button" class="chip" data-claude-setup>Let Claude help with wording</button>`;
    }
    if (claude.on && r.guess) return `${tellRow(r)}<button type="button" class="chip" data-ask>Ask Claude</button>`;
    return null;
  }

  function claudeSetup() {
    openModal(`
      <h3>Looser wording with Claude</h3>
      <p class="hint">When the Tell DeskHub box doesn't understand you, Claude can work out what you meant. It needs your own Anthropic API key, from platform.claude.com, and each question costs a little on that account.</p>
      <p class="hint">Only the sentence you typed, the date and time, and the list of phrases DeskHub knows are sent to Anthropic. Your calendar, tasks and notes are not. The key stays on this ${PHONE ? "phone" : "PC"}.</p>
      <div class="field"><label>API key</label><input id="cl-key" type="password" autocomplete="off" spellcheck="false" placeholder="${claude && claude.on ? `Saved key ends in ${esc(claude.tail)}` : "sk-ant-…"}"></div>
      <p class="hint" id="cl-msg"></p>
      <div class="modal-foot">
        <div>${claude && claude.on ? '<button class="text-btn danger" id="cl-off">Remove key</button>' : '<button class="text-btn" id="cl-get">Get a key</button>'}</div>
        <div><button class="btn" id="cl-cancel">Close</button> <button class="btn primary" id="cl-save">Save</button></div>
      </div>`, (el) => {
      const done = async (msg) => { await loadClaude(); closeModal(); toast(msg); previewTell(); if ($("#settingsSheet").classList.contains("open")) renderSettings(); };
      const off = $("#cl-off", el), get = $("#cl-get", el), btn = $("#cl-save", el);
      if (off) off.onclick = async () => { await api.claude_set_key("", CLAUDE_MODEL); asked = null; done("Claude key removed"); };
      if (get) get.onclick = () => api.open("https://platform.claude.com/keys/api-keys");
      $("#cl-cancel", el).onclick = closeModal;
      btn.onclick = async () => {
        const key = $("#cl-key", el).value.trim(), msg = $("#cl-msg", el);
        if (!key) { msg.textContent = "Paste your key first."; return; }
        btn.disabled = true; msg.textContent = "Checking the key…";
        let r;
        try { r = await api.claude_set_key(key, CLAUDE_MODEL); } catch (e) { r = { error: String(e.message || e) }; }
        btn.disabled = false;
        if (r && r.ok) return done("Claude is ready. Type it however you like.");
        msg.textContent = `⚠ ${(r && r.error) || "Couldn't save the key"}`;
      };
    });
  }

  function previewTell() {
    const box = $("#tellPreview"), v = $("#tellInput").value;
    const r = interpret(v), viaClaude = claudePreview(v, r);
    box.classList.toggle("wrap", !!viaClaude);
    if (viaClaude) box.innerHTML = viaClaude;
    else if (r) {
      box.innerHTML = r.error ? `<span class="tell-err">${esc(r.error)}</span>`
        : r.ask ? tellAsk(r) : tellRow(r);
    } else {
      const ex = [...CORE_EXAMPLES, ...EDIT_EXAMPLES, ...plugins.flatMap((p) => (commands[p.id] || []).flatMap((c) => (c.examples || []).slice(0, 1)))];
      box.innerHTML = ex.map((x) => `<button type="button" class="chip" data-ex="${esc(x)}">${esc(x)}</button>`).join("");
    }
    box.classList.toggle("hints", !r || !!r.ask);
    box.classList.toggle("wide", !!r && / → /.test(r.when || ""));
    box.classList.toggle("show", !!r || document.activeElement === $("#tellInput"));
  }
  let telling = false;
  async function submitTell(asIs) {
    if (telling || asking) return;
    const inp = $("#tellInput"), sent = inp.value, r = interpret(sent);
    if (!r) return inp.focus();
    const answer = !asIs && asked && asked.text === sent && asked.commands.length ? asked : null;
    if (!answer && !asIs && claude && claude.on && missed(sent, r)) return askClaude(sent);
    if (!answer && (r.error || r.ask)) return previewTell();
    const run = async (x) => { // false: it opened a dialog, which says the rest
      const msg = await x.run();
      if (msg !== false) toast(msg || `${x.kind}: ${x.text}`);
      tellPick = null;
      return msg !== false;
    };
    telling = true;
    try {
      let waiting = false;
      if (answer) while (answer.commands.length && !waiting) { // one at a time, so a retry after a failure repeats nothing
        const x = interpret(answer.commands[0]);
        if (!x || x.error) throw new Error((x && x.error) || "it no longer makes sense");
        if (x.ask) { waiting = true; break; } // several items fit: they pick one, then press Enter again
        const said = await run(x);
        answer.commands.shift();
        waiting = !said && answer.commands.length > 0;
      } else await run(r);
      if (waiting) { telling = false; return previewTell(); }
      asked = null;
      if (inp.value === sent) inp.value = ""; // keep anything typed while it ran
    } catch (e) { toast(`Couldn't do that: ${e.message || e}`, true); }
    telling = false;
    previewTell();
  }

  // ---------------------------------------------------------------- inbox (Claude, scripts, automations)
  function applyInbox(d) {
    const src = d.source || "claude";
    const t0 = todayKey();
    let added = 0, updated = 0, removed = 0;
    const locate = (bucket, extId) => {
      for (const [k, items] of Object.entries(bucket)) {
        const i = items.findIndex((x) => x.extId === extId);
        if (i >= 0) return [k, i];
      }
      return null;
    };
    // Events the Google Calendar plugin sent out: { DeskHub id: { id: Google's id, was: "date|time|text" as last
    // agreed, gone? } }. A sync that reads Google brings these back under its own id, which contains Google's.
    if (d.googleLinks) state.googleLinks = d.googleLinks;
    const googleLink = (extId) => extId && Object.entries(state.googleLinks || {}).find(([, g]) => g.id && extId.includes(g.id));
    const locateMine = (test) => {
      for (const [k, items] of Object.entries(state.events)) {
        const i = items.findIndex((x) => !x.extId && !x.source && test(x, k));
        if (i >= 0) return [k, i];
      }
      return null;
    };
    const plain = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();
    for (const t of d.tasks || []) {
      if (!t || !t.text) continue;
      const due = t.due || null;
      const date = !due || due < t0 ? t0 : due;
      const extId = t.id ? String(t.id) : null;
      const found = extId && locate(state.todos, extId);
      if (found) {
        const [k, i] = found;
        const old = state.todos[k].splice(i, 1)[0];
        const target = due && due >= t0 ? due : k;
        const next = { ...old, text: t.text, due, notes: t.notes ?? old.notes };
        if (t.done !== undefined) next.done = !!t.done;
        (state.todos[target] = state.todos[target] || []).push(next);
        updated++;
      } else {
        (state.todos[date] = state.todos[date] || []).push({ id: uid(), extId, text: t.text, done: !!t.done, due, notes: t.notes, source: src });
        added++;
      }
    }
    for (const e of d.events || []) {
      if (!e || !e.text || !e.date) continue;
      const extId = e.id ? String(e.id) : null;
      const found = extId && locate(state.events, extId);
      const link = googleLink(extId);
      if (link) { // one of yours, back from Google: never a second copy
        const [lid, g] = link;
        if (found) { state.events[found[0]].splice(found[1], 1); removed++; }
        const at = !g.gone && locateMine((x) => x.id === lid);
        if (at) { // take over a change made in Google, unless you changed it here since
          const old = state.events[at[0]][at[1]];
          const text = plain(e.text) === plain(old.text) ? old.text : e.text, now = `${e.date}|${e.time || ""}|${text}`;
          if (`${at[0]}|${old.time || ""}|${old.text}` === g.was && now !== g.was) {
            state.events[at[0]].splice(at[1], 1);
            (state.events[e.date] = state.events[e.date] || []).push({ ...old, text, time: e.time || "" });
            Object.assign(g, { was: now, pulled: true });
            updated++;
          }
        }
        continue;
      }
      if (!found && extId && locateMine((x, k) => k === e.date && (x.time || "") === (e.time || "") && plain(x.text) === plain(e.text))) continue;
      if (found) { const [k, i] = found; state.events[k].splice(i, 1); updated++; } else added++;
      (state.events[e.date] = state.events[e.date] || []).push({ id: uid(), extId, text: e.text, time: e.time || "", source: src });
    }
    for (const id of d.remove || []) {
      for (const bucket of [state.todos, state.events]) {
        const f = locate(bucket, String(id));
        if (f) { bucket[f[0]].splice(f[1], 1); removed++; }
      }
      const link = googleLink(String(id)), mine = link && locateMine((x) => x.id === link[0]);
      if (mine) { state.events[mine[0]].splice(mine[1], 1); removed++; } // deleted in Google
    }
    if (Array.isArray(d.subscriptions)) { // handed to the Subscriptions plugin
      for (const l of listeners["subscriptions"] || []) if (l.event === "inbox") { try { l.fn(d.subscriptions); } catch (e) { console.error(e); } }
    }
    save(); renderAll();
    if (!d.quiet && (added || updated || removed)) {
      const parts = [added && `${added} new`, updated && `${updated} updated`, removed && `${removed} removed`].filter(Boolean).join(", ");
      toast(`${src === "claude" ? "✦ Claude" : src}: ${parts}`);
    } else if (d.quiet && added) toast(`Added: ${d.tasks[0].text}`);
  }

  // ---------------------------------------------------------------- calendar
  function renderCalendar() {
    $("#monthLabel").textContent = viewMonth.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    let html = DOW.map((d) => `<div class="cal-dow">${d}</div>`).join("");
    const offset = (viewMonth.getDay() + 6) % 7; // Monday-first
    const start = new Date(viewMonth); start.setDate(1 - offset);
    const tk = todayKey();
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      if (i === 35 && d.getMonth() !== viewMonth.getMonth()) break;
      const k = keyOf(d);
      const todos = (state.todos[k] || []).filter((t) => !t.done).length;
      const evs = (state.events[k] || []).length;
      const cls = ["cal-day", d.getMonth() !== viewMonth.getMonth() && "other", k === tk && "today", k === selected && "selected"].filter(Boolean).join(" ");
      const dots = (todos ? "<i></i>" : "") + (evs ? '<i class="ev"></i>' : "");
      html += `<button class="${cls}" data-day="${k}">${d.getDate()}${dots ? `<span class="dots">${dots}</span>` : ""}</button>`;
    }
    $("#calGrid").innerHTML = html;
  }

  // ---------------------------------------------------------------- day + upcoming
  // Small badge naming where a synced item came from.
  const srcTag = (x) => x.source === "claude" ? ' <span class="tag claude" title="Added by Claude">✦</span>'
    : x.source === "Canvas" ? ' <span class="tag canvas" title="From Canvas">Canvas</span>' : "";

  function taskTags(t) {
    const tk = todayKey();
    let tags = "";
    if (t.routine) tags += '<span class="tag">↻ daily</span>';
    if (t.repeat) tags += repeatTag(t);
    if (t.due && t.due < tk && !t.done) tags += `<span class="tag overdue">overdue · ${shortDate(t.due)}</span>`;
    else if (t.carried && !t.due && !t.done) tags += `<span class="tag">from ${shortDate(t.from || tk)}</span>`;
    tags += srcTag(t);
    return tags;
  }

  function renderDay() {
    const tk = todayKey();
    const diff = Math.round((fromKey(selected) - fromKey(tk)) / 86400000);
    $("#dayTitle").textContent = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff === -1 ? "Yesterday"
      : fromKey(selected).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });

    const events = (state.events[selected] || []).slice().sort((a, b) => (a.time || "").localeCompare(b.time || ""));
    $("#eventList").innerHTML = events.map((e) => `
      <li class="event" data-id="${e.id}">
        <span class="t">${fmtTime(e.time)}</span><span class="n">${esc(e.text)}${e.repeat ? " " + repeatTag(e) : ""}${srcTag(e)}</span>
        <span class="row-tools"><button class="icon-btn" data-act="del-event" title="Delete">${ICON.x}</button></span>
      </li>`).join("");

    const todos = state.todos[selected] || [];
    const done = todos.filter((t) => t.done).length;
    $("#dayCount").textContent = todos.length ? `${done}/${todos.length} done` : events.length ? `${events.length} event${events.length > 1 ? "s" : ""}` : "";
    const sorted = [...todos.filter((t) => !t.done), ...todos.filter((t) => t.done)];
    $("#todoList").innerHTML = sorted.length || events.length ? sorted.map((t) => `
      <li class="todo ${t.done ? "done" : ""}" data-id="${t.id}" ${t.notes ? `title="${esc(t.notes)}"` : ""}>
        <button class="check" data-act="toggle">${ICON.check}</button>
        <span class="txt">${esc(t.text)}${taskTags(t)}</span>
        <span class="row-tools">
          <button class="icon-btn ${t.routine || t.repeat ? "on" : ""}" data-act="repeat" title="${t.repeat ? `Repeats every ${isWeekly(t) ? "week" : "month"}` : "Repeat every day"}">${ICON.repeat}</button>
          <button class="icon-btn" data-act="del" title="Delete">${ICON.x}</button>
        </span>
      </li>`).join("") : `<li class="empty">Nothing planned. Add a task below.</li>`;
  }

  function renderUpcoming() {
    const tk = todayKey();
    let html = "";
    for (let i = 1; i <= 14; i++) {
      const k = addDays(tk, i);
      const evs = (state.events[k] || []).slice().sort((a, b) => (a.time || "").localeCompare(b.time || ""));
      const tasks = (state.todos[k] || []).filter((t) => !t.done && !t.routine);
      if (!evs.length && !tasks.length) continue;
      const label = i === 1 ? "Tomorrow" : fromKey(k).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
      html += `<div class="up-day"><div class="up-date" data-day="${k}">${label}</div>
        ${evs.map((e) => `<div class="up-item"><span class="k ev">${fmtTime(e.time)}</span><span>${esc(e.text)}</span></div>`).join("")}
        ${tasks.map((t) => `<div class="up-item"><span class="k">${t.due ? "due" : "task"}</span><span>${esc(t.text)}${srcTag(t)}</span></div>`).join("")}
      </div>`;
    }
    const later = [];
    for (let i = 15; i <= 60; i++) {
      const k = addDays(tk, i);
      for (const t of state.todos[k] || []) if (!t.done && t.due) later.push([k, t]);
    }
    if (later.length) {
      html += `<div class="up-day"><div class="up-date">Due later</div>
        ${later.map(([k, t]) => `<div class="up-item" data-day="${k}" style="cursor:pointer"><span class="k">${shortDate(k)}</span><span>${esc(t.text)}${srcTag(t)}</span></div>`).join("")}
      </div>`;
    }
    $("#upcomingList").innerHTML = html || `<div class="empty">Nothing coming up.</div>`;
  }

  function onDayClick(e) {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    const id = btn.closest("[data-id]").dataset.id;
    const list = state.todos[selected] || [];
    const t = list.find((x) => x.id === id);
    if (t && t.repeat && btn.dataset.act !== "toggle") return deleteMonthly(state.todos, selected, t);
    const ev = btn.dataset.act === "del-event" && (state.events[selected] || []).find((x) => x.id === id);
    if (ev && ev.repeat) return deleteMonthly(state.events, selected, ev);
    switch (btn.dataset.act) {
      case "toggle": t.done = !t.done; break;
      case "del": state.todos[selected] = list.filter((x) => x.id !== id); break;
      case "repeat":
        if (t.routine) { state.routines = state.routines.filter((r) => r.id !== t.routine); delete t.routine; toast("No longer repeats daily"); }
        else { const r = { id: uid(), text: t.text }; state.routines.push(r); t.routine = r.id; toast("Will be added every day"); }
        break;
      case "del-event": state.events[selected] = (state.events[selected] || []).filter((x) => x.id !== id); break;
    }
    save(); renderAll();
  }

  const selectDay = (k) => {
    selected = k;
    const d = fromKey(k);
    if (d.getMonth() !== viewMonth.getMonth() || d.getFullYear() !== viewMonth.getFullYear()) viewMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    renderAll();
  };

  // ---------------------------------------------------------------- toasts
  function toast(text, error = false) {
    const el = document.createElement("div");
    el.className = "toast" + (error ? " error" : "");
    el.textContent = text;
    $("#toasts").appendChild(el);
    setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, 4000);
  }

  // ---------------------------------------------------------------- overlays
  function openSheet(id) {
    $$(".launcher.open, .panel.open").forEach((s) => s.classList.remove("open"));
    $("#" + id).classList.add("open");
    $("#scrim").classList.add("show");
  }
  function closeSheets() {
    $$(".launcher.open, .panel.open").forEach((s) => s.classList.remove("open"));
    $("#scrim").classList.remove("show");
    editingShortcuts = false;
    $("#scBody").classList.remove("editing");
    $("#editShortcutsBtn").textContent = "Edit pinned";
    if (raised) { raised = false; api.lower_window(); }
  }
  // Native <select> popups don't appear over DeskHub's desktop-level window,
  // so every <select> in a modal is replaced by an in-page dropdown. The real
  // <select> stays (hidden) and still fires "change", so existing code works.
  const closeDropdowns = () => $$(".dd.open").forEach((d) => d.classList.remove("open"));
  function enhanceSelects(root) {
    $$("select", root).forEach((sel) => {
      if (sel.dataset.enhanced) return;
      sel.dataset.enhanced = "1";
      const wrap = document.createElement("div");
      wrap.className = "dd" + (sel.classList.contains("st") ? " dd-st" : "");
      sel.parentNode.insertBefore(wrap, sel);
      wrap.appendChild(sel);
      sel.style.display = "none";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "dd-btn";
      const menu = document.createElement("div");
      menu.className = "dd-menu";
      wrap.append(btn, menu);
      const sync = () => {
        const o = sel.options[sel.selectedIndex];
        btn.innerHTML = `<span>${esc(o ? o.text : "Choose…")}</span><svg viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>`;
      };
      sync();
      btn.onclick = (e) => {
        e.stopPropagation();
        const wasOpen = wrap.classList.contains("open");
        closeDropdowns();
        if (wasOpen || !sel.options.length) return;
        menu.innerHTML = [...sel.options].map((o, i) =>
          `<button type="button" class="dd-opt ${i === sel.selectedIndex ? "on" : ""}" data-i="${i}">${esc(o.text)}</button>`).join("");
        wrap.classList.add("open");
        const r = btn.getBoundingClientRect();
        menu.style.left = `${r.left}px`;
        menu.style.minWidth = `${r.width}px`;
        const h = menu.offsetHeight;
        menu.style.top = `${r.bottom + h + 8 > window.innerHeight ? r.top - h - 4 : r.bottom + 4}px`;
      };
      menu.onclick = (e) => {
        const b = e.target.closest(".dd-opt");
        if (!b) return;
        e.stopPropagation();
        sel.selectedIndex = Number(b.dataset.i);
        sync();
        wrap.classList.remove("open");
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      };
    });
  }

  function openModal(html, bind) {
    $("#modalCard").innerHTML = html;
    $("#modal").classList.add("show");
    bind($("#modalCard"));
    enhanceSelects($("#modalCard"));
    const first = $("#modalCard input");
    if (first) setTimeout(() => first.focus(), 50);
  }
  const closeModal = () => $("#modal").classList.remove("show");

  // ---------------------------------------------------------------- shortcuts
  const letter = (name) => `<span class="ic letter">${esc((name || "?")[0].toUpperCase())}</span>`;

  // Fuzzy match for shortcut names: "wuwa" → Wuthering Waves, "hsr" → Honkai Star Rail, "solid" → SOLIDWORKS.
  // Returns 0 for no match, higher is better.
  function fuzzy(name, q) {
    q = q.toLowerCase().replace(/\s+/g, "");
    if (!q) return 1;
    const n = String(name || "").toLowerCase();
    const words = n.split(/[^a-z0-9]+/).filter(Boolean);
    const flat = words.join("");
    if (flat.startsWith(q)) return 100;
    const chunks = (rest, wi) => { // rest is consecutive prefixes of words, in order
      if (!rest) return true;
      for (let i = wi; i < words.length; i++) {
        for (let len = Math.min(rest.length, words[i].length); len > 0; len--) {
          if (words[i].startsWith(rest.slice(0, len)) && chunks(rest.slice(len), i + 1)) return true;
        }
      }
      return false;
    };
    if (q.length >= 2 && chunks(q, 0)) return 90 - words.length;
    const at = flat.indexOf(q);
    if (at >= 0) return 70 - Math.min(at, 30);
    let i = 0;
    for (const ch of flat) if (ch === q[i]) i++;
    return i === q.length && q.length >= 3 ? 30 : 0;
  }

  function allLaunchables() {
    return [
      ...(PHONE ? [] : state.shortcuts).map((s) => ({ name: s.name, target: s.target, img: s.img, icon: s.icon, pinned: true })), // phone favorites are apps already listed
      ...folderItems.map((i) => ({ name: i.name, target: i.path, img: i.img })),
    ];
  }

  // Quick launcher in the dock
  let quickSel = 0, quickHits = [];
  function renderQuick() {
    const q = $("#quickInput").value.trim();
    const box = $("#quickResults");
    if (!q) { quickHits = []; box.classList.remove("show"); return; }
    quickHits = allLaunchables()
      .map((it) => ({ it, s: fuzzy(it.name, q) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.it.name.length - b.it.name.length)
      .slice(0, 6).map((x) => x.it);
    // Phone: nothing matches, so offer a web search in the default browser instead.
    if (PHONE && !quickHits.length) quickHits = [{ name: `Search the web for “${q}”`, target: "websearch:" + q, icon: "🌐", web: true }];
    quickSel = Math.min(quickSel, Math.max(0, quickHits.length - 1));
    box.innerHTML = quickHits.length
      ? quickHits.map((it, i) => `<button class="qr ${i === quickSel ? "sel" : ""}" data-i="${i}">${it.img ? `<span class="ic"><img src="${esc(it.img)}" alt=""></span>` : it.icon ? `<span class="ic letter">${esc(it.icon)}</span>` : letter(it.name)}<span class="nm">${esc(it.name)}</span>${i === quickSel ? '<span class="kb">Enter</span>' : ""}</button>`).join("")
      : `<div class="qr-empty">Nothing matches “${esc(q)}”</div>`;
    box.classList.add("show");
  }
  function openSpotlight() {
    closeSheets();
    $("#quickInput").value = ""; quickSel = 0; renderQuick();
    $("#spotlight").classList.add("open");
    if (PHONE) $("#quickInput").focus({ preventScroll: true }); // inside the tap, so Android shows the keyboard
    else setTimeout(() => $("#quickInput").focus({ preventScroll: true }), 60);
  }
  function closeSpotlight() {
    $("#spotlight").classList.remove("open");
    $("#quickInput").blur();
  }
  async function launchQuick(i) {
    const it = quickHits[i];
    if (!it) return;
    closeSpotlight();
    const r = await api.open(it.target);
    if (r && r.ok === false) toast(`Couldn't open ${it.web ? "the browser" : it.name}: ${r.error}`, true);
    else if (!it.web) toast(`Opening ${it.name}`);
  }
  function pinnedIcon(s) {
    if (s.img) return `<span class="ic"><img src="${esc(s.img)}" alt=""></span>`;
    if (s.icon) return `<span class="ic letter">${esc(s.icon)}</span>`;
    if (/^https?:\/\//i.test(s.target)) {
      try { return `<span class="ic"><img src="${new URL(s.target).origin}/favicon.ico" alt="" onerror="this.parentNode.outerHTML='${letter(s.name).replace(/"/g, "&quot;")}'"></span>`; } catch {}
    }
    return letter(s.name);
  }
  async function loadFolder() {
    const r = await api.shortcut_folder();
    folderItems = (r && r.items) || [];
    if ($("#shortcutsSheet").classList.contains("open")) renderShortcuts();
  }
  // Phone: a plain app drawer. One A–Z grid of every app; chips filter by group;
  // favorites (pinned with a long-press) sit on top; no match offers a web search.
  function renderAppDrawer() {
    const q = $("#shortcutSearch").value.trim().toLowerCase();
    const groups = [...new Set(folderItems.map((i) => i.group))].filter((g) => g !== "Apps").sort((a, b) => a.localeCompare(b));
    const chipNames = ["All", ...groups];
    if (!chipNames.includes(activeGroup)) activeGroup = "All";
    $("#groupChips").innerHTML = groups.length ? chipNames.map((g) => `<button class="chip ${g === activeGroup ? "on" : ""}" data-group="${esc(g)}">${esc(g)}</button>`).join("") : "";
    const tile = (i) => `<button class="sc" data-path="${esc(i.path)}">${i.img ? `<span class="ic"><img src="${i.img}" alt=""></span>` : letter(i.name)}<span class="nm">${esc(i.name)}</span></button>`;
    let items = folderItems.filter((i) => activeGroup === "All" || i.group === activeGroup);
    let html = "";
    if (q) {
      items = items.map((i) => ({ i, s: fuzzy(i.name, q) })).filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s || a.i.name.localeCompare(b.i.name)).map((x) => x.i);
    } else {
      items = items.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
      const favs = activeGroup === "All" ? state.shortcuts.map((s) => folderItems.find((i) => i.path === s.target)).filter(Boolean) : [];
      if (favs.length) html += `<div class="sc-grid favs">${favs.map(tile).join("")}</div><div class="sc-divider"></div>`;
    }
    html += items.length ? `<div class="sc-grid">${items.map(tile).join("")}</div>`
      : q ? `<button class="sc-web" data-web="${esc(q)}">🌐 Search the web for “${esc(q)}”</button>` : `<div class="sc-empty">No apps here yet.</div>`;
    $("#scBody").innerHTML = html;
    const first = $("#scBody .sc, #scBody .sc-web");
    if (first && q) first.classList.add("first");
  }
  function renderShortcuts() {
    if (PHONE) return renderAppDrawer();
    const q = $("#shortcutSearch").value.trim().toLowerCase();
    const match = (name, target) => !q || fuzzy(name, q) > 0 || (target || "").toLowerCase().includes(q);
    // New arrivals (loose files) first, then folders alphabetically.
    const groups = [...new Set(folderItems.map((i) => i.group))]
      .sort((a, b) => (b === "Desktop") - (a === "Desktop") || a.localeCompare(b));
    const label = (g) => (g === "Desktop" ? "New" : g);
    const chipNames = ["All", "Pinned", ...groups];
    if (!chipNames.includes(activeGroup)) activeGroup = "All";
    $("#groupChips").innerHTML = chipNames.length > 3 || groups.length > 1
      ? chipNames.map((g) => `<button class="chip ${g === activeGroup ? "on" : ""}" data-group="${esc(g)}">${esc(label(g))}</button>`).join("")
      : "";

    let html = "";
    const showPinned = activeGroup === "All" || activeGroup === "Pinned";
    const pinned = state.shortcuts.filter((s) => match(s.name, s.target));
    if (showPinned && (pinned.length || !q)) {
      html += `<div class="sc-section">Pinned</div><div class="sc-grid">` +
        pinned.map((s) => `<button class="sc pinned" data-pin="${s.id}" title="${esc(s.target)}">${pinnedIcon(s)}<span class="nm">${esc(s.name)}</span></button>`).join("") +
        (q ? "" : `<button class="sc add" data-add><span class="ic">${ICON.plus}</span><span class="nm">Add</span></button>`) + `</div>`;
    }
    for (const g of groups) {
      if (activeGroup !== "All" && activeGroup !== g) continue;
      const items = folderItems.filter((i) => i.group === g && match(i.name, i.path));
      if (!items.length) continue;
      html += `<div class="sc-section">${esc(label(g))}${g === "Desktop" ? " · drag into a folder in the shortcuts folder to sort" : ""}</div><div class="sc-grid">` +
        items.map((i) => `<button class="sc" data-path="${esc(i.path)}" title="${esc(i.name)}">${i.img ? `<span class="ic"><img src="${i.img}" alt=""></span>` : letter(i.name)}<span class="nm">${esc(i.name)}</span></button>`).join("") + `</div>`;
    }
    $("#scBody").innerHTML = html || `<div class="sc-empty">No shortcuts match “${esc(q)}”.</div>`;
    const first = $("#scBody .sc:not(.add)");
    if (first && q) first.classList.add("first");
  }
  async function launchEl(b) {
    let target, name;
    if (b.dataset.pin) { const s = state.shortcuts.find((x) => x.id === b.dataset.pin); target = s.target; name = s.name; }
    else { target = b.dataset.path; name = $(".nm", b).textContent; }
    const r = await api.open(target);
    if (r && r.ok === false) toast(`Couldn't open ${name}: ${r.error}`, true);
    else { toast(`Opening ${name}`); closeSheets(); }
  }
  // Phone: long-press menu for an app in the drawer.
  function appMenu(it) {
    if (!it) return;
    const groups = [...new Set(["Games", "School", "Apps", ...folderItems.map((i) => i.group)])];
    openModal(`
      <h3>${esc(it.name)}</h3>
      <div class="field"><label>Group</label><div class="chips">${groups.map((g) => `<button class="chip ${g === it.group ? "on" : ""}" data-g="${esc(g)}">${esc(g)}</button>`).join("")}</div></div>
      <div class="field"><label>New group</label><div class="inline"><input id="am-new" placeholder="Work"><button class="text-btn" id="am-add">Move</button></div></div>
      <div class="modal-foot">
        <button class="text-btn" id="am-pin">${state.shortcuts.some((s) => s.target === it.path) ? "Remove from favorites" : "Add to favorites"}</button>
        <div><button class="text-btn" id="am-info">App info</button> <button class="btn" id="am-close">Close</button></div>
      </div>`, (el) => {
      const move = async (g) => { await api.set_app_group(it.path, g); closeModal(); await loadFolder(); renderShortcuts(); };
      $$("[data-g]", el).forEach((b) => (b.onclick = () => move(b.dataset.g)));
      $("#am-add", el).onclick = () => { const g = $("#am-new").value.trim(); if (g) move(g); };
      $("#am-close", el).onclick = closeModal;
      $("#am-info", el).onclick = () => { closeModal(); api.open_settings("appInfo:" + it.path); };
      $("#am-pin", el).onclick = () => {
        const i = state.shortcuts.findIndex((s) => s.target === it.path);
        if (i >= 0) state.shortcuts.splice(i, 1); else state.shortcuts.push({ id: uid(), name: it.name, target: it.path, img: it.img });
        save(); closeModal(); renderShortcuts();
      };
    });
  }
  function openLauncher() {
    $("#shortcutSearch").value = "";
    renderShortcuts();
    openSheet("shortcutsSheet");
    setTimeout(() => $("#shortcutSearch").focus(), 80);
  }
  function editShortcut(s) {
    const isNew = !s;
    s = s || { id: uid(), name: "", target: "", icon: "" };
    openModal(`
      <h3>${isNew ? "New pinned shortcut" : "Edit pinned shortcut"}</h3>
      <div class="field"><label>Name</label><input id="f-name" value="${esc(s.name)}" placeholder="Spotify"></div>
      <div class="field"><label>Opens</label>
        <div class="inline"><input id="f-target" value="${esc(s.target)}" placeholder="App, file, folder or https:// link">
        <button class="text-btn" id="f-file">File</button><button class="text-btn" id="f-folder">Folder</button></div>
      </div>
      <div class="field"><label>Icon (optional emoji, blank uses the app's icon)</label><input id="f-icon" value="${esc(s.icon || "")}" maxlength="4" placeholder="🎵"></div>
      <div class="modal-foot">
        ${isNew ? "<span></span>" : '<button class="text-btn danger" id="f-del">Delete</button>'}
        <div><button class="btn" id="f-cancel">Cancel</button> <button class="btn primary" id="f-save">Save</button></div>
      </div>`, (el) => {
      $("#f-file", el).onclick = async () => { const p = await api.pick_file(); if (p) { $("#f-target").value = p; if (!$("#f-name").value) $("#f-name").value = p.split("\\").pop().replace(/\.(exe|lnk|url)$/i, ""); } };
      $("#f-folder", el).onclick = async () => { const p = await api.pick_folder(); if (p) { $("#f-target").value = p; if (!$("#f-name").value) $("#f-name").value = p.split("\\").pop(); } };
      $("#f-cancel", el).onclick = closeModal;
      if (!isNew) $("#f-del", el).onclick = () => { state.shortcuts = state.shortcuts.filter((x) => x.id !== s.id); save(); renderShortcuts(); closeModal(); };
      $("#f-save", el).onclick = async () => {
        const target = $("#f-target").value.trim();
        if (!target) return toast("Give the shortcut something to open", true);
        if (target !== s.target || $("#f-icon").value.trim()) delete s.img;
        Object.assign(s, { name: $("#f-name").value.trim() || target.split(/[\\/]/).pop(), target, icon: $("#f-icon").value.trim() });
        if (isNew) state.shortcuts.push(s);
        closeModal(); save(); renderShortcuts();
        if (!s.icon && !s.img) { const img = await api.get_icon(target); if (img) { s.img = img; save(); renderShortcuts(); } }
      };
    });
  }

  // ---------------------------------------------------------------- automations
  const ACTION_TYPES = PHONE
    ? { open: "Open link", shortcut: "Open app", notify: "Notify", todo: "Add task", plugin: "Plugin action" }
    : { open: "Open", shortcut: "Shortcut", notify: "Notify", todo: "Add task", command: "Run command", plugin: "Plugin action" };
  function triggerText(t) {
    if (t.type === "startup") return "When DeskHub starts";
    if (t.type === "manual") return "Run with ▶";
    if (t.type === "interval") return `Every ${t.minutes} min`;
    const days = t.days && t.days.length < 7 ? t.days.map((d) => ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][d]).join(", ") : "Every day";
    return `${days} at ${fmtTime(t.time || "09:00")}`;
  }
  function renderAutomations() {
    const list = state.automations;
    $("#autoList").innerHTML = list.length ? list.map((a) => `
      <div class="row clickable" data-id="${a.id}">
        <span class="ico">⚡</span>
        <div class="main"><div class="title">${esc(a.name)}</div>
          <div class="sub">${triggerText(a.trigger)} · ${a.actions.length} step${a.actions.length === 1 ? "" : "s"}${a.lastRun ? " · ran " + new Date(a.lastRun * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : ""}</div></div>
        <button class="icon-btn" data-act="run" title="Run now">${ICON.play}</button>
        <span class="switch ${a.enabled ? "on" : ""}" data-act="toggle"></span>
      </div>`).join("") : `<p class="hint">No automations yet. Make one to open apps, add tasks, or remind you on a schedule.</p>`;
  }
  function allPluginActions() {
    const out = [];
    for (const p of plugins) {
      if (!pluginEnabled(p.id)) continue;
      for (const a of (p.actions || []).filter((x) => !x.label.startsWith("_"))) out.push({ value: `${p.id}.${a.name}`, label: `${p.name}: ${a.label}` });
      for (const [name, def] of Object.entries(jsActions[p.id] || {})) {
        if (!out.some((o) => o.value === `${p.id}.${name}`)) out.push({ value: `${p.id}.${name}`, label: `${p.name}: ${def.label}` });
      }
    }
    return out;
  }
  function stepValueField(type, value) {
    if (type === "shortcut") {
      const opts = [...state.shortcuts.map((s) => [s.id, s.name]), ...folderItems.map((i) => [i.path, i.name])];
      return `<select class="sv">${opts.map(([v, n]) => `<option value="${esc(v)}" ${v === value ? "selected" : ""}>${esc(n)}</option>`).join("")}</select>`;
    }
    if (type === "plugin") {
      const acts = allPluginActions();
      return `<select class="sv">${acts.length ? acts.map((a) => `<option value="${esc(a.value)}" ${a.value === value ? "selected" : ""}>${esc(a.label)}</option>`).join("") : "<option value=''>No plugin actions</option>"}</select>`;
    }
    const ph = { open: PHONE ? "https://…" : "C:\\path\\app.exe or https://…", notify: "Message", todo: "Task text", command: "e.g. powershell -c …" }[type];
    return `<input class="sv" value="${esc(value || "")}" placeholder="${ph}">`;
  }
  function editAutomation(a) {
    const isNew = !a;
    a = a ? JSON.parse(JSON.stringify(a)) : { id: uid(), name: "", enabled: true, trigger: { type: "daily", time: "09:00", days: [0, 1, 2, 3, 4, 5, 6] }, actions: [{ type: "notify", value: "" }] };
    a.trigger.days = a.trigger.days || [0, 1, 2, 3, 4, 5, 6];
    const stepRow = (s, i) => `
      <div class="step" data-i="${i}">
        <select class="st">${Object.entries(ACTION_TYPES).map(([k, v]) => `<option value="${k}" ${k === s.type ? "selected" : ""}>${v}</option>`).join("")}</select>
        ${stepValueField(s.type, s.value)}
        <button class="icon-btn sm" data-rm title="Remove step">${ICON.x}</button>
      </div>`;
    const draw = () => {
      const t = a.trigger;
      openModal(`
        <h3>${isNew ? "New automation" : "Edit automation"}</h3>
        <div class="field"><label>Name</label><input id="a-name" value="${esc(a.name)}" placeholder="Start my workday"></div>
        <div class="field"><label>When</label>
          <div class="inline">
            <select id="a-type">
              <option value="daily" ${t.type === "daily" ? "selected" : ""}>At a time</option>
              <option value="interval" ${t.type === "interval" ? "selected" : ""}>Repeat every…</option>
              <option value="startup" ${t.type === "startup" ? "selected" : ""}>When DeskHub starts</option>
              <option value="manual" ${t.type === "manual" ? "selected" : ""}>Only when I run it</option>
            </select>
            ${t.type === "daily" ? `<input type="time" id="a-time" value="${t.time || "09:00"}">` : ""}
            ${t.type === "interval" ? `<input type="number" id="a-min" min="1" value="${t.minutes || 60}" title="minutes">` : ""}
          </div>
        </div>
        ${t.type === "daily" ? `<div class="field"><label>Days</label><div class="days">${DOW.map((d, i) => `<button data-day="${i}" class="${t.days.includes(i) ? "on" : ""}">${d}</button>`).join("")}</div></div>` : ""}
        <div class="field"><label>Do this</label><div id="a-steps">${a.actions.map(stepRow).join("")}</div>
          <button class="text-btn" id="a-add">+ Add step</button></div>
        <div class="modal-foot">
          ${isNew ? "<span></span>" : '<button class="text-btn danger" id="a-del">Delete</button>'}
          <div><button class="btn" id="a-cancel">Cancel</button> <button class="btn primary" id="a-save">Save</button></div>
        </div>`, bind);
    };
    const collect = () => {
      a.name = $("#a-name").value;
      if ($("#a-time")) a.trigger.time = $("#a-time").value || "09:00";
      if ($("#a-min")) a.trigger.minutes = Math.max(1, Number($("#a-min").value) || 60);
      a.actions = $$("#a-steps .step").map((row) => ({ type: $(".st", row).value, value: $(".sv", row).value }));
    };
    const bind = (el) => {
      $("#a-type", el).onchange = (e) => { collect(); a.trigger.type = e.target.value; draw(); };
      $$(".days button", el).forEach((b) => b.onclick = () => {
        const i = Number(b.dataset.day), ds = a.trigger.days;
        a.trigger.days = ds.includes(i) ? ds.filter((x) => x !== i) : [...ds, i].sort();
        b.classList.toggle("on");
      });
      $("#a-steps", el).addEventListener("change", (e) => {
        if (e.target.classList.contains("st")) { collect(); a.actions[Number(e.target.closest(".step").dataset.i)].value = ""; draw(); }
      });
      $("#a-steps", el).addEventListener("click", (e) => {
        const rm = e.target.closest("[data-rm]"); if (!rm) return;
        collect(); a.actions.splice(Number(rm.closest(".step").dataset.i), 1); draw();
      });
      $("#a-add", el).onclick = () => { collect(); a.actions.push({ type: "open", value: "" }); draw(); };
      $("#a-cancel", el).onclick = closeModal;
      if (!isNew) $("#a-del", el).onclick = () => { state.automations = state.automations.filter((x) => x.id !== a.id); save(); renderAutomations(); closeModal(); };
      $("#a-save", el).onclick = () => {
        collect();
        a.name = a.name.trim() || "Untitled automation";
        if (a.trigger.type === "daily" && !a.trigger.days.length) return toast("Pick at least one day", true);
        const i = state.automations.findIndex((x) => x.id === a.id);
        if (i >= 0) state.automations[i] = a; else state.automations.push(a);
        save(); renderAutomations(); closeModal(); toast("Automation saved");
      };
    };
    draw();
  }

  // ---------------------------------------------------------------- plugins
  let plugins = [];
  const jsActions = {};
  const mounted = [];
  const listeners = {};
  const notifyTimers = {};
  const pluginEnabled = (id) => !state.settings.disabledPlugins.includes(id);

  function makeCtx(p, el) {
    const timers = [];
    return {
      el, plugin: { id: p.id, name: p.name },
      call: async (action, args) => { const r = await api.plugin_call(p.id, action, args || {}); if (r && r.error) throw new Error(r.error); return r && r.result; },
      storage: { get: () => api.plugin_storage(p.id), set: (d) => api.plugin_storage_set(p.id, d) },
      toast: (t) => toast(t),
      notify: (t) => { toast(`${p.name}: ${t}`); if (state.settings.windowsNotifications) api.notify(p.name, t); },
      windowsNotify: (title, text) => api.notify(title, text), // always pops, whatever the notifications setting
      platform: PHONE ? "android" : "windows",
      // A notification at a set time, even if DeskHub is closed (phone) or busy. atMs null cancels it.
      notifyAt: (key, atMs, text) => {
        const k = `${p.id}:${key}`;
        if (PHONE) return api.notify_at(k, atMs || 0, p.name, text || "");
        clearTimeout(notifyTimers[k]);
        if (atMs) notifyTimers[k] = setTimeout(() => { toast(`${p.name}: ${text}`); api.notify(p.name, text); }, Math.max(0, atMs - Date.now()));
      },
      addTodo: (t, date) => addTodo(t, date || todayKey()),
      open: (t) => api.open(t),
      // Read another plugin's saved data, or call its plugin.py actions.
      peer: (pid) => ({
        storage: () => api.plugin_storage(pid),
        call: async (action, args) => { const r = await api.plugin_call(pid, action, args || {}); if (r && r.error) throw new Error(r.error); return r && r.result; },
      }),
      modal: (html, bind) => openModal(html, bind || (() => {})),
      closeModal: () => closeModal(),
      hide: (hidden = true) => { const c = el.closest(".plugin-card"); if (c) c.hidden = hidden; },
      todos: (date) => JSON.parse(JSON.stringify(state.todos[date || todayKey()] || [])),
      events: (date) => JSON.parse(JSON.stringify(state.events[date || todayKey()] || [])),
      on: (event, fn) => (listeners[p.id] = listeners[p.id] || []).push({ event, fn }),
      action: (name, fn, label) => ((jsActions[p.id] = jsActions[p.id] || {})[name] = { fn, label: label || name }),
      // Teach the "Tell DeskHub" box a phrase. parse(text, { splitDate }) returns null or { text, when?, run }.
      command: (def) => (commands[p.id] = commands[p.id] || []).push(def),
      every: (ms, fn) => { const t = setInterval(fn, ms); timers.push(t); return t; },
      _cleanup: () => timers.forEach(clearInterval),
    };
  }

  async function loadPlugins() {
    for (const m of mounted) { try { m.def.destroy && m.def.destroy(m.ctx); } catch (e) { console.error(e); } m.ctx._cleanup(); }
    mounted.length = 0;
    for (const k of Object.keys(jsActions)) delete jsActions[k];
    for (const k of Object.keys(listeners)) delete listeners[k];
    for (const k of Object.keys(commands)) delete commands[k];
    $$("style[data-plugin]").forEach((s) => s.remove());
    $$(".plugin-col").forEach((c) => (c.innerHTML = ""));

    plugins = (await api.list_plugins()) || [];
    for (const p of plugins) {
      if (!pluginEnabled(p.id) || (!p.widget && !p.error)) continue;
      const col = $(`.plugin-col[data-col="${esc(p.column)}"]`) || $('.plugin-col[data-col="right"]');
      const card = document.createElement("section");
      card.className = "card plugin-card";
      card.dataset.plugin = p.id;
      card.innerHTML = `<div class="plugin-head"><span>${esc(p.icon)}</span>${esc(p.name)}</div><div class="plugin-body"></div>`;
      col.appendChild(card);
      const body = $(".plugin-body", card);
      if (p.error) { body.innerHTML = `<div class="plugin-error">${esc(p.error)}</div>`; continue; }
      if (p.css) { const st = document.createElement("style"); st.dataset.plugin = p.id; st.textContent = p.css; document.head.appendChild(st); }
      let def = null;
      try {
        new Function("DeskHub", p.widget)({ widget: (d) => { def = d; } });
        if (!def) { card.remove(); continue; }
        if (def.title === false) $(".plugin-head", card).remove();
        const ctx = makeCtx(p, body);
        await def.render(body, ctx);
        mounted.push({ id: p.id, def, ctx });
      } catch (e) {
        body.innerHTML = `<div class="plugin-error">${esc(e.stack || e)}</div>`;
      }
    }
    if ($("#pluginsSheet").classList.contains("open")) renderPluginList();
  }

  function renderPluginList() {
    $("#pluginList").innerHTML = plugins.length ? plugins.map((p) => `
      <div class="row" data-id="${p.id}">
        <span class="ico">${esc(p.icon)}</span>
        <div class="main"><div class="title">${esc(p.name)} <span class="pill">v${esc(p.version)}</span></div>
          <div class="sub">${p.error ? "⚠ failed to load, see its card" : esc(p.description)}</div></div>
        <span class="switch ${pluginEnabled(p.id) ? "on" : ""}" data-act="toggle"></span>
      </div>`).join("") : `<p class="hint">No plugins found.</p>`;
  }

  // ---------------------------------------------------------------- settings
  // ---------------------------------------------------------------- phone sync
  async function pcSyncInfo() {
    const ps = await api.sync_info().catch(() => null);
    if (!ps) return toast("Phone sync isn't running. Restart DeskHub.", true);
    openModal(`
      <h3>Phone sync</h3>
      <p class="hint">In DeskHub on your phone, open Settings → Sync with your PC and enter:</p>
      <div class="field"><label>PC address</label><input readonly value="${esc((ps.addresses || []).join("  or  ") || "(no network found)")}"></div>
      <div class="field"><label>Pairing code</label><input readonly value="${esc(ps.code)}"></div>
      <p class="hint">Both devices need to be on the same Wi-Fi. The first time, Windows may ask whether DeskHub (Python) can use private networks: allow it. ${ps.error ? `<br><b style="color:var(--danger)">${esc(ps.error)}</b>` : ""}</p>
      <div class="modal-foot"><span class="pl-dim" style="font-size:12px">${ps.lastSync ? "Last phone sync " + new Date(ps.lastSync * 1000).toLocaleString() : "No phone has synced yet"}</span><button class="btn primary" id="ps-ok">Done</button></div>`,
      (el) => { $("#ps-ok", el).onclick = closeModal; });
  }
  async function pickIconPack() {
    const ip = (await api.icon_packs()) || { current: "", packs: [] };
    const row = (pkg, name, sub) => `<div class="row clickable" data-pack="${esc(pkg)}"><div class="main"><div class="title">${esc(name)}</div>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</div>${pkg === ip.current ? '<span class="pl-dim">✓</span>' : ""}</div>`;
    openModal(`
      <h3>Icon pack</h3>
      <div class="list">${row("", "App icons", "Each app's own icon")}${ip.packs.map((p) => row(p.pkg, p.name, p.pkg)).join("")}</div>
      ${ip.packs.length ? "" : '<p class="hint">No icon packs found. Packs from Icon Pack Studio (or any pack made for Nova, ADW or similar launchers) show up here once installed.</p>'}
      <div class="modal-foot"><span></span><button class="btn" id="ip-close">Close</button></div>`, (el) => {
      $("#ip-close", el).onclick = closeModal;
      $$("[data-pack]", el).forEach((r) => (r.onclick = async () => {
        await api.set_icon_pack(r.dataset.pack);
        closeModal(); toast("Updating icons…");
        await loadFolder(); renderShortcuts(); renderSettings();
      }));
    });
  }
  async function phoneSyncSetup() {
    const sy = (await api.sync_status()) || {};
    openModal(`
      <h3>Sync with your PC</h3>
      <p class="hint">On your PC, open DeskHub → Settings → Phone sync to see these. Your phone and PC need to be on the same Wi-Fi.</p>
      <div class="field"><label>PC address</label><input id="sy-addr" value="${esc(sy.address || "")}" placeholder="192.168.1.20" inputmode="decimal"></div>
      <div class="field"><label>Pairing code</label><input id="sy-code" value="${esc(sy.code || "")}" placeholder="8 digits" inputmode="numeric"></div>
      <p class="hint" id="sy-msg">${sy.error ? `⚠ ${esc(sy.error)}` : sy.lastSync ? `Last synced ${new Date(sy.lastSync).toLocaleString()}` : ""}</p>
      <div class="modal-foot">
        ${sy.address ? '<button class="text-btn danger" id="sy-off">Disconnect</button>' : "<span></span>"}
        <div><button class="btn" id="sy-cancel">Close</button> <button class="btn primary" id="sy-go">Save & sync</button></div>
      </div>`, (el) => {
      $("#sy-cancel", el).onclick = closeModal;
      const off = $("#sy-off", el);
      if (off) off.onclick = async () => { await api.sync_configure("", ""); closeModal(); renderSettings(); toast("Phone sync turned off"); };
      $("#sy-go", el).onclick = async () => {
        $("#sy-msg").textContent = "Connecting…";
        await api.sync_configure($("#sy-addr").value.trim(), $("#sy-code").value.trim());
        const r = await api.sync_now();
        if (r && r.ok) { closeModal(); toast("Synced with your PC"); renderSettings(); }
        else $("#sy-msg").textContent = `⚠ ${(r && r.error) || "Couldn't reach your PC"}`;
      };
    });
  }

  // ---------------------------------------------------------------- color wheel
  // Drawn in the page, because the system color dialog doesn't open over DeskHub on either device.
  // Angle is the hue, distance from the middle the saturation, the slider the lightness.
  function hexToHsl(hex) {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn, l = (mx + mn) / 2;
    if (!d) return { h: 0, s: 0, l: l * 100 };
    const h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
    return { h: h * 60, s: (d / (1 - Math.abs(2 * l - 1))) * 100, l: l * 100 };
  }
  function hslToHex({ h, s, l }) {
    s /= 100; l /= 100;
    const f = (n) => { const k = (n + h / 30) % 12; return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1)); };
    return "#" + [f(0), f(8), f(4)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
  }
  const MIN_L = 40, MAX_L = 88; // darker or lighter than this disappears on the glass
  function pickColor() {
    const s = state.settings;
    const c = hexToHsl(s.accent);
    c.l = Math.min(MAX_L, Math.max(MIN_L, c.l));
    openModal(`
      <h3>Pick a color</h3>
      <div class="cw">
        <div class="cw-wheel" id="cw-wheel"><span class="cw-dot" id="cw-dot"></span></div>
        <label class="cw-light">Brightness<input type="range" id="cw-l" min="${MIN_L}" max="${MAX_L}" step="1"></label>
        <div class="cw-row"><span class="cw-now" id="cw-now"></span><input id="cw-hex" maxlength="7" spellcheck="false" autocomplete="off" aria-label="Color code"><button class="text-btn" id="cw-rand">Random</button></div>
      </div>
      <div class="modal-foot"><span></span><div><button class="btn" id="cw-cancel">Cancel</button> <button class="btn primary" id="cw-save">Use this color</button></div></div>`, (el) => {
      const wheel = $("#cw-wheel", el), dot = $("#cw-dot", el), hexBox = $("#cw-hex", el), light = $("#cw-l", el);
      const draw = (typing) => {
        const hex = hslToHex(c), a = (c.h * Math.PI) / 180;
        wheel.style.setProperty("--l", `${c.l}%`);
        dot.style.left = `${50 + Math.sin(a) * c.s / 2}%`;
        dot.style.top = `${50 - Math.cos(a) * c.s / 2}%`;
        dot.style.background = $("#cw-now", el).style.background = hex;
        light.value = c.l;
        if (!typing) hexBox.value = hex;
      };
      const at = (e) => {
        const r = wheel.getBoundingClientRect(), x = e.clientX - r.left - r.width / 2, y = e.clientY - r.top - r.height / 2;
        c.h = (Math.atan2(x, -y) * 180 / Math.PI + 360) % 360;
        c.s = Math.min(100, (Math.hypot(x, y) / (r.width / 2)) * 100);
        draw();
      };
      let dragging = false;
      wheel.onpointerdown = (e) => { e.preventDefault(); dragging = true; try { wheel.setPointerCapture(e.pointerId); } catch {} at(e); };
      wheel.onpointermove = (e) => { if (dragging) at(e); };
      wheel.onpointerup = wheel.onpointercancel = () => { dragging = false; };
      light.oninput = () => { c.l = Number(light.value); draw(); };
      hexBox.oninput = () => {
        const m = hexBox.value.trim().match(/^#?([0-9a-f]{6})$/i);
        if (!m) return;
        Object.assign(c, hexToHsl("#" + m[1])); c.l = Math.min(MAX_L, Math.max(MIN_L, c.l)); draw(true);
      };
      hexBox.onblur = () => draw();
      $("#cw-rand", el).onclick = () => { Object.assign(c, { h: Math.random() * 360, s: 55 + Math.random() * 45, l: 58 + Math.random() * 16 }); draw(); };
      $("#cw-cancel", el).onclick = closeModal;
      $("#cw-save", el).onclick = () => { s.accentAuto = false; s.accent = hslToHex(c); applySettings(); save(); closeModal(); renderSettings(); };
      draw();
    });
  }

  // Accent that follows the wallpaper (Settings → the picture swatch). Python caches the color per wallpaper file.
  let wallpaperMiss = false;
  async function matchWallpaper(force) {
    if (!state.settings.accentAuto || !hasPy() || !window.pywebview.api.wallpaper_color) return;
    let c = null;
    try { c = await api.wallpaper_color(); } catch {}
    wallpaperMiss = !c;
    if (c && (force || c !== state.settings.accent)) {
      state.settings.accent = c; applySettings(); save();
      if (!force) toast("Accent matched to your new wallpaper");
    }
    return c;
  }
  function applySettings() {
    const s = state.settings;
    document.documentElement.style.setProperty("--accent", s.accent);
    const n = parseInt(s.accent.slice(1), 16); // dark text on light accents, white on dark ones
    document.documentElement.style.setProperty("--accent-ink", (n >> 16) * 0.299 + ((n >> 8) & 255) * 0.587 + (n & 255) * 0.114 > 120 ? "#1b1309" : "#ffffff");
    document.documentElement.style.setProperty("--glass-a", s.glass ?? 0.55);
  }
  async function renderSettings() {
    const s = state.settings;
    if (hasPy()) {
      s.startup = !!(await api.startup_enabled());
      s.hideIcons = !(await api.desktop_icons());
    }
    const sw = (key, title, sub) => `
      <div class="row"><div class="main"><div class="title">${title}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div>
      <span class="switch ${s[key] ? "on" : ""}" data-key="${key}"></span></div>`;
    const act = (key, title, sub, color) => `<div class="row clickable" data-do="${key}"><div class="main"><div class="title"${color ? ` style="color:${color}"` : ""}>${title}</div>${sub ? `<div class="sub">${sub}</div>` : ""}</div></div>`;
    const claudeRow = claude ? act("claude", "Looser wording with Claude", claude.on ? `On · key ends in ${esc(claude.tail)}` : "Off. Add your Anthropic API key to turn it on") : "";
    const custom = !s.accentAuto && !ACCENTS.includes(s.accent);
    const accentRows = `
      <div class="row accent-row"><div class="main"><div class="title">Accent color</div><div class="sub">${s.accentAuto ? (wallpaperMiss ? "Couldn't read your wallpaper's color" : "Matching your wallpaper") : custom ? "Your own color" : "Tap the wheel for any color"}</div></div>
        <div class="swatches"><button class="swatch auto ${s.accentAuto ? "on" : ""}" data-accent="auto" title="Match my wallpaper" aria-label="Match my wallpaper"><svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M4 17l5-5 4 4 3-3 4 4"/></svg></button>${ACCENTS.map((c) => `<button class="swatch ${!s.accentAuto && c === s.accent ? "on" : ""}" data-accent="${c}" style="background:${c}"></button>`).join("")}<button class="swatch wheel ${custom ? "on" : ""}" data-accent="pick" title="Pick any color" aria-label="Pick any color" style="--wp:${custom ? s.accent : "transparent"}"></button></div></div>
      <div class="row"><div class="main"><div class="title">Glass darkness</div><div class="sub">How much of the wallpaper shows through cards</div></div>
        <input type="range" id="glassRange" min="0.15" max="0.9" step="0.05" value="${s.glass ?? 0.55}"></div>`;
    if (PHONE) {
      const sy = (await api.sync_status()) || {};
      const when = sy.lastSync ? new Date(sy.lastSync).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : null;
      const ip = (await api.icon_packs()) || { current: "", packs: [] };
      const ipName = (ip.packs.find((p) => p.pkg === ip.current) || {}).name;
      $("#settingsList").innerHTML = `${accentRows}
        ${act("iconPack", "Icon pack", ipName ? `${esc(ipName)}${ip.mapped ? ` · ${ip.mapped} icons` : ""}` : ip.packs.length ? "App icons · tap to pick a pack" : "No icon packs installed")}
        ${act("phoneSync", "Sync with your PC", sy.address ? (sy.error ? `⚠ ${esc(sy.error)}` : when ? `Last synced ${when}` : "Not synced yet") : "Not set up. Tap to connect to DeskHub on your PC")}
        ${claudeRow}
        ${act("home", "Make DeskHub your home screen", "Choose DeskHub as the default Home app")}
        ${act("notifAccess", "Show what's playing", sy.mediaAccess ? "✓ Allowed" : "Allow notification access so DeskHub can show and control music")}
        ${act("alarms", "Exact reminders", sy.exactAlarms ? "✓ Allowed" : "Let automations and the focus timer fire on the minute")}
        ${sw("h24", "24-hour clock")}
        ${sw("showSeconds", "Show seconds")}
        ${sw("carryOver", "Carry unfinished tasks to today")}
        ${sw("windowsNotifications", "Notifications", "Automations and plugins can post a notification")}
        ${act("restart", "Reload DeskHub")}`;
      $("#glassRange").oninput = (e) => { s.glass = Number(e.target.value); applySettings(); save(); };
      return;
    }
    const ps = await api.sync_info().catch(() => null);
    const phoneRow = ps ? act("phoneSync", "Phone sync", ps.error ? `⚠ ${esc(ps.error)}` : `${esc((ps.addresses || [])[0] || "this PC")} · code ${esc(ps.code)}${ps.lastSync ? " · last synced " + new Date(ps.lastSync * 1000).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : ""}`) : "";
    $("#settingsList").innerHTML = `${phoneRow}${accentRows}${claudeRow}
      ${sw("startup", "Start with Windows")}
      ${sw("collectDesktop", "Collect desktop shortcuts", "New shortcuts on the desktop move into the drawer")}
      ${sw("hideIcons", "Hide desktop icons", "Same as desktop right-click › View › Show desktop icons")}
      ${sw("h24", "24-hour clock")}
      ${sw("showSeconds", "Show seconds")}
      ${sw("carryOver", "Carry unfinished tasks to today")}
      ${sw("windowsNotifications", "Windows notifications", "Automations and plugins can pop a system notification")}
      <div class="row clickable" data-do="shortcuts"><div class="main"><div class="title">Open shortcuts folder</div><div class="sub">Make subfolders (Games, Work…) to group the drawer</div></div></div>
      <div class="row clickable" data-do="restoreDesk"><div class="main"><div class="title">Put shortcuts back on the desktop</div><div class="sub">Undo the collecting (turns collecting off)</div></div></div>
      <div class="row clickable" data-do="data"><div class="main"><div class="title">Open data folder</div><div class="sub">Tasks, events, settings, and the Claude inbox</div></div></div>
      <div class="row clickable" data-do="restart"><div class="main"><div class="title">Restart DeskHub</div></div></div>
      <div class="row clickable" data-do="quit"><div class="main"><div class="title" style="color:var(--danger)">Quit DeskHub</div></div></div>
      <p class="hint" style="margin-top:6px">${hotkey ? `<code>${hotkey}</code> opens your shortcuts from anywhere.` : "No global hotkey available."}
        ${quickHotkey ? ` <code>${quickHotkey}</code> adds a task from anywhere.` : ""}</p>`;
    $("#glassRange").oninput = (e) => { s.glass = Number(e.target.value); applySettings(); save(); };
  }

  // ---------------------------------------------------------------- messages from Python
  window.DeskHub = {
    // Phone back button / Home press: close the top overlay. Returns true if something closed.
    back() {
      if ($(".dd.open")) { closeDropdowns(); return true; }
      if ($("#modal").classList.contains("show")) { closeModal(); return true; }
      if ($("#quickAdd").classList.contains("open")) { closeQuickAdd(); return true; }
      if ($("#spotlight").classList.contains("open")) { closeSpotlight(); return true; }
      if ($(".launcher.open, .panel.open")) { closeSheets(); return true; }
      return false;
    },
    receive(msg) {
      const { type, data } = msg;
      if (type === "toast") toast(data.text, data.error);
      else if (type === "inbox") applyInbox(data);
      else if (type === "pluginsChanged") loadPlugins().then(() => toast("Plugins reloaded"));
      else if (type === "shortcutsChanged") loadFolder();
      else if (type === "automationRan") {
        const a = state.automations.find((x) => x.id === data.id);
        if (a) { a.lastRun = data.at; save(); if ($("#autoSheet").classList.contains("open")) renderAutomations(); }
      } else if (type === "pluginAction") {
        const act = (jsActions[data.plugin] || {})[data.action];
        if (act) act.fn(); else toast(`Plugin action ${data.plugin}.${data.action} not found`, true);
      } else if (type === "plugin") {
        for (const l of listeners[data.plugin] || []) if (l.event === data.event) l.fn(data.data);
      } else if (type === "hotkey") { raised = true; openLauncher(); }
      else if (type === "replaceState") { // after a phone sync merged changes in
        state.todos = data.todos || {}; state.events = data.events || {}; state.routines = data.routines || [];
        ensureToday(); save(); renderAll();
        if (data.pluginsChanged) loadPlugins();
      }
      else if (type === "quickadd") { raised = false; openQuickAdd(); raised = true; } // false first: openQuickAdd's closeSheets would lower the window
    },
  };

  // ---------------------------------------------------------------- wiring
  function wire() {
    $("#prevMonth").onclick = () => { viewMonth.setMonth(viewMonth.getMonth() - 1); renderCalendar(); };
    $("#nextMonth").onclick = () => { viewMonth.setMonth(viewMonth.getMonth() + 1); renderCalendar(); };
    $("#monthLabel").onclick = () => selectDay(todayKey());
    $("#calGrid").onclick = (e) => { const b = e.target.closest("[data-day]"); if (b) selectDay(b.dataset.day); };
    $("#upcomingList").onclick = (e) => { const b = e.target.closest("[data-day]"); if (b) selectDay(b.dataset.day); };

    $("#addForm").onsubmit = (e) => {
      e.preventDefault();
      const text = $("#addInput").value.trim();
      if (!text) return;
      const ev = parseEvent(text);
      if (ev) { (state.events[selected] = state.events[selected] || []).push({ id: uid(), ...ev }); save(); renderAll(); }
      else addTodo(text);
      $("#addInput").value = "";
    };
    // command box
    if (PHONE) $("#tellInput").placeholder = "Tell DeskHub what to add or change…";
    $("#tellForm").onsubmit = (e) => { e.preventDefault(); submitTell(); };
    $("#tellInput").oninput = () => { tellPick = null; previewTell(); };
    $("#tellInput").onfocus = previewTell;
    $("#tellInput").onblur = previewTell;
    $("#tellPreview").onmousedown = (e) => e.preventDefault(); // keep the keyboard up when an example is tapped
    $("#tellPreview").onclick = (e) => {
      if (e.target.closest("[data-asis]")) return submitTell(true);
      if (e.target.closest("[data-ask]")) return askClaude($("#tellInput").value);
      if (e.target.closest("[data-claude-setup]")) return claudeSetup();
      const b = e.target.closest("[data-ex], [data-pick]");
      if (!b) return;
      if (b.dataset.pick) tellPick = b.dataset.pick; else { tellPick = null; $("#tellInput").value = b.dataset.ex; }
      previewTell(); $("#tellInput").focus();
    };

    $("#eventList").onclick = onDayClick;
    $("#todoList").onclick = onDayClick;

    $("#shortcutsBtn").onclick = openLauncher;
    $("#autoBtn").onclick = () => { renderAutomations(); openSheet("autoSheet"); };
    $("#pluginsBtn").onclick = () => { renderPluginList(); openSheet("pluginsSheet"); };
    $("#settingsBtn").onclick = async () => { await renderSettings(); openSheet("settingsSheet"); };
    $("#scrim").onclick = closeSheets;
    $$("[data-close]").forEach((b) => (b.onclick = closeSheets));
    $("#modal").onclick = (e) => { closeDropdowns(); if (e.target.id === "modal") closeModal(); };
    $("#modalCard").addEventListener("scroll", closeDropdowns);
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if ($("#quickAdd").classList.contains("open")) closeQuickAdd();
      else if ($("#spotlight").classList.contains("open")) closeSpotlight();
      else if ($(".dd.open")) closeDropdowns();
      else if ($("#modal").classList.contains("show")) closeModal(); else closeSheets();
    });
    window.addEventListener("blur", () => { if (raised) closeSheets(); }); // hotkey drawer: click away closes

    // Fade a column's top/bottom edge only when there is more to scroll to in that direction.
    const updateFades = () => $$(".col").forEach((c) => {
      c.classList.toggle("fade-top", c.scrollTop > 2);
      c.classList.toggle("fade-bottom", c.scrollTop + c.clientHeight < c.scrollHeight - 2);
    });
    $$(".col").forEach((c) => {
      c.addEventListener("scroll", updateFades, { passive: true });
      new ResizeObserver(updateFades).observe(c);
      new MutationObserver(updateFades).observe(c, { childList: true, subtree: true });
    });
    window.addEventListener("resize", updateFades);
    updateFades();

    // quick launcher in the dock
    $("#quickInput").oninput = () => { quickSel = 0; renderQuick(); };
    $("#quickInput").onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); launchQuick(quickSel); }
      else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        if (quickHits.length) { quickSel = (quickSel + (e.key === "ArrowDown" ? 1 : -1) + quickHits.length) % quickHits.length; renderQuick(); }
      } else if (e.key === "Escape") { e.stopPropagation(); closeSpotlight(); }
    };
    $("#searchBtn").onclick = openSpotlight;
    if (PHONE) { // phone keyboards: a Search key, and wording for apps rather than shortcuts
      $("#quickInput").setAttribute("enterkeyhint", "search");
      $("#quickInput").placeholder = "Search apps or the web…";
      $("#shortcutSearch").setAttribute("enterkeyhint", "search");
      $("#shortcutSearch").placeholder = "Search apps";
    }
    // quick add (hotkey)
    $("#qaInput").oninput = previewQuickAdd;
    $("#qaForm").onsubmit = (e) => { e.preventDefault(); submitQuickAdd(); };
    $("#quickAdd").onmousedown = (e) => { if (e.target.id === "quickAdd") closeQuickAdd(); };
    window.addEventListener("blur", () => { if (raised) closeQuickAdd(); });
    $("#spotlight").onmousedown = (e) => { if (e.target.id === "spotlight") closeSpotlight(); }; // click the blurred area to close
    $("#quickResults").onmousedown = (e) => { const b = e.target.closest("[data-i]"); if (b) { e.preventDefault(); launchQuick(Number(b.dataset.i)); } };

    // shortcuts
    $("#shortcutSearch").oninput = renderShortcuts;
    $("#shortcutSearch").onkeydown = (e) => {
      if (e.key !== "Enter") return;
      const web = $("#scBody .sc-web");
      if (web) { closeSheets(); return api.open("websearch:" + web.dataset.web); }
      const first = $("#scBody .sc:not(.add)");
      if (first) launchEl(first);
    };
    $("#groupChips").onclick = (e) => { const c = e.target.closest("[data-group]"); if (c) { activeGroup = c.dataset.group; renderShortcuts(); } };
    $("#openShortcutFolder").onclick = () => api.open_folder("shortcuts");
    $("#editShortcutsBtn").onclick = () => {
      editingShortcuts = !editingShortcuts;
      $("#scBody").classList.toggle("editing", editingShortcuts);
      $("#editShortcutsBtn").textContent = editingShortcuts ? "Done" : "Edit pinned";
    };
    $("#scBody").onclick = (e) => {
      const w = e.target.closest(".sc-web");
      if (w) { closeSheets(); return api.open("websearch:" + w.dataset.web); }
      const b = e.target.closest(".sc"); if (!b) return;
      if (b.hasAttribute("data-add")) return editShortcut(null);
      if (editingShortcuts && b.dataset.pin) return editShortcut(state.shortcuts.find((x) => x.id === b.dataset.pin));
      launchEl(b);
    };
    $("#scBody").oncontextmenu = (e) => {
      if (PHONE) { // long-press an app: pin it or move it to another group
        const a = e.target.closest(".sc[data-path]");
        if (a) { e.preventDefault(); return appMenu(folderItems.find((i) => i.path === a.dataset.path)); }
      }
      const b = e.target.closest(".sc[data-pin]"); if (!b) return;
      e.preventDefault(); editShortcut(state.shortcuts.find((x) => x.id === b.dataset.pin));
    };

    // automations
    $("#newAutoBtn").onclick = () => editAutomation(null);
    $("#autoList").onclick = async (e) => {
      const row = e.target.closest("[data-id]"); if (!row) return;
      const a = state.automations.find((x) => x.id === row.dataset.id);
      const act = e.target.closest("[data-act]");
      if (act && act.dataset.act === "toggle") { a.enabled = !a.enabled; save(); renderAutomations(); }
      else if (act && act.dataset.act === "run") {
        await api.save_state(state);
        if (hasPy()) { await api.run_automation(a.id); toast(`Running “${a.name}”`); } else toast("Automations run in the desktop app");
      } else editAutomation(a);
    };

    // plugins
    $("#openPluginsFolder").onclick = () => api.open_folder("plugins");
    $("#pluginList").onclick = (e) => {
      const sw = e.target.closest("[data-act=toggle]"); if (!sw) return;
      const id = sw.closest("[data-id]").dataset.id;
      const dis = state.settings.disabledPlugins;
      state.settings.disabledPlugins = dis.includes(id) ? dis.filter((x) => x !== id) : [...dis, id];
      save(); renderPluginList(); loadPlugins();
    };

    // settings
    $("#settingsList").onclick = async (e) => {
      const s = state.settings;
      const acc = e.target.closest("[data-accent]");
      if (acc) {
        if (acc.dataset.accent === "pick") return pickColor();
        if (acc.dataset.accent === "auto") {
          const was = s.accentAuto;
          s.accentAuto = true;
          if (!(await matchWallpaper(true))) { // don't claim to match while keeping the old color
            s.accentAuto = was;
            toast("Couldn't find a color in your wallpaper. Try the color wheel.", true);
          }
          save(); return renderSettings();
        }
        s.accentAuto = false; s.accent = acc.dataset.accent; applySettings(); renderSettings(); return save();
      }
      const sw = e.target.closest("[data-key]");
      if (sw) {
        const k = sw.dataset.key;
        s[k] = !s[k];
        if (k === "startup") s.startup = !!(await api.set_startup(s.startup));
        if (k === "hideIcons") s.hideIcons = !(await api.set_desktop_icons(!s.hideIcons));
        if (k === "collectDesktop" && s.collectDesktop) { await api.save_state(state); const n = await api.collect_desktop(); if (n) toast(`Moved ${n} shortcuts into the drawer`); }
        if (k === "carryOver" && s.carryOver) ensureToday();
        applySettings(); renderSettings(); renderAll(); tickClock(); return save();
      }
      const d = e.target.closest("[data-do]");
      if (!d) return;
      if (d.dataset.do === "phoneSync") return PHONE ? phoneSyncSetup() : pcSyncInfo();
      if (d.dataset.do === "claude") return claudeSetup();
      if (d.dataset.do === "iconPack") return pickIconPack();
      if (["home", "notifAccess", "alarms"].includes(d.dataset.do)) return api.open_settings(d.dataset.do);
      if (d.dataset.do === "data") api.open_folder("data");
      if (d.dataset.do === "shortcuts") api.open_folder("shortcuts");
      if (d.dataset.do === "restoreDesk") {
        s.collectDesktop = false; await api.save_state(state);
        const n = await api.restore_desktop(); toast(`Put ${n} shortcuts back on the desktop`); renderSettings();
      }
      if (d.dataset.do === "restart") { await api.save_state(state); api.restart(); }
      if (d.dataset.do === "quit") { await api.save_state(state); api.quit(); }
    };
  }

  // ---------------------------------------------------------------- boot
  async function boot() {
    const loaded = await api.load_state();
    const base = defaults();
    state = loaded && loaded.version ? { ...base, ...loaded, settings: { ...base.settings, ...(loaded.settings || {}) } } : base;
    delete state.settings.onTop; delete state.settings.x; delete state.settings.y;
    if (PHONE) Object.assign(state.settings, { pinnedRecycle: true, canvasAutomation: true }); // PC-only extras
    if (!state.settings.pinnedRecycle) { // Recycle Bin stays reachable when desktop icons are hidden
      state.settings.pinnedRecycle = true;
      if (!state.shortcuts.some((s) => /RecycleBin/i.test(s.target))) state.shortcuts.unshift({ id: uid(), name: "Recycle Bin", target: "shell:RecycleBinFolder", icon: "🗑️" });
      save();
    }
    if (!state.settings.canvasAutomation) { // one-time: a run-on-demand Canvas sync in the Automations panel
      state.settings.canvasAutomation = true;
      state.automations.push({ id: uid(), name: "Canvas sync", enabled: true, trigger: { type: "manual" },
        actions: [{ type: "plugin", value: "canvas.sync_now" }] });
      save();
    }
    if (!state.settings.briefAutomation) { // one-time: the daily morning brief, editable in the Automations panel
      state.settings.briefAutomation = true;
      state.automations.push({ id: uid(), name: "Morning brief", enabled: true, trigger: { type: "daily", time: "07:45", days: [0, 1, 2, 3, 4, 5, 6] },
        actions: [{ type: "plugin", value: "morning-brief.brief" }] });
      save();
    }
    ensureToday();
    applySettings();
    wire();
    loadClaude();
    tickClock(); setInterval(tickClock, 1000);
    renderAll();
    await loadFolder();
    await loadPlugins();
    if (hasPy()) { const info = await api.ready(); hotkey = info && info.hotkey; quickHotkey = info && info.quickHotkey; }
    if (!state.settings.accentAutoSet) { state.settings.accentAutoSet = true; state.settings.accentAuto = true; save(); } // one-time: turn on wallpaper matching
    matchWallpaper(true); setInterval(() => matchWallpaper(false), 60 * 1000);
  }

  let booted = false;
  const start = () => { if (!booted) { booted = true; boot(); } };
  window.addEventListener("pywebviewready", start);
  setTimeout(() => { if (!booted && !hasPy()) start(); }, 1500);
  if (hasPy()) start();
})();
