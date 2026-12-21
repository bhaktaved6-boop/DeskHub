// This week's classes, one row per day. Classes are events whose name starts with a course code
// ("MATH-151-569"); rooms come from the Next class pill's settings. On weekends it shows next week.
// Hidden when the week has no classes (breaks, before the semester's schedule is on your calendar).
DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const COURSE = /^\s*([A-Z]{3,4})[\s-]?(\d{3})(?=\b|[\s-])/;
    const courseOf = (t) => { const m = COURSE.exec(t || ""); return m ? `${m[1]} ${m[2]}` : null; };
    const short = (hm) => { const [h, m] = hm.split(":").map(Number); return `${h % 12 || 12}${m ? ":" + pad(m) : ""}${h >= 12 ? "p" : "a"}`; };

    const draw = async () => {
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const dow = (today.getDay() + 6) % 7;                 // 0 = Monday
      const monday = new Date(today); monday.setDate(today.getDate() - dow + (dow >= 5 ? 7 : 0));
      let rooms = {};
      try { rooms = ((await ctx.peer("classes").storage()) || {}).rooms || {}; } catch {}
      const days = [];
      for (let i = 0; i < 7; i++) {
        const d = new Date(monday); d.setDate(monday.getDate() + i);
        const classes = ctx.events(keyOf(d)).map((e) => ({ c: courseOf(e.text), time: e.time || "" }))
          .filter((x) => x.c).sort((a, b) => a.time.localeCompare(b.time));
        if (i < 5 || classes.length) days.push({ d, classes });
      }
      if (!days.some((x) => x.classes.length)) { ctx.hide(true); return; }
      ctx.hide(false);
      const now = new Date();
      el.innerHTML = `<div class="wk">${days.map(({ d, classes }) => {
        const past = d < today, isToday = +d === +today;
        return `<div class="wk-row ${past ? "past" : ""} ${isToday ? "today" : ""}">
          <span class="wk-day">${d.toLocaleDateString(undefined, { weekday: "short" })} <b>${d.getDate()}</b></span>
          <span class="wk-list">${classes.length ? classes.map((x) => {
            const done = isToday && x.time && new Date(`${keyOf(d)}T${x.time}`) < now;
            const room = rooms[x.c] ? ` · ${esc(rooms[x.c])}` : "";
            return `<span class="wk-c ${done ? "done" : ""}" title="${esc(x.c)}${x.time ? " at " + short(x.time) : ""}${room}">${esc(x.c)}${x.time ? ` <i>${short(x.time)}</i>` : ""}</span>`;
          }).join("") : `<span class="wk-none">No classes</span>`}</span></div>`;
      }).join("")}</div>`;
    };

    await draw();
    ctx.every(5 * 60 * 1000, draw);
    ctx.on("dh:data", draw); // tasks/events changed
  },
});
