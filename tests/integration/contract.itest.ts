import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { sql } from './harness';

/**
 * Static adapter <-> RPC contract: every rpc('name', { p_... }) call in the
 * Supabase adapter must name an existing public function whose parameter names
 * cover the keys sent and whose required (no-default) parameters are all sent.
 * PostgREST resolves functions by these names, so a mismatch is a runtime 404
 * (PGRST202) that the demo-mode e2e suite can never see.
 */
const apiDir = path.resolve(import.meta.dirname, '../../apps/web/src/lib/api');
const files = [path.join(apiDir, 'supabase.ts'), ...readdirSync(path.join(apiDir, 'modules')).map((f) => path.join(apiDir, 'modules', f))];

interface Call { file: string; line: number; name: string; keys: string[] }

function extractCalls(): Call[] {
  const calls: Call[] = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    const pattern = /\brpc(?:<[^>]*(?:<[^>]*>[^>]*)*>)?\(\s*'([a-z0-9_]+)'/g;
    for (let match = pattern.exec(source); match; match = pattern.exec(source)) {
      // Argument text up to the matching close paren of the rpc( call.
      let depth = 0;
      let end = match.index + match[0].length;
      const open = source.indexOf('(', match.index);
      for (let i = open; i < source.length; i += 1) {
        if (source[i] === '(') depth += 1;
        if (source[i] === ')') { depth -= 1; if (depth === 0) { end = i; break; } }
      }
      const argText = source.slice(match.index + match[0].length, end);
      const keys = [...new Set([...argText.matchAll(/\b(p_[a-z0-9_]+)\s*:/g)].map((m) => m[1]!))];
      calls.push({ file: path.relative(apiDir, file), line: source.slice(0, match.index).split('\n').length, name: match[1]!, keys });
    }
  }
  return calls;
}

interface Signature { args: string[]; required: string[] }
function signatures(): Map<string, Signature[]> {
  const rows = sql(`
    select p.proname || '|' || coalesce(array_to_string(p.proargnames[1:p.pronargs], ','), '') || '|' || p.pronargs || '|' || p.pronargdefaults
    from pg_proc p where p.pronamespace = 'public'::regnamespace`).split('\n').filter(Boolean);
  const map = new Map<string, Signature[]>();
  for (const row of rows) {
    const [name, argList, nargs, ndefaults] = row.split('|') as [string, string, string, string];
    const args = argList ? argList.split(',') : [];
    const required = args.slice(0, Number(nargs) - Number(ndefaults));
    map.set(name, [...(map.get(name) ?? []), { args, required }]);
  }
  return map;
}

describe('adapter <-> RPC signatures', () => {
  const calls = extractCalls();
  const sigs = signatures();

  it('finds the adapter calls', () => {
    expect(calls.length).toBeGreaterThan(120);
  });

  it('every rpc call matches a function signature and is executable by authenticated or anon', () => {
    const problems: string[] = [];
    for (const call of calls) {
      const candidates = sigs.get(call.name);
      if (!candidates) { problems.push(`${call.file}:${call.line} ${call.name}: function does not exist`); continue; }
      const ok = candidates.some((sig) => call.keys.every((k) => sig.args.includes(k)) && sig.required.every((r) => call.keys.includes(r)));
      if (!ok) {
        problems.push(`${call.file}:${call.line} ${call.name}(${call.keys.join(', ')}) vs ${candidates.map((s) => `(${s.args.join(', ')}; required ${s.required.join(', ') || '-'})`).join(' | ')}`);
        continue;
      }
      const grantee = sql(`select string_agg(r, ',') from unnest(array['authenticated','anon']) r
        where exists (select 1 from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname = '${call.name}'
                      and has_function_privilege(r, p.oid, 'execute'))`);
      if (!grantee) problems.push(`${call.file}:${call.line} ${call.name}: not executable by authenticated/anon`);
    }
    expect(problems).toEqual([]);
  });
});
