/**
 * How a long flight got here, kept on this device. A link carries a flight's saved state and, while it fits, its whole
 * log; past a minute or two of flying by hand it does not fit (web/state-url.js). Then the log is kept in the browser
 * beside the link: the page closed over Ohio and opened the next day goes on from the same tick, and can still replay the
 * flight from its first take-off. Nothing here is sent anywhere, and a link opened on another device goes on without it.
 *
 * What is kept is found again by the saved state itself: the tick and the fingerprint it was saved at. The recorder's
 * full parts (sim-host.js Recorder: 4,000 changes of the controls each) are written as they fill, gzipped, to the
 * browser's database where it has one, else to localStorage; the open part is written at once and as it stands when the page
 * is left, because a page that is closing cannot wait. An hour flown by hand at sixty changes a second is about 0.25 MB.
 */
import { encodeRows, decodeRows, toBase64Url, fromBase64Url } from "./state-url.js";

const KEY = "gradsim.flight.", LIST = KEY + "list", KEPT = 4, MARKS = 40;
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
  let id = null, kept = 0, packed = 0, marks = [], packing = null;
  const read = (k) => { try { return JSON.parse(storage?.getItem(k) ?? "null"); } catch { return null; } };
  /** The flights kept, the newest first. */
  const list = () => (read(LIST) ?? []).filter((x) => typeof x === "string");
  const length = (flight) => read(KEY + flight)?.marks?.at(-1)?.[0] ?? 0;
  function drop(flight) {
    for (let i = 0, n = read(KEY + flight)?.parts ?? 0; i < n; i++) storage.removeItem(`${KEY}${flight}.${i}`);
    storage.removeItem(`${KEY}${flight}.open`); storage.removeItem(KEY + flight); deep?.drop(flight).catch(() => {});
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
    begin() { id = null; kept = 0; packed = 0; marks = []; },
    /**
     * Keep the flight in `recorder`, all of it since its start, as it stands at `tick` with `fingerprint`. At once.
     * `leaving`: the open part too, and this instant to be found again by. False when it could not be kept.
     */
    save(recorder, tick, fingerprint, leaving = true) {
      if (!storage || !recorder.count) return false;
      try {
        if (!id) {
          id = tick.toString(36) + "-" + fingerprint;
          if (!put(LIST, JSON.stringify([id, ...list().filter((x) => x !== id)]))) return false;
          while (list().length > KEPT) drop(spare());
        }
        for (; kept < recorder.parts.length; kept++) if (!put(`${KEY}${id}.${kept}`, "r." + toBase64Url(recorder.parts[kept]))) return false;
        if (leaving) {
          if (!put(`${KEY}${id}.open`, toBase64Url(encodeRows(recorder.rows)))) return false;
          if (marks.at(-1)?.[1] !== fingerprint) marks = [...marks, [tick, fingerprint]].slice(-MARKS);
        }
        return put(KEY + id, JSON.stringify({ v: 1, parts: kept, sets: recorder.sets, marks }));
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
    /**
     * The history of the flight that stood at `tick` with `fingerprint`: `{ parts, rows, sets }` as a Recorder has them, or
     * null. It is this flight's from now on; going on from an earlier instant of a flight is another flight, and the first stays as it is.
     */
    async find(tick, fingerprint) {
      if (!storage) return null;
      for (const flight of list()) {
        const h = read(KEY + flight);
        if (h?.v !== 1 || !h.marks?.some(([t, f]) => t === tick && f === fingerprint)) continue;
        const parts = []; let rows = [], ended = false;
        for (let i = 0; i <= h.parts && !ended; i++) {
          const text = storage.getItem(`${KEY}${flight}.${i < h.parts ? i : "open"}`);
          let bytes = text === null ? null : fromBase64Url(i < h.parts ? text.slice(2) : text);
          if (i < h.parts && (text === null || text.startsWith("z."))) {
            if (text === null) bytes = await deep?.get(`${flight}.${i}`).catch(() => null);
            bytes &&= await through(bytes, new DecompressionStream("gzip")).catch(() => null);
          }
          const part = bytes && decodeRows(bytes);
          if (!part) return null;
          // Up to this instant and no further: the part it falls in is the open one again.
          ended = i === h.parts || part.at(-1).tick >= tick;
          if (ended) rows = part.filter((r) => r.tick < tick || r.tick === 0); else parts.push(bytes);
        }
        if (h.marks.at(-1)[0] === tick) { id = flight; kept = packed = parts.length; marks = h.marks; } else this.begin();
        return { parts, rows, sets: h.sets.filter((s) => s.tick <= tick) };
      }
      return null;
    },
  };
}
