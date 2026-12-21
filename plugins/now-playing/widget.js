DeskHub.widget({
  title: false,
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const SVG = {
      prev: '<svg viewBox="0 0 24 24"><path d="M7 6v12M18 6l-8 6 8 6z"/></svg>',
      next: '<svg viewBox="0 0 24 24"><path d="M17 6v12M6 6l8 6-8 6z"/></svg>',
      play: '<svg viewBox="0 0 24 24"><path d="M8 5l11 7-11 7z"/></svg>',
      pause: '<svg viewBox="0 0 24 24"><path d="M8 5v14M16 5v14"/></svg>',
    };
    let s = null, sig = "", busy = false;

    const draw = () => {
      if (!s || !s.active) { ctx.hide(true); sig = ""; return; }
      ctx.hide(false);
      const next = JSON.stringify([s.title, s.artist, s.playing, s.art && s.art.length, s.canNext, s.canPrev]);
      if (next === sig) return; // avoid re-rendering every poll
      sig = next;
      el.innerHTML = `
        ${s.art ? `<img class="np-art" src="${s.art}" alt="">` : `<span class="np-art np-blank">♪</span>`}
        <span class="np-text" title="${esc(s.title)} — ${esc(s.artist)} (${esc(s.app)})">
          <span class="np-title">${esc(s.title)}</span>${s.artist ? `<span class="pl-dim"> · ${esc(s.artist)}</span>` : ""}
        </span>
        <span class="np-ctl">
          <button data-c="prev" ${s.canPrev ? "" : "disabled"} title="Previous">${SVG.prev}</button>
          <button data-c="toggle" class="np-main" title="${s.playing ? "Pause" : "Play"}">${s.playing ? SVG.pause : SVG.play}</button>
          <button data-c="next" ${s.canNext ? "" : "disabled"} title="Next">${SVG.next}</button>
        </span>`;
      el.classList.toggle("np-paused", !s.playing);
      el.querySelectorAll("[data-c]").forEach((b) => (b.onclick = async () => {
        await ctx.call("control", { cmd: b.dataset.c });
        setTimeout(poll, 350);
      }));
    };
    const poll = async () => {
      if (busy) return;
      busy = true;
      try { s = await ctx.call("state"); } catch { s = null; } finally { busy = false; }
      draw();
    };
    await poll();
    ctx.every(2000, poll);
  },
});
