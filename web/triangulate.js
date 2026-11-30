// Polygon triangulation for the water layer: ear clipping with holes, after the algorithm of
// Mapbox's earcut (Agafonkin, ISC licence, github.com/mapbox/earcut), written again here without its
// z-order hashing because our polygons are at most a few thousand points. Pure; no WebGL.

/**
 * Triangulate one polygon. `rings` is [outer, ...holes], each an array of [x, y] without a closing point.
 * Returns { points: [[x, y], ...], triangles: [i, j, k, ...] } indexing into `points` (all rings, in order).
 */
export function triangulate(rings) {
  const points = rings.flat();
  if (points.length < 3) return { points, triangles: [] };
  const triangles = [];
  let start = 0;
  const lists = rings.map((ring, k) => {
    const list = linkedList(points, start, start + ring.length, k === 0);
    start += ring.length;
    return list;
  });
  let outer = lists[0];
  if (!outer || outer.next === outer.prev) return { points, triangles };
  if (lists.length > 1) outer = eliminateHoles(lists.slice(1), outer);
  earcutLinked(outer, triangles, 0);
  return { points, triangles };
}

/**
 * Split every triangle whose longest edge exceeds `maxEdge` into k*k smaller ones, so a flat surface placed
 * on the curved Earth vertex by vertex follows it (a 1 km chord sags 2 cm below the sphere).
 * Returns new { points, triangles }; original points keep their indices.
 */
export function refine({ points, triangles }, maxEdge) {
  const out = points.slice(), tris = [];
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  for (let t = 0; t < triangles.length; t += 3) {
    const [ia, ib, ic] = [triangles[t], triangles[t + 1], triangles[t + 2]];
    const A = points[ia], B = points[ib], C = points[ic];
    const k = Math.ceil(Math.max(len(A, B), len(B, C), len(C, A)) / maxEdge);
    if (k <= 1) { tris.push(ia, ib, ic); continue; }
    // Barycentric lattice: row r from A towards C, column c from that row's start towards B.
    const id = [];
    for (let r = 0; r <= k; r++) {
      id.push([]);
      for (let c = 0; c <= k - r; c++) {
        if (r === 0 && c === 0) id[r].push(ia);
        else if (r === 0 && c === k) id[r].push(ib);
        else if (r === k) id[r].push(ic);
        else {
          const u = c / k, v = r / k;
          out.push([A[0] + (B[0] - A[0]) * u + (C[0] - A[0]) * v, A[1] + (B[1] - A[1]) * u + (C[1] - A[1]) * v]);
          id[r].push(out.length - 1);
        }
      }
    }
    for (let r = 0; r < k; r++) for (let c = 0; c < k - r; c++) {
      tris.push(id[r][c], id[r][c + 1], id[r + 1][c]);
      if (c + 1 < k - r) tris.push(id[r][c + 1], id[r + 1][c + 1], id[r + 1][c]);
    }
  }
  return { points: out, triangles: tris };
}

/** Signed area of triangles (positive when anticlockwise), for tests and checks. */
export function triangleArea({ points, triangles }) {
  let sum = 0;
  for (let t = 0; t < triangles.length; t += 3) {
    const a = points[triangles[t]], b = points[triangles[t + 1]], c = points[triangles[t + 2]];
    sum += ((b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])) / 2;
  }
  return sum;
}

/** Signed area of a ring (positive when anticlockwise). */
export function ringArea(ring) {
  let sum = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) sum += (ring[j][0] - ring[i][0]) * (ring[i][1] + ring[j][1]);
  return sum / 2;
}

// ---- The linked-list ear clipper ------------------------------------------------------------------------

function node(i, x, y) { return { i, x, y, prev: null, next: null, steiner: false }; }
function insert(i, x, y, last) {
  const p = node(i, x, y);
  if (!last) { p.prev = p; p.next = p; } else { p.next = last.next; p.prev = last; last.next.prev = p; last.next = p; }
  return p;
}
function remove(p) { p.next.prev = p.prev; p.prev.next = p.next; }
const equals = (a, b) => a.x === b.x && a.y === b.y;
const area = (p, q, r) => (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y);   // < 0 when p, q, r turn anticlockwise

/** A circular list of a ring, wound clockwise for the outer ring (as earcut expects) and anticlockwise for holes. */
function linkedList(points, start, end, clockwise) {
  let sum = 0;
  for (let i = start, j = end - 1; i < end; j = i++) sum += (points[j][0] - points[i][0]) * (points[i][1] + points[j][1]);
  let last = null;
  if (clockwise === sum > 0) for (let i = start; i < end; i++) last = insert(i, points[i][0], points[i][1], last);
  else for (let i = end - 1; i >= start; i--) last = insert(i, points[i][0], points[i][1], last);
  if (last && equals(last, last.next)) { remove(last); last = last.next; }
  return last;
}

function filterPoints(start, end) {
  if (!start) return start;
  if (!end) end = start;
  let p = start, again;
  do {
    again = false;
    if (!p.steiner && (equals(p, p.next) || area(p.prev, p, p.next) === 0)) {
      remove(p);
      p = end = p.prev;
      if (p === p.next) break;
      again = true;
    } else p = p.next;
  } while (again || p !== end);
  return end;
}

function earcutLinked(ear, triangles, pass) {
  if (!ear) return;
  let stop = ear;
  while (ear.prev !== ear.next) {
    const prev = ear.prev, next = ear.next;
    if (isEar(ear)) {
      triangles.push(prev.i, ear.i, next.i);
      remove(ear);
      ear = next.next; stop = next.next;
      continue;
    }
    ear = next;
    if (ear === stop) {
      if (pass === 0) earcutLinked(filterPoints(ear), triangles, 1);
      else if (pass === 1) { ear = cureLocalIntersections(filterPoints(ear), triangles); earcutLinked(ear, triangles, 2); }
      else if (pass === 2) splitEarcut(ear, triangles);
      break;
    }
  }
}

function isEar(ear) {
  const a = ear.prev, b = ear, c = ear.next;
  if (area(a, b, c) >= 0) return false;            // reflex
  const x0 = Math.min(a.x, b.x, c.x), y0 = Math.min(a.y, b.y, c.y), x1 = Math.max(a.x, b.x, c.x), y1 = Math.max(a.y, b.y, c.y);
  for (let p = c.next; p !== a; p = p.next) {
    if (p.x >= x0 && p.x <= x1 && p.y >= y0 && p.y <= y1 && pointInTriangle(a.x, a.y, b.x, b.y, c.x, c.y, p.x, p.y) &&
        !(p.x === a.x && p.y === a.y) && area(p.prev, p, p.next) >= 0) return false;
  }
  return true;
}

function cureLocalIntersections(start, triangles) {
  let p = start;
  do {
    const a = p.prev, b = p.next.next;
    if (!equals(a, b) && intersects(a, p, p.next, b) && locallyInside(a, b) && locallyInside(b, a)) {
      triangles.push(a.i, p.i, b.i);
      remove(p); remove(p.next);
      p = start = b;
    }
    p = p.next;
  } while (p !== start);
  return filterPoints(p);
}

function splitEarcut(start, triangles) {
  let a = start;
  do {
    let b = a.next.next;
    while (b !== a.prev) {
      if (a.i !== b.i && isValidDiagonal(a, b)) {
        let c = splitPolygon(a, b);
        a = filterPoints(a, a.next); c = filterPoints(c, c.next);
        earcutLinked(a, triangles, 0); earcutLinked(c, triangles, 0);
        return;
      }
      b = b.next;
    }
    a = a.next;
  } while (a !== start);
}

function eliminateHoles(holes, outer) {
  const queue = holes.filter(Boolean).map(getLeftmost);
  queue.sort((a, b) => a.x - b.x);
  for (const hole of queue) outer = eliminateHole(hole, outer);
  return outer;
}

function eliminateHole(hole, outer) {
  const bridge = findHoleBridge(hole, outer);
  if (!bridge) return outer;
  const bridgeReverse = splitPolygon(bridge, hole);
  filterPoints(bridgeReverse, bridgeReverse.next);
  return filterPoints(bridge, bridge.next);
}

function findHoleBridge(hole, outer) {
  let p = outer, qx = -Infinity, m = null;
  const hx = hole.x, hy = hole.y;
  do {
    if (hy <= p.y && hy >= p.next.y && p.next.y !== p.y) {
      const x = p.x + (hy - p.y) * (p.next.x - p.x) / (p.next.y - p.y);
      if (x <= hx && x > qx) {
        qx = x;
        m = p.x < p.next.x ? p : p.next;
        if (x === hx) return m;
      }
    }
    p = p.next;
  } while (p !== outer);
  if (!m) return null;
  const stop = m, mx = m.x, my = m.y;
  let tanMin = Infinity;
  p = m;
  do {
    if (hx >= p.x && p.x >= mx && hx !== p.x &&
        pointInTriangle(hy < my ? hx : qx, hy, mx, my, hy < my ? qx : hx, hy, p.x, p.y)) {
      const tan = Math.abs(hy - p.y) / (hx - p.x);
      if (locallyInside(p, hole) && (tan < tanMin || (tan === tanMin && (p.x > m.x || (p.x === m.x && sectorContainsSector(m, p)))))) {
        m = p; tanMin = tan;
      }
    }
    p = p.next;
  } while (p !== stop);
  return m;
}

const sectorContainsSector = (m, p) => area(m.prev, m, p.prev) < 0 && area(p.next, m, m.next) < 0;

function getLeftmost(start) {
  let p = start, leftmost = start;
  do { if (p.x < leftmost.x || (p.x === leftmost.x && p.y < leftmost.y)) leftmost = p; p = p.next; } while (p !== start);
  return leftmost;
}

function pointInTriangle(ax, ay, bx, by, cx, cy, px, py) {
  return (cx - px) * (ay - py) >= (ax - px) * (cy - py) && (ax - px) * (by - py) >= (bx - px) * (ay - py) && (bx - px) * (cy - py) >= (cx - px) * (by - py);
}

function isValidDiagonal(a, b) {
  return a.next.i !== b.i && a.prev.i !== b.i && !intersectsPolygon(a, b) &&
    ((locallyInside(a, b) && locallyInside(b, a) && middleInside(a, b) && (area(a.prev, a, b.prev) || area(a, b.prev, b))) ||
     (equals(a, b) && area(a.prev, a, a.next) > 0 && area(b.prev, b, b.next) > 0));
}

function intersects(p1, q1, p2, q2) {
  const o1 = Math.sign(area(p1, q1, p2)), o2 = Math.sign(area(p1, q1, q2)), o3 = Math.sign(area(p2, q2, p1)), o4 = Math.sign(area(p2, q2, q1));
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(p1, p2, q1)) return true;
  if (o2 === 0 && onSegment(p1, q2, q1)) return true;
  if (o3 === 0 && onSegment(p2, p1, q2)) return true;
  if (o4 === 0 && onSegment(p2, q1, q2)) return true;
  return false;
}
const onSegment = (p, q, r) => q.x <= Math.max(p.x, r.x) && q.x >= Math.min(p.x, r.x) && q.y <= Math.max(p.y, r.y) && q.y >= Math.min(p.y, r.y);

function intersectsPolygon(a, b) {
  let p = a;
  do {
    if (p.i !== a.i && p.next.i !== a.i && p.i !== b.i && p.next.i !== b.i && intersects(p, p.next, a, b)) return true;
    p = p.next;
  } while (p !== a);
  return false;
}

const locallyInside = (a, b) => area(a.prev, a, a.next) < 0 ? area(a, b, a.next) >= 0 && area(a, a.prev, b) >= 0 : area(a, b, a.prev) < 0 || area(a, a.next, b) < 0;

function middleInside(a, b) {
  let p = a, inside = false;
  const px = (a.x + b.x) / 2, py = (a.y + b.y) / 2;
  do {
    if (((p.y > py) !== (p.next.y > py)) && p.next.y !== p.y && (px < (p.next.x - p.x) * (py - p.y) / (p.next.y - p.y) + p.x)) inside = !inside;
    p = p.next;
  } while (p !== a);
  return inside;
}

function splitPolygon(a, b) {
  const a2 = node(a.i, a.x, a.y), b2 = node(b.i, b.x, b.y), an = a.next, bp = b.prev;
  a.next = b; b.prev = a;
  a2.next = an; an.prev = a2;
  b2.next = a2; a2.prev = b2;
  bp.next = b2; b2.prev = bp;
  return b2;
}
