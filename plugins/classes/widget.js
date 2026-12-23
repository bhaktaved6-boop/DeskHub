// Next class pill. Classes are DeskHub events whose name starts with a course code
// ("MATH-151-569", "CHEM 107"); the daily Claude sync copies them in from the Schedule calendar.
// Saved data (other plugins read it with ctx.peer("classes").storage()):
//   { classes: ["MATH 151", ...], rooms: {"MATH 151": "BLOC 164"}, walk: 15, extra: [...] }
DeskHub.widget({
  title: false,
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const dayAt = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
    const COURSE = /^\s*([A-Z]{3,4})[\s-]?(\d{3})(?=\b|[\s-])/;
    const courseOf = (text) => { const m = COURSE.exec(text || ""); return m ? `${m[1]} ${m[2]}` : null; };
    const fmtTime = (d) => d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

    let data = Object.assign({ classes: [], rooms: {}, walk: 15, extra: [] }, (await ctx.storage.get()) || {});
    const persist = () => ctx.storage.set(data);

    // Learn the class list from events (past ~5 months to 3 weeks ahead).
    const learn = () => {
      const seen = new Set(data.classes);
      for (let n = -150; n <= 21; n++) for (const e of ctx.events(keyOf(dayAt(n)))) { const c = courseOf(e.text); if (c) seen.add(c); }
      const list = [...seen].sort();
      if (list.join() !== data.classes.join()) { data.classes = list; persist(); }
    };

    const upcoming = () => {
      const now = new Date(), out = [];
      for (let n = 0; n <= 7; n++) {
        const day = dayAt(n);
        for (const e of ctx.events(keyOf(day))) {
          const c = courseOf(e.text);
          if (!c || !/^\d{1,2}:\d{2}$/.test(e.time || "")) continue;
          const [h, m] = e.time.split(":").map(Number);
          const at = new Date(day); at.setHours(h, m);
          if (at > now) out.push({ course: c, at, text: e.text });
        }
      }
      return out.sort((a, b) => a.at - b.at);
    };

    let rainCache = {};
    const rainFor = async (at) => {
      const k = `${keyOf(at)}T${pad(at.getHours())}`;
      if (!(k in rainCache)) {
        try { rainCache[k] = await ctx.peer("weather").call("rain_at", { time: `${k}:00` }); } catch { rainCache[k] = null; }
      }
      return rainCache[k];
    };

    const draw = async () => {
      const next = upcoming()[0];
      if (!next) { ctx.hide(true); return; }
      ctx.hide(false);
      const now = new Date();
      const mins = Math.round((next.at - now) / 60000);
      const room = data.rooms[next.course];
      const dayDiff = Math.round((new Date(next.at).setHours(0, 0, 0, 0) - dayAt(0)) / 86400000);
      let when, cls = "";
      if (dayDiff === 0) {
        const leave = mins - (Number(data.walk) || 0);
        if (mins <= 0) when = "starting now";
        else if (leave <= 0) { when = `starts in ${mins} min`; cls = "urgent"; }
        else if (leave <= 90) { when = `leave in ${leave} min`; cls = leave <= 15 ? "soon" : ""; }
        else when = fmtTime(next.at);
      } else {
        when = `${dayDiff === 1 ? "Tomorrow" : next.at.toLocaleDateString(undefined, { weekday: "short" })} ${fmtTime(next.at)}`;
      }
      const rain = dayDiff <= 1 ? await rainFor(next.at) : null;
      el.innerHTML = `
        <span class="nc-ic emoji">🏫</span>
        <span class="nc-course">${esc(next.course)}</span>
        ${room ? `<span class="pl-dim">${esc(room)}</span>` : ""}
        <span class="pl-sep">·</span>
        <span class="nc-when ${cls}">${esc(when)}</span>
        ${rain != null && rain >= 50 ? `<span class="nc-rain" title="${rain}% chance of rain around class time">☂</span>` : ""}`;
      el.title = `${next.text} at ${fmtTime(next.at)}${dayDiff === 0 ? ` (walk time ${data.walk} min)` : ""}. Click to set rooms and walk time.`;
    };

    el.classList.add("click");
    el.onclick = () => {
      const all = [...new Set([...data.classes, ...data.extra])].sort();
      ctx.modal(`
        <h3>Classes</h3>
        <div class="field"><label>Walk time to class (minutes)</label><input id="nc-walk" type="number" min="0" max="90" value="${esc(data.walk)}"></div>
        <div class="field"><label>Rooms (optional)</label>
          <div class="nc-rooms">${all.length ? all.map((c) => `<div class="nc-room"><span>${esc(c)}</span><input data-c="${esc(c)}" value="${esc(data.rooms[c] || "")}" placeholder="BLOC 164"></div>`).join("") : `<div class="pl-dim" style="font-size:12.5px">No classes yet. They show up once your Schedule calendar has them, or add one below.</div>`}</div>
        </div>
        <div class="field"><label>Add a class by hand</label><div class="inline"><input id="nc-add" placeholder="MATH 152"><button class="text-btn" id="nc-addbtn">Add</button></div></div>
        <div class="modal-foot"><span></span><div><button class="btn" id="nc-cancel">Cancel</button> <button class="btn primary" id="nc-save">Save</button></div></div>`, (m) => {
        const add = () => {
          const raw = m.querySelector("#nc-add").value.trim().toUpperCase();
          const c = courseOf(raw) || raw;
          if (!c) return;
          if (!data.extra.includes(c)) data.extra.push(c);
          persist(); ctx.closeModal(); el.onclick();
        };
        m.querySelector("#nc-addbtn").onclick = add;
        m.querySelector("#nc-add").onkeydown = (e) => { if (e.key === "Enter") add(); };
        m.querySelector("#nc-cancel").onclick = () => ctx.closeModal();
        m.querySelector("#nc-save").onclick = () => {
          data.walk = Math.max(0, Number(m.querySelector("#nc-walk").value) || 0);
          m.querySelectorAll("[data-c]").forEach((i) => { const v = i.value.trim(); if (v) data.rooms[i.dataset.c] = v; else delete data.rooms[i.dataset.c]; });
          persist(); ctx.closeModal(); draw();
        };
      });
    };

    // "add MATH 152 to my classes in BLOC 164", "MATH 152 is in BLOC 164", "set walk time to 10 minutes"
    if (ctx.command) ctx.command({
      examples: ["add MATH 152 to my classes in BLOC 164"],
      parse(text) {
        const w = text.match(/^(?:set\s+)?(?:my\s+)?walk(?:ing)?\s+time\s+(?:to|is)\s+(\d{1,2})\s*(?:min(?:ute)?s?)?$/i);
        if (w) return { text: `Walk time: ${Number(w[1])} min`, run() { data.walk = Math.min(90, Number(w[1])); persist(); draw(); return `Walk time is now ${data.walk} min`; } };
        const CODE = "([a-z]{3,4})[\\s-]?(\\d{3})";
        const m = text.match(new RegExp(`^add\\s+(?:class\\s+|course\\s+)?${CODE}\\s+to\\s+(?:my\\s+)?(?:classes|class list|courses)(?:\\s+(?:in|at)\\s+(?:room\\s+)?(.+))?$`, "i"))
          || text.match(new RegExp(`^add\\s+(?:a\\s+|my\\s+)?(?:class|course)\\s+${CODE}(?:\\s+(?:in|at)\\s+(?:room\\s+)?(.+))?$`, "i"))
          || text.match(new RegExp(`^${CODE}\\s+(?:is|meets)\\s+(?:now\\s+)?in\\s+(?:room\\s+)?([a-z]+\\s?\\d+\\w*)$`, "i"));
        if (!m) return null;
        const c = `${m[1]} ${m[2]}`.toUpperCase(), room = (m[3] || "").trim().toUpperCase();
        return { text: c, when: room, run() {
          if (!data.classes.includes(c) && !data.extra.includes(c)) data.extra.push(c);
          if (room) data.rooms[c] = room;
          persist(); draw();
          return `Classes: ${c}${room ? ` in ${room}` : " added"}`;
        } };
      },
    });

    learn();
    await draw();
    ctx.every(30 * 1000, draw);
    ctx.on("dh:data", () => { learn(); draw(); }); // tasks/events changed
    ctx.every(10 * 60 * 1000, () => { rainCache = {}; learn(); });
  },
});
