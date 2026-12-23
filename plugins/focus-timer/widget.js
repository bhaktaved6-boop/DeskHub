// Focus timer with a study log. Each focus session is logged against the class you pick,
// which feeds the streak and this week's hours per class.
// Saved data: { current: "MATH 151", extra: ["..."], log: [{ d: "YYYY-MM-DD", m: minutes, c: "MATH 151" }] }
DeskHub.widget({
  async render(el, ctx) {
    const DEFAULTS = { focus: 25, short: 5, long: 15 };
    const MIN_PARTIAL = 5; // minutes: a stopped session shorter than this isn't logged
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayAt = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
    const fmt = (m) => (m < 60 ? `${m}m` : `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ""}`);

    let data = Object.assign({ current: "", extra: [], log: [] }, (await ctx.storage.get()) || {});
    const persist = () => ctx.storage.set(data);
    const MODES = Object.assign({}, DEFAULTS, data.durations); // minutes per mode; click the time to change
    let mode = "focus", left = MODES.focus * 60, running = false, elapsed = 0, menuOpen = false, editing = false;

    const classList = async () => {
      let shared = {};
      try { shared = (await ctx.peer("classes").storage()) || {}; } catch {}
      const logged = data.log.map((x) => x.c).filter(Boolean);
      return [...new Set([...(shared.classes || []), ...(shared.extra || []), ...data.extra, ...logged])].sort();
    };

    // Log the focus time spent so far (whole session or a partial one).
    const logElapsed = (full) => {
      const m = Math.round(elapsed / 60);
      elapsed = 0;
      if (!full && m < MIN_PARTIAL) return;
      data.log.push({ d: keyOf(new Date()), m, c: data.current || "" });
      const cutoff = keyOf(dayAt(-180));
      data.log = data.log.filter((x) => x.d >= cutoff);
      persist();
    };

    const stats = () => {
      const today = keyOf(new Date());
      const monday = dayAt(-((new Date().getDay() + 6) % 7));
      const weekStart = keyOf(monday);
      const days = new Set(data.log.filter((x) => x.m > 0).map((x) => x.d));
      let streak = 0;
      for (let n = days.has(today) ? 0 : -1; days.has(keyOf(dayAt(n))); n--) streak++;
      const week = data.log.filter((x) => x.d >= weekStart);
      const byClass = {};
      for (const x of week) byClass[x.c || "General"] = (byClass[x.c || "General"] || 0) + x.m;
      return {
        streak,
        todayMin: data.log.filter((x) => x.d === today).reduce((a, x) => a + x.m, 0),
        weekMin: week.reduce((a, x) => a + x.m, 0),
        byClass: Object.entries(byClass).sort((a, b) => b[1] - a[1]),
      };
    };

    el.innerHTML = `
      <div class="ft">
        <div class="ft-ring"><svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="44" class="bg"/><circle cx="50" cy="50" r="44" class="fg"/></svg>
          <div class="ft-time" title="Click to change how long this lasts"></div></div>
        <div class="ft-side">
          <div class="ft-classwrap"><button class="ft-class" title="Which class this session counts toward"></button><div class="ft-menu"></div></div>
          <div class="ft-modes">${Object.keys(MODES).map((m) => `<button data-m="${m}">${m === "focus" ? "Focus" : m === "short" ? "Break" : "Long"}</button>`).join("")}</div>
          <div class="ft-ctl"><button class="ft-go"></button><button class="ft-reset">Reset</button></div>
        </div>
      </div>
      <div class="ft-stats"></div>`;
    const fg = el.querySelector(".fg");
    const C = 2 * Math.PI * 44;
    fg.style.strokeDasharray = C;

    const drawStats = () => {
      const s = stats();
      const max = Math.max(1, ...s.byClass.map((x) => x[1]));
      el.querySelector(".ft-stats").innerHTML = `
        <div class="ft-line">
          <span class="${s.streak ? "ft-fire" : "pl-dim"}">${s.streak ? `🔥 ${s.streak}-day streak` : "No streak yet"}</span>
          <span class="pl-dim">Today ${fmt(s.todayMin)} · Week ${fmt(s.weekMin)}</span>
        </div>
        ${s.byClass.slice(0, 4).map(([c, m]) => `
          <div class="ft-bar"><span class="ft-bc">${esc(c)}</span><span class="ft-track"><span style="width:${Math.max(4, (m / max) * 100)}%"></span></span><span class="ft-bm">${fmt(m)}</span></div>`).join("")}`;
    };

    const draw = () => {
      const total = MODES[mode] * 60;
      if (!editing) el.querySelector(".ft-time").textContent = `${Math.floor(left / 60)}:${pad(left % 60)}`;
      fg.style.strokeDashoffset = C * (1 - left / total);
      el.querySelector(".ft-go").textContent = running ? "Pause" : left < total ? "Resume" : "Start";
      el.querySelectorAll("[data-m]").forEach((b) => b.classList.toggle("on", b.dataset.m === mode));
      el.querySelector(".ft-class").innerHTML = `📚 <span>${esc(data.current || "General")}</span> <span class="ft-caret">▾</span>`;
    };
    const setMode = (m) => {
      if (mode === "focus") logElapsed(false);
      mode = m; left = MODES[m] * 60; setRunning(false);
      draw(); drawStats();
    };

    // Class picker
    const menu = el.querySelector(".ft-menu");
    const closeMenu = () => { menuOpen = false; menu.classList.remove("open"); };
    const openMenu = async () => {
      const list = await classList();
      menu.innerHTML = [["", "General"], ...list.map((c) => [c, c])]
        .map(([v, label]) => `<button class="ft-opt ${v === (data.current || "") ? "on" : ""}" data-v="${esc(v)}">${esc(label)}</button>`).join("") +
        `<div class="ft-addrow"><input class="ft-add" placeholder="Add a class (MATH 152)"></div>`;
      menu.classList.add("open"); menuOpen = true;
      menu.querySelectorAll("[data-v]").forEach((b) => (b.onclick = () => pick(b.dataset.v)));
      const add = menu.querySelector(".ft-add");
      add.onkeydown = (e) => {
        if (e.key === "Escape") return closeMenu();
        if (e.key !== "Enter") return;
        const v = add.value.trim().toUpperCase().replace(/^([A-Z]{3,4})[\s-]?(\d{3}).*$/, "$1 $2");
        if (!v) return;
        if (!data.extra.includes(v)) data.extra.push(v);
        pick(v);
      };
    };
    const pick = (v) => {
      if (mode === "focus" && v !== (data.current || "")) logElapsed(false); // time so far counts for the old class
      data.current = v; persist(); closeMenu(); draw(); drawStats();
    };
    el.querySelector(".ft-class").onclick = (e) => { e.stopPropagation(); menuOpen ? closeMenu() : openMenu(); };
    menu.onclick = (e) => e.stopPropagation();
    const outside = (e) => { if (menuOpen && (e.type === "click" || e.key === "Escape")) closeMenu(); };
    document.addEventListener("click", outside);
    document.addEventListener("keydown", outside);
    ctx._ftOutside = outside;

    // Time runs against a fixed end time, so it stays right while the page is asleep
    // (phone in another app). On the phone, Android posts the "done" notification.
    let endAt = null;
    const doneText = () => (mode === "focus" ? `Focus session done${data.current ? ` (${data.current})` : ""}. Take a break!` : "Break's over. Back to it!");
    const setRunning = (on) => {
      running = on;
      if (on) { endAt = Date.now() + left * 1000; if (ctx.notifyAt && ctx.platform === "android") ctx.notifyAt("done", endAt, doneText()); }
      else { endAt = null; if (ctx.notifyAt && ctx.platform === "android") ctx.notifyAt("done", null); }
    };
    ctx.every(1000, () => {
      if (!running || !endAt) return;
      const now = Math.max(0, Math.round((endAt - Date.now()) / 1000));
      if (mode === "focus") elapsed += Math.max(0, left - now);
      left = now;
      if (left <= 0) {
        const msg = doneText();
        running = false; endAt = null;
        if (ctx.platform === "android") ctx.toast(msg); else ctx.notify(msg); // the phone already got Android's notification
        if (mode === "focus") {
          logElapsed(true);
          const done = data.log.filter((x) => x.d === keyOf(new Date())).length;
          mode = done % 4 ? "short" : "long"; left = MODES[mode] * 60;
        } else { mode = "focus"; left = MODES.focus * 60; }
        drawStats();
      }
      draw();
    });
    ctx.every(60 * 1000, drawStats); // midnight / new week rollover

    // Click the time to change this mode's length (minutes). Saved for next time.
    const timeEl = el.querySelector(".ft-time");
    timeEl.onclick = () => {
      if (editing) return;
      editing = true; setRunning(false);
      const names = { focus: "Focus", short: "Break", long: "Long break" };
      timeEl.innerHTML = `<div class="ft-edit"><input type="number" min="1" max="240" value="${MODES[mode]}"><span>min ${names[mode].toLowerCase()}</span></div>`;
      const inp = timeEl.querySelector("input");
      inp.focus({ preventScroll: true }); inp.select();
      const finish = (save) => {
        if (!editing) return;
        editing = false;
        const v = Math.round(Number(inp.value));
        if (save && v >= 1 && v <= 240 && v !== MODES[mode]) {
          if (mode === "focus") logElapsed(false); // keep time already studied
          MODES[mode] = v;
          data.durations = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, MODES[k]]));
          persist();
          left = v * 60;
          ctx.toast(`${names[mode]} is now ${v} min`);
        }
        draw(); drawStats();
      };
      inp.onkeydown = (e) => {
        e.stopPropagation();
        if (e.key === "Enter") finish(true);
        else if (e.key === "Escape") finish(false);
      };
      inp.onblur = () => finish(true);
      inp.onclick = (e) => e.stopPropagation();
      draw();
    };

    el.querySelector(".ft-go").onclick = () => { setRunning(!running); draw(); };
    el.querySelector(".ft-reset").onclick = () => setMode(mode);
    el.querySelectorAll("[data-m]").forEach((b) => (b.onclick = () => setMode(b.dataset.m)));

    // "start a 45 minute focus session for MATH 151", "log 30 minutes of CHEM 107"
    if (ctx.command) ctx.command({
      examples: ["log 30 minutes of MATH 151", "start a 45 minute focus session"],
      parse(text) {
        const mins = (n, u) => Math.round(Number(n) * (/^h/i.test(u) ? 60 : 1));
        const course = (s) => { const v = (s || "").trim(), c = v.match(/^([a-z]{3,4})[\s-]?(\d{3})$/i); return c ? `${c[1]} ${c[2]}`.toUpperCase() : v; };
        const DUR = "(\\d+(?:\\.\\d+)?)[\\s-]*(h(?:ou)?rs?|min(?:ute)?s?)";
        let m = text.match(new RegExp(`^(?:log|add)\\s+${DUR}\\s+(?:of\\s+|for\\s+)?(?:(?:study(?:ing)?|focus)\\s*(?:time\\s*)?)?(?:(?:for|on|of|to)\\s+)?(.*?)(?:\\s*(?:to|in)\\s+(?:my\\s+|the\\s+)?(?:focus|study)\\s+(?:timer|log))?$`, "i"));
        if (m && (/^log/i.test(text) || /\b(study|studying|focus)\b/i.test(text))) {
          const n = mins(m[1], m[2]), c = course(m[3]);
          if (n < 1 || n > 720) return { error: "Log between 1 minute and 12 hours." };
          return { text: `Log ${fmt(n)}${c ? ` of ${c}` : ""}`, when: "Today", run() {
            data.log.push({ d: keyOf(new Date()), m: n, c }); persist(); drawStats();
            return `Logged ${fmt(n)}${c ? ` of ${c}` : ""}`;
          } };
        }
        m = text.match(new RegExp(`^(?:start|begin)\\s+(?:an?\\s+|the\\s+|my\\s+)?(?:${DUR}\\s+)?(?:focus|study)(?:\\s+(?:session|timer))?(?:\\s+(?:for|on)\\s+(.+))?$`, "i"));
        if (!m) return null;
        const n = m[1] ? mins(m[1], m[2]) : MODES.focus, c = course(m[3]);
        if (n < 1 || n > 240) return { error: "A focus session can be 1 to 240 minutes." };
        return { text: `Start focusing${c ? ` on ${c}` : ""}`, when: `${n} min`, run() {
          if (mode === "focus") logElapsed(false); // time so far counts for the old class
          if (n !== MODES.focus) { MODES.focus = n; data.durations = Object.fromEntries(Object.keys(DEFAULTS).map((k) => [k, MODES[k]])); }
          if (c) data.current = c;
          persist(); setMode("focus"); setRunning(true); draw();
          return `Focus session started: ${n} min${c ? ` of ${c}` : ""}`;
        } };
      },
    });

    ctx.action("start", () => { setMode("focus"); setRunning(true); draw(); }, "Start a focus session");
    draw(); drawStats();
  },
  destroy(ctx) {
    document.removeEventListener("click", ctx._ftOutside);
    document.removeEventListener("keydown", ctx._ftOutside);
  },
});
