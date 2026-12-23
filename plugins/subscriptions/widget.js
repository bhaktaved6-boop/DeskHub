// Subscriptions: what renews when, for how much, with a reminder N days before each charge.
// Saved data: { subs: [{ id, name, price, cycle: "month"|"year"|"week", next: "YYYY-MM-DD", remind: 3 }], told: {"<id>@<date>": true} }
// Past renewal dates roll forward by the cycle on their own.
DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const pad = (n) => String(n).padStart(2, "0");
    const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const today0 = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
    const daysTo = (k) => Math.round((new Date(k + "T00:00") - today0()) / 864e5);
    const money = (n) => (n == null || n === "" || isNaN(n) ? "—" : `$${Number(n).toFixed(Number(n) % 1 ? 2 : 0)}`);
    const PER_MONTH = { week: 52 / 12, month: 1, year: 1 / 12 };
    const CYCLE = { week: "weekly", month: "monthly", year: "yearly" };
    let expanded = false;

    let data = Object.assign({ subs: null, told: {} }, (await ctx.storage.get()) || {});
    if (!data.subs) { // first run: the one renewal already on your list
      data.subs = [{ id: "s" + Date.now(), name: "Xbox Game Pass Ultimate", price: null, cycle: "month", next: "2027-01-12", remind: 3 }];
      ctx.storage.set(data);
    }
    const persist = () => ctx.storage.set(data);

    const roll = () => { // move past renewals forward by their cycle
      let changed = false;
      const t = keyOf(today0());
      for (const s of data.subs) {
        if (!s.next) continue;
        while (s.next < t) {
          const d = new Date(s.next + "T00:00");
          if (s.cycle === "week") d.setDate(d.getDate() + 7);
          else if (s.cycle === "year") d.setFullYear(d.getFullYear() + 1);
          else d.setMonth(d.getMonth() + 1);
          s.next = keyOf(d); changed = true;
        }
      }
      if (changed) persist();
    };
    const remind = () => {
      if (ctx.platform === "android") return; // the phone's background reminder check posts these
      for (const s of data.subs) {
        if (!s.next) continue;
        const n = daysTo(s.next), key = `${s.id}@${s.next}`;
        if (n >= 0 && n <= (s.remind ?? 3) && !data.told[key]) {
          data.told[key] = true; persist();
          ctx.notify(`${s.name} renews ${n === 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`}${s.price ? ` (${money(s.price)})` : ""}`);
        }
      }
      const keep = new Set(data.subs.map((s) => `${s.id}@${s.next}`)); // forget old reminders
      for (const k of Object.keys(data.told)) if (!keep.has(k)) delete data.told[k];
    };

    const draw = () => {
      roll();
      const subs = data.subs.slice().sort((a, b) => (a.next || "9").localeCompare(b.next || "9"));
      const total = data.subs.reduce((a, s) => a + (Number(s.price) || 0) * (PER_MONTH[s.cycle] || 1), 0);
      const shown = expanded ? subs : subs.slice(0, 4);
      el.innerHTML = `
        ${subs.length ? `<div class="sub-list">${shown.map((s) => {
          const n = s.next ? daysTo(s.next) : null;
          const when = n == null ? "" : n === 0 ? "today" : n === 1 ? "tomorrow" : n <= 14 ? `in ${n} days` : new Date(s.next + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
          const cls = n != null && n <= (s.remind ?? 3) ? "soon" : "";
          return `<button class="sub-row" data-id="${esc(s.id)}" title="${esc(CYCLE[s.cycle] || "")}, click to edit">
            <span class="sub-name">${esc(s.name)}</span><span class="sub-price">${money(s.price)}</span><span class="sub-when ${cls}">${esc(when)}</span></button>`;
        }).join("")}</div>` : `<p class="pl-dim sub-empty">Add what you pay for and DeskHub reminds you before each charge.</p>`}
        <div class="sub-foot">
          <span class="pl-dim">${total ? `≈ ${money(total)}/month` : ""}${subs.length > 4 ? ` <button class="text-btn sub-more">${expanded ? "Show less" : `+${subs.length - 4} more`}</button>` : ""}</span>
          <button class="text-btn sub-add">+ Add</button>
        </div>`;
      el.querySelectorAll(".sub-row").forEach((b) => (b.onclick = () => edit(data.subs.find((s) => s.id === b.dataset.id))));
      el.querySelector(".sub-add").onclick = () => edit(null);
      const more = el.querySelector(".sub-more");
      if (more) more.onclick = () => { expanded = !expanded; draw(); };
    };

    const edit = (s) => {
      const isNew = !s;
      s = s || { id: "s" + Date.now(), name: "", price: "", cycle: "month", next: "", remind: 3 };
      ctx.modal(`
        <h3>${isNew ? "Add a subscription" : esc(s.name)}</h3>
        <div class="sub-form">
          <label>Name<input id="sf-name" value="${esc(s.name)}" placeholder="Spotify Premium"></label>
          <div class="sub-2">
            <label>Price ($)<input id="sf-price" type="number" min="0" step="0.01" value="${s.price ?? ""}" placeholder="11.99"></label>
            <label>Every<select id="sf-cycle">${Object.entries(CYCLE).map(([k, v]) => `<option value="${k}" ${s.cycle === k ? "selected" : ""}>${v.replace("ly", "").replace("dai", "day")}</option>`).join("")}</select></label>
          </div>
          <div class="sub-2">
            <label>Next charge<input id="sf-next" type="date" value="${esc(s.next)}"></label>
            <label>Remind me (days before)<input id="sf-remind" type="number" min="0" max="30" value="${s.remind ?? 3}"></label>
          </div>
          <p class="sub-err" id="sf-err"></p>
        </div>
        <div class="modal-foot">
          ${isNew ? "<span></span>" : `<button class="btn danger" id="sf-del">Delete</button>`}
          <span><button class="btn" id="sf-cancel">Cancel</button> <button class="btn primary" id="sf-save">Save</button></span>
        </div>`, (m) => {
        m.querySelector("#sf-name").focus({ preventScroll: true });
        m.querySelector("#sf-cancel").onclick = () => ctx.closeModal();
        const del = m.querySelector("#sf-del");
        if (del) del.onclick = () => { data.subs = data.subs.filter((x) => x.id !== s.id); persist(); ctx.closeModal(); draw(); };
        m.querySelector("#sf-save").onclick = () => {
          const name = m.querySelector("#sf-name").value.trim();
          const next = m.querySelector("#sf-next").value;
          if (!name) { m.querySelector("#sf-err").textContent = "Give it a name."; return; }
          const price = m.querySelector("#sf-price").value;
          Object.assign(s, {
            name, next,
            price: price === "" ? null : Math.max(0, Number(price)),
            cycle: m.querySelector("#sf-cycle").value,
            remind: Math.min(30, Math.max(0, Number(m.querySelector("#sf-remind").value) || 0)),
          });
          if (isNew) data.subs.push(s);
          persist(); ctx.closeModal(); draw(); remind();
        };
      });
    };

    // Claude/scripts can add or update subscriptions through the inbox:
    //   {"subscriptions": [{"name": "Claude Pro", "price": 20, "cycle": "month", "next": "2027-01-03", "remind": 3}]}
    // Matched by name (case-insensitive); {"name": ..., "remove": true} deletes one.
    const upsert = (list) => {
      let n = 0;
      for (const x of list || []) {
        if (!x || !x.name) continue;
        const i = data.subs.findIndex((s) => s.name.toLowerCase() === String(x.name).toLowerCase());
        if (x.remove) { if (i >= 0) { data.subs.splice(i, 1); n++; } continue; }
        const s = i >= 0 ? data.subs[i] : { id: "s" + Date.now() + n, remind: 3, cycle: "month" };
        for (const k of ["name", "price", "cycle", "next", "remind"]) if (x[k] !== undefined) s[k] = x[k];
        if (i < 0) data.subs.push(s);
        n++;
      }
      if (n) { persist(); draw(); remind(); }
      return n;
    };
    ctx.on("inbox", (list) => { const n = upsert(list); if (n) ctx.toast(`Subscriptions: ${n} updated`); });

    // "add Spotify to my subscriptions, $11.99 a month, renews Jan 3"
    if (ctx.command) ctx.command({
      examples: ["add Spotify $11.99 a month to my subscriptions, renews Jan 3"],
      parse(text, { splitDate }) {
        const DEST = /\s+(?:to|in|into)\s+(?:my\s+|the\s+)?subscriptions?\b(?:\s+list)?/i, LEAD = /^(?:(?:add|new)\s+)?(?:an?\s+|new\s+)*subscri(?:ption|be)\b(?:\s+(?:to|for|called)\b)?:?\s*/i;
        const PRICE = /\$\s?(\d+(?:\.\d{1,2})?)|\b(\d+(?:\.\d{1,2})?)\s*(?:dollars|bucks|usd)\b/i;
        const CYC = /(?:\b(?:a|an|per|every|each)\s+|\/\s?)(week|month|mo|year|yr)\b|\b(weekly|monthly|yearly|annually|annual)\b/i;
        const price = text.match(PRICE), cyc = text.match(CYC);
        const asked = DEST.test(text) || LEAD.test(text);
        if (!asked && !(price && cyc && !/^(pay|remind|schedule)\b|\b(?:to|on|in)\s+(?:my\s+|the\s+)?(?:calendar|schedule|tasks?|to-?\s?do)/i.test(text))) return null;
        const rest = text.replace(DEST, " ").replace(LEAD, "").replace(PRICE, " ").replace(CYC, " ")
          .replace(/^\s*(?:add|put)\s+/i, "").replace(/\b(?:that\s+|which\s+|and\s+)?(?:renews?|renewing|next charge(?: is)?|charges?|billed|starting|starts|due|costs?|for)\b(?=\s|,|$)/gi, " ").replace(/\s*,\s*/g, " ");
        const d = splitDate(rest);
        const name = d.text.replace(/\s+/g, " ").replace(/\s+(?:at|on|is|and)$/i, "").trim();
        if (!name) return { error: "Which subscription? Try “add Spotify $11.99 a month to my subscriptions”." };
        const word = cyc ? (cyc[1] || cyc[2]).toLowerCase() : "";
        const x = { name };
        if (price) x.price = Number(price[1] || price[2]);
        if (cyc) x.cycle = word[0] === "w" ? "week" : word[0] === "m" ? "month" : "year";
        if (d.date) x.next = d.date;
        const old = data.subs.find((s) => s.name.toLowerCase() === name.toLowerCase());
        const cycle = x.cycle || (old && old.cycle) || "month";
        return {
          text: `${old ? "Update " : ""}${old ? old.name : name}${price ? ` · ${money(x.price)}` : ""} ${CYCLE[cycle]}`,
          when: d.date ? `Renews ${new Date(d.date + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}` : old ? "" : "No renewal date",
          run() { if (old) x.name = old.name; upsert([x]); return `${old ? "Updated" : "Added"} subscription: ${x.name}`; },
        };
      },
    });

    draw(); remind();
    ctx.every(60 * 60 * 1000, () => { draw(); remind(); });
  },
});
