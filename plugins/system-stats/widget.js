DeskHub.widget({
  async render(el, ctx) {
    el.innerHTML = `<div class="ss"></div>`;
    const box = el.querySelector(".ss");
    const bar = (label, pct, detail) => `
      <div class="ss-row"><span class="ss-l">${label}</span>
        <div class="ss-bar"><div style="width:${pct ?? 0}%" class="${pct > 85 ? "hot" : ""}"></div></div>
        <span class="ss-v">${detail}</span></div>`;
    const power = (text) => `<div class="ss-row"><span class="ss-l">Power</span><span class="ss-w">${text}</span></div>`;
    const update = async () => {
      try {
        const s = await ctx.call("stats");
        if (!s) { box.innerHTML = `<div class="ss-row">Stats need the desktop app.</div>`; return; }
        box.innerHTML =
          bar("CPU", s.cpu, s.cpu == null ? "…" : `${s.cpu}%`) +
          bar("RAM", s.mem, `${s.memUsedGb}/${s.memTotalGb} GB`) +
          bar("Disk", s.disk, `${s.diskFreeGb} GB free`) +
          (s.battery != null ? bar(s.charging ? "⚡Batt" : "Batt", s.battery, `${s.battery}%`) : "") +
          (s.chargeWatts ? power(`⚡ ${s.chargeWatts} W into battery`) :
            s.drainWatts ? power(`Plugged in, still losing ${s.drainWatts} W`) : "") +
          `<div class="ss-up">Up ${s.uptimeHours} h</div>`;
      } catch (e) { box.textContent = String(e); }
    };
    await update();
    ctx.every(3000, update);
  },
});
