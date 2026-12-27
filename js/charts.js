// Drawing. d3 is loaded as a global by index.html. Colours come from the CSS custom properties in css/app.css.

const d3 = globalThis.d3;
const f1 = (v) => (v == null || !Number.isFinite(v) ? '–' : v.toFixed(1));
const signed = (v) => { if (v == null || !Number.isFinite(v)) return '–'; const r = Math.round(v * 10) / 10; return (r > 0 ? '+' : r < 0 ? '−' : '') + Math.abs(r).toFixed(1); };
const tick = (v) => (v > 0 ? `+${v}` : v < 0 ? `−${Math.abs(v)}` : '0');

/** Round steps for an axis covering `span`, with no more than `most` of them. */
const stepFor = (span, most, steps) => steps.find((x) => span / x <= most) || steps[steps.length - 1];

/**
 * One market through the game, on the clock on the wall: the sportsbook's live total as a stepped line, the model's
 * projection as a smooth one, the space between them shaded; under it the three-minute average edge, in points, against the
 * level a signal needs, shaded where it is past it.
 *
 * d: { rows: [{ ts, t, line, fair, dev }], signals: [{ ts, line }], buy, final, timeLabel(ts), h, hd, label, onRead(row|null) }.
 * A hole of four minutes or more in which the game clock ran on is left as a hole: nobody read the line there. The
 * edge stops wherever there was no full average to draw.
 */
export function marketChart(host, d) {
  const W = Math.max(280, host.clientWidth), narrow = W < 560, H = d.h || (narrow ? 176 : 300), HD = d.hd || (narrow ? 78 : 112), gut = 56, axis = 22, top = 8;
  const rows = d.rows, first = rows[0].ts, last = rows[rows.length - 1].ts, R = W - gut;
  const x = d3.scaleLinear([first, Math.max(last, first + 60)], [0, R - 8]);
  const marks = d.signals || [], vals = rows.flatMap((r) => [r.line, r.fair]).concat(marks.map((k) => k.line));
  let lo = d3.min(vals), hi = d3.max(vals);
  const showFinal = d.final != null && d.final >= lo - 6 && d.final <= hi + 6;
  if (showFinal) { lo = Math.min(lo, d.final); hi = Math.max(hi, d.final); }
  const pad = Math.max(1.2, (hi - lo) * 0.08); lo -= pad; hi += pad;
  const y = d3.scaleLinear([lo, hi], [H - top, top]);
  const dev = rows.filter((r) => r.dev != null), dlo = Math.max(-6, Math.min(-1.5, d3.min(dev, (r) => r.dev) ?? -1.5)), dhi = Math.min(9, Math.max(d.buy + 1.5, d3.max(dev, (r) => r.dev) ?? 4));
  const y0 = H + (narrow ? 26 : 28), z = d3.scaleLinear([dlo - 0.2, dhi + 0.2], [H + HD - 6, y0]).clamp(true);
  const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H + HD + axis}`).attr('role', 'img').attr('aria-label', d.label || 'Market total and model projection');
  const add = (parent, tag, at) => { const e = parent.append(tag); for (const k in at) e.attr(k, at[k]); return e; };
  const parts = (list, hole = 240, play = 1.5) => { const out = []; let cur = []; for (const r of list) { const p = cur[cur.length - 1]; if (p && r.ts - p.ts >= hole && r.t - p.t >= play) { out.push(cur); cur = []; } cur.push(r); } if (cur.length) out.push(cur); return out; };

  // the two values at the right edge carry the reading; an axis label that would sit under one of them is left out
  const end = rows[rows.length - 1], apart = 19; let ym = y(end.line), yf = y(end.fair);
  if (Math.abs(ym - yf) < apart) { const c = (ym + yf) / 2, up = yf <= ym ? -1 : 1; yf = c + (up * apart) / 2; ym = c - (up * apart) / 2; }
  const step = stepFor(hi - lo, narrow ? 4 : 6, [1, 2, 5, 10, 20, 50]);
  for (const v of d3.range(Math.ceil(lo / step) * step, hi, step)) {
    add(svg, 'line', { class: 'gr', x1: 0, x2: R, y1: y(v), y2: y(v) });
    if (Math.abs(y(v) - ym) > 17 && Math.abs(y(v) - yf) > 17 && !(showFinal && Math.abs(y(v) - y(d.final)) < 15)) add(svg, 'text', { class: 'ax', x: W - 5, y: y(v), dy: '0.34em', 'text-anchor': 'end' }).text(v);
  }
  const half = rows.findIndex((r, i) => i > 0 && rows[i - 1].t <= 20.001 && r.t > 20.001);
  if (half > 0 && x(rows[half].ts) > 24) { const hx = x(rows[half].ts); add(svg, 'line', { class: 'hf', x1: hx, x2: hx, y1: 0, y2: H + HD }); add(svg, 'text', { class: 'ax is-t is-hl', x: hx + 5, y: H - 6 }).text('2nd half'); }

  for (const p of parts(rows)) {
    const c = d3.curveStepAfter, book = d3.line().curve(c).x((r) => x(r.ts)).y((r) => y(r.line)), fair = d3.line().x((r) => x(r.ts)).y((r) => y(r.fair));
    // the shaded space: along the model's line, back along the sportsbook's steps
    const back = []; for (let i = p.length - 1; i >= 0; i -= 1) { back.push(`L${x(p[i].ts)} ${y(p[i].line)}`); if (i > 0) back.push(`L${x(p[i].ts)} ${y(p[i - 1].line)}`); }
    add(svg, 'path', { class: 'gp', d: `${fair(p)}${back.join('')}Z` });
    add(svg, 'path', { class: 'mk', d: book(p) });
    add(svg, 'path', { class: 'md', d: fair(p) });
  }
  if (showFinal) { add(svg, 'line', { class: 'fn', x1: 0, x2: R, y1: y(d.final), y2: y(d.final) }); if (Math.abs(y(d.final) - ym) > 17 && Math.abs(y(d.final) - yf) > 17) add(svg, 'text', { class: 'ax is-t is-fin', x: W - 5, y: y(d.final), dy: '0.34em', 'text-anchor': 'end' }).text(`Final ${d.final}`); }
  for (const k of marks) {
    if (k.ts < first || k.ts > last) continue;
    add(svg, 'line', { class: 'sg', x1: x(k.ts), x2: x(k.ts), y1: y(k.line), y2: H + HD });
    add(svg, 'circle', { class: 'sg-dot', cx: x(k.ts), cy: y(k.line), r: 4 });
  }
  const chip = (yy, text, cls) => { const g = add(svg, 'g', { class: `chip ${cls}` }); add(g, 'rect', { x: W - gut + 4, y: yy - 9, width: gut - 4, height: 18, rx: 3 }); add(g, 'text', { x: W - 5, y: yy, dy: '0.35em', 'text-anchor': 'end' }).text(text); };
  chip(ym, f1(end.line), 'is-mk'); chip(yf, f1(end.fair), 'is-md');

  add(svg, 'line', { class: 'dv0', x1: 0, x2: W, y1: H, y2: H });
  add(svg, 'text', { class: 'ax is-t', x: 0, y: H + 16 }).text(narrow ? 'Edge, points' : 'Edge in points, three-minute average');
  if (dlo < 0) { add(svg, 'line', { class: 'gr', x1: 0, x2: R, y1: z(0), y2: z(0) }); if (z(0) - z(d.buy) > 16) add(svg, 'text', { class: 'ax', x: W - 5, y: z(0), dy: '0.34em', 'text-anchor': 'end' }).text('0'); }
  add(svg, 'line', { class: 'th', x1: 0, x2: R, y1: z(d.buy), y2: z(d.buy) });
  add(svg, 'text', { class: 'ax is-th', x: W - 5, y: z(d.buy), dy: '0.34em', 'text-anchor': 'end' }).text(`+${d.buy.toFixed(1)}`);
  for (const p of parts(dev, 200, 0)) {
    add(svg, 'path', { class: 'ov', d: d3.area().x((r) => x(r.ts)).y0(z(d.buy)).y1((r) => z(Math.max(d.buy, r.dev)))(p) });
    add(svg, 'path', { class: 'dv', d: d3.line().x((r) => x(r.ts)).y((r) => z(r.dev))(p) });
  }

  const every = stepFor((x.domain()[1] - first) / 60, Math.max(2, Math.floor(R / 78)), [5, 10, 15, 20, 30, 60, 120]) * 60;
  for (let t = Math.ceil(first / every) * every; t <= x.domain()[1]; t += every) if (x(t) > 16 && x(t) < R - 10) add(svg, 'text', { class: 'ax', x: x(t), y: H + HD + 16, 'text-anchor': 'middle' }).text(d.timeLabel(t));

  const cross = add(svg, 'line', { class: 'ch', y1: 0, y2: H + HD }).style('display', 'none'), dm = add(svg, 'circle', { class: 'ch-m', r: 3 }).style('display', 'none'), df = add(svg, 'circle', { class: 'ch-f', r: 3 }).style('display', 'none');
  const by = d3.bisector((r) => r.ts).center;
  const show = (ev) => { const r = rows[by(rows, x.invert(d3.pointer(ev, svg.node())[0]))], px = x(r.ts); cross.attr('x1', px).attr('x2', px).style('display', null); dm.attr('cx', px).attr('cy', y(r.line)).style('display', null); df.attr('cx', px).attr('cy', y(r.fair)).style('display', null); if (d.onRead) d.onRead(r); };
  const hide = () => { for (const e of [cross, dm, df]) e.style('display', 'none'); if (d.onRead) d.onRead(null); };
  add(svg, 'rect', { x: 0, y: 0, width: R, height: H + HD, fill: 'transparent' }).style('cursor', 'crosshair').on('pointermove pointerdown', show).on('pointerleave pointercancel', hide);
  host.replaceChildren(svg.node());
}

export const fmt = { f1, signed };

/**
 * A game's three-minute average since the tip, small enough to sit in a table row. The rule's mark is drawn on both
 * sides so a line that crosses it reads at a glance; the dot is where the average stands now, and an upright line marks
 * the minute a signal was logged. Colour comes from the row.
 */
export function sparkline(points, { threshold = 2, from = 0, to = 40, w = 150, ht = 34, label = '', marks = [] } = {}) {
  const span = threshold * 1.45, x = (t) => 1 + ((Math.min(to, Math.max(from, t)) - from) / (to - from)) * (w - 5), cl = (v) => Math.max(-span, Math.min(span, v)), y = (v) => ht / 2 - (cl(v) / span) * (ht / 2 - 2);
  const svg = d3.create('svg').attr('viewBox', `0 0 ${w} ${ht}`).attr('class', 'spark').attr('role', 'img').attr('aria-label', label);
  svg.append('line').attr('class', 'sp-0').attr('x1', 0).attr('x2', w).attr('y1', y(0)).attr('y2', y(0));
  for (const v of [threshold, -threshold]) svg.append('line').attr('class', 'sp-t').attr('x1', 0).attr('x2', w).attr('y1', y(v)).attr('y2', y(v));
  for (const t of marks) svg.append('line').attr('class', 'sp-m').attr('x1', x(t)).attr('x2', x(t)).attr('y1', 0).attr('y2', ht); // the minute a signal was logged
  if (points.length) {
    // a break of more than three minutes between readings is a gap in the recording, not a straight line
    const parts = []; let cur = [];
    for (const p of points) { if (cur.length && p.t - cur[cur.length - 1].t > 3) { parts.push(cur); cur = []; } cur.push(p); }
    parts.push(cur);
    for (const part of parts) {
      // where the average is past the mark the space between them is filled, so time spent out there shows as weight
      svg.append('path').attr('class', 'sp-a').attr('d', d3.area().x((p) => x(p.t)).y0(y(threshold)).y1((p) => y(Math.max(threshold, p.v)))(part));
      svg.append('path').attr('class', 'sp-a').attr('d', d3.area().x((p) => x(p.t)).y0(y(-threshold)).y1((p) => y(Math.min(-threshold, p.v)))(part));
      svg.append('path').attr('class', 'sp-l').attr('d', d3.line().x((p) => x(p.t)).y((p) => y(p.v))(part));
    }
    const end = points[points.length - 1];
    svg.append('circle').attr('class', 'sp-e').attr('cx', x(end.t)).attr('cy', y(end.v)).attr('r', 2.8);
  }
  return svg.node();
}

/**
 * The record signal by signal: the running balance in units, with a thin upright line where the rule changed.
 * `onPick(step, n)` is called with the signal under the pointer or the finger, and with null when it leaves.
 */
export function recordChart(host, steps, { dayLabel = (d) => d, marks = [], onPick = null, h = null } = {}) {
  const W = Math.max(280, host.clientWidth), narrow = W < 620, H = h || (narrow ? 210 : 290), m = { t: 10, r: 50, b: 24 }, R = W - m.r;
  const n = steps.length, pts = [{ i: 0, all: 0 }].concat(steps.map((s, i) => ({ ...s, i: i + 1 })));
  const lo = Math.min(0, d3.min(pts, (p) => p.all)), hi = Math.max(0, d3.max(pts, (p) => p.all)), pad = Math.max(0.8, (hi - lo) * 0.08);
  const x = d3.scaleLinear([0, n], [0, R]), y = d3.scaleLinear([lo - pad, hi + pad], [H - m.b, m.t]), end = pts[n];
  const svg = d3.create('svg').attr('viewBox', `0 0 ${W} ${H}`).attr('role', 'img').attr('aria-label', `Cumulative units over ${n} graded signals: ${signed(end.all)}.`);
  const add = (tag, at) => { const e = svg.append(tag); for (const k in at) e.attr(k, at[k]); return e; };
  const step = stepFor(hi - lo + 2 * pad, narrow ? 4 : 5, [1, 2, 5, 10, 20, 50]);
  for (const v of d3.range(Math.ceil((lo - pad) / step) * step, hi + pad, step)) {
    add('line', { class: v === 0 ? 'gr is-0' : 'gr', x1: 0, x2: R, y1: y(v), y2: y(v) });
    if (Math.abs(y(v) - y(end.all)) > 17) add('text', { class: 'ax', x: W - 5, y: y(v), dy: '0.34em', 'text-anchor': 'end' }).text(`${tick(v)}u`);
  }
  for (const k of marks) add('line', { class: 'hf', x1: x(k.i), x2: x(k.i), y1: m.t, y2: H - m.b });
  // slates are named along the foot, as many as fit
  let named = -Infinity;
  steps.forEach((s, i) => { if (i && s.date === steps[i - 1].date) return; const px = x(i); if (px - named < (narrow ? 66 : 92) || px + 40 > R) return; add('text', { class: 'ax is-t', x: px, y: H - 6 }).text(dayLabel(s.date)); named = px; });
  add('path', { class: 'md', d: d3.line().x((p) => x(p.i)).y((p) => y(p.all))(pts) });
  const chip = add('g', { class: 'chip is-md' }); chip.append('rect').attr('x', W - m.r + 4).attr('y', y(end.all) - 9).attr('width', m.r - 4).attr('height', 18).attr('rx', 3); chip.append('text').attr('x', W - 5).attr('y', y(end.all)).attr('dy', '0.35em').attr('text-anchor', 'end').text(signed(end.all));
  const cross = add('line', { class: 'ch', y1: m.t, y2: H - m.b }).style('display', 'none'), dot = add('circle', { class: 'ch-f', r: 3.5 }).style('display', 'none');
  // one hit area for the whole plot: the nearest signal answers, so a finger does not have to land on a point
  const show = (ev) => { const i = Math.max(1, Math.min(n, Math.round(x.invert(d3.pointer(ev, svg.node())[0])))), p = pts[i]; cross.attr('x1', x(i)).attr('x2', x(i)).style('display', null); dot.attr('cx', x(i)).attr('cy', y(p.all)).style('display', null); if (onPick) onPick(steps[i - 1], i); };
  const hide = () => { cross.style('display', 'none'); dot.style('display', 'none'); if (onPick) onPick(null, 0); };
  add('rect', { x: 0, y: 0, width: R, height: H - m.b, fill: 'transparent' }).style('cursor', 'crosshair').on('pointermove pointerdown', show).on('pointerleave', (ev) => { if (ev.pointerType === 'mouse') hide(); });
  host.replaceChildren(svg.node());
}
