// Reference eclipse predictions from NASA GSFC (Fred Espenak), https://eclipse.gsfc.nasa.gov/, for the almanac's
// eclipse validation. Writes test/fixtures/almanac/gsfc.json: the Five Millennium Canon catalogue rows (solar and
// lunar) for every century the DE440 span touches (1501-2700), and for a sample of central solar eclipses the
// Besselian-elements page (greatest eclipse to 0.1 s TD, conjunctions, polynomial elements, the point of greatest
// eclipse to 0.1') and the path table (northern limit, southern limit and central line every 1 or 2 minutes of UT).
// Every page's URL is kept. Run: node bake/almanac/fetch_gsfc.mjs
//
// Terms: GSFC asks for the credit "Eclipse Predictions by Fred Espenak, NASA's GSFC" (each page's footer); the
// eclipse predictions are not copyrighted (eclipse.gsfc.nasa.gov/SEhelp/copyright... "Permission is freely granted
// to reproduce this data when accompanied by an acknowledgment"). The Canon used VSOP87 and ELP-2000/82 (2001-2100
// detail pages: ELP2000-85 for some) with the Delta T each row states.
import { writeFileSync } from "node:fs";

const BASE = "https://eclipse.gsfc.nasa.gov";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function get(url) {
  for (let k = 0; k < 4; k++) {
    const r = await fetch(url);
    if (r.ok) return Buffer.from(await r.arrayBuffer()).toString("latin1");
    if (r.status === 404) return null;
    await sleep(1500 * (k + 1));
  }
  throw new Error("GSFC failed: " + url);
}
const text = (html) => html.replace(/<[^>]+>/g, "").replace(/&Delta;/g, "D").replace(/&#176;/g, "°").replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, "&").replace(/&#8804;/g, "<=").replace(/&#402;/g, "f");

const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

function seRows(t) {
  // 09326  1919 May 29  13:08:55     21   -997  136   T   n-  -0.2955  1.0719   4N  17W  73  244  06m51s
  const out = [];
  for (const l of t.split("\n")) {
    const m = /^(\d{5})\s+(-?\d+)\s+(\w{3})\s+(\d+)\s+(\d\d):(\d\d):(\d\d)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(-?\d+\.\d+)\s+(\d+\.\d+)\s+(\d+)([NS])\s+(\d+)([EW])\s+(\d+)(?:\s+(\S+)\s+(\S+))?/.exec(l.trim());
    if (!m) continue;
    out.push({
      cat: +m[1], y: +m[2], mo: MONTHS[m[3]], d: +m[4], td: `${m[5]}:${m[6]}:${m[7]}`, dt: +m[8], luna: +m[9], saros: +m[10],
      type: m[11], qle: m[12], gamma: +m[13], mag: +m[14], lat: (m[16] === "S" ? -1 : 1) * +m[15], lon: (m[18] === "W" ? -1 : 1) * +m[17],
      alt: +m[19], width: !m[20] || m[20] === "-" ? null : +m[20], dur: !m[21] || m[21] === "-" ? null : m[21],
    });
  }
  return out;
}

function leRows(t) {
  // 09651  2001 Jan 09  20:21:40     64     12  134   T   p-   0.3720  2.1618  1.1889  311.0  196.3   61.0   22N   57E
  const out = [];
  for (const l of t.split("\n")) {
    const m = /^(\d{5})\s+(-?\d+)\s+(\w{3})\s+(\d+)\s+(\d\d):(\d\d):(\d\d)\s+(-?\d+)\s+(-?\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+(\d+\.\d)\s+(\S+)\s+(\S+)\s+(\d+)([NS])\s+(\d+)([EW])/.exec(l.trim());
    if (!m) continue;
    const num = (s) => (s === "-" ? null : +s);
    out.push({
      cat: +m[1], y: +m[2], mo: MONTHS[m[3]], d: +m[4], td: `${m[5]}:${m[6]}:${m[7]}`, dt: +m[8], luna: +m[9], saros: +m[10],
      type: m[11], qse: m[12], gamma: +m[13], penMag: +m[14], umbMag: +m[15], durPen: +m[16], durPar: num(m[17]), durTot: num(m[18]),
      lat: (m[20] === "S" ? -1 : 1) * +m[19], lon: (m[22] === "W" ? -1 : 1) * +m[21],
    });
  }
  return out;
}

const dm = (deg, min, h) => (h === "S" || h === "W" ? -1 : 1) * (+deg + +min / 60);

function beselm(t) {
  const g = (re) => { const m = re.exec(t); return m ? m : null; };
  const ge = g(/Instant of\s+(\d\d):(\d\d):(\d\d\.\d)\s+TDT\s+J\.D\. =\s+([\d.]+)/);
  const eq = g(/Equatorial Conjunction:\s+(\d\d):(\d\d):(\d\d\.\d)\s+TDT\s+J\.D\. =\s+([\d.]+)/);
  const ec = g(/Ecliptic Conjunction:\s+(\d\d):(\d\d):(\d\d\.\d)\s+TDT\s+J\.D\. =\s+([\d.]+)/);
  const gamma = g(/Gamma =\s+(-?[\d.]+)/), mag = g(/Eclipse Magnitude =\s+([\d.]+)/), dt = g(/DT =\s+(-?[\d.]+) s/);
  const eph = g(/Ephemerides = (\S+)/);
  const t0 = g(/t0 =\s*([\d.]+) TDT/);
  const pos = g(/Greatest Eclipse:\s+Time =\s+(\d\d):(\d\d):(\d\d\.\d) UT\s+Lat =\s*(\d+)°\s*([\d.]+)'([NS])\s+Long =\s*(\d+)°\s*([\d.]+)'([EW])/);
  const width = g(/Greatest Eclipse:[\s\S]*?Path Width =\s+([\d.]+) km/), dur = g(/Greatest Eclipse:[\s\S]*?Central Duration =\s+(\d+)m([\d.]+)s/);
  const alt = g(/Greatest Eclipse:[\s\S]*?Sun Altitude =\s+([\d.]+)/), az = g(/Greatest Eclipse:[\s\S]*?Sun Azimuth =\s+([\d.]+)/);
  // Polynomial elements: rows "n  x y d l1 l2 mu".
  const poly = { x: [], y: [], d: [], l1: [], l2: [], mu: [] };
  const block = /n\s+x\s+y\s+d\s+l1\s+l2\s+\S+\s*\n([\s\S]*?)Tan/.exec(t);
  if (block) for (const l of block[1].split("\n")) {
    const c = l.trim().split(/\s+/).map(Number);
    if (!(c.length > 1) || !Number.isFinite(c[0])) continue;
    if (c[0] <= 1) { [poly.x[c[0]], poly.y[c[0]], poly.d[c[0]], poly.l1[c[0]], poly.l2[c[0]], poly.mu[c[0]]] = c.slice(1); }
    else if (c[0] === 2) { [poly.x[2], poly.y[2], poly.d[2], poly.l1[2], poly.l2[2]] = c.slice(1); }
    else if (c[0] === 3) { [poly.x[3], poly.y[3]] = c.slice(1); }
  }
  const tanf = g(/Tan f1 = ([\d.]+)\s+Tan f2 = ([\d.]+)/);
  return {
    geJdTT: ge ? +ge[4] : null, geTD: ge ? `${ge[1]}:${ge[2]}:${ge[3]}` : null,
    equatorialConjunctionJdTT: eq ? +eq[4] : null, eclipticConjunctionJdTT: ec ? +ec[4] : null,
    gamma: gamma ? +gamma[1] : null, magnitude: mag ? +mag[1] : null, deltaT: dt ? +dt[1] : null, ephemerides: eph ? eph[1] : null,
    t0: t0 ? +t0[1] : null, poly, tanf1: tanf ? +tanf[1] : null, tanf2: tanf ? +tanf[2] : null,
    ge: pos ? { ut: `${pos[1]}:${pos[2]}:${pos[3]}`, lat: dm(pos[4], pos[5], pos[6]), lon: dm(pos[7], pos[8], pos[9]) } : null,
    width: width ? +width[1] : null, duration: dur ? +dur[1] * 60 + +dur[2] : null, sunAlt: alt ? +alt[1] : null, sunAz: az ? +az[1] : null,
  };
}

function pathRows(t) {
  const out = [];
  const ll = (s) => { const m = /(\d+)\s+([\d.]+)([NSEW])/.exec(s); return m ? dm(m[1], m[2], m[3]) : null; };
  for (const l of t.split("\n")) {
    const m = /^\s*(\d\d):(\d\d)\s+(.{18})\s+(.{18})\s+(\d+ [\d.]+[NS] \d+ [\d.]+[EW])\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\d+)\s+(\d+)m([\d.]+)s/.exec(l);
    if (!m) continue;
    const c = /(\d+) ([\d.]+)([NS]) (\d+) ([\d.]+)([EW])/.exec(m[5]);
    const half = (s) => { const q = /(\d+ [\d.]+[NS])\s+(\d+ [\d.]+[EW])/.exec(s); return q ? { lat: ll(q[1]), lon: ll(q[2]) } : null; };
    out.push({
      ut: `${m[1]}:${m[2]}`, north: half(m[3]), south: half(m[4]), central: { lat: dm(c[1], c[2], c[3]), lon: dm(c[4], c[5], c[6]) },
      ratio: +m[6], sunAlt: +m[7], width: +m[9], duration: +m[10] * 60 + +m[11],
    });
  }
  return out;
}

const out = { fetched: new Date().toISOString(), credit: "Eclipse Predictions by Fred Espenak, NASA's GSFC", solar: [], lunar: [], details: [] };
for (let c = 1501; c <= 2601; c += 100) {
  const span = `${c}-${c + 99}`;
  const se = await get(`${BASE}/SEcat5/SE${span}.html`);
  const le = await get(`${BASE}/LEcat5/LE${span}.html`);
  out.solar.push({ url: `${BASE}/SEcat5/SE${span}.html`, rows: seRows(text(se)) });
  out.lunar.push({ url: `${BASE}/LEcat5/LE${span}.html`, rows: leRows(text(le)) });
  process.stdout.write(`${span}: ${out.solar.at(-1).rows.length} solar, ${out.lunar.at(-1).rows.length} lunar\n`);
  await sleep(300);
}
// The detailed sample: every third central eclipse of 2001-2100, and 1919 May 29 (Principe, Eddington) and
// 1999 Aug 11 and 2017 Aug 21 and 2024 Apr 08 and 2026 Aug 12 by name.
const MON = ["", "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const all21 = out.solar.find((s) => s.url.includes("2001-2100")).rows.filter((r) => /^[TAH]/.test(r.type) && !/[ns+-]/.test(r.type.slice(1)));
const pick = all21.filter((_, i) => i % 3 === 0);
const named = [["1919", 5, 29], ["1999", 8, 11], ["2017", 8, 21], ["2024", 4, 8], ["2026", 8, 12]];
for (const [y, mo, d] of named) {
  const r = out.solar.flatMap((s) => s.rows).find((x) => x.y === +y && x.mo === mo && x.d === d);
  if (r && !pick.includes(r)) pick.push(r);
}
for (const r of pick) {
  const id = `SE${r.y}${MON[r.mo]}${String(r.d).padStart(2, "0")}${r.type[0]}`;
  const cent = `${Math.floor((r.y - 1) / 100) * 100 + 1}`;
  const bu = `${BASE}/SEbeselm/SEbeselm${cent}/${id}beselm.html`, pu = `${BASE}/SEpath/SEpath${cent}/${id}path.html`;
  const b = await get(bu), p = await get(pu);
  if (!b || !p) { console.log("missing", id); continue; }
  out.details.push({ id, cat: r.cat, beselmUrl: bu, pathUrl: pu, beselm: beselm(text(b)), path: pathRows(text(p)) });
  process.stdout.write(`${id} `);
  await sleep(300);
}
// Compact: catalogue rows as arrays under one column list; path points as [lat, lon] rounded to 1e-4 degree.
const table = (pages) => {
  const cols = Object.keys(pages[0].rows[0]);
  return { cols, pages: pages.map((p) => ({ url: p.url, rows: p.rows.map((r) => cols.map((c) => r[c])) })) };
};
const r4 = (x) => Math.round(x * 1e4) / 1e4;
const pt = (q) => (q ? [r4(q.lat), r4(q.lon)] : null);
for (const d of out.details) d.path = d.path.map((r) => [r.ut, pt(r.north), pt(r.south), pt(r.central), r.ratio, r.sunAlt, r.width, r.duration]);
out.solar = table(out.solar);
out.lunar = table(out.lunar);
out.pathCols = ["ut", "north", "south", "central", "ratio", "sunAlt", "width", "duration"];
writeFileSync(new URL("../../test/fixtures/almanac/gsfc.json", import.meta.url), JSON.stringify(out));
console.log(`\n${out.details.length} detailed eclipses saved`);
