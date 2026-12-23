/* DeskHub for Android: stands in for the PC's Python side (window.pywebview.api), so the
   same app.js and plugins run on the phone. Talks to Java through window.Android.

   Sync: the phone keeps "base", what it and the PC last agreed on. Each sync sends base and
   the phone's current data; the PC merges item by item (see phone_sync.py) and returns the
   result, which both sides then show. The same flatten/merge code exists in phone_sync.py:
   keep the two in step. */
(() => {
  "use strict";
  window.DESKHUB_PHONE = true;
  const A = window.Android;
  const SYNC_PLUGINS = ["subscriptions", "focus-timer", "classes", "quick-notes", "deadline", "weather"];
  const PORT = 8765;

  // ---------------------------------------------------------------- async calls into Java
  let nextId = 1;
  const pending = {};
  window.__dhDone = (id, result) => { const p = pending[id]; delete pending[id]; if (p) p(result); };
  const javaAsync = (op, args) => new Promise((resolve) => {
    const id = nextId++;
    pending[id] = (r) => { try { resolve(typeof r === "string" ? JSON.parse(r) : r); } catch { resolve(r); } };
    A.asyncCall(id, op, JSON.stringify(args || {}));
  });
  const http = async (method, url, body, headers) => {
    const r = await javaAsync("http", { method, url, body: body == null ? null : JSON.stringify(body), headers: headers || {} });
    if (!r || r.status === 0) throw new Error(r && r.error ? r.error : "No connection");
    let data = null;
    try { data = JSON.parse(r.body); } catch { data = r.body; }
    if (r.status >= 400) throw new Error((data && data.error) || `HTTP ${r.status}`);
    return data;
  };
  const parse = (s, d) => { try { return s ? JSON.parse(s) : d; } catch { return d; } };
  const storage = (pid) => parse(A.getStorage(pid), {}) || {};
  const setStorage = (pid, v) => A.setStorage(pid, JSON.stringify(v || {}));
  const receive = (type, data) => window.DeskHub && window.DeskHub.receive({ type, data });

  // ---------------------------------------------------------------- sync
  const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.keys(x).sort().reduce((o, key) => ((o[key] = x[key]), o), {}) : x));
  const same = (a, b) => (a === undefined || a === null ? b === undefined || b === null : canon(a) === canon(b));

  function flatten(state) {
    const out = {};
    for (const [bucket, prefix] of [["todos", "t"], ["events", "e"]]) {
      for (const [date, items] of Object.entries(state[bucket] || {})) {
        for (const it of items || []) {
          if (!it || it.id === undefined) continue;
          out[it.routine ? `${prefix}:r:${it.routine}@${date}` : `${prefix}:${it.id}`] = { d: date, v: it };
        }
      }
    }
    for (const r of state.routines || []) if (r && r.id !== undefined) out[`r:${r.id}`] = { v: r };
    for (const pid of SYNC_PLUGINS) {
      const shared = Object.fromEntries(Object.entries(storage(pid)).filter(([k]) => !k.startsWith("_")));
      if (Object.keys(shared).length) out[`p:${pid}`] = { v: shared };
    }
    return out;
  }
  function merge3(base, a, c) { // a wins true conflicts, but an edit beats a delete
    const out = {};
    for (const k of new Set([...Object.keys(base), ...Object.keys(a), ...Object.keys(c)])) {
      const b = base[k], x = a[k], y = c[k];
      let v;
      if (same(x, y)) v = x; else if (same(x, b)) v = y; else if (same(y, b)) v = x; else v = x != null ? x : y;
      if (v != null) out[k] = v;
    }
    return out;
  }
  function apply(flat, order) {
    const rank = new Map(order.map((k, i) => [k, i]));
    const keys = Object.keys(flat).sort((p, q) => (rank.has(p) ? rank.get(p) : 1e12) - (rank.has(q) ? rank.get(q) : 1e12) || (p < q ? -1 : 1));
    const todos = {}, events = {}, routines = [];
    for (const k of keys) {
      const val = flat[k];
      if (k.startsWith("t:")) (todos[val.d] = todos[val.d] || []).push(val.v);
      else if (k.startsWith("e:")) (events[val.d] = events[val.d] || []).push(val.v);
      else if (k.startsWith("r:")) routines.push(val.v);
    }
    let pluginsChanged = false;
    for (const pid of SYNC_PLUGINS) {
      const old = storage(pid);
      const local = Object.fromEntries(Object.entries(old).filter(([k]) => k.startsWith("_")));
      const next = { ...((flat[`p:${pid}`] || {}).v || {}), ...local };
      if (!same(next, old)) { setStorage(pid, next); pluginsChanged = true; }
    }
    receive("replaceState", { todos, events, routines, pluginsChanged });
  }

  const syncRec = () => parse(A.getStorage("__sync"), {}) || {};
  const saveRec = (r) => A.setStorage("__sync", JSON.stringify(r));
  const pcUrl = (rec, path) => `http://${rec.address.replace(/^https?:\/\//, "").replace(/\/$/, "")}${/:\d+$/.test(rec.address) ? "" : ":" + PORT}${path}`;
  const pcHeaders = (rec) => ({ "X-DeskHub-Code": rec.code, "Content-Type": "application/json" });
  let syncing = null;
  // True when the address or code changed while this sync was out: its answer no longer counts.
  const stale = (rec) => { const cur = syncRec(); return cur.address !== rec.address || cur.code !== rec.code; };

  function syncNow(quiet) {
    if (syncing) return syncing;
    const run = (async () => {
      const rec = syncRec();
      if (!rec.address) return { ok: false, error: "Not set up" };
      try {
        const sent = flatten(parse(A.loadState(), {}) || {});
        const res = await http("POST", pcUrl(rec, "/sync"), { base: rec.base || {}, local: sent }, pcHeaders(rec));
        let merged = res.merged || {};
        if (stale(rec)) return { ok: false, error: "Sync settings changed" };
        const now = flatten(parse(A.loadState(), {}) || {});
        const final = same(now, sent) ? merged : merge3(sent, now, merged); // keep edits made while the request was out
        if (!same(final, now)) apply(final, res.order || []);
        Object.assign(rec, { base: merged, lastSync: Date.now(), error: null });
        saveRec(rec);
        // Plugins: the PC's widgets are the source of truth, so edits there reach the phone.
        try {
          const list = await http("GET", pcUrl(rec, "/plugins"), null, pcHeaders(rec));
          if (Array.isArray(list) && list.length && A.pluginsJson() !== JSON.stringify(list)) { A.savePluginsCache(JSON.stringify(list)); receive("pluginsChanged", {}); }
        } catch {}
        return { ok: true };
      } catch (e) {
        if (stale(rec)) return { ok: false, error: "Sync settings changed" };
        rec.error = /401|code/i.test(e.message) ? "Wrong pairing code" : `Couldn't reach your PC (${e.message}). Same Wi-Fi?`;
        saveRec(rec);
        if (!quiet) receive("toast", { text: rec.error, error: true });
        return { ok: false, error: rec.error };
      }
    })();
    syncing = run;
    run.finally(() => { if (syncing === run) syncing = null; });
    return run;
  }
  let syncTimer = null;
  const syncSoon = () => {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
      const rec = syncRec();
      if (rec.address && !same(flatten(parse(A.loadState(), {}) || {}), rec.base || {})) syncNow(true);
    }, 4000);
  };
  const pcCall = async (pid, action, args) => {
    const rec = syncRec();
    if (!rec.address) throw new Error("This needs DeskHub on your PC. Connect it in Settings → Sync with your PC.");
    const r = await http("POST", pcUrl(rec, "/call"), { pid, action, args: args || {} }, pcHeaders(rec));
    if (!r.ok) throw new Error(`${pid}.${action} isn't available`);
    return r.result;
  };

  // ---------------------------------------------------------------- phone versions of plugin backends
  let appsCache = null;
  const apps = async (fresh) => (appsCache && !fresh ? appsCache : (appsCache = (await javaAsync("apps")) || []));
  const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const findApp = async (name) => {
    const n = norm(name);
    if (!n) return null;
    const list = await apps();
    return list.find((a) => norm(a.name) === n) || list.find((a) => norm(a.name).startsWith(n) || n.startsWith(norm(a.name))) || list.find((a) => norm(a.name).includes(n)) || null;
  };

  const WEATHER_DEFAULT = { name: "New York, NY", lat: 40.7128, lon: -74.006 };
  const qs = (o) => Object.entries(o).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const backends = {
    weather: {
      async get(args) {
        const st = storage("weather");
        const loc = st.location || WEATHER_DEFAULT;
        const key = canon(loc), last = st._last;
        if (last && last.key === key && Date.now() - last.at < 15 * 60e3 && !args.force) return last.data;
        try {
          const d = await http("GET", "https://api.open-meteo.com/v1/forecast?" + qs({
            latitude: loc.lat, longitude: loc.lon,
            current: "temperature_2m,apparent_temperature,weather_code,is_day,precipitation",
            hourly: "precipitation_probability,weather_code,temperature_2m",
            daily: "temperature_2m_max,temperature_2m_min,precipitation_probability_max",
            temperature_unit: "fahrenheit", precipitation_unit: "inch", timezone: "auto", forecast_days: 2,
          }));
          const h = d.hourly, c = d.current;
          const data = {
            place: loc.name, temp: Math.round(c.temperature_2m), feels: Math.round(c.apparent_temperature), code: c.weather_code,
            isDay: !!c.is_day, hi: Math.round(d.daily.temperature_2m_max[0]), lo: Math.round(d.daily.temperature_2m_min[0]),
            hourly: h.time.map((t, i) => ({ time: t, rain: h.precipitation_probability[i], code: h.weather_code[i], temp: h.temperature_2m[i] })),
            fetched: new Date().toTimeString().slice(0, 5),
          };
          setStorage("weather", { ...storage("weather"), _last: { key, at: Date.now(), data } });
          return data;
        } catch (e) {
          return last ? last.data : { error: `Couldn't reach the weather service (${e.message})` };
        }
      },
      async rain_at(args) {
        const d = await backends.weather.get({});
        if (!d || !d.hourly) return null;
        const hour = String(args.time || "").slice(0, 13) + ":00";
        const h = d.hourly.find((x) => x.time === hour);
        return h ? h.rain : null;
      },
      async search(args) {
        const q = String(args.q || "").trim();
        if (!q) return [];
        const d = await http("GET", "https://geocoding-api.open-meteo.com/v1/search?" + qs({ name: q, count: 6, language: "en", format: "json" }));
        return (d.results || []).map((r) => ({ name: [r.name, r.admin1, r.country_code].filter(Boolean).join(", "), lat: r.latitude, lon: r.longitude }));
      },
      async set_location(args) {
        setStorage("weather", { ...storage("weather"), location: { name: String(args.name), lat: Number(args.lat), lon: Number(args.lon) } });
        syncSoon();
        return backends.weather.get({ force: true });
      },
    },
    "now-playing": {
      state: () => javaAsync("media"),
      control: (args) => javaAsync("mediaControl", { cmd: String(args.cmd || "toggle") }),
      toggle: () => javaAsync("mediaControl", { cmd: "toggle" }),
      next: () => javaAsync("mediaControl", { cmd: "next" }),
    },
    "system-stats": {
      stats: () => javaAsync("stats"),
    },
    games: {
      async data() {
        let d;
        try {
          d = await pcCall("games", "data", {});
          setStorage("games", { ...storage("games"), _cache: d });
        } catch (e) {
          d = storage("games")._cache;
          if (!d) throw e;
        }
        d = JSON.parse(JSON.stringify(d));
        for (const g of d.games || []) { const app = await findApp(g.name); g.launchPath = app ? app.path : ""; }
        return d;
      },
    },
  };
  const PHONE_ACTIONS = { "now-playing": [["toggle", "Play / pause media"], ["next", "Next track"]] };

  // ---------------------------------------------------------------- automations (run now)
  async function runAutomation(id) {
    const st = parse(A.loadState(), {}) || {};
    const a = (st.automations || []).find((x) => x.id === id);
    if (!a) return;
    for (const step of a.actions || []) {
      const v = step.value || "";
      try {
        if (step.type === "open" || step.type === "shortcut") {
          const pin = (st.shortcuts || []).find((s) => s.id === v);
          A.open(pin ? pin.target : v);
        } else if (step.type === "notify") { A.notify(a.name || "DeskHub", v); receive("toast", { text: v }); }
        else if (step.type === "todo") receive("inbox", { source: "automation", tasks: [{ text: v }], quiet: true });
        else if (step.type === "plugin") {
          const [pid, name] = v.split(".");
          if (backends[pid] && backends[pid][name]) await backends[pid][name]({});
          else receive("pluginAction", { plugin: pid, action: name });
        }
      } catch (e) { receive("toast", { text: `Automation step failed: ${e.message}`, error: true }); }
    }
    receive("automationRan", { id, at: Date.now() / 1000 });
  }

  // ---------------------------------------------------------------- wallpaper accent (same tuning as the PC)
  function tune(hex) {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0, s = 0, l = (mx + mn) / 2;
    if (mx !== mn) {
      const d = mx - mn;
      s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h /= 6;
    }
    l = Math.min(Math.max(l, 0.62), 0.74); s = Math.min(Math.max(s, 0.5), 0.85);
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const f = (t) => { t = (t + 1) % 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; };
    return "#" + [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((x) => Math.round(x * 255).toString(16).padStart(2, "0")).join("");
  }

  // ---------------------------------------------------------------- Claude (same job as claude_ask.py on the PC)
  // Plain HTTP because the app has no package manager to bring in Anthropic's SDK.
  async function claudeHttp(key, method, path, body, betas) {
    const headers = { "x-api-key": key, "anthropic-version": "2026-10-21", "Content-Type": "application/json" };
    if (betas) headers["anthropic-beta"] = betas.join(",");
    const r = await javaAsync("http", { method, url: "https://api.anthropic.com/v1/" + path, body: body ? JSON.stringify(body) : null, headers });
    if (!r || !r.status) throw new Error("Couldn't reach Claude. Check your internet connection.");
    const data = parse(r.body, null);
    if (r.status === 401) throw new Error("Anthropic didn't accept that API key.");
    if (r.status === 429) throw new Error("Claude is busy or you've hit your rate limit. Try again in a minute.");
    if (r.status >= 400) throw new Error(`Claude: ${(data && data.error && data.error.message) || "error " + r.status}`);
    return data;
  }

  // ---------------------------------------------------------------- the api app.js calls
  const groups = () => parse(A.appGroups(), {}) || {};
  let startupRan = false;
  window.pywebview = {
    api: {
      async ready() {
        if (!startupRan) {
          startupRan = true;
          const st = parse(A.loadState(), {}) || {};
          for (const a of st.automations || []) if (a.enabled !== false && a.trigger && a.trigger.type === "startup") runAutomation(a.id);
        }
        setTimeout(() => window.__dhResume(), 500);
        return { hotkey: null, quickHotkey: null };
      },
      load_state: async () => parse(A.loadState(), {}),
      async save_state(s) { A.saveState(JSON.stringify(s)); syncSoon(); return true; },
      async list_plugins() {
        const list = parse(A.pluginsJson(), []) || [];
        return list.map((p) => (PHONE_ACTIONS[p.id] ? { ...p, actions: PHONE_ACTIONS[p.id].map(([name, label]) => ({ name, label })) } : p));
      },
      async plugin_call(pid, action, args) {
        try {
          const be = backends[pid];
          if (be && be[action]) return { ok: true, result: await be[action](args || {}) };
          return { ok: true, result: await pcCall(pid, action, args) };
        } catch (e) { return { ok: false, error: e.message }; }
      },
      plugin_storage: async (pid) => storage(pid),
      async plugin_storage_set(pid, d) { setStorage(pid, d); if (SYNC_PLUGINS.includes(pid)) syncSoon(); return true; },
      async open(target) {
        target = String(target || "");
        if (!/^(app:|https?:|mailto:|tel:|websearch:)/i.test(target)) { const a = await findApp(target); if (a) target = a.path; }
        return parse(A.open(target), { ok: false, error: "Couldn't open it" });
      },
      async shortcut_folder() {
        const g = groups();
        const list = (await apps(true)).map((a) => ({ ...a, group: g[a.path] || a.group }));
        return { items: list, folder: "" };
      },
      async set_app_group(path, group) { A.setAppGroup(path, group); return true; },
      icon_packs: async () => parse(A.iconPacks(), { current: "", packs: [] }),
      async set_icon_pack(pkg) { A.setIconPack(pkg || ""); appsCache = null; return true; },
      notify: async (title, text) => { A.notify(title || "DeskHub", text || ""); return true; },
      notify_at: async (key, atMs, title, text) => { A.notifyAt(key, atMs || 0, title || "DeskHub", text || ""); return true; },
      async wallpaper_color() { const c = await javaAsync("wallpaper"); return c && /^#[0-9a-f]{6}$/i.test(c) ? tune(c) : null; },
      run_automation: async (id) => runAutomation(id),
      async sync_status() {
        const r = syncRec();
        return { address: r.address || "", code: r.code || "", lastSync: r.lastSync || null, error: r.error || null,
          mediaAccess: A.mediaAccess(), exactAlarms: A.exactAlarms() };
      },
      async sync_configure(address, code) {
        const r = syncRec();
        syncing = null; // a sync still out with the old settings won't answer for the new ones
        if (!address) { saveRec({}); return true; }
        if (address !== r.address || code !== r.code) saveRec({ address, code }); // a new PC starts from an empty base
        return true;
      },
      sync_now: async () => syncNow(false),
      async claude_status() { const k = A.claudeKey(); return { on: !!k, tail: k.slice(-4) }; },
      async claude_set_key(key, model) {
        key = String(key || "").trim();
        try {
          if (key) await claudeHttp(key, "GET", "models/" + model);
          A.setClaudeKey(key);
          return { ok: true };
        } catch (e) { return { ok: false, error: e.message }; }
      },
      async claude_ask({ betas, ...request }) {
        const key = A.claudeKey();
        if (!key) return { ok: false, error: "Add your Claude API key in Settings first." };
        try {
          const r = await claudeHttp(key, "POST", "messages", request, betas);
          const text = r && r.stop_reason === "end_turn" && r.content.filter((b) => b.type === "text").pop();
          const data = text && parse(text.text, null);
          return data ? { ok: true, data } : { ok: false, error: "Claude couldn't answer that one. Try wording it differently." };
        } catch (e) { return { ok: false, error: e.message }; }
      },
      open_settings: async (which) => { A.openSettings(which); return true; },
      // PC-only things app.js may ask about
      startup_enabled: async () => false, desktop_icons: async () => true, set_startup: async () => false, set_desktop_icons: async () => true,
      collect_desktop: async () => 0, restore_desktop: async () => 0, open_folder: async () => false,
      lower_window: async () => true, raise_window: async () => true, get_icon: async () => null,
      pick_file: async () => null, pick_folder: async () => null,
      restart: async () => location.reload(), quit: async () => true,
    },
  };

  // Called by Java when DeskHub comes back on screen.
  window.__dhResume = () => {
    const items = parse(A.takeInbox(), []) || [];
    for (const d of items) receive("inbox", d);
    const run = parse(A.takePendingRuns(), []) || [];
    for (const id of run) runAutomation(id);
    receive("shortcutsChanged", {});
    if (syncRec().address) syncNow(true);
  };
  setInterval(() => { if (document.visibilityState === "visible" && syncRec().address) syncNow(true); }, 5 * 60e3);
})();
