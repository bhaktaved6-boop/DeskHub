DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
    const daysTo = (iso) => Math.round((new Date(iso + "T00:00") - today()) / 86400000);
    const when = (iso) => {
      const n = daysTo(iso);
      if (n === 0) return "today";
      if (n === 1) return "tmrw";
      if (n < 14) return `${n}d`;
      return new Date(iso + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" });
    };
    const ICON = { banner: "✦", ends: "⌛", update: "⬆", reset: "↻", todo: "!" };
    const open = new Set();
    let data;

    const draw = () => {
      if (!data) return;
      if (!data.games.length) {
        el.innerHTML = `<div class="gm-dim">No games yet. Copy <b>games.example.json</b> to <b>games.json</b> in the games plugin folder and fill in your own, or ask Claude to set it up.</div>`;
        return;
      }
      const games = data.games.map((g) => {
        const upcoming = g.items.filter((i) => daysTo(i.date) >= 0).sort((a, b) => a.date.localeCompare(b.date) || (b.star ? 1 : 0) - (a.star ? 1 : 0));
        return { ...g, upcoming };
      }).sort((a, b) => (a.upcoming[0]?.date || "9999").localeCompare(b.upcoming[0]?.date || "9999"));

      el.innerHTML = `<div class="gm">${games.map((g) => {
        const next = g.upcoming[0];
        const star = g.upcoming.find((i) => i.star);
        const pity = g.pity && g.pity[0];
        const sub = pity ? `Pity ${pity.value}/${pity.max}${pity.note ? ` · ${esc(pity.note.split(" (")[0])}` : ""}` : "";
        const isOpen = open.has(g.id);
        return `
          <div class="gm-game ${isOpen ? "open" : ""}" data-id="${g.id}" style="--gc:${g.color}">
            <div class="gm-row" data-toggle>
              <span class="gm-badge">${esc(g.short)}</span>
              <div class="gm-main">
                <div class="gm-next">${next ? `${next.star ? '<span class="gm-star">★</span> ' : ""}${esc(next.text)}` : '<span class="gm-dim">Nothing upcoming in your hub</span>'}</div>
                ${sub || (star && star !== next) ? `<div class="gm-sub">${sub}${sub && star && star !== next ? " · " : ""}${star && star !== next ? `★ ${esc(star.text.split(" with ")[0])} ${when(star.date)}` : ""}</div>` : ""}
              </div>
              <span class="gm-when ${next && daysTo(next.date) <= 1 ? "soon" : ""}">${next ? when(next.date) : ""}</span>
              <span class="gm-tools">
                ${g.launchPath ? `<button class="gm-btn" data-play="${g.id}" title="Play ${esc(g.name)}">▶</button>` : ""}
                <button class="gm-btn" data-hub="${g.id}" title="Open ${esc(g.name)} hub">↗</button>
              </span>
            </div>
            ${isOpen ? `<div class="gm-list">
              ${g.upcoming.map((i) => `<div class="gm-item"><span class="gm-ic">${ICON[i.kind] || "·"}</span><span class="gm-t">${i.star ? '<span class="gm-star">★</span> ' : ""}${esc(i.text)}</span><span class="gm-d">${when(i.date)}</span></div>`).join("") || '<div class="gm-dim">Nothing upcoming.</div>'}
              ${(g.pity || []).length ? `<div class="gm-pity">${g.pity.map((p) => `<span title="${esc(p.note)}">${esc(p.label)} <b>${p.value}</b>/${p.max}</span>`).join("")}${g.pityAsOf ? `<span class="gm-dim">as of ${new Date(g.pityAsOf + "T00:00").toLocaleDateString(undefined, { month: "short", day: "numeric" })}</span>` : ""}</div>` : g.pityNote ? `<div class="gm-pity gm-dim">${esc(g.pityNote)}</div>` : ""}
            </div>` : ""}
          </div>`;
      }).join("")}</div>`;

      el.querySelectorAll("[data-toggle]").forEach((r) => (r.onclick = (e) => {
        if (e.target.closest(".gm-btn")) return;
        const id = r.parentElement.dataset.id;
        open.has(id) ? open.delete(id) : open.add(id);
        draw();
      }));
      el.querySelectorAll("[data-play]").forEach((b) => (b.onclick = () => ctx.open(data.games.find((g) => g.id === b.dataset.play).launchPath)));
      el.querySelectorAll("[data-hub]").forEach((b) => (b.onclick = () => ctx.open(data.games.find((g) => g.id === b.dataset.hub).hub)));
    };

    const load = async () => {
      try { data = await ctx.call("data"); } catch (e) { el.textContent = String(e.message || e); return; }
      if (!data) { el.innerHTML = `<div class="gm-dim">Games needs the desktop app.</div>`; return; }
      draw();
    };
    await load();
    ctx.every(10 * 60000, load); // countdowns roll over; picks up a refreshed games.json too
  },
});
