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
  },
});
