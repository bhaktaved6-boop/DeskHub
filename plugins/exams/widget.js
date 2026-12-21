// Countdown to the next exam. Exams reach DeskHub as events or tasks: from Claude's daily sync
// (professor announcements, Canvas emails), the Canvas plugin (quizzes), or typed by hand.
// Hidden when there's no exam in the next 60 days.
DeskHub.widget({
  title: false,
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayAt = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
    const EXAM = /\b(exam|midterm|mid-term|final exam|finals?\b(?!.*grade)|test\b|quiz)/i;
    const NOT = /grade|posted|review session|study guide|fafsa|practice|retake request/i;
    const course = (s) => { const m = String(s).match(/\b([A-Z]{3,4})[\s-]?(\d{3})\b/); return m ? `${m[1]} ${m[2]}` : ""; };

    const next = () => {
      const now = new Date();
      for (let n = 0; n <= 60; n++) {
        const k = keyOf(dayAt(n));
        const items = [
          ...ctx.events(k).map((e) => ({ text: e.text, time: e.time, date: k })),
          ...ctx.todos(k).filter((t) => !t.done && t.due === k).map((t) => ({ text: t.text, time: "", date: k })),
        ].filter((x) => EXAM.test(x.text) && !NOT.test(x.text))
          .filter((x) => n > 0 || !x.time || new Date(`${k}T${x.time}`) > new Date(now - 2 * 3600e3)) // keep today's until 2h after start
          .sort((a, b) => (a.time || "99").localeCompare(b.time || "99"));
        if (items.length) return { ...items[0], n };
      }
      return null;
    };
    const label = (x) => {
      const c = course(x.text);
      let s = x.text.replace(/\b([A-Z]{3,4})[\s-]?(\d{3})(-\d{3})?\b[:\s-]*/, "").replace(/\s*\([^)]*\)/g, "").trim();
      const m = s.match(/(final exam|final|midterm\s*\d*|exam\s*\d*|test\s*\d*|quiz\s*\d*)/i);
      s = m ? m[1].replace(/\b\w/g, (ch) => ch.toUpperCase()) : s.split(/\s+/).slice(0, 3).join(" ");
      return c ? `${c} ${s}` : s;
    };

    const draw = () => {
      const x = next();
      if (!x) { ctx.hide(true); return; }
      ctx.hide(false);
      const t = x.time ? new Date(`${x.date}T${x.time}`).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
      const when = x.n === 0 ? (t ? `today ${t}` : "today") : x.n === 1 ? (t ? `tomorrow ${t}` : "tomorrow") : `in ${x.n} days`;
      const cls = x.n <= 2 ? "urgent" : x.n <= 7 ? "soon" : "";
      el.innerHTML = `<span class="emoji">📝</span><span class="ex-name">${esc(label(x))}</span><span class="pl-sep">·</span><span class="ex-when ${cls}">${esc(when)}</span>`;
      el.title = `${x.text} — ${new Date(x.date + "T00:00").toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}${t ? ` at ${t}` : ""}`;
    };

    draw();
    ctx.every(60 * 1000, draw);
    ctx.on("dh:data", draw); // tasks/events changed
  },
});
