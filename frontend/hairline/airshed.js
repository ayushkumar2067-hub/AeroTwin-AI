/**
 * Airshed: a city's 1 km squares as a field of columns on a plinth, each as
 * tall as its PM2.5. At rest the field holds a morning episode: a ridge across
 * the middle and a smaller hotspot, its peak square lit. The pointer picks one
 * square: it lifts, and the squares round it step up after it, staggered by
 * distance and falling off to nothing past the reach. The slider is the reach,
 * in squares.
 *
 * The pattern: one of many on a field. Tweens with a stagger by distance, a
 * hit test against each column's own rest top, a rest that is a composition.
 */
const {
  Cam, clamp, facing, fit, prism, proj, rings, unproj, tween, tset, tval, tdone,
  flatDot, mk, place, pointer, put, register, disposer, solid,
} = HL;

const N = 9, CELL = 14, FOOT = 11.5, LIFT = 34, EXT = N * CELL, PB = 5, STEP = 45;

/** The morning episode: a ridge across the middle and a hotspot to the south-west. */
const pm = (u, v) =>
  3 + 42 * Math.exp(-((u - 0.62) ** 2 / 0.035 + (v - 0.4) ** 2 / 0.12)) + 22 * Math.exp(-((u - 0.18) ** 2 + (v - 0.78) ** 2) / 0.018);

function mount({ stage, svg, read }, value) {
  const bag = disposer();
  const C = Cam(45, 0.5, 1.46);
  let HM = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) HM = Math.max(HM, pm(i / (N - 1), j / (N - 1)));
  fit(C, [[-6, -6, -PB], [EXT + 6, EXT + 6, -PB], [EXT + 6, -6, -PB], [-6, EXT + 6, -PB], [EXT * 0.6, EXT * 0.38, HM + LIFT]], 200, 166);
  const P = proj(C), front = facing(C);
  let reach = value, over = null;

  const g = mk("g", {}, svg), cols = [];
  const [pr, pi] = rings(-6, -6, EXT + 6, EXT + 6, 9, 2.2);
  put(solid(g), prism(P, front, pr, pi, -PB, 0));
  // Diagonal by diagonal from the far corner, so appending is painting back to front.
  for (let s = 0; s <= 2 * (N - 1); s++) for (let i = 0; i < N; i++) {
    const j = s - i;
    if (j < 0 || j >= N) continue;
    const h0 = pm(i / (N - 1), j / (N - 1));
    const x0 = i * CELL + (CELL - FOOT) / 2, y0 = j * CELL + (CELL - FOOT) / 2;
    const [ring, inner] = rings(x0, y0, x0 + FOOT, y0 + FOOT, 2.4, 0.9);
    cols.push({ i, j, h0, ring, inner, tw: tween(h0), el: solid(g), drawn: NaN });
  }
  const peak = cols.reduce((a, b) => (b.h0 > a.h0 ? b : a));

  // The mark: one dot on the lid of the lit square, moved in the paint order to
  // just after its column, so the columns in front still cover it.
  const mark = mk("g", {}, g), dot = flatDot(mark, C, 0.9, "dot");
  let lit = null, want = peak;

  function draw(c, now) {
    const h = Math.max(0.6, tval(c.tw, now));
    if (h === c.drawn) return;
    c.drawn = h;
    put(c.el, prism(P, front, c.ring, c.inner, 0, h));
  }
  function drawMark(now) {
    if (want !== lit) {
      if (lit) lit.el.sil.classList.remove("hi");
      lit = want;
      lit.el.sil.classList.add("hi");
      lit.el.g.after(mark);
    }
    place(dot, P((lit.i + 0.5) * CELL, (lit.j + 0.5) * CELL, Math.max(0.6, tval(lit.tw, now))));
  }

  const B = register(stage, (dt, now) => {
    let m = false;
    for (const c of cols) { draw(c, now); if (!tdone(c.tw, now)) m = true; }
    drawMark(now);
    return m;
  });
  bag.add(B.unregister);

  // The hit test: the pointer is put on each column's own rest top, and the
  // column that puts it nearest its middle is the one under it. Rest tops never
  // move, so a lifting column cannot pull itself out from under the pointer.
  function pick(p) {
    let best = null, bd = Infinity;
    for (const c of cols) {
      const [x, y] = unproj(C, p[0], p[1], c.h0);
      const d = Math.max(Math.abs(x - (c.i + 0.5) * CELL), Math.abs(y - (c.j + 0.5) * CELL));
      if (d < bd || (d === bd && c.i + c.j > best.i + best.j)) { bd = d; best = c; }
    }
    return bd <= CELL * 0.5 ? best : null;
  }

  function retarget() {
    const now = performance.now();
    for (const c of cols) {
      if (!over) { tset(c.tw, c.h0, now, 0); continue; }
      const d = Math.hypot(c.i - over.i, c.j - over.j);
      const f = d === 0 ? 1 : clamp(0.7 * (1 - d / (reach + 1)), 0, 0.7);
      tset(c.tw, c.h0 + LIFT * f, now, d * STEP);
    }
    want = over || peak;
    read.textContent = over ? `sq ${over.i}·${over.j}` : "rest";
    B.wake();
  }

  bag.add(pointer(stage, {
    move: (p) => { const c = pick(p); if (c !== over) { over = c; retarget(); } },
    leave: () => { if (over) { over = null; retarget(); } },
  }));
  bag.add(() => svg.replaceChildren());

  return {
    set: (v) => { reach = v; if (over) retarget(); },
    destroy: bag.dispose,
  };
}

hairline({
  name: "airshed",
  means: "A city's 1 km squares stand as tall as their PM2.5; pick one and it lifts, its neighbours stepping up after it.",
  rules: [1, 2, 3, 5],
  range: [1, 2, 3.5],
  tour: [[214, 128], [292, 176], [128, 182], null],
  mount,
});
