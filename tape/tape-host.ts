// Runs Tape programs in-process, for local experiments. Tape itself is not vendored: point TAPE_DIR at a
// checkout of github.com/ivarvong/tape (Node 25 or newer runs its TypeScript directly).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const TAPE = process.env.TAPE_DIR;
if (!TAPE) throw new Error('set TAPE_DIR to a checkout of github.com/ivarvong/tape');
const from = (file: string) => import(pathToFileURL(join(TAPE, file)).href);
const [{ compile }, { checkQueries }, host, { nodeSql }, { std }] = await Promise.all([
  from('compiler.ts'), from('check.ts'), from('host.ts'), from('nodesql.ts'), from('std.ts'),
]);

const enc = new TextEncoder(), dec = new TextDecoder();

export type Answer = { status: number; body: string; steps: number; effects: number };

function build(path: string) {
  const built = compile([...std, { name: path.split('/').pop()!, text: readFileSync(path, 'utf8') }]);
  if (built.wasm === null) {
    throw new Error(built.errors.map((e: { line: number; code: string; message: string; hint?: string }) =>
      `${path}:${e.line}: ${e.code} ${e.message}${e.hint ? `\n  ${e.hint}` : ''}`).join('\n'));
  }
  const bad: string[] = checkQueries(built);
  if (bad.length > 0) throw new Error(bad.map(b => `${path}: SQL: ${b}`).join('\n'));
  return built;
}

/** A service: one program, one in-memory SQLite database, requests run one at a time in transactions. */
export function service(path: string) {
  const built = build(path);
  const db = nodeSql();
  const app = host.instantiate(new WebAssembly.Module(built.wasm), { sql: db, name: 'local' });
  return {
    wasmBytes: built.wasm.length as number,
    build: app.build as string,
    /** Send `METHOD /path` with an optional body; the answer, and what the run cost. */
    async request(method: string, path: string, body = ''): Promise<Answer> {
      const ran = await app.runLogged(enc.encode(`${method} ${path}\n${body}`), { transaction: (f: () => unknown) => db.transaction(f) });
      const a = host.responseOf(ran.out);
      const head = ran.effects.find(host.isHead);
      return { status: a.status, body: dec.decode(a.body), steps: head?.steps ?? 0, effects: ran.effects.length - 1 };
    },
    /** The program's declared invariants that do not hold now. */
    broken(): { name: string }[] { return app.invariants({ settled: true }); },
  };
}

/** A pure tool: a program whose exported methods take a record and answer a Result, with no capabilities. */
export function tool(path: string) {
  const built = build(path);
  const module = new WebAssembly.Module(built.wasm);
  // Tape's host runs every method inside a transaction, so even a tool with no capabilities needs a database.
  const db = nodeSql();
  const app = host.instantiate(module, { sql: db, name: 'local' });
  const methods: { name: string; fingerprint: string }[] = host.listed
    ? host.listed(module, 'methods') : JSON.parse(dec.decode(new Uint8Array(WebAssembly.Module.customSections(module, 'methods')[0]!)));
  return {
    wasmBytes: built.wasm.length as number,
    /** The compiled program, to compare with a copy the page ships. */
    wasm: built.wasm as Uint8Array,
    methods: methods.map(m => m.name),
    /** Call a method with a JSON-serialisable message. Ok carries the reply, Err the method's own error as its JSON text. */
    async call(name: string, message: unknown): Promise<{ ok: true; value: any } | { ok: false; error: string }> {
      const m = methods.find(x => x.name === name);
      if (!m) throw new Error(`no method ${name}`);
      const served = await app.serve({ method: m.name, fingerprint: m.fingerprint }, enc.encode(JSON.stringify(message)), { transaction: (f: () => unknown) => db.transaction(f) });
      const text = dec.decode(served.body);
      if (served.status === 'ok') return { ok: true, value: JSON.parse(text) };
      if (served.status === 'rejected') return { ok: false, error: text };
      throw new Error(`${name}: message refused (${served.status}): ${text}`);
    },
  };
}
