DeskHub.widget({
  title: false,
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    // WMO weather codes → icon + words. Plain code points (no U+FE0F selector): DeskHub's
    // Qt engine drew some selector forms, like fog, as an empty box.
    const look = (code, day) => {
      if (code === 0) return [day ? "\u2600" : "\u{1F319}", "Clear"];
      if (code <= 2) return [day ? "\u26C5" : "\u2601", "Partly cloudy"];
      if (code === 3) return ["\u2601", "Cloudy"];
      if (code <= 48) return ["\u{1F301}", "Fog"];
      if (code <= 57) return ["\u{1F326}", "Drizzle"];
      if (code <= 67) return ["\u{1F327}", "Rain"];
      if (code <= 77) return ["\u{1F328}", "Snow"];
      if (code <= 82) return ["\u{1F327}", "Showers"];
      if (code <= 86) return ["\u{1F328}", "Snow showers"];
      return ["\u26C8", "Thunderstorms"];
    };
    const wet = (code) => (code >= 51 && code <= 67) || (code >= 80 && code <= 99);
    const hourLabel = (iso) => {
      const h = Number(iso.slice(11, 13));
      return h === 0 ? "midnight" : h === 12 ? "noon" : `${h % 12} ${h < 12 ? "AM" : "PM"}`;
    };

    // First hour in the next 12 with a real chance of rain.
    const rainNote = (w) => {
      if (wet(w.code)) return "raining now";
      const now = new Date();
      const pad = (n) => String(n).padStart(2, "0");
      const nowKey = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:00`;
      const next = w.hourly.filter((h) => h.time > nowKey).slice(0, 12);
      const hit = next.find((h) => h.rain >= 50);
      return hit ? `rain likely ~${hourLabel(hit.time)}` : "";
    };

    let w = null;
    const draw = () => {
      if (!w) { el.innerHTML = `<span class="pl-dim">Weather…</span>`; return; }
      if (w.error) { el.innerHTML = `<span class="pl-dim" title="${esc(w.error)}">⛅ offline</span>`; return; }
      const [icon, words] = look(w.code, w.isDay);
      const rain = rainNote(w);
      el.innerHTML = `
        <span class="wx-ic emoji">${icon}</span>
        <span class="wx-t">${w.temp}°</span>
        <span class="pl-dim">${w.hi}° / ${w.lo}°</span>
        ${rain ? `<span class="pl-sep">·</span><span class="wx-rain">☂ ${rain}</span>` : ""}`;
      el.title = `${words} in ${w.place}, feels like ${w.feels}°. Updated ${w.fetched}. Click to change the city.`;
    };
    const load = async (force) => {
      try { w = await ctx.call("get", force ? { force: true } : {}); } catch (e) { w = { error: String(e.message || e) }; }
      draw();
    };

    el.classList.add("click");
    el.onclick = () => {
      ctx.modal(`
        <h3>Weather location</h3>
        <div class="field"><label>City</label><input id="wx-q" placeholder="City name" value=""></div>
        <div id="wx-res" class="wx-res"></div>
        <div class="modal-foot"><span class="pl-dim" style="font-size:12px">Now: ${esc(w && w.place || "")}</span><button class="btn" id="wx-close">Close</button></div>`, (m) => {
        const q = m.querySelector("#wx-q");
        let t;
        q.oninput = () => {
          clearTimeout(t);
          t = setTimeout(async () => {
            const res = await ctx.call("search", { q: q.value });
            m.querySelector("#wx-res").innerHTML = (res || []).map((r, i) => `<button class="wx-opt" data-i="${i}">${esc(r.name)}</button>`).join("") || (q.value ? `<div class="pl-dim">No matches</div>` : "");
            m.querySelectorAll(".wx-opt").forEach((b) => (b.onclick = async () => {
              w = await ctx.call("set_location", res[Number(b.dataset.i)]);
              draw(); ctx.closeModal(); ctx.toast(`Weather set to ${res[Number(b.dataset.i)].name}`);
            }));
          }, 300);
        };
        m.querySelector("#wx-close").onclick = () => ctx.closeModal();
        setTimeout(() => q.focus(), 50);
      });
    };

    // "set the weather to Austin"
    if (ctx.command) ctx.command({
      examples: ["set the weather to Austin"],
      parse(text) {
        const m = text.match(/^(?:set|change|switch)\s+(?:my\s+|the\s+)?weather(?:\s+(?:city|location))?\s+to\s+(.+)$/i);
        if (!m) return null;
        return { text: `Show weather for ${m[1]}`, async run() {
          const [name, ...area] = m[1].split(",").map((x) => x.trim()); // the search takes a city name only
          const res = (await ctx.call("search", { q: name })) || [];
          const hit = res.find((r) => area.length && r.name.toLowerCase().includes(area[0].toLowerCase())) || res[0];
          if (!hit) throw new Error(`no city called “${m[1]}”`);
          w = await ctx.call("set_location", hit); draw();
          return `Weather set to ${hit.name}`;
        } };
      },
    });

    draw();
    await load();
    ctx.every(10 * 60 * 1000, () => load());
  },
});
