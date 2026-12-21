DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const SHOW = 3;
    let list = [], expanded = false;

    const draw = () => {
      if (!list.length) {
        el.innerHTML = `<div class="cb-empty">Copy some text and it shows up here.</div>`;
        return;
      }
      const shown = expanded ? list : list.slice(0, SHOW);
      el.innerHTML = `
        <div class="cb-list">${shown.map((it) => `
          <button class="cb-item" data-i="${it.i}" title="Click to copy again">
            <span class="cb-text">${esc(it.text.replace(/\s+/g, " ").trim().slice(0, 140))}</span>
            <span class="cb-at">${esc(it.at)}</span>
          </button>`).join("")}</div>
        <div class="cb-foot">
          ${list.length > SHOW ? `<button class="cb-link" data-more>${expanded ? "Show less" : `Show ${list.length - SHOW} more`}</button>` : "<span></span>"}
          <button class="cb-link" data-clear>Clear</button>
        </div>`;
      el.querySelectorAll("[data-i]").forEach((b) => (b.onclick = async () => {
        const ok = await ctx.call("copy", { i: Number(b.dataset.i) });
        ctx.toast(ok ? "Copied" : "Couldn't copy, try again");
      }));
      const more = el.querySelector("[data-more]");
      if (more) more.onclick = () => { expanded = !expanded; draw(); };
      el.querySelector("[data-clear]").onclick = () => ctx.call("clear");
    };
    const load = async () => { try { list = (await ctx.call("items")) || []; } catch { list = []; } draw(); };
    ctx.on("changed", load);
    await load();
  },
});
