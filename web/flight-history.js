/**
 * How a long flight got here, kept on this device. A link carries a flight's saved state and, while it fits, its whole
 * log; past a minute or two of flying by hand it does not fit (web/state-url.js). Then the log is kept in the browser
 * beside the link: the page closed over Ohio and opened the next day goes on from the same tick, and can still replay the
 * flight from its first take-off. Nothing here is sent anywhere, and a link opened on another device goes on without it.
 *
 * What is kept is found again by the saved state itself: the tick and the fingerprint it was saved at. The recorder's
 * full parts (sim-host.js Recorder: 4,000 changes of the controls each) are written as they fill, gzipped, to the
 * browser's database where it has one, else to localStorage. An hour flown by hand at sixty changes a second is about 0.25 MB.
 *
 * A phone also ends a page with no word at all: the browser takes its memory back, and nothing runs. So the page saves every
 * few seconds of flying, and a save only adds: the changes since the last one go into a piece of their own (`<part>.<n>.open`), and
 * last of all one record, the flight's head, says which pieces count and carries the instant itself (`last`: its address, the
 * hands, what the programs remember). Cut off anywhere before that one write, the save before it still stands whole.
 */
import { encodeRows, decodeRows, toBase64Url, fromBase64Url } from "./state-url.js";

const KEY = "gradsim.flight.", LIST = KEY + "list", KEPT = 4, MARKS = 40, PIECES = 32;
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());

/** The browser's database as a place for named bytes, or null where there is none. */
export function database(idb = globalThis.indexedDB) {
  if (!idb) return null;
  let open = null;
  const db = () => (open ??= new Promise((ok, no) => { const r = idb.open("gradsim-flights", 1); r.onupgradeneeded = () => r.result.createObjectStore("parts"); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }));
  const run = async (mode, f) => { const t = (await db()).transaction("parts", mode), r = f(t.objectStore("parts")); return new Promise((ok, no) => { t.oncomplete = () => ok(r.result); t.onerror = t.onabort = () => no(t.error); }); };
  return {
    put: (name, bytes) => run("readwrite", (s) => s.put(bytes, name)), get: (name) => run("readonly", (s) => s.get(name)),
    drop: (flight) => run("readwrite", (s) => s.delete(IDBKeyRange.bound(flight + ".", flight + "/"))),
  };
}

/** `storage`: localStorage, or null (then nothing is kept). `deep`: `database()`, or null. */
export function createHistory(storage, deep = null) {
  // `open`: the pieces of the open part, [the first's number, how many]; `wrote`: how many of its changes they hold.
  let id = null, kept = 0, packed = 0, marks = [], open = [0, 0], wrote = 0, packing = null;
  const read = (k) => { try { return JSON.parse(storage?.getItem(k) ?? "null"); } catch { return null; } };
  /** The flights kept, the newest first. */
  const list = () => (read(LIST) ?? []).filter((x) => typeof x === "string");
  const length = (flight) => { const h = read(KEY + flight); return Math.max(h?.last?.tick ?? 0, h?.marks?.at(-1)?.[0] ?? 0); };
  const piece = (flight, part, n) => `${KEY}${flight}.${part}.${n}.open`;
  function drop(flight) {
    const h = read(KEY + flight), [from, n] = h?.open ?? [0, 0];
    for (let i = 0; i < (h?.parts ?? 0); i++) storage.removeItem(`${KEY}${flight}.${i}`);
    for (let i = from; i <= from + n; i++) storage.removeItem(piece(flight, h?.parts ?? 0, i));   // one more: a save cut off before its head
    storage.removeItem(KEY + flight); deep?.drop(flight).catch(() => {});
    storage.setItem(LIST, JSON.stringify(list().filter((x) => x !== flight)));
  }
  /** Of the other flights, the shortest goes first: a hop round the field does not push out a crossing. */
  const spare = () => list().filter((x) => x !== id).sort((a, b) => length(a) - length(b))[0];
  function put(key, text) {
    for (;;) {
      try { storage.setItem(key, text); return true; } catch { const old = spare(); if (!old) return false; drop(old); }
    }
  }
  return {
    /** How many of the recorder's full parts are kept. */
    get parts() { return kept; },
    /** A new flight: the next `save` begins its own history. */
    begin() { id = null; kept = packed = wrote = 0; marks = []; open = [0, 0]; },
    /**
     * Keep the flight in `recorder`, all of it since its start, as it stands at `tick` with `fingerprint`. At once.
     * `leaving`: this instant is one to be found again by, for good (the address has it); otherwise only until the next save.
     * `last`: what it takes to go on from here (flight-page.js keepFlight), or null. `recorder` null: a flight whose start this
     * device never had, of which only the instant is kept. False when it could not be kept.
     */
    save(recorder, tick, fingerprint, leaving = true, last = null) {
      if (!storage || !(recorder?.count || last)) return false;
      try {
        if (!id) {
          id = tick.toString(36) + "-" + fingerprint;
          if (!put(LIST, JSON.stringify([id, ...list().filter((x) => x !== id)]))) return false;
          while (list().length > KEPT) drop(spare());
        }
        const done = [];      // what the new head no longer names
        for (; kept < (recorder?.parts.length ?? 0); kept++) {
          if (!put(`${KEY}${id}.${kept}`, "r." + toBase64Url(recorder.parts[kept]))) return false;
          for (let i = 0; i < open[1]; i++) done.push(piece(id, kept, open[0] + i));
          open = [0, 0]; wrote = 0;
        }
        // A change noted for a tick that has not been flown yet (its ground is still coming) waits for the next save.
        let n = recorder?.rows.length ?? 0;
        while (n > wrote && n > 1 && recorder.rows[n - 1].tick >= tick) n--;
        if (n > wrote || wrote < 0) {
          const whole = wrote < 0 || open[1] >= PIECES, at = open[0] + open[1];
          if (!put(piece(id, kept, at), toBase64Url(encodeRows(recorder.rows.slice(whole ? 0 : wrote, n))))) return false;
          if (whole) { for (let i = 0; i < open[1]; i++) done.push(piece(id, kept, open[0] + i)); open = [at, 1]; } else open = [open[0], open[1] + 1];
          wrote = n;
        }
        if (leaving && marks.at(-1)?.[1] !== fingerprint) marks = [...marks, [tick, fingerprint]].slice(-MARKS);
        if (!put(KEY + id, JSON.stringify({ v: 2, parts: kept, open, sets: recorder?.sets ?? [], marks, last: { ...last, tick, fingerprint } }))) return false;
        for (const k of done) storage.removeItem(k);
        return true;
      } catch { return false; }
    },
    /** Squeeze what was written as it stood and move it to the database. Call it when there is time. */
    pack() {
      if (!storage || typeof CompressionStream === "undefined") return Promise.resolve();
      return packing ??= (async () => {
        for (const of = id; id === of && of && packed < kept; packed++) {
          const key = `${KEY}${of}.${packed}`, text = storage.getItem(key);
          if (!text?.startsWith("r.")) continue;
          const small = await through(fromBase64Url(text.slice(2)), new CompressionStream("gzip"));
          const moved = deep && await deep.put(`${of}.${packed}`, small).then(() => true, () => false);
          if (storage.getItem(key) !== text) continue;
          if (moved) storage.removeItem(key); else storage.setItem(key, "z." + toBase64Url(small));
        }
      })().finally(() => { packing = null; });
    },
    /** The `last` kept at exactly this instant, or null. */
    last(tick, fingerprint) {
      for (const flight of list()) { const l = read(KEY + flight)?.last; if (l?.tick === tick && l.fingerprint === fingerprint) return l; }
      return null;
    },
    /** Where the flight of an address with an instant in it (`hash`, #s=...) stood when it was kept here, { lat, lon }, or null: what is drawn is made there from the first. */
    spot(hash) { return hash?.length > 8 ? list().map((f) => read(KEY + f)?.last).find((l) => l?.spot && l.link?.endsWith(hash))?.spot ?? null : null; },
    /**
     * The flight to go on with, for whoever comes back: the `last` of the one flown most recently that is not over, but a flight of
     * under a minute does not hide a longer one behind it (somebody pressed Fly and only then thought of the crossing). Null: none.
     */
    unfinished(hz = 120) {
      const all = list().map((f) => read(KEY + f)?.last).filter((l) => l?.link && !l.over).sort((a, b) => b.at - a.at);
      return all.find((l) => l.tick >= 60 * hz) ?? all[0] ?? null;
    },
    /**
     * The history of the flight that stood at `tick` with `fingerprint`: `{ parts, rows, sets }` as a Recorder has them, or
     * null. It is this flight's from now on; going on from an earlier instant of a flight is another flight, and the first stays as it is.
     */
    async find(tick, fingerprint) {
      if (!storage) return null;
      for (const flight of list()) {
        const h = read(KEY + flight), newest = h?.last?.tick === tick && h.last.fingerprint === fingerprint;
        if (h?.v !== 2 || !(newest || h.marks?.some(([t, f]) => t === tick && f === fingerprint))) continue;
        if (!h.parts && !h.open[1]) { if (newest) { this.begin(); id = flight; marks = h.marks; } return null; }   // only its instant was ever here
        const parts = []; let rows = [], ended = false;
        for (let i = 0; i <= h.parts && !ended; i++) {
          let bytes = [];
          if (i === h.parts) for (let k = 0; k < h.open[1]; k++) bytes.push(fromBase64Url(storage.getItem(piece(flight, i, h.open[0] + k)) ?? ""));
          else {
            const text = storage.getItem(`${KEY}${flight}.${i}`);
            let b = text === null ? null : fromBase64Url(text.slice(2));
            if (text === null || text.startsWith("z.")) {
              if (text === null) b = await deep?.get(`${flight}.${i}`).catch(() => null);
              b &&= await through(b, new DecompressionStream("gzip")).catch(() => null);
            }
            bytes = [b];
          }
          const read = bytes.map((b) => b && decodeRows(b));
          if (!read.every(Boolean)) return null;
          const part = read.flat();
          // Up to this instant and no further: the part it falls in is the open one again.
          ended = i === h.parts || part.at(-1).tick >= tick;
          if (ended) rows = part.filter((r) => r.tick < tick || r.tick === 0); else parts.push(bytes[0]);
        }
        // (The open part is written again whole at the next save: a part that has just filled may be the open one again.)
        if (newest || (!h.last && h.marks.at(-1)[0] === tick)) { id = flight; kept = packed = parts.length; marks = h.marks; open = kept === h.parts ? h.open : [0, 0]; wrote = -1; } else this.begin();
        return { parts, rows, sets: h.sets.filter((s) => s.tick <= tick) };
      }
      return null;
    },
  };
}
