DeskHub.widget({
  async render(el, ctx) {
    const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

    const copy = async (box) => {
      box.focus(); box.select();
      if (document.execCommand("copy")) return true;
      try { await navigator.clipboard.writeText(box.value); return true; } catch { return false; }
    };

    const setup = async () => {
      let code;
      try { code = (await ctx.call("script")).code; } catch (e) { return ctx.toast(`Couldn't make the script: ${e.message}`); }
      ctx.modal(`
        <h3>Connect Google Calendar</h3>
        <ol class="gc-steps">
          <li><button class="gc-link" id="gc-open">Open a new script</button> in the Google account whose calendar you use.</li>
          <li><button class="gc-link" id="gc-copy">Copy the script</button>, paste it over everything there, and save.</li>
          <li>Click <b>Deploy → New deployment</b>, then the gear, then <b>Web app</b>. Set <b>Execute as</b> to <b>Me</b> and <b>Who has access</b> to <b>Anyone</b>. Click <b>Deploy</b>.</li>
          <li>Click <b>Authorize access</b> and pick your account. Google warns that it hasn't verified the app, because it's your own script. Choose <b>Advanced → Go to project</b>, then <b>Allow</b>.</li>
          <li>Copy the <b>Web app URL</b> and paste it here.</li>
        </ol>
        <textarea class="gc-code" id="gc-code" readonly spellcheck="false" aria-label="Script to copy">${esc(code)}</textarea>
        <div class="field"><label>Web app URL</label><input id="gc-url" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off" spellcheck="false"></div>
        <label class="gc-check"><input type="checkbox" id="gc-old"> Also send upcoming events I already added</label>
        <p class="hint">“Anyone” is needed so DeskHub can reach the script. It ignores requests without the key inside it, so keep the script private.</p>
        <div class="gc-err" id="gc-err" hidden></div>
        <div class="modal-foot"><button class="btn" id="gc-cancel">Cancel</button><button class="btn primary" id="gc-go">Connect</button></div>`, (m) => {
        const q = (id) => m.querySelector("#" + id);
        q("gc-open").onclick = () => ctx.open("https://script.new");
        q("gc-copy").onclick = async () => ctx.toast(await copy(q("gc-code")) ? "Script copied" : "Press Ctrl+C to copy the script");
        q("gc-cancel").onclick = () => ctx.closeModal();
        q("gc-go").onclick = async () => {
          const go = q("gc-go"), err = q("gc-err");
          go.disabled = true; go.textContent = "Connecting…"; err.hidden = true;
          let r;
          try { r = await ctx.call("connect", { url: q("gc-url").value, includeExisting: q("gc-old").checked }); } catch (e) { r = { error: e.message }; }
          if (r && r.ok) { ctx.closeModal(); ctx.toast("Google Calendar connected"); return draw(); }
          err.textContent = (r && r.error) || "Couldn't connect."; err.hidden = false;
          go.disabled = false; go.textContent = "Connect";
        };
      });
    };

    const draw = async () => {
      let s = null;
      try { s = await ctx.call("status"); } catch {}
      ctx.hide(!s); // only the PC sends events
      if (!s) return;
      if (!s.connected) {
        el.innerHTML = `<div class="gc"><div class="gc-sub">Send events you add here to Google Calendar, so they show up on all your devices.</div><button class="btn primary" id="gc-setup">Connect</button></div>`;
        el.querySelector("#gc-setup").onclick = setup;
        return;
      }
      el.innerHTML = `<div class="gc">
        ${s.error ? `<div class="gc-err">${esc(s.error)} DeskHub will keep trying.</div>` : ""}
        <div class="gc-sub">New events go to <b>${esc(s.calendar || "your calendar")}</b>. ${s.count} upcoming sent.</div>
        <div class="gc-foot">${s.error ? '<button class="gc-link" id="gc-retry">Try now</button>' : ""}<button class="gc-link" id="gc-off">Disconnect</button></div></div>`;
      const retry = el.querySelector("#gc-retry");
      if (retry) retry.onclick = async () => { retry.textContent = "Trying…"; await ctx.call("retry"); draw(); };
      el.querySelector("#gc-off").onclick = async (e) => {
        const b = e.currentTarget;
        if (!b.dataset.sure) { b.dataset.sure = "1"; b.textContent = "Stop sending events?"; return; }
        await ctx.call("disconnect"); ctx.toast("Disconnected. Events already in Google Calendar stay there."); draw();
      };
    };

    ctx.on("changed", draw);
    await draw();
  },
});
