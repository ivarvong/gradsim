// Rows of NASA GSFC's Five Millennium Canons (test/fixtures/almanac/gsfc.json) as objects, and their TD Julian dates.
export const rowsOf = (t) => t.pages.flatMap((p) => p.rows).map((r) => Object.fromEntries(t.cols.map((c, i) => [c, r[i]])));

/** TD Julian date of a canon row (Gregorian from 1582 Oct 15, Julian before: the canon's convention). */
export function canonJd(r) {
  const [h, m, s] = r.td.split(":").map(Number);
  let y = r.y, mo = r.mo;
  if (mo <= 2) { y -= 1; mo += 12; }
  const gregorian = r.y > 1582 || (r.y === 1582 && (r.mo > 10 || (r.mo === 10 && r.d >= 15)));
  const A = Math.floor(y / 100), B = gregorian ? 2 - A + Math.floor(A / 4) : 0;
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (mo + 1)) + r.d + B - 1524.5 + (h * 3600 + m * 60 + s) / 86400;
}
