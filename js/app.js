/* 다각형 칠교 화이트보드
 * 도형 데이터: { id, geom, x, y, rot, scale, flip, color, children?, origin? }
 *  - geom: 다각형 목록 [ [ring, hole...], ... ], ring = [[x,y], ...] (도형 중심 기준 좌표)
 *  - 화면 좌표 = translate(x,y) · rotate(rot) · scale(flip ? -scale : scale, scale)
 *  - children/origin: '모양 만들기'로 합친 모양이 기억하는 원래 조각 (나누기용)
 */
(() => {
  'use strict';

  const SVGNS = 'http://www.w3.org/2000/svg';
  const STORE_KEY = 'chilgyo-board-v1';
  // 손가락(터치) 화면이면 손잡이·자석 범위를 크게
  const COARSE = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
  const HS = COARSE ? 1.6 : 1; // 손잡이 크기 배율
  const SNAP_DIST = COARSE ? 18 : 12;
  const ROT_STEP = 15;

  const board = document.getElementById('board');
  const layerShapes = document.getElementById('layerShapes');
  const layerUI = document.getElementById('layerUI');
  const $ = (id) => document.getElementById(id);

  const COLORS = [
    '#ff6b6b', '#ffa94d', '#ffd43b', '#69db7c', '#38d9a9', '#4dabf7',
    '#748ffc', '#b197fc', '#f783ac', '#a9744f', '#868e96', '#ffffff',
  ];

  // ---------- 기본 도형 ----------
  function regular(n, r, startDeg = -90) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (startDeg + (360 / n) * i) * Math.PI / 180;
      pts.push([r * Math.cos(a), r * Math.sin(a)]);
    }
    return pts;
  }
  function star(n, R, r) {
    const pts = [];
    for (let i = 0; i < n * 2; i++) {
      const a = (-90 + (180 / n) * i) * Math.PI / 180;
      const rr = i % 2 ? r : R;
      pts.push([rr * Math.cos(a), rr * Math.sin(a)]);
    }
    return pts;
  }
  function centroid(pts) {
    let a = 0, cx = 0, cy = 0;
    for (let i = 0; i < pts.length; i++) {
      const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length];
      const c = x0 * y1 - x1 * y0;
      a += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
    }
    if (Math.abs(a) < 1e-9) {
      const b = bboxOf([pts]);
      return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
    }
    return [cx / (3 * a), cy / (3 * a)];
  }
  function centerPts(pts) {
    const [cx, cy] = centroid(pts);
    return pts.map(([x, y]) => [x - cx, y - cy]);
  }

  const SHAPES = [
    { name: '정삼각형', pts: regular(3, 46) },
    { name: '직각이등변\n삼각형', pts: [[0, 0], [80, 80], [0, 80]] },
    { name: '직각삼각형', pts: [[0, 0], [100, 60], [0, 60]] },
    { name: '이등변삼각형', pts: [[40, 0], [80, 100], [0, 100]] },
    { name: '정사각형', pts: [[0, 0], [70, 0], [70, 70], [0, 70]] },
    { name: '직사각형', pts: [[0, 0], [120, 0], [120, 60], [0, 60]] },
    { name: '평행사변형', pts: [[30, 0], [120, 0], [90, 60], [0, 60]] },
    { name: '사다리꼴', pts: [[30, 0], [90, 0], [120, 60], [0, 60]] },
    { name: '마름모', pts: [[50, 0], [100, 40], [50, 80], [0, 40]] },
    { name: '연 모양', pts: [[40, 0], [80, 35], [40, 110], [0, 35]] },
    { name: '정오각형', pts: regular(5, 45) },
    { name: '정육각형', pts: regular(6, 45, 0) },
    { name: '정팔각형', pts: regular(8, 45, -22.5) },
    { name: '별', pts: star(5, 52, 22) },
    { name: '화살표', pts: [[0, 25], [60, 25], [60, 0], [110, 45], [60, 90], [60, 65], [0, 65]] },
    { name: 'L 모양', pts: [[0, 0], [35, 0], [35, 70], [80, 70], [80, 105], [0, 105]] },
  ].map((s) => ({ ...s, pts: centerPts(s.pts) }));

  // 칠교판: 한 변 4칸 정사각형을 7조각으로
  const TANGRAM = [
    { pts: [[0, 0], [4, 0], [2, 2]], color: '#ff6b6b' },
    { pts: [[0, 0], [2, 2], [0, 4]], color: '#4dabf7' },
    { pts: [[4, 2], [4, 4], [2, 4]], color: '#ffd43b' },
    { pts: [[4, 0], [4, 2], [3, 1]], color: '#b197fc' },
    { pts: [[2, 2], [3, 1], [4, 2], [3, 3]], color: '#69db7c' },
    { pts: [[2, 2], [3, 3], [1, 3]], color: '#ffa94d' },
    { pts: [[0, 4], [1, 3], [3, 3], [2, 4]], color: '#f783ac' },
  ];

  // ---------- 상태 ----------
  let shapes = [];
  let selected = new Set();
  let nextId = 1;
  let placeSize = 1;
  let undoStack = [];
  let redoStack = [];
  let drag = null;
  let drawMode = false;
  let drawPts = [];
  let cursor = null;
  let snapMark = null;
  let colorIdx = 0;
  let placeCount = 0;
  let multiMode = false; // '여러 개 고르기' 켜짐
  // 화면 보기(줌·이동): 화면 좌표 = 세계 좌표 * z + (px, py)
  const view = { z: 1, px: 0, py: 0 };
  const ZMIN = 0.25, ZMAX = 4;
  let panMode = false; // '화면 이동' 켜짐
  let spaceDown = false;
  const pointers = new Map();
  let pinch = null;
  let helpClosed = false; // 오른쪽 도움말 닫힘
  try { helpClosed = localStorage.getItem('chilgyo-help-closed') === '1'; } catch (e) { /* 무시 */ }

  // ---------- 기하 ----------
  const rad = (d) => d * Math.PI / 180;
  const norm360 = (d) => ((d % 360) + 360) % 360;

  function toWorld(s, p) {
    const x = p[0] * s.scale * (s.flip ? -1 : 1), y = p[1] * s.scale;
    const c = Math.cos(rad(s.rot)), sn = Math.sin(rad(s.rot));
    return [s.x + x * c - y * sn, s.y + x * sn + y * c];
  }
  function worldGeom(s) {
    return s.geom.map((poly) => poly.map((ring) => ring.map((p) => toWorld(s, p))));
  }
  function bboxOf(rings) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const ring of rings) for (const [x, y] of ring) {
      if (x < minX) minX = x; if (y < minY) minY = y;
      if (x > maxX) maxX = x; if (y > maxY) maxY = y;
    }
    return { minX, minY, maxX, maxY };
  }
  const allRings = (geom) => geom.flat();
  function worldBBox(list) {
    return bboxOf(list.flatMap((s) => allRings(worldGeom(s))));
  }
  function projOnSeg(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const L = dx * dx + dy * dy;
    let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
    t = Math.max(0, Math.min(1, t));
    return [a[0] + t * dx, a[1] + t * dy];
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function pointInRing(p, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < (xj - xi) * (p[1] - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }

  // 합친 모양 안의 원래 조각 위치 계산: 부모 변환 · translate(-origin) · 자식 변환
  function composeChild(m, child) {
    const lx = (child.x - m.origin[0]) * (m.flip ? -1 : 1) * m.scale;
    const ly = (child.y - m.origin[1]) * m.scale;
    const c = Math.cos(rad(m.rot)), sn = Math.sin(rad(m.rot));
    return {
      ...clone(child),
      id: nextId++,
      x: m.x + lx * c - ly * sn,
      y: m.y + lx * sn + ly * c,
      rot: norm360(m.rot + (m.flip ? -child.rot : child.rot)),
      scale: m.scale * child.scale,
      flip: m.flip !== child.flip,
    };
  }

  const clone = (o) => JSON.parse(JSON.stringify(o));
  const getShape = (id) => shapes.find((s) => s.id === id);
  const selShapes = () => shapes.filter((s) => selected.has(s.id));

  // ---------- 기록 / 저장 ----------
  function snapshot() { return JSON.stringify({ shapes, nextId }); }
  function pushHistory() {
    undoStack.push(snapshot());
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
  }
  function restore(str) {
    const d = JSON.parse(str);
    shapes = d.shapes; nextId = d.nextId;
    selected = new Set([...selected].filter((id) => getShape(id)));
  }
  function undo() {
    if (!undoStack.length) return toast('더 취소할 수 없어요');
    redoStack.push(snapshot());
    restore(undoStack.pop());
    render();
  }
  function redo() {
    if (!redoStack.length) return;
    undoStack.push(snapshot());
    restore(redoStack.pop());
    render();
  }
  let saveTimer = null;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { localStorage.setItem(STORE_KEY, snapshot()); } catch (e) { /* 저장 불가 환경 */ }
    }, 300);
  }
  function load() {
    try {
      const str = localStorage.getItem(STORE_KEY);
      if (str) restore(str);
    } catch (e) { shapes = []; }
  }

  // ---------- 그리기 ----------
  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (attrs.stroke && !attrs['vector-effect']) e.setAttribute('vector-effect', 'non-scaling-stroke');
    if (parent) parent.appendChild(e);
    return e;
  }
  const f2 = (n) => Math.round(n * 100) / 100;
  function geomPath(geom) {
    return geom.map((poly) => poly.map((ring) =>
      'M' + ring.map((p) => f2(p[0]) + ' ' + f2(p[1])).join('L') + 'Z').join('')).join('');
  }
  function transformAttr(s) {
    return `translate(${f2(s.x)} ${f2(s.y)}) rotate(${f2(s.rot)}) scale(${s.flip ? -s.scale : s.scale} ${s.scale})`;
  }

  function render() {
    layerShapes.textContent = '';
    for (const s of shapes) {
      el('path', {
        class: 'shape' + (selected.has(s.id) ? ' sel' : ''),
        d: geomPath(s.geom),
        transform: transformAttr(s),
        fill: s.color,
        stroke: '#334155',
        'stroke-width': 2,
        'stroke-linejoin': 'round',
        'fill-rule': 'evenodd',
        'vector-effect': 'non-scaling-stroke',
        'data-id': s.id,
      }, layerShapes);
    }
    $('hint').hidden = shapes.length > 0;
    renderUI();
    updatePanel();
    save();
  }

  function renderUI() {
    layerUI.textContent = '';
    const Z = 1 / view.z;     // 화면에서 늘 같은 크기로 보이게
    const K = HS * Z;
    const sel = selShapes();
    if (sel.length === 1 && !drawMode) {
      const s = sel[0];
      const b = bboxOf(allRings(s.geom));
      const corners = [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]].map((p) => toWorld(s, p));
      el('polygon', {
        points: corners.map((p) => p.join(',')).join(' '),
        fill: 'none', stroke: '#93c5fd', 'stroke-width': 1, 'stroke-dasharray': '4 4', 'pointer-events': 'none',
      }, layerUI);
      // 회전 손잡이: 위쪽 가운데에서 바깥으로
      const top = toWorld(s, [(b.minX + b.maxX) / 2, b.minY]);
      const up = [Math.sin(rad(s.rot)), -Math.cos(rad(s.rot))];
      const rh = [top[0] + up[0] * 30 * K, top[1] + up[1] * 30 * K];
      el('line', { x1: top[0], y1: top[1], x2: rh[0], y2: rh[1], stroke: '#2563eb', 'stroke-width': 1.5, 'pointer-events': 'none' }, layerUI);
      const g1 = el('g', { class: 'handle', 'data-handle': 'rotate' }, layerUI);
      el('circle', { cx: rh[0], cy: rh[1], r: 26 * K, fill: 'transparent' }, g1); // 넓은 터치 영역
      el('circle', { cx: rh[0], cy: rh[1], r: 13 * K, fill: '#2563eb', stroke: '#fff', 'stroke-width': 2 }, g1);
      // 크기 손잡이: 오른쪽 아래 모서리
      const sh = corners[2];
      const g2 = el('g', { class: 'handle', 'data-handle': 'scale' }, layerUI);
      el('circle', { cx: sh[0], cy: sh[1], r: 26 * K, fill: 'transparent' }, g2); // 넓은 터치 영역
      el('rect', { x: sh[0] - 11 * K, y: sh[1] - 11 * K, width: 22 * K, height: 22 * K, rx: 5 * K, fill: '#f59e0b', stroke: '#fff', 'stroke-width': 2 }, g2);
    } else if (sel.length > 1) {
      const b = worldBBox(sel);
      el('rect', {
        x: b.minX - 6 * Z, y: b.minY - 6 * Z, width: b.maxX - b.minX + 12 * Z, height: b.maxY - b.minY + 12 * Z,
        fill: 'none', stroke: '#93c5fd', 'stroke-width': 1, 'stroke-dasharray': '4 4', 'pointer-events': 'none',
      }, layerUI);
    }
    if (drag && drag.type === 'box' && drag.cur) {
      const [x0, y0] = drag.start, [x1, y1] = drag.cur;
      el('rect', {
        x: Math.min(x0, x1), y: Math.min(y0, y1), width: Math.abs(x1 - x0), height: Math.abs(y1 - y0),
        fill: 'rgba(37,99,235,.08)', stroke: '#2563eb', 'stroke-dasharray': '5 3', 'pointer-events': 'none',
      }, layerUI);
    }
    if (snapMark) {
      el('circle', { cx: snapMark[0], cy: snapMark[1], r: 7 * Z, fill: 'none', stroke: '#e11d48', 'stroke-width': 2.5, 'pointer-events': 'none' }, layerUI);
    }
    if (drawMode && drawPts.length) {
      const pts = cursor ? [...drawPts, cursor] : drawPts;
      el('polyline', {
        points: pts.map((p) => p.join(',')).join(' '),
        fill: 'rgba(255,212,59,.35)', stroke: '#334155', 'stroke-width': 2, 'stroke-dasharray': '6 4', 'pointer-events': 'none',
      }, layerUI);
      drawPts.forEach((p, i) => {
        el('circle', { cx: p[0], cy: p[1], r: (i === 0 ? 9 : 5) * Z, fill: i === 0 ? '#16a34a' : '#334155', stroke: '#fff', 'stroke-width': 2, 'pointer-events': 'none' }, layerUI);
      });
    }
  }

  // ---------- 패널 ----------
  function buildPalette() {
    const list = $('shapeList');
    SHAPES.forEach((s) => {
      const btn = document.createElement('button');
      btn.className = 'shape-item';
      btn.title = s.name.replace('\n', '') + ' 놓기';
      const b = bboxOf([s.pts]);
      const pad = 4;
      const svg = document.createElementNS(SVGNS, 'svg');
      svg.setAttribute('viewBox', `${b.minX - pad} ${b.minY - pad} ${b.maxX - b.minX + pad * 2} ${b.maxY - b.minY + pad * 2}`);
      el('path', { d: geomPath([[s.pts]]), fill: '#cfe2ff', stroke: '#334155', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }, svg);
      btn.appendChild(svg);
      const label = document.createElement('span');
      label.textContent = s.name.replace('\n', '');
      btn.appendChild(label);
      btn.addEventListener('click', () => addShape(s.pts));
      list.appendChild(btn);
    });
    $('sizeSeg').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      placeSize = parseFloat(b.dataset.size);
      [...$('sizeSeg').children].forEach((x) => x.classList.toggle('on', x === b));
    });
    const sw = $('colorSwatches');
    COLORS.forEach((c) => {
      const b = document.createElement('button');
      b.className = 'swatch';
      b.style.background = c;
      b.dataset.color = c;
      b.title = c;
      b.addEventListener('click', () => setColor(c));
      sw.appendChild(b);
    });
  }

  function updatePanel() {
    const sel = selShapes();
    $('panelEmpty').hidden = sel.length > 0;
    // 아무것도 안 골랐을 때는 도움말, 도움말을 닫았으면 오른쪽 칸을 접어 화이트보드를 넓게
    $('panelTitle').textContent = sel.length ? '꾸미기' : '도움말';
    $('btnHelpClose').hidden = sel.length > 0;
    $('btnHelp').hidden = !helpClosed;
    const collapse = helpClosed && !sel.length;
    if (document.body.classList.contains('no-panel') !== collapse) document.body.classList.toggle('no-panel', collapse);
    $('panelBody').hidden = sel.length === 0;
    $('btnSplit').disabled = !sel.some((s) => s.children);
    $('btnDraw').classList.toggle('active', drawMode);
    $('btnMulti').classList.toggle('active', multiMode);
    $('btnMulti').textContent = multiMode ? '여러 개 고르기: 켜짐' : '여러 개 고르기';
    board.classList.toggle('drawing', drawMode);
    if (!sel.length) return;
    const single = sel.length === 1 ? sel[0] : null;
    $('fieldSize').hidden = !single;
    $('fieldRot').hidden = !single;
    if (single) {
      $('sizeRange').value = Math.round(single.scale * 100);
      $('sizeVal').textContent = Math.round(single.scale * 100) + '%';
      $('rotRange').value = Math.round(norm360(single.rot)) % 360;
      $('rotVal').textContent = Math.round(norm360(single.rot)) % 360 + '°';
    }
    const color = sel[0].color;
    const same = sel.every((s) => s.color === color);
    [...$('colorSwatches').children].forEach((b) => b.classList.toggle('on', same && b.dataset.color === color));
    if (same && /^#[0-9a-f]{6}$/i.test(color)) $('colorPicker').value = color;
    const merged = sel.filter((s) => s.children).length;
    $('selInfo').textContent = `${sel.length}개 선택됨` + (merged ? ` · 합친 모양 ${merged}개 (나누기 가능)` : '') +
      (sel.length >= 2 ? ' · [모양 만들기]로 합칠 수 있어요' : '');
  }

  // ---------- 동작 ----------
  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function boardCenter() {
    const r = board.getBoundingClientRect();
    return toBoard([r.width / 2, r.height / 2]);
  }
  // 화면(보드 안) 좌표 → 세계 좌표
  function toBoard([x, y]) {
    return [(x - view.px) / view.z, (y - view.py) / view.z];
  }

  function addShape(pts) {
    pushHistory();
    const [cx, cy] = boardCenter();
    const k = placeCount++ % 6;
    const s = {
      id: nextId++, geom: [[clone(pts)]],
      x: cx + (k - 2.5) * 22, y: cy + (k - 2.5) * 16,
      rot: 0, scale: placeSize, flip: false,
      color: COLORS[colorIdx++ % (COLORS.length - 1)],
    };
    shapes.push(s);
    selected = new Set([s.id]);
    setDrawMode(false);
    render();
  }

  function addTangram() {
    pushHistory();
    const unit = 45 * placeSize;
    const [cx, cy] = boardCenter();
    const ids = [];
    for (const t of TANGRAM) {
      const pts = t.pts.map(([x, y]) => [(x - 2) * unit, (y - 2) * unit]);
      const [px, py] = centroid(pts);
      const s = {
        id: nextId++, geom: [[pts.map(([x, y]) => [x - px, y - py])]],
        x: cx + px, y: cy + py, rot: 0, scale: 1, flip: false, color: t.color,
      };
      shapes.push(s);
      ids.push(s.id);
    }
    selected = new Set(ids);
    setDrawMode(false);
    render();
    toast('칠교 7조각을 놓았어요. 조각을 옮겨 모양을 만들어 보세요!');
  }

  // 도형 세트: 여러 다각형을 크기를 섞어 화이트보드에 줄지어 놓기
  function addShapeSet() {
    pushHistory();
    const r = board.getBoundingClientRect();
    const [left, topY] = toBoard([0, 0]);
    const right = toBoard([r.width, 0])[0];
    const sizes = [0.6, 1, 1.4];
    const list = SHAPES.map((s, i) => ({ pts: s.pts, scale: sizes[i % 3] * placeSize }));
    const margin = 20, gap = 16;
    let x = left + margin, y = topY + margin, rowH = 0;
    const ids = [];
    for (const it of list) {
      const b = bboxOf([it.pts]);
      const w = (b.maxX - b.minX) * it.scale, h = (b.maxY - b.minY) * it.scale;
      if (x + w > right - margin && x > left + margin) { x = left + margin; y += rowH + gap; rowH = 0; }
      const s = {
        id: nextId++, geom: [[clone(it.pts)]],
        x: x - b.minX * it.scale, y: y - b.minY * it.scale,
        rot: 0, scale: it.scale, flip: false,
        color: COLORS[colorIdx++ % (COLORS.length - 1)],
      };
      shapes.push(s);
      ids.push(s.id);
      x += w + gap;
      rowH = Math.max(rowH, h);
    }
    selected.clear();
    setDrawMode(false);
    render();
    toast(`여러 가지 도형 ${ids.length}개를 놓았어요. 옮기고 겹쳐서 꾸며 보세요!`);
  }

  function setColor(c) {
    const sel = selShapes();
    if (!sel.length) return;
    pushHistory();
    sel.forEach((s) => { s.color = c; });
    render();
  }

  function groupCenter(sel) {
    const b = worldBBox(sel);
    return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
  }

  function rotateSel(delta) {
    const sel = selShapes();
    if (!sel.length) return;
    pushHistory();
    const [cx, cy] = groupCenter(sel);
    const c = Math.cos(rad(delta)), sn = Math.sin(rad(delta));
    sel.forEach((s) => {
      if (sel.length > 1) {
        const dx = s.x - cx, dy = s.y - cy;
        s.x = cx + dx * c - dy * sn; s.y = cy + dx * sn + dy * c;
      }
      s.rot = norm360(s.rot + delta);
    });
    render();
  }

  function scaleSel(f) {
    const sel = selShapes();
    if (!sel.length) return;
    if (sel.some((s) => s.scale * f < 0.1 || s.scale * f > 8)) return toast('더 이상 바꿀 수 없어요');
    pushHistory();
    const [cx, cy] = groupCenter(sel);
    sel.forEach((s) => {
      if (sel.length > 1) { s.x = cx + (s.x - cx) * f; s.y = cy + (s.y - cy) * f; }
      s.scale *= f;
    });
    render();
  }

  // 좌우 뒤집기: 세로축 기준 거울. 상하 뒤집기 = 좌우 뒤집기 + 180° 회전
  function flipSel(vertical) {
    const sel = selShapes();
    if (!sel.length) return;
    pushHistory();
    const [cx, cy] = groupCenter(sel);
    sel.forEach((s) => {
      s.flip = !s.flip;
      if (vertical) { s.rot = norm360(180 - s.rot); s.y = 2 * cy - s.y; }
      else { s.rot = norm360(-s.rot); s.x = 2 * cx - s.x; }
    });
    render();
  }

  function reorder(front) {
    const sel = selShapes();
    if (!sel.length) return;
    pushHistory();
    const rest = shapes.filter((s) => !selected.has(s.id));
    shapes = front ? [...rest, ...sel] : [...sel, ...rest];
    render();
  }

  function duplicateSel() {
    const sel = selShapes();
    if (!sel.length) return;
    pushHistory();
    const copies = sel.map((s) => ({ ...clone(s), id: nextId++, x: s.x + 24, y: s.y + 24 }));
    shapes.push(...copies);
    selected = new Set(copies.map((s) => s.id));
    render();
  }

  function deleteSel() {
    if (!selected.size) return;
    pushHistory();
    shapes = shapes.filter((s) => !selected.has(s.id));
    selected.clear();
    render();
  }

  function clearAll() {
    if (!shapes.length) return;
    askConfirm('화이트보드의 모든 도형을 지울까요? ([되돌리기]로 다시 살릴 수 있어요)', () => {
      pushHistory();
      shapes = [];
      selected.clear();
      render();
    });
  }

  // 브라우저 confirm 대신 화면 안 대화상자 (claude.ai 링크에서는 confirm이 막힘)
  function askConfirm(msg, onYes) {
    const dlg = $('dialog');
    $('dialogMsg').textContent = msg;
    dlg.hidden = false;
    const close = () => { dlg.hidden = true; $('dialogYes').onclick = $('dialogNo').onclick = null; };
    $('dialogYes').onclick = () => { close(); onYes(); };
    $('dialogNo').onclick = close;
  }

  // ---------- 모양 만들기 (합집합) ----------
  const r3 = (n) => Math.round(n * 1000) / 1000;

  function mergeShapes() {
    let targets;
    if (selected.size >= 2) targets = selShapes();
    else if (selected.size === 0) targets = shapes.slice();
    else return toast('합칠 도형을 2개 이상 선택하세요 (선택이 없으면 전체를 합쳐요)');
    if (targets.length < 2) return toast('합칠 도형이 2개 이상 있어야 해요');

    const geoms = targets.map((s) => worldGeom(s).map((poly) => poly.map((ring) => ring.map(([x, y]) => [r3(x), r3(y)]))));
    let res;
    try {
      res = polygonClipping.union(...geoms);
    } catch (e) {
      console.error(e);
      return toast('합치기에 실패했어요. 도형을 조금 옮긴 뒤 다시 해 보세요');
    }
    // polygon-clipping 결과는 고리의 처음 점이 끝에 반복됨 → 제거, 아주 작은 조각은 버림
    res = res.map((poly) => poly.map((ring) => ring.slice(0, -1)).filter((ring) => ring.length >= 3 && Math.abs(ringArea(ring)) > 0.5))
      .filter((poly) => poly.length);
    if (!res.length) return toast('합칠 수 있는 모양이 없어요');

    const b = bboxOf(res.flat());
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
    pushHistory();
    const merged = {
      id: nextId++,
      geom: res.map((poly) => poly.map((ring) => ring.map(([x, y]) => [x - cx, y - cy]))),
      x: cx, y: cy, rot: 0, scale: 1, flip: false,
      color: targets[targets.length - 1].color,
      origin: [cx, cy],
      children: targets.map(clone),
    };
    const idx = Math.max(...targets.map((t) => shapes.indexOf(t)));
    shapes.splice(idx + 1, 0, merged);
    shapes = shapes.filter((s) => !targets.includes(s));
    selected = new Set([merged.id]);
    render();
    const holes = res.reduce((n, p) => n + p.length - 1, 0);
    let msg = `${targets.length}개 조각으로 모양을 만들었어요!`;
    if (res.length > 1) msg += ` (떨어진 덩어리 ${res.length}개)`;
    if (holes) msg += ` (구멍 ${holes}개)`;
    toast(msg);
  }

  function ringArea(ring) {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
      const [x0, y0] = ring[i], [x1, y1] = ring[(i + 1) % ring.length];
      a += x0 * y1 - x1 * y0;
    }
    return a / 2;
  }

  function splitShapes() {
    const targets = selShapes().filter((s) => s.children);
    if (!targets.length) return toast('합친 모양을 선택하면 나눌 수 있어요');
    pushHistory();
    const newSel = [];
    for (const m of targets) {
      const kids = m.children.map((c) => composeChild(m, c));
      const idx = shapes.indexOf(m);
      shapes.splice(idx, 1, ...kids);
      newSel.push(...kids.map((k) => k.id));
    }
    selected = new Set(newSel);
    render();
    toast('원래 조각으로 나눴어요');
  }

  // ---------- 다각형 그리기 ----------
  function setDrawMode(on) {
    drawMode = on;
    drawPts = [];
    cursor = null;
    if (on) {
      selected.clear();
      toast('꼭짓점을 차례로 클릭하세요. 첫 점(초록)을 다시 누르거나 Enter로 완성, Esc로 취소');
    }
    render();
  }
  function finishDraw() {
    if (drawPts.length < 3) { toast('꼭짓점이 3개 이상 필요해요'); return; }
    if (Math.abs(ringArea(drawPts)) < 20) { toast('너무 작거나 납작한 모양이에요'); return; }
    const pts = centerPts(drawPts);
    const [cx, cy] = centroid(drawPts);
    pushHistory();
    const s = {
      id: nextId++, geom: [[pts]], x: cx, y: cy, rot: 0, scale: 1, flip: false,
      color: COLORS[colorIdx++ % (COLORS.length - 1)],
    };
    shapes.push(s);
    drawMode = false; drawPts = []; cursor = null;
    selected = new Set([s.id]);
    render();
    toast('나만의 다각형을 만들었어요!');
  }

  // ---------- 자석(스냅) ----------
  function edgesOf(rings) {
    const out = [];
    for (const ring of rings) for (let i = 0; i < ring.length; i++) out.push([ring[i], ring[(i + 1) % ring.length]]);
    return out;
  }
  function prepareSnap(sel) {
    const others = shapes.filter((s) => !selected.has(s.id));
    const sRings = others.flatMap((s) => allRings(worldGeom(s)));
    const mRings = sel.flatMap((s) => allRings(worldGeom(s)));
    return {
      sVerts: sRings.flat(), sEdges: edgesOf(sRings),
      mVerts: mRings.flat(), mEdges: edgesOf(mRings),
    };
  }
  function findSnap(sn, d) {
    let best = null, bestD = SNAP_DIST / view.z, mark = null;
    // 1) 꼭짓점 ↔ 꼭짓점
    for (const v of sn.mVerts) {
      const m = [v[0] + d[0], v[1] + d[1]];
      for (const sv of sn.sVerts) {
        const dd = dist(m, sv);
        if (dd < bestD) { bestD = dd; best = [sv[0] - m[0], sv[1] - m[1]]; mark = sv; }
      }
    }
    if (best) return { corr: best, mark };
    // 2) 꼭짓점 ↔ 변
    for (const v of sn.mVerts) {
      const m = [v[0] + d[0], v[1] + d[1]];
      for (const [a, b] of sn.sEdges) {
        const q = projOnSeg(m, a, b), dd = dist(m, q);
        if (dd < bestD) { bestD = dd; best = [q[0] - m[0], q[1] - m[1]]; mark = q; }
      }
    }
    for (const sv of sn.sVerts) {
      for (const [a, b] of sn.mEdges) {
        const q = projOnSeg(sv, [a[0] + d[0], a[1] + d[1]], [b[0] + d[0], b[1] + d[1]]), dd = dist(sv, q);
        if (dd < bestD) { bestD = dd; best = [sv[0] - q[0], sv[1] - q[1]]; mark = sv; }
      }
    }
    return best ? { corr: best, mark } : null;
  }

  // ---------- 포인터 ----------
  function sp(e) {
    const r = board.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  const pt = (e) => toBoard(sp(e));

  // ---------- 줌 / 화면 이동 ----------
  function applyView() {
    const t = `translate(${view.px} ${view.py}) scale(${view.z})`;
    $('viewport').setAttribute('transform', t);
    $('grid').setAttribute('patternTransform', t);
    $('zoomLabel').textContent = Math.round(view.z * 100) + '%';
    document.querySelectorAll('.gridline').forEach((g) => g.setAttribute('stroke-width', 1 / view.z)); // 모눈 선 굵기 유지
  }
  // 화면의 한 점(sx, sy)을 고정한 채로 배율 바꾸기
  function zoomAt(z, sx, sy) {
    z = Math.max(ZMIN, Math.min(ZMAX, z));
    const [wx, wy] = toBoard([sx, sy]);
    view.z = z;
    view.px = sx - wx * z;
    view.py = sy - wy * z;
    applyView();
    renderUI();
  }
  function zoomCenter(f) {
    const r = board.getBoundingClientRect();
    zoomAt(view.z * f, r.width / 2, r.height / 2);
  }
  function zoomReset() {
    const r = board.getBoundingClientRect();
    zoomAt(1, r.width / 2, r.height / 2);
  }
  function zoomFit() {
    if (!shapes.length) { view.z = 1; view.px = 0; view.py = 0; applyView(); renderUI(); return; }
    const r = board.getBoundingClientRect();
    const b = worldBBox(shapes);
    const pad = 40;
    const z = Math.max(ZMIN, Math.min(ZMAX, Math.min((r.width - pad * 2) / Math.max(b.maxX - b.minX, 1), (r.height - pad * 2) / Math.max(b.maxY - b.minY, 1))));
    view.z = z;
    view.px = r.width / 2 - (b.minX + b.maxX) / 2 * z;
    view.py = r.height / 2 - (b.minY + b.maxY) / 2 * z;
    applyView();
    renderUI();
  }
  board.addEventListener('wheel', (e) => {
    e.preventDefault();
    const [sx, sy] = sp(e);
    const k = e.ctrlKey ? 0.01 : 0.0015; // 트랙패드 핀치는 ctrlKey와 함께 옴
    zoomAt(view.z * Math.exp(-e.deltaY * k), sx, sy);
  }, { passive: false });
  function startPinch() {
    const [a, b] = [...pointers.values()];
    pinch = { d0: Math.max(dist(a, b), 1), mid0: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], z0: view.z, px0: view.px, py0: view.py };
  }
  function movePinch() {
    const [a, b] = [...pointers.values()];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    const z = Math.max(ZMIN, Math.min(ZMAX, pinch.z0 * dist(a, b) / pinch.d0));
    // 처음 두 손가락 가운데 있던 세계 점이 지금 가운데로 오게
    const wx = (pinch.mid0[0] - pinch.px0) / pinch.z0, wy = (pinch.mid0[1] - pinch.py0) / pinch.z0;
    view.z = z; view.px = mid[0] - wx * z; view.py = mid[1] - wy * z;
    applyView();
    renderUI();
  }

  function hitShape(p) {
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      for (const poly of worldGeom(s)) {
        if (pointInRing(p, poly[0]) && !poly.slice(1).some((h) => pointInRing(p, h))) return s;
      }
    }
    return null;
  }

  board.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.button !== 1) return;
    board.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, sp(e));
    // 두 손가락: 확대·축소와 화면 이동
    if (pointers.size === 2) {
      if (drag && drag.type === 'box') selected = new Set(drag.base);
      drag = null;
      snapMark = null;
      startPinch();
      render();
      return;
    }
    if (pointers.size > 2 || pinch) return;
    // 화면 이동: [화면 이동] 켜짐, 스페이스 누른 채, 또는 가운데 버튼
    if (panMode || spaceDown || e.button === 1) {
      e.preventDefault();
      drag = { type: 'pan', s0: sp(e), px0: view.px, py0: view.py };
      return;
    }
    const p = pt(e);

    if (drawMode) {
      if (drawPts.length >= 3 && dist(p, drawPts[0]) < 14 / view.z) { finishDraw(); return; }
      drawPts.push(p);
      renderUI();
      return;
    }

    const handle = e.target.closest('[data-handle]');
    const sel = selShapes();
    if (handle && sel.length === 1) {
      const s = sel[0];
      const type = handle.dataset.handle;
      drag = { type, s, moved: false, start: p, rot0: s.rot, scale0: s.scale,
        a0: Math.atan2(p[1] - s.y, p[0] - s.x), d0: Math.max(dist(p, [s.x, s.y]), 1) };
      return;
    }

    const target = e.target.closest('.shape');
    const s = target ? getShape(+target.dataset.id) : null;
    const multi = multiMode || e.shiftKey || e.ctrlKey || e.metaKey;
    if (s) {
      // 여러 개 고르기: 안 골라진 도형은 더하고, 이미 골라진 도형은 '끌지 않고 톡' 누르면 빼기
      let untoggle = null;
      if (multi) {
        if (selected.has(s.id)) untoggle = s.id;
        else selected.add(s.id);
      } else if (!selected.has(s.id)) {
        selected = new Set([s.id]);
      }
      render();
      const msel = selShapes();
      drag = {
        type: 'move', start: p, moved: false, untoggle, touch: e.pointerType === 'touch',
        orig: new Map(msel.map((m) => [m.id, [m.x, m.y]])),
        snap: prepareSnap(msel),
      };
      return;
    }

    if (!multi) selected.clear();
    drag = { type: 'box', start: p, cur: null, base: new Set(selected), touch: e.pointerType === 'touch' };
    render();
  });

  board.addEventListener('pointermove', (e) => {
    if (pointers.has(e.pointerId)) pointers.set(e.pointerId, sp(e));
    if (pinch) { if (pointers.size >= 2) movePinch(); return; }
    if (drag && drag.type === 'pan') {
      const s2 = sp(e);
      view.px = drag.px0 + s2[0] - drag.s0[0];
      view.py = drag.py0 + s2[1] - drag.s0[1];
      applyView();
      return;
    }
    const p = pt(e);
    if (drawMode) { cursor = p; renderUI(); return; }
    if (!drag) return;
    const d = [p[0] - drag.start[0], p[1] - drag.start[1]];
    if (!drag.moved) {
      if (Math.hypot(d[0], d[1]) * view.z < (drag.touch ? 8 : 3)) return;
      drag.moved = true;
      if (drag.type !== 'box') pushHistory();
    }

    if (drag.type === 'move') {
      let dd = d;
      snapMark = null;
      if ($('chkSnap').checked && !e.altKey) {
        const r = findSnap(drag.snap, d);
        if (r) { dd = [d[0] + r.corr[0], d[1] + r.corr[1]]; snapMark = r.mark; }
      }
      for (const [id, [x0, y0]] of drag.orig) {
        const s = getShape(id);
        s.x = x0 + dd[0]; s.y = y0 + dd[1];
      }
      render();
    } else if (drag.type === 'rotate') {
      const s = drag.s;
      const a = Math.atan2(p[1] - s.y, p[0] - s.x);
      let r = drag.rot0 + (a - drag.a0) * 180 / Math.PI;
      if (!e.shiftKey) r = Math.round(r / ROT_STEP) * ROT_STEP;
      s.rot = norm360(r);
      render();
    } else if (drag.type === 'scale') {
      const s = drag.s;
      let k = drag.scale0 * dist(p, [s.x, s.y]) / drag.d0;
      k = Math.max(0.1, Math.min(8, k));
      if (!e.shiftKey) k = Math.round(k * 20) / 20;
      s.scale = k;
      render();
    } else if (drag.type === 'box') {
      drag.cur = p;
      const x0 = Math.min(drag.start[0], p[0]), x1 = Math.max(drag.start[0], p[0]);
      const y0 = Math.min(drag.start[1], p[1]), y1 = Math.max(drag.start[1], p[1]);
      selected = new Set(drag.base);
      for (const s of shapes) {
        const b = worldBBox([s]);
        if (b.minX < x1 && b.maxX > x0 && b.minY < y1 && b.maxY > y0) selected.add(s.id);
      }
      render();
    }
  });

  function endDrag() {
    if (!drag) return;
    if (drag.type === 'move' && !drag.moved && drag.untoggle != null) selected.delete(drag.untoggle);
    drag = null;
    snapMark = null;
    render();
  }
  function pointerEnd(e) {
    pointers.delete(e.pointerId);
    if (pinch) { if (pointers.size < 2) pinch = null; return; }
    endDrag();
  }
  board.addEventListener('pointerup', pointerEnd);
  board.addEventListener('pointercancel', pointerEnd);

  // ---------- 그림 저장 ----------
  function exportPNG() {
    if (!shapes.length) return toast('저장할 도형이 없어요');
    const b = worldBBox(shapes);
    const pad = 30;
    const w = Math.ceil(b.maxX - b.minX + pad * 2), h = Math.ceil(b.maxY - b.minY + pad * 2);
    const tx = -b.minX + pad, ty = -b.minY + pad;
    const paths = shapes.map((s) =>
      `<path d="${geomPath(worldGeom(s))}" fill="${s.color}" stroke="#334155" stroke-width="2" stroke-linejoin="round" fill-rule="evenodd"/>`).join('');
    const svg = `<svg xmlns="${SVGNS}" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="100%" height="100%" fill="#fff"/><g transform="translate(${tx} ${ty})">${paths}</g></svg>`;
    const img = new Image();
    img.onload = () => {
      const scale = 2;
      const c = document.createElement('canvas');
      c.width = w * scale; c.height = h * scale;
      const ctx = c.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0);
      const now = new Date();
      const stamp = `${now.getMonth() + 1}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
      const filename = `chilgyo-${stamp}.png`;
      c.toBlob((blob) => saveFile(filename, blob), 'image/png');
    };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  // claude.ai 링크에서는 downloads 기능으로, 그냥 열었을 때는 일반 다운로드로 저장
  async function saveFile(filename, blob) {
    if (window.claude && typeof window.claude.use === 'function') {
      let dl = null;
      try { dl = await window.claude.use('downloads'); } catch (e) { dl = null; }
      if (!dl) return toast('여기서는 그림 저장을 할 수 없어요');
      try {
        await dl.save({ filename, data: blob });
        toast('그림을 저장했어요');
      } catch (e) {
        if (e && e.code === 'declined') return;
        toast('그림을 저장하지 못했어요');
      }
      return;
    }
    const a = document.createElement('a');
    a.download = filename;
    a.href = URL.createObjectURL(blob);
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  // ---------- 버튼 / 키보드 ----------
  $('btnMerge').onclick = mergeShapes;
  $('btnSplit').onclick = splitShapes;
  function setHelp(closed) {
    helpClosed = closed;
    try { localStorage.setItem('chilgyo-help-closed', closed ? '1' : '0'); } catch (e) { /* 무시 */ }
    if (!closed) selected.clear();
    render();
  }
  $('btnHelpClose').onclick = () => setHelp(true);
  $('btnZoomIn').onclick = () => zoomCenter(1.25);
  $('btnZoomOut').onclick = () => zoomCenter(1 / 1.25);
  $('zoomLabel').onclick = zoomReset;
  $('btnZoomFit').onclick = zoomFit;
  $('btnPan').onclick = () => {
    panMode = !panMode;
    $('btnPan').classList.toggle('active', panMode);
    board.classList.toggle('panning', panMode);
    if (panMode) toast('화면 이동: 화이트보드를 끌면 화면이 움직여요. 다시 누르면 꺼져요');
  };
  window.addEventListener('keyup', (e) => { if (e.code === 'Space') { spaceDown = false; board.classList.toggle('panning', panMode); } });
  $('btnHelp').onclick = () => setHelp(false);
  $('btnMulti').onclick = () => {
    multiMode = !multiMode;
    if (multiMode) toast('여러 개 고르기: 합칠 도형들을 하나씩 톡톡 누르세요. 다시 누르면 빠져요');
    render();
  };
  $('btnSelAll').onclick = () => { selected = new Set(shapes.map((s) => s.id)); render(); };
  $('btnSelNone').onclick = () => { selected.clear(); render(); };
  $('btnUndo').onclick = undo;
  $('btnRedo').onclick = redo;
  $('btnDraw').onclick = () => setDrawMode(!drawMode);
  $('btnSet').onclick = addShapeSet;
  $('btnTangram').onclick = addTangram;
  $('btnExport').onclick = exportPNG;
  $('btnClear').onclick = clearAll;
  $('btnRotL').onclick = () => rotateSel(-ROT_STEP);
  $('btnRotR').onclick = () => rotateSel(ROT_STEP);
  $('btnSmaller').onclick = () => scaleSel(1 / 1.15);
  $('btnBigger').onclick = () => scaleSel(1.15);
  $('btnFlipH').onclick = () => flipSel(false);
  $('btnFlipV').onclick = () => flipSel(true);
  $('btnFront').onclick = () => reorder(true);
  $('btnBack').onclick = () => reorder(false);
  $('btnDup').onclick = duplicateSel;
  $('btnDel').onclick = deleteSel;
  $('colorPicker').addEventListener('change', (e) => setColor(e.target.value));
  $('chkGrid').addEventListener('change', (e) => { $('bg').setAttribute('fill', e.target.checked ? 'url(#grid)' : '#fff'); });

  let sliding = false;
  function sliderInput(fn) {
    return (e) => {
      const sel = selShapes();
      if (sel.length !== 1) return;
      if (!sliding) { pushHistory(); sliding = true; }
      fn(sel[0], +e.target.value);
      render();
    };
  }
  $('sizeRange').addEventListener('input', sliderInput((s, v) => { s.scale = v / 100; }));
  $('rotRange').addEventListener('input', sliderInput((s, v) => { s.rot = v; }));
  ['sizeRange', 'rotRange'].forEach((id) => $(id).addEventListener('change', () => { sliding = false; }));

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') return;
    const mod = e.ctrlKey || e.metaKey;
    if (e.code === 'Space') { e.preventDefault(); spaceDown = true; board.classList.add('panning'); return; }
    if (mod && (e.key === '=' || e.key === '+')) { e.preventDefault(); zoomCenter(1.25); return; }
    if (mod && e.key === '-') { e.preventDefault(); zoomCenter(1 / 1.25); return; }
    if (mod && e.key === '0') { e.preventDefault(); zoomReset(); return; }
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); return; }
    if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); return; }
    if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateSel(); return; }
    if (mod && e.key.toLowerCase() === 'a') { e.preventDefault(); selected = new Set(shapes.map((s) => s.id)); render(); return; }
    if (!$('dialog').hidden) { if (e.key === 'Escape') $('dialogNo').click(); return; }
    if (drawMode) {
      if (e.key === 'Enter') finishDraw();
      else if (e.key === 'Escape') setDrawMode(false);
      else if (e.key === 'Backspace') { drawPts.pop(); renderUI(); }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSel(); }
    else if (e.key === 'Escape') { selected.clear(); render(); }
    else if (e.key === 'q' || e.key === 'Q') rotateSel(-ROT_STEP);
    else if (e.key === 'e' || e.key === 'E') rotateSel(ROT_STEP);
    else if (e.key === '+' || e.key === '=') scaleSel(1.15);
    else if (e.key === '-') scaleSel(1 / 1.15);
    else if (e.key.startsWith('Arrow') && selected.size) {
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
      const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
      pushHistory();
      selShapes().forEach((s) => { s.x += dx; s.y += dy; });
      render();
    }
  });

  // ---------- 시작 ----------
  buildPalette();
  load();
  applyView();
  render();
})();
