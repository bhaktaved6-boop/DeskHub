DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const ago = (t) => {
      if (!t) return "never";
      const m = Math.round((Date.now() / 1000 - t) / 60);
      return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
    };
    const when = (it) => {
      const d = new Date(it.date + "T00:00");
      const today = new Date(); today.setHours(0, 0, 0, 0);
      const diff = Math.round((d - today) / 86400000);
      const day = diff === 0 ? "Today" : diff === 1 ? "Tomorrow" : diff < 7 ? d.toLocaleDateString(undefined, { weekday: "short" })
        : d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
      if (!it.time) return day;
      const [h, m] = it.time.split(":").map(Number);
      return `${day} ${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")}${h < 12 ? "a" : "p"}`;
    };

    let tab = "ics";

    const setupView = (msg = "") => {
      el.innerHTML = `
        <div class="cv">
          <div class="cv-tabs">
            <button class="cv-tab ${tab === "ics" ? "on" : ""}" data-tab="ics">Calendar link</button>
            <button class="cv-tab ${tab === "api" ? "on" : ""}" data-tab="api">Access token</button>
          </div>
          ${tab === "ics" ? `
            <ol class="cv-steps">
              <li>In Canvas, open <b>Calendar</b>.</li>
              <li>Click <b>Calendar Feed</b> (bottom right) and copy the link.</li>
              <li>Paste it here.</li>
            </ol>
            <input class="cv-in" id="cv-url" placeholder="https://canvas.yourschool.edu/feeds/calendars/user_….ics" autocomplete="off" spellcheck="false">
            <div class="cv-hint">Easiest. Canvas's feed doesn't say what you've turned in, so tick tasks off yourself.</div>`
          : `
            <ol class="cv-steps">
              <li>In Canvas, open <b>Account → Settings</b>.</li>
              <li>Click <b>+ New Access Token</b>, name it DeskHub, and copy the token.</li>
              <li>Paste it here.</li>
            </ol>
            <input class="cv-in" id="cv-domain" value="" placeholder="canvas.yourschool.edu" spellcheck="false">
            <input class="cv-in" id="cv-token" type="password" placeholder="Access token" autocomplete="off">
            <div class="cv-hint">Checks off work you've submitted. Stored encrypted to your Windows account.
              No <b>+ New Access Token</b> button? Your school has turned tokens off: use <b>Calendar link</b> instead.</div>`}
          ${msg ? `<div class="cv-err">${esc(msg)}</div>` : ""}
          <button class="btn primary cv-go" id="cv-connect">Connect</button>
        </div>`;
      el.querySelectorAll(".cv-tab").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; setupView(); }));
      el.querySelector("#cv-connect").onclick = async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true; btn.textContent = "Connecting…";
        const args = tab === "ics"
          ? { mode: "ics", url: el.querySelector("#cv-url").value }
          : { mode: "api", domain: el.querySelector("#cv-domain").value, token: el.querySelector("#cv-token").value };
        try {
          const r = await ctx.call("connect", args);
          if (!r || !r.ok) return setupView((r && r.error) || "Couldn't connect.");
          ctx.toast(`Canvas connected: ${r.total} item${r.total === 1 ? "" : "s"} synced`);
          await refresh();
        } catch (err) { setupView(String(err.message || err)); }
      };
    };

    const mainView = (s) => {
      const items = s.upcoming.slice(0, 6);
      el.innerHTML = `
        <div class="cv">
          ${s.lastError ? `<div class="cv-err">${esc(s.lastError)}</div>` : ""}
          <div class="cv-list">
            ${items.length ? items.map((it) => `
              <div class="cv-item cv-${it.kind}" ${it.url ? `data-url="${esc(it.url)}" title="Open in Canvas"` : ""}>
                <span class="cv-when">${esc(when(it))}</span>
                <span class="cv-text">${esc(it.text)}</span>
              </div>`).join("") : `<div class="cv-empty">✓ Connected to ${esc(s.domain || "Canvas")}. Nothing is due in the next 60 days yet. New work shows up here as your courses post it.</div>`}
          </div>
          <div class="cv-foot">
            <span>${s.syncing ? "Syncing…" : `Synced ${ago(s.lastSync)}`} · ${s.mode === "api" ? "token" : "feed"}</span>
            <span>
              <button class="cv-link" id="cv-sync">Sync now</button>
              <button class="cv-link" id="cv-off">Disconnect</button>
            </span>
          </div>
        </div>`;
      el.querySelectorAll(".cv-item[data-url]").forEach((r) => (r.onclick = () => ctx.open(r.dataset.url)));
      el.querySelector("#cv-sync").onclick = async (e) => {
        e.currentTarget.textContent = "Syncing…";
        const r = await ctx.call("sync");
        if (r && r.ok) ctx.toast(r.pushed || r.removed ? `Canvas: ${r.pushed} updated, ${r.removed} removed` : "Canvas: already up to date");
        refresh();
      };
      el.querySelector("#cv-off").onclick = async (e) => {
        const b = e.currentTarget;
        if (b.dataset.confirm !== "1") { b.dataset.confirm = "1"; b.textContent = "Keep items?";
          b.insertAdjacentHTML("afterend", ` <button class="cv-link" id="cv-keep">Keep</button> <button class="cv-link" id="cv-drop">Remove them</button>`);
          b.remove();
          el.querySelector("#cv-keep").onclick = async () => { await ctx.call("disconnect", { removeItems: false }); refresh(); };
          el.querySelector("#cv-drop").onclick = async () => { await ctx.call("disconnect", { removeItems: true }); refresh(); };
        }
      };
    };

    const refresh = async () => {
      let s;
      try { s = await ctx.call("status"); } catch (e) { el.textContent = String(e.message || e); return; }
      if (!s) { el.innerHTML = `<div class="cv-empty">Canvas needs the desktop app.</div>`; return; }
      if (!s.connected) setupView(); else mainView(s);
    };

    await refresh();
    ctx.on("synced", () => { if (!el.querySelector(".cv-in")) refresh(); });  // after an automation runs
    // Refresh the list now and then (the sync itself runs in the background every 30 min).
    ctx.every(60000, () => { if (!el.querySelector(".cv-in")) refresh(); });
  },
});
