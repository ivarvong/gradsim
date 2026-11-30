// Compile one Tape program with std to a .wasm file. Usage: TAPE_DIR=… node compile.ts <program.tape> <out.wasm>
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const TAPE = process.env.TAPE_DIR;
if (!TAPE) throw new Error('set TAPE_DIR to a checkout of github.com/ivarvong/tape');
const from = (file: string) => import(pathToFileURL(join(TAPE, file)).href);
const [{ compile }, { std }] = await Promise.all([from('compiler.ts'), from('std.ts')]);
const [source, out] = process.argv.slice(2) as [string, string];
const built = compile([...std, { name: source.split('/').pop()!, text: readFileSync(source, 'utf8') }]);
if (built.wasm === null) {
  for (const e of built.errors) console.error(`${source}:${e.line}: ${e.code} ${e.message}`);
  process.exit(1);
}
writeFileSync(out, built.wasm);
console.log(`${source.split('/').pop()}: ${built.wasm.length} bytes of Wasm`);
