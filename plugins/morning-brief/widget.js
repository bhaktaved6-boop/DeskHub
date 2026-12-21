// Morning brief: builds one short Windows notification from what DeskHub already knows.
// It has no card of its own. The "Morning brief" automation (Automations panel) runs it daily;
// edit that automation to change the time or days, or press ▶ to see it now.
DeskHub.widget({
  title: false,
  async render(el, ctx) {
    ctx.hide(true);
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayAt = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
    const t12 = (hm) => { const [h, m] = hm.split(":").map(Number); return `${h % 12 || 12}${m ? ":" + pad(m) : ""}${h >= 12 ? "pm" : "am"}`; };
    const COURSE = /^\s*([A-Z]{3,4})[\s-]?(\d{3})(?=\b|[\s-])/;
    const courseOf = (t) => { const m = COURSE.exec(t || ""); return m ? `${m[1]} ${m[2]}` : null; };
    const EXAM = /\b(exam|midterm|finals?\b|test\b|quiz)/i;
    const cut = (s, n = 34) => (s.length > n ? s.slice(0, n - 1).trim() + "…" : s);

    const build = async () => {
      const today = keyOf(dayAt(0)), lines = [];

      // Weather
      try {
        const w = await ctx.peer("weather").call("get");
        if (w && !w.error) {
          let line = `${w.temp}°, high ${w.hi}° / low ${w.lo}°`;
          const wet = (w.hourly || []).filter((h) => h.time.startsWith(today) && h.time.slice(11, 13) >= pad(new Date().getHours()) && h.rain >= 50);
          if (wet.length) line += ` · rain likely ~${t12(wet[0].time.slice(11, 16))}, bring an umbrella`;
          lines.push(line);
        }
      } catch {}

      // Classes and other events today
      const evs = ctx.events(today).slice().sort((a, b) => (a.time || "").localeCompare(b.time || ""));
      const classes = evs.filter((e) => courseOf(e.text));
      const other = evs.filter((e) => !courseOf(e.text));
      if (classes.length) lines.push(`Classes: ${classes.map((e) => `${courseOf(e.text)}${e.time ? " " + t12(e.time) : ""}`).join(", ")}`);
      if (other.length) lines.push(`Today: ${other.slice(0, 3).map((e) => `${cut(e.text, 26)}${e.time ? " " + t12(e.time) : ""}`).join(", ")}`);

      // Tasks
      const todos = ctx.todos(today).filter((t) => !t.done);
      const overdue = todos.filter((t) => t.due && t.due < today);
      const dueToday = todos.filter((t) => t.due === today);
      if (dueToday.length) lines.push(`Due today: ${dueToday.slice(0, 2).map((t) => cut(t.text)).join(", ")}${dueToday.length > 2 ? ` +${dueToday.length - 2} more` : ""}`);
      if (overdue.length) lines.push(`Overdue: ${overdue.length} (${cut(overdue[0].text, 28)}${overdue.length > 1 ? "…" : ""})`);
      let soon = 0;
      for (let n = 1; n <= 2; n++) soon += ctx.todos(keyOf(dayAt(n))).filter((t) => !t.done && t.due).length;
      if (soon) lines.push(`${soon} more due in the next 2 days`);

      // Next exam within 2 weeks
      for (let n = 0; n <= 14; n++) {
        const k = keyOf(dayAt(n));
        const x = [...ctx.events(k), ...ctx.todos(k).filter((t) => t.due === k && !t.done)].find((i) => EXAM.test(i.text) && !/grade|posted/i.test(i.text));
        if (x) { lines.push(`Next exam: ${cut(x.text, 30)} ${n === 0 ? "TODAY" : n === 1 ? "tomorrow" : `in ${n} days`}`); break; }
      }

      if (lines.length <= 1) lines.push("Nothing due today. Enjoy it!");
      const title = `Good morning · ${new Date().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
      return { title, text: lines.join("\n") };
    };

    ctx.action("brief", async () => {
      const b = await build();
      ctx.toast(`${b.title}: ${b.text.split("\n").join(" · ")}`);
      ctx.windowsNotify(b.title, b.text);
    }, "Show the morning brief");
  },
});
