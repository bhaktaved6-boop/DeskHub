DeskHub.widget({
  async render(el, ctx) {
    const data = (await ctx.storage.get()) || {};
    el.innerHTML = `<textarea class="qn" rows="4" placeholder="Jot something down…"></textarea>`;
    const ta = el.querySelector("textarea");
    ta.value = data.text || "";
    let t;
    ta.addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => ctx.storage.set({ text: ta.value }), 400);
    });
    // "note: wifi password is on the fridge", "add milk brand to my notes"
    if (ctx.command) ctx.command({
      examples: ["note: ask Dr. Smith about the lab"],
      parse(text) {
        const m = text.match(/^(?:(?:add|take|make|write)\s+)?(?:an?\s+)?note(?:\s*:\s*|\s+(?:that|to self:?|saying)\s+)(.+)$/i)
          || text.match(/^(?:write|jot)\s+(?:down\s+)?(.+?)(?:\s+in\s+(?:my\s+)?(?:quick\s+)?notes)?$/i)
          || text.match(/^(?:add|put|save)\s+(.+?)\s+(?:to|in|into|on)\s+(?:my\s+|the\s+)?(?:quick\s+)?notes?$/i);
        if (!m) return null;
        const line = m[1].trim();
        return { text: line, run() {
          clearTimeout(t);
          ta.value = ta.value.replace(/\s+$/, "") + (ta.value.trim() ? "\n" : "") + line;
          ta.scrollTop = ta.scrollHeight;
          ctx.storage.set({ text: ta.value });
          return `Added to your notes: ${line}`;
        } };
      },
    });
  },
});
