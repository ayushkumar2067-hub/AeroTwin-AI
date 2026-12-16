/* Mounts a Hairline figure (MIT, @lucasmarkes/hairline: the kernel in kernel.js is
   the package's own, unchanged) into every element that names it:
     <div data-hl-host="airshed" [data-hl-play]></div>
   data-hl-play walks the figure's tour, as the package's play does; reduced
   motion leaves it at rest. Each host keeps its handle on el.hl = { figure, tour }. */
(() => {
  window.hairline = (fig) => {
    HL.inject(document);
    document.querySelectorAll(`[data-hl-host="${fig.name}"]`).forEach((stage) => {
      stage.setAttribute("data-hairline", fig.name);
      stage.setAttribute("role", "img");
      stage.setAttribute("aria-label", stage.dataset.hlLabel || fig.means);
      const svg = HL.mk("svg", { viewBox: "0 0 400 320", "aria-hidden": "true" }, stage);
      let text = "";
      const read = { get textContent() { return text; }, set textContent(v) { text = v == null ? "" : String(v); } };
      const figure = fig.mount({ stage, svg, read }, fig.range[1]);
      const tour = stage.hasAttribute("data-hl-play") && !HL.reducedMotion() ? HL.tour(stage, fig.tour || HL.LAP, () => {}) : null;
      stage.hl = { figure, tour, stop() { tour?.stop(); figure.destroy(); } };
    });
  };
})();
