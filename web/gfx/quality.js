// What the page runs on: a phone, a tablet or a desktop. The renderer's own quality steps are in lab/hero/.

/**
 * What the page runs on, from what a page can read (all optional): `coarse` and `anyCoarse` the (pointer: coarse) and
 * (any-pointer: coarse) media queries, `touchPoints` navigator.maxTouchPoints, `ua` the user agent, `shortSide` the
 * screen's shorter side in CSS pixels. A touch device is any of: a coarse pointer, touch points, or a phone or tablet
 * user agent ("iPhone", "iPad", "Android", "Mobile"; an iPad asking for the desktop site says "Macintosh" with touch
 * points). It is a phone when its screen's shorter side is under 600 CSS pixels (every phone; no tablet), or its user
 * agent says iPhone or Android Mobile; otherwise a tablet. Anything else is a desktop.
 * Several signals because one can fail: an iPhone in an app's embedded web view reported the high tier, which before
 * this was chosen only when (pointer: coarse) did not match.
 */
export function deviceClass({ coarse = false, anyCoarse = false, touchPoints = 0, ua = "", shortSide = Infinity } = {}) {
  const phoneUa = /iPhone|iPod|Android.*Mobile|Mobile.*Android/.test(ua);
  const touch = coarse || anyCoarse || touchPoints > 0 || phoneUa || /iPad|Android|Mobile/.test(ua);
  if (!touch) return "desktop";
  return phoneUa || shortSide < 600 ? "phone" : "tablet";
}
