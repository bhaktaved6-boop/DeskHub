// One-line countdown to the most important task with a due date.
// You can pin the one to show (click the pill); otherwise it picks the soonest "big" one
// (FAFSA, applications, exams, payments...) and falls back to the soonest non-Canvas deadline.
DeskHub.widget({
  title: false,
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayAt = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
    const BIG = /fafsa|application|apply|scholarship|tuition|payment|pay\b|bill|registration|register|deadline|interview|project|paper|essay|submit/i;
    const EXAM = /\b(exam|midterm|finals?\b|test\b|quiz)/i; // the Next exam pill shows these
    const keyFor = (t) => t.extId || t.id;

    let data = Object.assign({ pinned: null }, (await ctx.storage.get()) || {});

    const deadlines = () => {
      const today = keyOf(dayAt(0)), out = [];
      for (let n = 0; n <= 180; n++) {
        for (const t of ctx.todos(keyOf(dayAt(n)))) {
          if (!t.done && t.due && t.due >= today) out.push(t);
        }
      }
      return out.sort((a, b) => a.due.localeCompare(b.due));
    };
    const choose = (list) => {
      const pinned = data.pinned && list.find((t) => keyFor(t) === data.pinned);
      if (pinned) return pinned;
      const own = list.filter((t) => t.source !== "Canvas" && !EXAM.test(t.text));
      return own.find((t) => BIG.test(t.text)) || own[0] || list[0] || null;
    };
    const short = (text) => {
      let s = text.replace(/\s*\([^)]*\)/g, "").replace(/^(submit|complete|finish|pay|renew)\s+/i, "").trim();
      const words = s.split(/\s+/);
      if (s.length > 26) s = words.slice(0, 3).join(" ");
      return s.replace(/[:,.;]$/, "");
    };
    const daysLeft = (due) => Math.round((new Date(due + "T00:00") - dayAt(0)) / 86400000);

    const draw = () => {
      const t = choose(deadlines());
      if (!t) { ctx.hide(true); return; }
      ctx.hide(false);
      const n = daysLeft(t.due);
      const when = n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
      const cls = n <= 2 ? "urgent" : n <= 7 ? "soon" : "";
      el.innerHTML = `<span class="dl-ic emoji">⏳</span><span class="dl-name">${esc(short(t.text))}</span><span class="pl-sep">·</span><span class="dl-when ${cls}">${when}</span>`;
      el.title = `${t.text}, due ${new Date(t.due + "T00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}${data.pinned ? " (pinned)" : ""}. Click to choose which deadline shows.`;
    };

    // "pin FAFSA as my big deadline" (adding a new one is a task with a due date)
    if (ctx.command) ctx.command({
      examples: ["pin FAFSA as my deadline"],
      parse(text) {
        const m = text.match(/^(?:pin|set|make|show)\s+(.+?)\s+(?:as\s+|to\s+)?(?:my\s+|the\s+)?(?:big\s+)?deadline$/i);
        if (!m) return null;
        const q = m[1].toLowerCase(), t = deadlines().find((x) => x.text.toLowerCase().includes(q));
        if (!t) return { error: `No task with a due date matches “${m[1]}”. Add it first, like “${m[1]} due Jan 20”.` };
        return { text: `Pin ${t.text}`, run() { data.pinned = keyFor(t); ctx.storage.set(data); draw(); return `Pinned: ${t.text}`; } };
      },
    });

    el.classList.add("click");
    el.onclick = () => {
      const list = deadlines();
      const cur = choose(list);
      ctx.modal(`
        <h3>Which deadline should show?</h3>
        <div class="dl-list">
          <button class="dl-opt ${!data.pinned ? "on" : ""}" data-k=""><span>Pick automatically</span><span class="pl-dim">biggest-looking one first</span></button>
          ${list.slice(0, 30).map((t) => `<button class="dl-opt ${data.pinned && keyFor(t) === data.pinned ? "on" : ""}" data-k="${esc(keyFor(t))}">
            <span>${esc(t.text)}${t.source === "Canvas" ? ' <span class="pl-dim">· Canvas</span>' : ""}</span>
            <span class="pl-dim">${new Date(t.due + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span></button>`).join("")}
        </div>
        <div class="modal-foot"><span class="pl-dim" style="font-size:12px">Showing: ${esc(cur ? cur.text : "nothing")}</span><button class="btn" id="dl-close">Close</button></div>`, (m) => {
        m.querySelectorAll("[data-k]").forEach((b) => (b.onclick = () => {
          data.pinned = b.dataset.k || null;
          ctx.storage.set(data); ctx.closeModal(); draw();
        }));
        m.querySelector("#dl-close").onclick = () => ctx.closeModal();
      });
    };

    draw();
    ctx.every(60 * 1000, draw);
    ctx.on("dh:data", draw); // tasks/events changed
  },
});
