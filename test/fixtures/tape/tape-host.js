// Tape's host (instantiate and the method list), bundled unmodified from github.com/ivarvong/tape at 5c36a87abed3ad996a3e35f85f752a4f2a411b80.
// See tape-LICENSE.txt. Regenerate with tape/build.sh; do not edit.

// tape/host/log.ts
var cellText = (c) => {
  if (typeof c === "string") return c;
  if (c instanceof ArrayBuffer) return new Uint8Array(c).join(",");
  return c instanceof Uint8Array ? c.join(",") : String(c);
};
var STATUS = ["ok", "timeout", "unreachable", "rejected", "skew"];
var isHead = (e) => "build" in e;
var isSql = (e) => "q" in e;
var isCall = (e) => "call" in e;
var isFetch = (e) => "fetch" in e;
var isSecret = (e) => "secret" in e;
var isNow = (e) => "now" in e;
var isRandom = (e) => "random" in e;
var isWake = (e) => "wake" in e;
var utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var enc = new TextEncoder();
var pack = (b) => {
  try {
    return utf8.decode(b);
  } catch {
    return { bytes: [...b] };
  }
};
var unpack = (v) => typeof v === "string" ? Uint8Array.from(enc.encode(v)) : Uint8Array.from(v.bytes);
var hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");
var clockUs = () => Math.round((performance.timeOrigin + performance.now()) * 1e3);
var begin = (from, name) => ({
  trace: from?.trace ?? hex(16),
  span: hex(8),
  parent: from?.parent ?? null,
  name,
  at: Date.now(),
  at_us: clockUs()
});

// tape/host/call.ts
var TimedOut = class extends Error {
};
var REAL_TIMERS = {
  set: (f, ms) => {
    const timer = setTimeout(f, ms);
    return () => {
      clearTimeout(timer);
    };
  },
  clear: (cancel) => {
    if (typeof cancel === "function") Reflect.apply(cancel, void 0, []);
  }
};
var Pending = class extends Error {
  to;
  send;
  within;
  method;
  fingerprint;
  once;
  constructor(p) {
    super(`a call to ${p.to} is waiting for its reply`);
    this.to = p.to;
    this.send = p.send;
    this.within = p.within;
    this.method = p.method;
    this.fingerprint = p.fingerprint;
    this.once = p.once;
  }
};
var HTTP_LIMITS = { body: 64 * 1024, reply: 1024 * 1024, headers: 32, head: 16384 };
var FetchPending = class extends Error {
  request;
  /** the entry as it is logged, without its outcome: every secret value the run read written out of it */
  logged;
  constructor(request, logged) {
    super(`a fetch of ${logged.fetch} is waiting for its reply`);
    this.request = request;
    this.logged = logged;
  }
};
var enc2 = new TextEncoder();
var NONE = new Uint8Array(0);
var isStatus = (s) => s === "ok" || s === "rejected" || s === "skew" || s === "unreachable";
var Late = class extends Error {
};
var isCut = (err) => typeof err === "object" && err !== null && "cut" in err && Boolean(err.cut);
var messageOf = (err) => typeof err === "object" && err !== null && "message" in err ? String(err.message) : String(err);
function answered(reply) {
  if (reply instanceof Uint8Array || reply instanceof ArrayBuffer) return ["ok", new Uint8Array(reply)];
  const status = typeof reply === "object" && reply !== null && "status" in reply ? reply.status : void 0;
  if (typeof status !== "string" || !isStatus(status))
    return ["skew", enc2.encode("the service answered with neither bytes nor { status, body }")];
  const body = typeof reply === "object" && reply !== null && "body" in reply ? reply.body : void 0;
  return [status, body instanceof Uint8Array || body instanceof ArrayBuffer ? new Uint8Array(body) : NONE];
}
var TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
var OWN_REQUEST = /^(host|content-length|transfer-encoding|connection|keep-alive|upgrade|te|trailer|expect|proxy-.*|idempotency-key|forwarded|x-forwarded-.*|x-real-ip|true-client-ip|cf-.*)$/;
function refusalOf(r) {
  if (!TOKEN.test(r.method) || r.method === "CONNECT" || r.method === "TRACE")
    return `${r.method.slice(0, 32)} is not a method a program may send`;
  let url;
  try {
    url = new URL(r.url);
  } catch {
    return "the URL does not parse";
  }
  if (url.protocol !== "https:") return "only https URLs are fetched";
  if (url.username !== "" || url.password !== "") return "a URL with a user or a password is not fetched";
  const bodiless = r.method === "GET" || r.method === "HEAD";
  if (!bodiless && r.key === null)
    return `a ${r.method} carries key: Some(\u2026), sent as Idempotency-Key, so a request sent again after a Timeout can be told for a repeat`;
  if (r.key !== null && (r.key.length === 0 || r.key.length > 255 || /[^ -~]/.test(r.key)))
    return "a key is 1 to 255 printable ASCII characters";
  if (bodiless && r.body.length > 0) return `a ${r.method} has no body`;
  if (r.body.length > HTTP_LIMITS.body) return `a request's body is at most ${HTTP_LIMITS.body} bytes`;
  if (r.headers.length > HTTP_LIMITS.headers) return `a request has at most ${HTTP_LIMITS.headers} headers`;
  let size = 0;
  for (const [name, value] of r.headers) {
    size += name.length + value.length;
    if (!TOKEN.test(name) || name.length > 64) return `invalid header name ${JSON.stringify(name.slice(0, 64))}`;
    if (/[^\t -~]/.test(value) || value.length > 4096) return `invalid header value for ${name}`;
    if (OWN_REQUEST.test(name.toLowerCase())) return `${name.toLowerCase()} is the host's to set`;
  }
  if (size > HTTP_LIMITS.head) return `a request has at most ${HTTP_LIMITS.head} bytes of headers`;
  return null;
}
function replyWire(status, headers, body) {
  const line = (t) => t.replaceAll(/[\r\n]/g, " ");
  const head = enc2.encode(`${status}
${headers.map(([n, v]) => `${line(n.toLowerCase())}:${line(v)}
`).join("")}
`);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}
async function performFetch(c, p, trace, left, hold2) {
  const began = Date.now(), beganUs = clockUs();
  const entry = (status, reply) => ({
    ...p.logged,
    status,
    reply: pack(reply),
    sent: began,
    took: Date.now() - began,
    sent_us: beganUs,
    took_us: clockUs() - beganUs
  });
  const refused = refusalOf(p.request);
  if (refused !== null) return entry("rejected", enc2.encode(refused));
  if (!c.http) return entry("unreachable", enc2.encode("this host makes no HTTP requests"));
  const budget = Math.min(p.logged.within, left);
  if (budget <= 0) return entry("timeout", NONE);
  const stop = new AbortController();
  let timer = null;
  const client = c.http;
  try {
    const sent = Promise.resolve().then(() => client(p.request, { withinMs: budget, signal: stop.signal, trace }));
    sent.catch(() => {
    });
    const tooLate = new Promise((_, no) => {
      timer = c.timers.set(() => {
        no(new Late());
      }, budget);
    });
    const got = await Promise.race([sent, tooLate]);
    if ("refused" in got) return entry("rejected", enc2.encode(got.refused));
    if (got.body.length > HTTP_LIMITS.reply)
      return entry("rejected", enc2.encode(`a reply's body is at most ${HTTP_LIMITS.reply} bytes`));
    return entry("ok", hold2(replyWire(got.status, got.headers, got.body)));
  } catch (err) {
    stop.abort();
    if (isCut(err)) throw err;
    return entry("timeout", NONE);
  } finally {
    c.timers.clear(timer);
  }
}
async function perform(c, p, trace, left) {
  const began = Date.now(), beganUs = clockUs();
  const entry = (status, reply) => ({
    call: p.to,
    method: p.method,
    send: pack(p.send),
    within: p.within,
    ...p.once === void 0 ? {} : { once: p.once },
    status,
    reply: pack(reply),
    sent: began,
    took: Date.now() - began,
    sent_us: beganUs,
    took_us: clockUs() - beganUs
  });
  const service = c.services[p.to];
  const budget = Math.min(p.within, left);
  if (!service) return entry("unreachable", NONE);
  if (budget <= 0) return entry("timeout", NONE);
  if (p.once !== void 0 && c.name === null)
    throw new Error(
      `this program sends commands (call ... once:); pass instantiate a name for this object, so its keys cannot collide with another caller's`
    );
  const stop = new AbortController();
  const key = p.once === void 0 ? null : `${c.name}/${p.method}/${p.once}`;
  const options = { method: p.method, fingerprint: p.fingerprint, key, withinMs: budget, signal: stop.signal, trace };
  let timer = null;
  try {
    const sent = Promise.resolve().then(() => service(p.send, options));
    sent.catch(() => {
    });
    const tooLate = new Promise((_, no) => {
      timer = c.timers.set(() => {
        no(new Late());
      }, budget);
    });
    return entry(...answered(await Promise.race([sent, tooLate])));
  } catch (err) {
    stop.abort();
    if (isCut(err)) throw err;
    return entry("timeout", err instanceof Late || err instanceof TimedOut ? NONE : enc2.encode(messageOf(err)));
  } finally {
    c.timers.clear(timer);
  }
}

// tape/host/failure.ts
var CODES = {
  SQLITE_BUSY: "busy",
  SQLITE_LOCKED: "locked",
  SQLITE_IOERR: "io",
  SQLITE_FULL: "full",
  SQLITE_NOMEM: "nomem",
  SQLITE_CANTOPEN: "cantopen",
  SQLITE_PROTOCOL: "protocol"
};
var isKind = (v) => v === "busy" || v === "locked" || v === "io" || v === "full" || v === "nomem" || v === "cantopen" || v === "protocol" || v === "network" || v === "reset" || v === "internal";
var messageOf2 = (err) => err instanceof Error ? err.message : typeof err === "string" ? err : "";
function storageKind(err) {
  if (typeof err === "object" && err !== null) {
    if ("kind" in err && isKind(err.kind)) return err.kind;
    if ("code" in err && typeof err.code === "string") {
      const named2 = CODES[err.code];
      if (named2 !== void 0) return named2;
    }
  }
  const message = messageOf2(err);
  const token = message.split(":")[0]?.trim() ?? "";
  const named = CODES[token];
  if (named !== void 0) return named;
  if (message.startsWith("Network connection lost")) return "network";
  if (message.includes("Durable Object") && (message.includes("storage") || message.includes("reset"))) return "reset";
  if (message.toLowerCase().includes("internal error")) return "internal";
  return null;
}
var transientBetween = (err) => storageKind(err) !== null;

// tape/host/secrets.ts
var SECRET_NAME = /^[a-z0-9_-]{1,64}$/;
var enc3 = new TextEncoder();
var MARK = enc3.encode("\0tape-secret:");
function startsAt(b, part, i) {
  if (i + part.length > b.length) return false;
  for (let j = 0; j < part.length; j++) if (b[i + j] !== part[j]) return false;
  return true;
}
function indexOf(b, part, from) {
  const [first] = part;
  if (first === void 0) return -1;
  for (let i = b.indexOf(first, from); i >= 0; i = b.indexOf(first, i + 1)) if (startsAt(b, part, i)) return i;
  return -1;
}
function replaced(b, values) {
  const order = values.filter((v) => v.value.length > 0).toSorted((x, y) => y.value.length - x.value.length);
  const out = [];
  const at = (i2) => order.find((v) => startsAt(b, v.value, i2));
  let i = 0;
  while (i < b.length) {
    const hit = at(i);
    if (hit) {
      out.push(...hit.by);
      i += hit.value.length;
    } else out.push(b[i++] ?? 0);
  }
  return Uint8Array.from(out);
}
var anyIn = (b, read) => read.some((r) => indexOf(b, r.value, 0) >= 0);
function redacted(b, read) {
  if (read.length === 0 || !anyIn(b, read)) return b;
  return replaced(
    b,
    read.map((r) => ({ value: r.value, by: enc3.encode(`[secret ${r.name}]`) }))
  );
}
var redactedText = (t, read) => read.length === 0 ? t : new TextDecoder().decode(redacted(enc3.encode(t), read));
function hold(b, read) {
  if (read.length === 0 || !anyIn(b, read) && indexOf(b, MARK, 0) < 0) return b;
  return replaced(b, [
    { value: MARK, by: Uint8Array.from([...MARK, 126]) },
    ...read.map((r, i) => ({ value: r.value, by: enc3.encode(`\0tape-secret:${i};`) }))
  ]);
}
function release(b, read) {
  if (indexOf(b, MARK, 0) < 0) return b;
  const out = [];
  let i = 0;
  for (let at = indexOf(b, MARK, 0); at >= 0; at = indexOf(b, MARK, i)) {
    out.push(...b.subarray(i, at));
    const after = at + MARK.length;
    if (b[after] === 126) {
      out.push(...MARK);
      i = after + 1;
      continue;
    }
    const end = b.indexOf(59, after);
    const n = end < 0 ? -1 : Number(new TextDecoder().decode(b.subarray(after, end)));
    const r = Number.isInteger(n) && n >= 0 ? read[n] : void 0;
    if (!r) return null;
    out.push(...r.value);
    i = end + 1;
  }
  out.push(...b.subarray(i));
  return Uint8Array.from(out);
}

// tape/host/memory.ts
var utf82 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var enc4 = new TextEncoder();
var seen = /* @__PURE__ */ new WeakMap();
function views(m) {
  const buffer = m.memory.buffer;
  const had = seen.get(m.memory);
  if (had !== void 0 && had.buffer === buffer) return had;
  const made = { buffer, d: new DataView(buffer), u: new Uint8Array(buffer) };
  seen.set(m.memory, made);
  return made;
}
var view = (m) => views(m).d;
function setInt64(d, o, x) {
  d.setInt32(o, x | 0, true);
  d.setInt32(o + 4, Math.floor(x / 4294967296), true);
}
var copyOut = (m, ptr, len) => new Uint8Array(m.memory.buffer.slice(ptr, ptr + len));
var textAt = (m, ptr, len) => utf82.decode(copyOut(m, ptr, len));
var floatOf = (m, ptr, len) => floatOfBytes(views(m).u.subarray(ptr, ptr + len));
var floatOfBytes = (b) => {
  if (b.some((x) => x > 127)) return NaN;
  const text = utf82.decode(b);
  return JSON_NUMBER.test(text) ? Number(text) : NaN;
};
var JSON_NUMBER = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;
function copyIn(m, data) {
  const at = m.alloc(data.length);
  new Uint8Array(m.memory.buffer, at, data.length).set(data);
  return at;
}
function block(m, text) {
  const b = enc4.encode(text);
  const at = m.alloc(4 + b.length);
  view(m).setUint32(at, b.length, true);
  new Uint8Array(m.memory.buffer, at + 4, b.length).set(b);
  return at;
}
function replyBlock(m, status, reply) {
  const at = m.alloc(8 + reply.length);
  const d = view(m);
  d.setUint32(at, status, true);
  d.setUint32(at + 4, reply.length, true);
  new Uint8Array(m.memory.buffer, at + 8, reply.length).set(reply);
  return at;
}
function answerAt(m, h) {
  const d = view(m);
  return copyOut(m, d.getUint32(h, true), d.getUint32(h + 4, true));
}
function frameAt(m, h) {
  const d = view(m);
  const at = d.getUint32(h, true), len = d.getUint32(h + 4, true);
  if (len < 8) return copyOut(m, at, len);
  const head = len - 8, body = d.getUint32(at + head, true), size = d.getUint32(at + head + 4, true);
  const u = views(m).u;
  if (body + size > u.length)
    throw new Error(`the answer's body is at ${body}, ${size} bytes, past the module's memory (a compiler bug)`);
  const out = new Uint8Array(head + size);
  out.set(u.subarray(at, at + head));
  out.set(u.subarray(body, body + size), head);
  return out;
}
function writeFlags(m, decls, values, now) {
  const d = view(m);
  for (const [n, v] of Object.entries(values)) {
    const f = decls.find((x) => x.name === n);
    if (!f) throw new Error(`no flag ${n}; the program declares: ${decls.map((x) => x.name).join(", ") || "none"}`);
    const fits = f.type === "Bool" ? typeof v === "boolean" : Number.isSafeInteger(v);
    if (!fits)
      throw new Error(
        `flag ${n} is ${f.type === "Bool" ? "true or false" : "a whole number"}, not ${JSON.stringify(v)}`
      );
    setInt64(d, f.at, typeof v === "boolean" ? v ? 1 : 0 : v);
    now[n] = v;
  }
}
var int = (v) => {
  if (typeof v === "number" && Number.isSafeInteger(v)) return v;
  if (typeof v === "bigint" && v >= -(2n ** 53n) && v <= 2n ** 53n) return Number(v);
  throw new Error(`sql: ${cellText(v)} is not an integer within \xB12^53`);
};
var SHORT = 64;
function textParam(u, at, n) {
  if (n <= SHORT) {
    let s = "";
    let i = 0;
    for (; i < n; i++) {
      const b = u[at + i] ?? 128;
      if (b > 127) break;
      s += String.fromCodePoint(b);
    }
    if (i === n) return s;
  }
  return utf82.decode(new Uint8Array(u.buffer, at, n));
}
function readParams(m, q, ptr) {
  const { d, u } = views(m);
  const kinds = q.params;
  const out = [];
  for (let k = 0; k < kinds.length; k++) {
    const o = ptr + 16 * k;
    const kind = kinds[k] ?? "";
    if (kind <= "Z" && d.getInt32(o + 8, true) === 0) {
      out.push(null);
      continue;
    }
    if (kind === "t" || kind === "T") {
      out.push(textParam(u, d.getUint32(o, true), d.getUint32(o + 4, true)));
      continue;
    }
    if (kind === "f" || kind === "F") {
      out.push(d.getFloat64(o, true));
      continue;
    }
    const x = d.getInt32(o + 4, true) * 4294967296 + d.getUint32(o, true);
    if (!Number.isSafeInteger(x)) throw new RangeError("sql: parameter outside \xB12^53");
    out.push(x);
  }
  return out;
}
var isText = (kind) => kind === "t" || kind === "T";
var isOption = (kind) => kind !== void 0 && kind <= "Z";
var cellSize = (kind, cell) => (isText(kind) ? 4 + 3 * cellText(cell).length : 8) + (isOption(kind) ? 8 : 0);
function rowsSize(q, row, rows) {
  let size = 8;
  for (const r of rows) {
    if (r.length !== row.length)
      throw new Error(`sql: query returns ${r.length} columns, the row type has ${row.length}: ${q.sql}`);
    size += r.reduce((n, cell, c) => n + cellSize(row[c], cell), 0);
  }
  return size;
}
function writeText(d, mem, o, v) {
  const n = v.length;
  let i = 0;
  for (; i < n; i++) {
    const ch = v.codePointAt(i) ?? 128;
    if (ch > 127) break;
    mem[o + 4 + i] = ch;
  }
  const rest = i < n ? enc4.encodeInto(v.slice(i), mem.subarray(o + 4 + i, o + 4 + 3 * n)).written : 0;
  d.setUint32(o, i + rest, true);
  return 4 + i + rest;
}
function writeCell(d, mem, o, v, kind, states, wrong) {
  const flag = isOption(kind) ? 8 : 0;
  if (flag > 0) setInt64(d, o, v === null ? 0 : 1);
  if (flag > 0 && v === null) return flag;
  if (kind === "e" || kind === "E") {
    const i = typeof v === "string" && states ? states.indexOf(v) : -1;
    if (i < 0)
      throw wrong(
        `one of ${(states ?? []).map((x) => JSON.stringify(x)).join(", ")}`,
        typeof v === "string" ? JSON.stringify(v) : v === null ? "NULL" : cellText(v)
      );
    setInt64(d, o + flag, i);
    return flag + 8;
  }
  if (isText(kind)) {
    if (typeof v !== "string") throw wrong("text", v === null ? "NULL" : typeof v);
    return flag + writeText(d, mem, o + flag, v);
  }
  if (kind === "f" || kind === "F") {
    if (typeof v !== "number" || !Number.isFinite(v))
      throw wrong("a finite number", typeof v === "number" ? String(v) : v === null ? "NULL" : typeof v);
    d.setFloat64(o + flag, v, true);
    return flag + 8;
  }
  if (v === null || typeof v === "string") throw wrong("an integer", v === null ? "NULL" : "text");
  setInt64(d, o + flag, int(v));
  return flag + 8;
}
function writeRows(m, q, rows) {
  const row = q.row ?? "";
  const ptr = m.alloc(rowsSize(q, row, rows));
  const { d, u } = views(m);
  d.setUint32(ptr, rows.length, true);
  let c = 0;
  const wrong = (should, is) => new Error(`sql: column ${q.columns?.[c]} should be ${should} but is ${is}: ${q.sql}`);
  let o = ptr + 8;
  for (const r of rows)
    for (c = 0; c < r.length; c++) o += writeCell(d, u, o, r[c] ?? null, row[c], q.states?.[c], wrong);
  return ptr;
}

// tape/host/schema.ts
var direct = (f) => f();
var columns = (sql) => new Set(
  sql.exec(
    "SELECT m.name || '.' || p.name AS c FROM sqlite_master m, pragma_table_info(m.name) p WHERE m.type = 'table' AND substr(m.name, 1, 1) <> '_' AND m.name NOT LIKE 'sqlite%' AND m.name <> 'schema_migrations'"
  ).toArray().map((r) => cellText(r["c"]))
);
var removedBy = (before, after) => [...before].filter((c) => !after.has(c));
var removalError = (m, gone) => `migration ${m.n} "${m.name}" removes ${gone.join(", ")}, which a version still running may read or write; mark it \`contract\` (migration ${m.n} "${m.name}" contract { \u2026 }) so it waits until those versions are retired`;
var savepoint = (sql) => (f) => {
  sql.exec("SAVEPOINT tape_migrate");
  try {
    const r = f();
    sql.exec("RELEASE tape_migrate");
    return r;
  } catch (e) {
    sql.exec("ROLLBACK TO tape_migrate");
    sql.exec("RELEASE tape_migrate");
    throw e;
  }
};
function runOne(sql, m) {
  const began = Date.now();
  const before = columns(sql);
  for (const st of m.statements) sql.exec(st);
  const removed = removedBy(before, columns(sql));
  if (removed.length > 0 && !m.contract) throw new Error(removalError(m, removed));
  sql.exec("INSERT INTO schema_migrations VALUES (?1, ?2, ?3, ?4)", m.n, m.name, m.hash, Date.now());
  const { name, hash, contract, statements } = m;
  const took = { ms: Date.now() - began };
  return { migrate: m.n, name, hash, contract, statements, ...removed.length > 0 ? { removed } : {}, ...took };
}
function migrate(sql, chain, { transaction = savepoint(sql) } = {}) {
  sql.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL, applied_at INTEGER NOT NULL)"
  );
  const done = sql.exec("SELECT version, name, hash FROM schema_migrations ORDER BY version").toArray();
  done.forEach((d, i) => {
    const mine = chain[i];
    const hash = cellText(d["hash"]);
    if (!mine || mine.n === d["version"] && mine.hash === hash) return;
    throw new Error(
      `migration ${cellText(d["version"])} "${cellText(d["name"])}" diverged: it ran with hash ${hash.slice(0, 12)}, this program's is ${mine.hash.slice(0, 12)}. Applied migrations are append-only: add a new one instead of editing it.`
    );
  });
  return transaction(() => chain.slice(done.length).map((m) => runOne(sql, m)));
}
var MACHINE_PREFIX = "_tape_machine_";
var sqlText = (v) => `'${String(v).replaceAll("'", "''")}'`;
function machineTriggers(machines) {
  return machines.flatMap((m) => {
    const t = `"${m.table}"`;
    const c = `"${m.column}"`;
    const name = `${MACHINE_PREFIX}${m.table}_${m.column}`;
    const starts = m.starts ?? [m.start];
    const start = starts.map((v) => `NEW.${c} IS ${sqlText(v)}`).join(" OR ");
    const moves = m.moves.map(([from, to]) => `(OLD.${c} IS ${sqlText(from)} AND NEW.${c} IS ${sqlText(to)})`).join(" OR ") || "0";
    return [
      `CREATE TRIGGER "${name}_start" BEFORE INSERT ON ${t} WHEN NOT (${start}) BEGIN SELECT RAISE(ABORT, ${sqlText(`machine ${m.table}.${m.column}: a row starts in ${starts.join(" or ")}`)}); END`,
      `CREATE TRIGGER "${name}_move" BEFORE UPDATE OF ${c} ON ${t} WHEN OLD.${c} IS NOT NEW.${c} AND NOT (${moves}) BEGIN SELECT RAISE(ABORT, ${sqlText(`machine ${m.table}.${m.column}: that move is not declared (${m.moves.map(([a, b]) => `${a} -> ${b}`).join(", ")})`)}); END`
    ];
  });
}
var machineTriggersIn = (sql) => sql.exec(
  `SELECT name FROM sqlite_master WHERE type = 'trigger' AND substr(name, 1, ${MACHINE_PREFIX.length}) = '${MACHINE_PREFIX}' ORDER BY name`
).toArray().map((r) => cellText(r["name"]));
function dropMachines(sql) {
  for (const n of machineTriggersIn(sql)) sql.exec(`DROP TRIGGER IF EXISTS "${n}"`);
}
function installMachines(sql, machines) {
  dropMachines(sql);
  const statements = machineTriggers(machines);
  for (const st of statements) sql.exec(st);
  return statements;
}

// tape/host/run.ts
var enc5 = new TextEncoder();
var utf83 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
var TRAPS = {
  1: "out of memory",
  2: "reduction budget exceeded",
  3: "index out of bounds",
  4: "division by zero",
  5: "a value was read after its memory was released (a compiler bug)",
  6: "integer overflow",
  7: "shift amount outside 0 to 63",
  8: "float not finite",
  9: "recursion too deep"
};
function functionNames(module) {
  const out = /* @__PURE__ */ new Map();
  const [s] = WebAssembly.Module.customSections(module, "name");
  if (!s) return out;
  const b = new Uint8Array(s);
  let i = 0;
  const u = () => {
    let n = 0, shift = 0;
    for (; ; ) {
      const c = b[i++];
      if (c === void 0) return n;
      n += (c & 127) * 2 ** shift;
      shift += 7;
      if (c < 128) return n;
    }
  };
  const text = () => {
    const n = u();
    const t = new TextDecoder().decode(b.subarray(i, i + n));
    i += n;
    return t;
  };
  while (i < b.length) {
    const sub = b[i++];
    const size = u();
    const end = i + size;
    if (sub === 1)
      for (let n = u(); n > 0; n--) {
        const index = u();
        out.set(index, text());
      }
    i = end;
  }
  return out;
}
function stopped(L, why, err) {
  if (why === 9) {
    const name = (L.names().get(globalOf(L, "deepest")) ?? "a recursive function").replace(/\[.*$/, "");
    return `trap 9: ${TRAPS[9]} in ${name} (${globalOf(L, "depth")} units)`;
  }
  if (why) return `trap ${why}: ${TRAPS[why]}`;
  const engine = err instanceof RangeError || err instanceof Error && err.cause instanceof RangeError;
  if (engine) return `trap 9: ${TRAPS[9]}: the engine's stack ran out first`;
  return err instanceof Error ? err.message : String(err);
}
var MAX_WAKE_MS = 30 * 24 * 3600 * 1e3;
function section(module, n) {
  const [s] = WebAssembly.Module.customSections(module, n);
  return s ? JSON.parse(new TextDecoder().decode(s)) : [];
}
function stepVersionOf(module) {
  try {
    const v = section(module, "step_version");
    return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}
function listed(module, n) {
  const all = section(module, n);
  return Array.isArray(all) ? all : [];
}
var Undo = class extends Error {
  out;
  constructor(out) {
    super("rollback");
    this.out = out;
  }
};
var sqlOf = (L) => L.o.sql ?? fail("this module was linked without a database");
function fail(message) {
  throw new Error(message);
}
var globalOf = (L, name) => {
  const g = L.raw[name];
  return g instanceof WebAssembly.Global ? Number(g.value) : 0;
};
function effect(L, is, same, asked, run) {
  const e = L.effects[L.pos];
  if (e !== void 0) {
    if (!is(e) || !same(e))
      throw new Error(
        `replay diverged at effect ${L.pos}: the program asked for ${asked()}, the recording has ${JSON.stringify(e)}`
      );
    L.pos++;
    return e;
  }
  if (!L.live)
    throw new Error(`replay diverged at effect ${L.pos}: the program asked for ${asked()}, the recording has nothing`);
  const made = run();
  L.effects.push(made);
  L.pos++;
  return made;
}
function sqlCall(L, id, ptr, mode) {
  const q = L.Q[id] ?? fail(`no query ${id}`);
  const p = readParams(L.mem, q, ptr);
  const exec = () => {
    const db = sqlOf(L), cur = db.exec(q.run ?? q.sql, ...p), rows = cur.raw().toArray();
    if (mode !== 0) return cur.rowsWritten > 0 ? { rows, r: rows.length } : { rows };
    if (cur.changes !== void 0) return { r: cur.changes };
    const [[changed] = []] = db.exec("SELECT changes()").raw().toArray();
    return { r: Number(changed ?? 0) };
  };
  const answer = (e2) => mode === 0 ? e2.r ?? 0 : writeRows(L.mem, q, e2.rows ?? []);
  if (L.live && !L.o.log) return answer(exec());
  const same = () => JSON.stringify(p);
  const e = effect(
    L,
    isSql,
    (x) => x.q === id && JSON.stringify(x.p) === same(),
    () => `query ${id} ${same()}`,
    () => ({ q: id, p, ...exec() })
  );
  L.o.trace?.push({
    sql: id,
    p,
    ...mode === 0 ? { r: e.r } : { rows: e.rows },
    ...e.undone ? { undone: true } : {}
  });
  return answer(e);
}
function callOut(L, remote, id, ptr, len, within, once) {
  const c = L.C[id] ?? fail(`no call ${id}`);
  const to = L.remotes[remote] ?? fail(`no remote ${remote}`);
  const send = copyOut(L.mem, ptr, len);
  const same = JSON.stringify(pack(send));
  const matches = (e2) => e2.call === to && e2.method === c.method && e2.within === within && (!c.keyed || e2.once === once) && JSON.stringify(e2.send) === same;
  const e = effect(
    L,
    isCall,
    matches,
    () => `a call to ${to}.${c.method} within ${within} ms`,
    () => {
      throw new Pending({
        to,
        send,
        within,
        method: c.method,
        fingerprint: c.fingerprint,
        ...c.keyed ? { once } : {}
      });
    }
  );
  L.o.trace?.push({ call: to, method: c.method, within, status: e.status });
  return replyBlock(L.mem, STATUS.indexOf(e.status), unpack(e.reply));
}
var lenient = new TextDecoder("utf-8", { fatal: false, ignoreBOM: true });
var NO_SECRET = 4294967295;
function secretOf(L, ptr, len) {
  const name = lenient.decode(copyOut(L.mem, ptr, len));
  const store = L.o.secrets;
  let value = null;
  const read = () => {
    const got2 = SECRET_NAME.test(name) ? store?.read(name) ?? null : null;
    value = got2?.value ?? null;
    return { secret: name, version: got2?.version ?? null };
  };
  const e = effect(
    L,
    isSecret,
    (x) => x.secret === name,
    () => `the secret ${name}`,
    read
  );
  if (e.version !== null && value === null) {
    value = store?.at(name, e.version) ?? null;
    if (value === null)
      throw new Error(
        `the secret ${name} at version ${e.version}, which this run read, is no longer held (it was deleted or replaced since): the run cannot be run again from its log`
      );
  }
  L.o.trace?.push({ secret: e.secret, version: e.version });
  if (value === null) {
    const at2 = L.mem.alloc(4);
    new DataView(L.mem.memory.buffer).setUint32(at2, NO_SECRET, true);
    return at2;
  }
  const got = value;
  if (!L.read.some((r) => r.name === name && r.value.length === got.length && r.value.every((b, i) => b === got[i])))
    L.read.push({ name, value: got });
  const at = L.mem.alloc(4 + got.length);
  new DataView(L.mem.memory.buffer).setUint32(at, got.length, true);
  new Uint8Array(L.mem.memory.buffer, at + 4, got.length).set(got);
  return at;
}
function fetchRequest(text, body) {
  const v = JSON.parse(text);
  const o = typeof v === "object" && v !== null ? v : {};
  const str = (k) => {
    const x = Reflect.get(o, k);
    return typeof x === "string" ? x : "";
  };
  const key = Reflect.get(o, "key");
  const list = Reflect.get(o, "headers");
  const headers = (Array.isArray(list) ? list : []).flatMap(
    (h) => Array.isArray(h) && typeof h[0] === "string" && typeof h[1] === "string" ? [[h[0].toLowerCase(), h[1]]] : []
  );
  return { method: str("method"), url: str("url"), headers, body, key: typeof key === "string" ? key : null };
}
function httpOut(L, rp, rn, bp, bn, within) {
  const request = fetchRequest(lenient.decode(copyOut(L.mem, rp, rn)), copyOut(L.mem, bp, bn));
  const read = [...L.read];
  const logged = {
    fetch: redactedText(request.url, read),
    method: request.method,
    headers: request.headers.map(([name, v]) => ({ name, value: redactedText(v, read) })),
    body: pack(redacted(request.body, read)),
    within,
    ...request.key === null ? {} : { key: redactedText(request.key, read) }
  };
  const same = JSON.stringify([logged.fetch, logged.method, logged.headers, logged.body, logged.key ?? null]);
  const e = effect(
    L,
    isFetch,
    (x) => x.within === within && JSON.stringify([x.fetch, x.method, x.headers, x.body, x.key ?? null]) === same,
    () => `a ${request.method} of ${logged.fetch} within ${within} ms`,
    () => {
      throw new FetchPending(request, logged);
    }
  );
  L.o.trace?.push({ fetch: e.fetch, method: e.method, within: e.within, status: e.status });
  const reply = e.status === "ok" ? release(unpack(e.reply), read) : unpack(e.reply);
  if (reply === null)
    throw new Error("this fetch reply holds a secret the run did not read: the log was not made by this run");
  return replyBlock(L.mem, STATUS.indexOf(e.status), reply);
}
function member(L, family, index) {
  if (!Number.isSafeInteger(index) || index < 0) throw new Error(`member: index ${index} is not a whole number from 0`);
  const name = `${L.families[family]}-${index}`;
  const at = L.remotes.indexOf(name);
  return at >= 0 ? at : L.remotes.push(name) - 1;
}
function allocated(heap, size) {
  const frames = [...(new Error().stack ?? "").matchAll(/at (.+?) \(wasm:\/\//g)].map((m) => m[1] ?? "").map((n) => n.replace(/^.*\./, n.includes("[") ? n : "$&")).filter((n) => n !== "alloc");
  const own = frames.filter((n) => n !== "reserve" && !n.startsWith("&"));
  const fn = own[0] ?? "(host)";
  const k = frames[0] === "reserve" ? `${fn} (Buf growth)` : fn;
  const row = heap.by.get(k) ?? { fn: k, bytes: 0, count: 0, from: /* @__PURE__ */ new Map() };
  heap.by.set(k, row);
  const bytes = size + 7 & -8;
  row.bytes += bytes;
  row.count++;
  heap.total += bytes;
  const caller = own[1] ?? "(host)";
  row.from.set(caller, (row.from.get(caller) ?? 0) + bytes);
}
function randomBits(L) {
  if (L.o.random) return L.o.random();
  const [hi = 0, lo = 0] = crypto.getRandomValues(new Uint32Array(2));
  return (hi & 2097151) * 4294967296 + lo;
}
function ask(L, kind) {
  const logged = !(L.live && !L.o.log);
  if (kind === 0) {
    const e2 = logged ? effect(
      L,
      isNow,
      () => true,
      () => "the time",
      () => ({ now: Date.now() })
    ) : { now: Date.now() };
    if (logged) L.o.trace?.push(e2);
    return e2.now;
  }
  const fresh = () => ({ random: randomBits(L) });
  const e = logged ? effect(
    L,
    isRandom,
    () => true,
    () => "a random number",
    fresh
  ) : fresh();
  if (logged) L.o.trace?.push(e);
  return e.random;
}
function wake(L, key, after) {
  if (!Number.isSafeInteger(key)) throw new RangeError(`wake: key ${key} is not an integer within \xB12^53`);
  const ms = Math.min(Math.max(0, after), MAX_WAKE_MS);
  const set = () => {
    const e2 = { wake: key, after: ms, due: Date.now() + ms };
    if (L.live)
      sqlOf(L).exec(
        "INSERT INTO _wakes(key, due, trace, span) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET due = excluded.due, trace = excluded.trace, span = excluded.span, tries = 0",
        key,
        e2.due,
        L.span?.trace ?? null,
        L.span?.span ?? hex(8)
      );
    return e2;
  };
  const e = L.live && !L.o.log ? set() : effect(
    L,
    isWake,
    (x) => x.wake === key,
    () => `a timer with key ${key}`,
    set
  );
  L.o.trace?.push(e);
  return e.after;
}
function envOf(get) {
  const keyed = (remote, id, ptr, len, within, kptr, klen) => callOut(get(), remote, id, ptr, len, within, get().C[id]?.keyed ? textAt(get().mem, kptr, klen) : 0);
  return {
    sql: (id, ptr, mode) => sqlCall(get(), id, ptr, mode),
    call: (remote, id, ptr, len, within, once) => callOut(get(), remote, id, ptr, len, within, once),
    call_key: keyed,
    member: (family, index) => member(get(), family, index),
    ask: (kind) => ask(get(), kind),
    wake: (key, after) => wake(get(), key, after),
    secret: (ptr, len) => secretOf(get(), ptr, len),
    http: (rp, rn, bp, bn, within) => httpOut(get(), rp, rn, bp, bn, within),
    // a Float's text: the shortest digits that read back as it (ECMA-262 Number::toString), as interp/float.ts
    float_text: (x) => block(get().mem, String(x)),
    // a decimal number's nearest Float (ECMA-262 StringToNumber, correctly rounded), for parse_float; NaN for none
    float_of: (ptr, len) => floatOf(get().mem, ptr, len),
    allocated: (size) => {
      const { heap } = get().o;
      if (heap) allocated(heap, size);
    },
    trace: (site, what) => {
      const { o } = get();
      if (!o.trace) return;
      if (o.traceMost === null || o.trace.length < o.traceMost) o.trace.push({ site, what });
      else if (o.traceCut) o.traceCut.n++;
    }
  };
}
function startOf(L, given) {
  const fresh = () => ({
    build: L.BUILD,
    flags: { ...L.flagNow },
    ...L.target.method === void 0 || !given ? {} : { method: L.target.method, message: pack(given) },
    ...L.span
  });
  const head = effect(
    L,
    isHead,
    () => true,
    () => "the start of a request",
    fresh
  );
  if (!L.live) {
    const m = head.method === void 0 ? void 0 : L.M.find((x) => x.name === head.method);
    L.target = m ? { name: `serve_${m.name}`, params: m.params, method: m.name } : { name: "handle", params: L.E };
  }
  if (!given && head.message === void 0)
    throw new Error(
      "no request bytes were given, and this log does not hold them (only a method's log records its message)"
    );
  if (head.build !== L.BUILD)
    throw new Error(
      `this log was recorded by build ${head.build}; this module is build ${L.BUILD}. Replay it through the build that made it.`
    );
  if (!L.live) writeFlags(L.mem, L.F, head.flags, L.flagNow);
  return given ?? unpack(head.message ?? "");
}
function argsOf(L, bytes) {
  return L.target.params.flatMap((p) => {
    if (p.type === "View") return [copyIn(L.mem, bytes), bytes.length];
    if (p.type === "Remote") return [L.remotes.indexOf(p.name)];
    if (p.type === "Remotes") return [L.families.indexOf(p.name)];
    if (["Sql", "Clock", "Entropy", "Timer", "Secrets", "Http"].includes(p.type)) return [];
    throw new Error(
      `handle's parameter ${p.name} is a ${p.type}; the host can pass a View (the request), Sql, Remote, Remotes, Clock, Entropy, Timer, Secrets and Http`
    );
  });
}
function attempt(L, given) {
  L.pos = 0;
  L.read = [];
  const logged = !(L.live && !L.o.log);
  const bytes = logged ? startOf(L, given) : given ?? fail("no request bytes were given");
  if (L.o.trace && L.F.length > 0) L.o.trace.push({ flags: { ...L.flagNow } });
  const call = (name, args2) => {
    const f = L.raw[name];
    return typeof f === "function" ? f(...args2) : fail(`the module exports no function ${name}`);
  };
  call("reset", []);
  const floor = globalOf(L, "heap");
  if (!(L.target.name in L.raw))
    throw new Error(
      L.target.name === "handle" ? `this program has no handle function; it serves: ${L.M.map((m) => m.name).join(", ")}` : `no method ${L.target.name}`
    );
  L.remotes = L.target.params.filter((p) => p.type === "Remote").map((p) => p.name);
  L.families = L.target.params.filter((p) => p.type === "Remotes").map((p) => p.name);
  const args = argsOf(L, bytes);
  let h = 0;
  try {
    h = Number(call(L.target.name, args));
  } catch (err) {
    if (err instanceof Pending || err instanceof FetchPending) throw err;
    const [head] = L.effects;
    if (head && isHead(head) && L.live) noteUse(L, head, globalOf(L, "heap") - floor);
    const why = globalOf(L, "why");
    throw new Error(stopped(L, why, err), { cause: err });
  }
  return finished(L, bytes, h, floor);
}
var WRITE = /\b(INSERT|UPDATE|DELETE|REPLACE)\b/i;
function markUndone(L, effects) {
  if (!L.live) return;
  let from = 0;
  effects.forEach((e, i) => {
    if (isCall(e) || isFetch(e)) from = i + 1;
  });
  for (const e of effects.slice(from)) if (isSql(e) && WRITE.test(L.Q[e.q]?.sql ?? "") || isWake(e)) e.undone = true;
}
function noteUse(L, head, bytes) {
  head.bytes = bytes;
  head.steps = globalOf(L, "cost");
  if (L.stepVersion !== null) head.step_version = L.stepVersion;
}
function finished(L, bytes, h, floor) {
  L.used = globalOf(L, "heap") - floor;
  L.undone = globalOf(L, "undo") !== 0;
  const [head] = L.effects;
  if (head && isHead(head) && L.live) {
    noteUse(L, head, L.used);
    if (L.undone) head.undone = true;
  }
  const out = L.target.name === "handle" ? frameAt(L.mem, h) : answerAt(L.mem, h);
  const { target, undone } = L;
  L.o.observe?.({
    target: target.name,
    method: target.method ?? null,
    bytes,
    effects: structuredClone(L.effects),
    out,
    undone
  });
  if (undone) markUndone(L, L.effects);
  return out;
}
function handle(L, bytes) {
  if (L.live) {
    L.effects = [];
    L.target = { name: "handle", params: L.E };
    L.span = begin(null, L.o.name);
  }
  try {
    const out = attempt(L, bytes);
    if (L.live && L.effects.length > 0) L.o.sink?.(L.effects);
    if (L.undone && L.live) throw new Undo(out);
    return out;
  } catch (err) {
    const waits = err instanceof FetchPending ? `fetches ${err.logged.fetch}` : err instanceof Pending ? `calls ${err.to}` : null;
    throw waits === null ? err : new Error(`this handler ${waits}: use await app.run(bytes)`, { cause: err });
  }
}
function stretch(L, bytes, mine, to, me, o) {
  try {
    return o.transaction(() => {
      [L.effects, L.target, L.span] = [mine, to, me];
      try {
        const out = attempt(L, bytes);
        if (L.undone) throw new Undo(out);
        o.done(out);
        return { out };
      } catch (err) {
        if (err instanceof Pending || err instanceof FetchPending) return { pending: err };
        throw err;
      }
    });
  } catch (err) {
    if (err instanceof Undo) return { out: err.out };
    if (!(err instanceof Pending || err instanceof FetchPending)) markUndone(L, mine);
    const [head] = mine;
    if (head && isHead(head)) timeTook(head, me);
    if (typeof err === "object" && err !== null && !("effects" in err && err.effects !== null && err.effects !== void 0))
      Object.assign(err, { effects: mine });
    throw err;
  }
}
function timeTook(head, me) {
  head.took = Date.now() - me.at;
  if (me.at_us !== void 0) head.took_us = clockUs() - me.at_us;
}
function runLogged(L, bytes, options = {}) {
  const { transaction = direct, deadlineMs = Infinity, method = null, done = () => {
  }, trace: from = null } = options;
  const mine = [];
  const me = begin(from, L.o.name);
  const end = Date.now() + deadlineMs;
  const to = method ? { name: `serve_${method.name}`, params: method.params, method: method.name } : { name: "handle", params: L.E };
  const caller = { services: L.o.services, name: L.o.name, timers: L.o.timers, http: L.o.http };
  const next = async () => {
    const s = stretch(L, bytes, mine, to, me, { transaction, done });
    if ("out" in s) {
      const [head] = mine;
      if (head && isHead(head)) timeTook(head, me);
      if (mine.length > 0) L.o.sink?.(mine);
      return { out: s.out, effects: mine };
    }
    const parent = { trace: me.trace, parent: me.span }, left = end - Date.now();
    if (s.pending instanceof FetchPending) {
      const read = [...L.read];
      mine.push(await performFetch(caller, s.pending, parent, left, (reply) => hold(reply, read)));
    } else mine.push(await perform(caller, s.pending, parent, left));
    return next();
  };
  return next();
}
var answerOf = (out) => ({
  status: out[0] === 48 ? "ok" : out[0] === 49 ? "rejected" : "skew",
  body: out.subarray(1)
});
function storedReply(L, key, method, message) {
  const [seen2] = sqlOf(L).exec("SELECT status, body, message FROM _calls WHERE key = ?1", key).raw().toArray();
  if (!seen2) return null;
  const [status, body, before] = seen2;
  if (typeof before === "string" && before !== message)
    return {
      status: "skew",
      body: enc5.encode(
        `the key ${key} was used before for another ${method} message (${before.length > 200 ? `${before.slice(0, 200)}\u2026` : before}); a key names one command, so this one (${message.length > 200 ? message.slice(0, 200) + "\u2026" : message}) did not run (the first may have)`
      )
    };
  if (cellText(status) === PENDING) return { claim: cellText(body) };
  return { status: cellText(status), body: enc5.encode(cellText(body)) };
}
var PENDING = "pending";
var RUNNING = /* @__PURE__ */ new Map();
async function serve(L, req, bytes, { transaction = direct } = {}) {
  const { method, fingerprint, key = null } = req;
  const m = L.M.find((x) => x.name === method);
  const skew = (text) => ({ status: "skew", body: enc5.encode(text) });
  if (!m) return skew(`no method ${method} here; this build serves: ${L.M.map((x) => x.name).join(", ") || "nothing"}`);
  if (m.fingerprint !== fingerprint)
    return skew(`${method} is defined differently on the two sides (caller ${fingerprint}, callee ${m.fingerprint})`);
  if (key === null) return runServed(L, m, req, bytes, transaction, null);
  const message = utf83.decode(bytes);
  const stored = storedReply(L, key, method, message);
  if (stored && "status" in stored) return stored;
  const held = stored ? RUNNING.get(`${key}\0${stored.claim}`) : void 0;
  if (held) return waitFor(L, held, req, bytes, transaction);
  const claim = hex(8), id = `${key}\0${claim}`;
  const running = runServed(L, m, req, bytes, transaction, { key, claim, message });
  running.catch(() => {
  });
  RUNNING.set(id, running);
  try {
    return await running;
  } finally {
    RUNNING.delete(id);
  }
}
async function waitFor(L, held, req, bytes, transaction) {
  const { key = null, withinMs = Infinity } = req;
  const busy = {
    status: "unreachable",
    body: enc5.encode(`the key ${key} is being run by an earlier send that has not finished; send it again`)
  };
  let timer = null;
  const late = new Promise((ok) => {
    if (Number.isFinite(withinMs))
      timer = L.o.timers.set(() => {
        ok(busy);
      }, withinMs);
  });
  try {
    const first = await Promise.race([held, late]);
    return first === busy ? busy : { status: first.status, body: first.body };
  } catch {
    return await serve(L, req, bytes, { transaction });
  } finally {
    L.o.timers.clear(timer);
  }
}
async function runServed(L, m, req, bytes, transaction, c) {
  const { withinMs = Infinity, trace = null } = req;
  const sql = sqlOf(L);
  const put = (status, body) => {
    if (c)
      sql.exec(
        "INSERT INTO _calls(key, status, body, message) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(key) DO UPDATE SET status = excluded.status, body = excluded.body, message = excluded.message",
        c.key,
        status,
        body,
        c.message
      );
  };
  const store = (out) => {
    const a = answerOf(out);
    put(a.status, utf83.decode(a.body));
  };
  let first = true;
  const claiming = (f) => transaction(() => {
    if (first && c) put(PENDING, c.claim);
    const r = f();
    first = false;
    return r;
  });
  const mine = "FROM _calls WHERE key = ?1 AND status = ?2 AND body = ?3";
  const clear = () => {
    try {
      if (c && sql.exec(`SELECT 1 ${mine}`, c.key, PENDING, c.claim).toArray().length > 0)
        transaction(() => sql.exec(`DELETE ${mine}`, c.key, PENDING, c.claim));
    } catch {
    }
  };
  try {
    const ran = await runLogged(L, new Uint8Array(bytes), {
      transaction: c ? claiming : transaction,
      deadlineMs: withinMs,
      method: m,
      done: store,
      trace
    });
    clear();
    return { ...answerOf(ran.out), effects: ran.effects };
  } catch (err) {
    if (!isCut2(err)) clear();
    throw err;
  }
}
var declaredIn = (module) => listed(module, "invariants");
function invariants(L, module, settled) {
  return declaredIn(module).flatMap((v) => {
    if (v.settled && !settled || (v.with?.length ?? 0) > 0) return [];
    const rows = sqlOf(L).exec(v.sql).toArray();
    return rows.length > 0 ? [{ name: v.name, settled: v.settled, rows: rows.slice(0, 5).map((r) => ({ ...r })) }] : [];
  });
}
var isCut2 = (err) => typeof err === "object" && err !== null && "cut" in err && Boolean(err.cut);
var transientError = (err) => transientBetween(err);
var WAKE_RETRY = { first: 1e3, most: 15 * 60 * 1e3 };
async function wakeDue(L, key, {
  transaction = direct,
  now = Date.now(),
  transient = transientError
} = {}) {
  const m = L.M.find((x) => x.name === "woken") ?? fail("this program exports no woken");
  const sql = sqlOf(L);
  const [row] = sql.exec("SELECT due, trace, span, tries FROM _wakes WHERE key = ?1", key).toArray();
  const due = Number(row?.["due"]);
  if (!row || due > now) return null;
  const span = cellText(row["span"]);
  const gone = () => {
    sql.exec("DELETE FROM _wakes WHERE key = ?1 AND span = ?2", key, span);
  };
  try {
    const trace = typeof row["trace"] === "string" ? { trace: row["trace"], parent: span } : null;
    const ran = await runLogged(L, enc5.encode(JSON.stringify({ key })), { transaction, method: m, done: gone, trace });
    if (L.undone) transaction(gone);
    const [head] = ran.effects;
    if (head && isHead(head)) head.woke = { key, due };
    return { key, ...answerOf(ran.out), effects: ran.effects };
  } catch (err) {
    if (isCut2(err)) throw err;
    if (transient(err)) {
      const tries = Number(row["tries"] ?? 0), wait = Math.min(WAKE_RETRY.first * 2 ** Math.min(tries, 30), WAKE_RETRY.most);
      try {
        transaction(
          () => sql.exec("UPDATE _wakes SET due = ?1, tries = tries + 1 WHERE key = ?2 AND span = ?3", now + wait, key, span)
        );
      } catch {
      }
    } else transaction(gone);
    throw err;
  }
}
function dueKeys(L, now) {
  if (!L.M.some((x) => x.name === "woken")) return [];
  const rows = sqlOf(L).exec("SELECT key FROM _wakes WHERE due <= ?1 ORDER BY due, key", now).toArray();
  return rows.map((r) => Number(r["key"]));
}
function nextDue(L) {
  if (!L.M.some((x) => x.name === "woken")) return null;
  const due = sqlOf(L).exec("SELECT min(due) AS due FROM _wakes").toArray()[0]?.["due"];
  return due === null || due === void 0 ? null : Number(due);
}
function linked(module, options) {
  const F = listed(module, "flags");
  const E = listed(module, "entry");
  const {
    sql,
    log = true,
    recorded = null,
    trace = null,
    traceMost = null,
    traceCut = null,
    services = {},
    name = null
  } = options;
  const { sink = null, heap = null, random = null, timers = REAL_TIMERS, observe = null } = options;
  const { secrets = null, http = null } = options;
  const holder = { L: null };
  let names = null;
  const raw = new WebAssembly.Instance(module, {
    env: envOf(() => holder.L ?? fail("the module called its host while it was being linked"))
  }).exports;
  const memory = raw["memory"];
  const alloc = raw["alloc"];
  if (!(memory instanceof WebAssembly.Memory) || typeof alloc !== "function")
    return fail("not a Tape module: it exports no memory or no alloc");
  const L = {
    Q: listed(module, "queries"),
    F,
    E,
    BUILD: String(section(module, "build")),
    C: listed(module, "calls"),
    M: listed(module, "methods"),
    o: {
      sql,
      log,
      recorded,
      trace,
      traceMost,
      traceCut,
      services,
      name,
      sink,
      heap,
      random,
      timers,
      observe,
      secrets,
      http
    },
    read: [],
    live: !recorded,
    mem: { memory, alloc: (size) => Number(alloc(size)) },
    raw,
    stepVersion: stepVersionOf(module),
    flagNow: Object.fromEntries(F.map((f) => [f.name, f.default])),
    names: () => names ??= functionNames(module),
    target: { name: "handle", params: E },
    remotes: [],
    families: [],
    span: null,
    used: 0,
    undone: false,
    effects: recorded ?? [],
    pos: 0
  };
  holder.L = L;
  return L;
}
function link(module, options = {}) {
  const L = linked(module, options);
  return {
    get bytesUsed() {
      return L.used;
    },
    get undone() {
      return L.undone;
    },
    get effects() {
      return L.effects;
    },
    get remotes() {
      return L.remotes;
    },
    get flagValues() {
      return { ...L.flagNow };
    },
    replayed: () => L.pos,
    exports: L.raw,
    build: L.BUILD,
    flags: L.F,
    setFlags: (values) => writeFlags(L.mem, L.F, values, L.flagNow),
    handle: (bytes) => handle(L, bytes),
    /** handle inside a transaction: f => ctx.storage.transactionSync(f). rollback(out) undoes the writes and still answers. */
    handleIn(transaction, bytes) {
      try {
        return transaction(() => handle(L, bytes));
      } catch (err) {
        if (err instanceof Undo) return err.out;
        markUndone(L, L.effects);
        throw err;
      }
    },
    runLogged: (bytes, o) => runLogged(L, bytes, o),
    run: async (bytes, o) => (await runLogged(L, bytes, o)).out,
    serve: (req, bytes, o) => serve(L, req, bytes, o),
    invariants: ({ settled = false } = {}) => invariants(L, module, settled),
    declared: () => declaredIn(module),
    due: (now = Date.now()) => dueKeys(L, now),
    next: () => nextDue(L),
    wake: (key, o) => wakeDue(L, key, o)
  };
}

// tape/host.ts
function ownTables(sql, module) {
  const methods = listed(module, "methods");
  if (methods.length > 0) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS _calls(key TEXT PRIMARY KEY, status TEXT NOT NULL, body TEXT NOT NULL, message TEXT)"
    );
    if (sql.exec("SELECT 1 FROM pragma_table_info('_calls') WHERE name = 'message'").toArray().length === 0)
      sql.exec("ALTER TABLE _calls ADD COLUMN message TEXT");
  }
  if (methods.some((m) => m.name === "woken")) {
    sql.exec(
      "CREATE TABLE IF NOT EXISTS _wakes(key INTEGER PRIMARY KEY, due INTEGER NOT NULL, trace TEXT, span TEXT NOT NULL, tries INTEGER NOT NULL DEFAULT 0)"
    );
    if (sql.exec("SELECT 1 FROM pragma_table_info('_wakes') WHERE name = 'tries'").toArray().length === 0)
      sql.exec("ALTER TABLE _wakes ADD COLUMN tries INTEGER NOT NULL DEFAULT 0");
  }
}
function prepare(sql, module, { migrations, machines }) {
  const own = machines === false || migrations === false && machines === void 0 ? null : machines ?? listed(module, "machines");
  if (own) dropMachines(sql);
  for (const s of listed(module, "schema")) sql.exec(s);
  const chain = migrations === false ? [] : migrations ?? listed(module, "migrations");
  const migrated = chain.length > 0 ? migrate(sql, chain) : [];
  if (own) installMachines(sql, own);
  ownTables(sql, module);
  return migrated;
}
function instantiate(module, options = {}) {
  const { sql, log, services, name, sink, random, timers, observe, secrets, http } = options;
  const migrated = sql ? prepare(sql, module, options) : [];
  const given = { sql, log, services, name, sink, random, timers, observe, secrets, http };
  const set = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== void 0));
  return Object.assign(link(module, set), { migrated });
}
export {
  instantiate,
  listed
};
