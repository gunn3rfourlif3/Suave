import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXPECTED_COLUMN_UPDATES, EXPECTED_GRANTS, PLATFORM_TABLES, Privilege } from './support/expected-grants';

/**
 * The migrations themselves, read as text: every table that carries
 * vendor_id gets RLS enabled AND forced, a tenant policy keyed on
 * app.current_vendor_id with a WITH CHECK, and its suave_app grant, all in
 * the migration that creates it (CLAUDE.md's first non-negotiable); and the
 * grants they add up to are exactly test/support/expected-grants.ts.
 *
 * Runs without a database, so a missing policy or a too-wide grant fails on
 * any machine before it reaches one. test/rls-isolation.spec.ts checks the
 * same against a migrated database.
 */
const DIR = join(__dirname, '..', 'src', 'common', 'database', 'migrations');
const files = readdirSync(DIR).filter((f) => /^\d+-.+\.ts$/.test(f)).sort();

/** The up() body only: down() drops and re-grants and would muddy every count. */
function upBody(src: string): string {
  const start = src.indexOf('async up(');
  const end = src.indexOf('async down(');
  return src.slice(start, end > start ? end : undefined);
}

/** String arrays the file declares (`tables = [...]`) or iterates inline, by name. */
function arrays(src: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const m of src.matchAll(/(?:readonly\s+)?(\w+)\s*=\s*\[([^\]]*)\]/g)) {
    const items = [...m[2].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]);
    if (items.length) out.set(m[1], items);
  }
  return out;
}

/**
 * Expands `for (const t of X) { ... "${t}" ... }` loops into one statement per
 * table, so templated and literal statements can be read the same way.
 */
function expand(body: string, decl: Map<string, string[]>): string {
  return body.replace(/for \(const (\w+) of ([^)]+)\) \{([\s\S]*?)\n    \}/g, (whole, v: string, expr: string, inner: string) => {
    const e = expr.trim();
    const list = e.startsWith('[')
      ? [...e.matchAll(/'([a-z_]+)'/g)].map((x) => x[1])
      : decl.get(e.replace(/^this\./, '')) ?? [];
    if (!list.length || !inner.includes(`\${${v}}`)) return whole;
    return list.map((t) => inner.split(`\${${v}}`).join(t)).join('\n');
  });
}

interface Parsed { file: string; text: string; created: Array<{ table: string; vendorScoped: boolean }> }

const parsed: Parsed[] = files.map((file) => {
  const src = readFileSync(join(DIR, file), 'utf8');
  // Each migration spells the tenant key once, as `ctx`; put it back where it is used.
  const ctx = src.match(/ctx = `([^`]+)`/)?.[1] ?? '';
  const text = expand(upBody(src), arrays(src)).split('${this.ctx}').join(ctx);
  const created = [...text.matchAll(/CREATE TABLE "(\w+)" \(([\s\S]*?)\n\s*\);/g)].map((m) => ({
    table: m[1],
    vendorScoped: /"vendor_id" uuid NOT NULL REFERENCES "vendors"/.test(m[2]),
  }));
  return { file, text, created };
});

function grantsFrom(text: string) {
  const table = new Map<string, Set<Privilege>>();
  const columns = new Map<string, Set<string>>();
  for (const m of text.matchAll(/GRANT ([A-Z, ]+?) ON ((?:"\w+"(?:, )?)+) TO suave_app/g)) {
    const privs = m[1].split(',').map((p) => p.trim()) as Privilege[];
    for (const t of [...m[2].matchAll(/"(\w+)"/g)].map((x) => x[1])) {
      const set = table.get(t) ?? new Set<Privilege>();
      privs.forEach((p) => set.add(p));
      table.set(t, set);
    }
  }
  for (const m of text.matchAll(/GRANT UPDATE \(([^)]+)\) ON "(\w+)" TO suave_app/g)) {
    const set = columns.get(m[2]) ?? new Set<string>();
    [...m[1].matchAll(/"(\w+)"/g)].forEach((x) => set.add(x[1]));
    columns.set(m[2], set);
  }
  return { table, columns };
}

describe('migrations: RLS and grants travel with their tables', () => {
  it('finds the migrations and the tables they create', () => {
    expect(files.length).toBeGreaterThanOrEqual(13);
    const all = parsed.flatMap((p) => p.created.map((c) => c.table));
    expect(all).toEqual(expect.arrayContaining(['vendors', 'ledger_entries', 'reservations', 'guests', 'ical_events']));
    expect(new Set(all).size).toBe(all.length);
  });

  for (const p of parsed) {
    for (const c of p.created) {
      if (!c.vendorScoped && c.table !== 'vendors') continue;
      const key = c.table === 'vendors' ? '"id"' : '"vendor_id"';
      it(`${c.table}: RLS enabled, forced and keyed on the vendor, in ${p.file}`, () => {
        expect(p.text).toContain(`ALTER TABLE "${c.table}" ENABLE ROW LEVEL SECURITY`);
        expect(p.text).toContain(`ALTER TABLE "${c.table}" FORCE ROW LEVEL SECURITY`);
        const policy = p.text.match(new RegExp(`CREATE POLICY "\\w+" ON "${c.table}"\\s+USING \\((.+?)\\) WITH CHECK \\((.+?)\\);`));
        expect(policy).not.toBeNull();
        expect(policy![1]).toContain(key);
        expect(policy![1]).toContain("current_setting('app.current_vendor_id', true)");
        // WITH CHECK the same as USING, so a row cannot be written into another vendor either.
        expect(policy![2]).toBe(policy![1]);
      });
    }
  }

  it('every table without vendor_id is a known platform table', () => {
    const unscoped = parsed.flatMap((p) => p.created).filter((c) => !c.vendorScoped && c.table !== 'vendors').map((c) => c.table);
    expect(unscoped.sort()).toEqual([...PLATFORM_TABLES].sort());
  });

  for (const p of parsed) {
    for (const c of p.created) {
      it(`${c.table}: granted in ${p.file}, exactly as expected-grants.ts says`, () => {
        expect(EXPECTED_GRANTS).toHaveProperty(c.table);
        const got = [...(grantsFrom(p.text).table.get(c.table) ?? [])].sort();
        expect(got).toEqual([...EXPECTED_GRANTS[c.table]].sort());
      });
    }
  }

  it('no later migration widens a table\'s grant', () => {
    for (const p of parsed) {
      const own = new Set(p.created.map((c) => c.table));
      const { table } = grantsFrom(p.text);
      for (const [t, privs] of table) {
        if (own.has(t)) continue;
        for (const priv of privs) expect(`${p.file}: ${priv} on ${t}`).toBe(`${p.file}: ${priv} on ${t} (not expected)`);
      }
    }
  });

  it('column-level UPDATEs are exactly the expected ones', () => {
    const cols = new Map<string, string[]>();
    for (const p of parsed) for (const [t, set] of grantsFrom(p.text).columns) cols.set(t, [...set].sort());
    expect(Object.fromEntries(cols)).toEqual(EXPECTED_COLUMN_UPDATES);
  });

  it('every table in expected-grants.ts is created by some migration', () => {
    const all = new Set(parsed.flatMap((p) => p.created.map((c) => c.table)));
    for (const t of Object.keys(EXPECTED_GRANTS)) expect(all.has(t) ? t : `${t} (never created)`).toBe(t);
  });

  it('every SECURITY DEFINER function pins its search_path', () => {
    for (const p of parsed) {
      for (const m of p.text.matchAll(/CREATE (?:OR REPLACE )?FUNCTION (\w+)\(([\s\S]*?)\$\$/g)) {
        if (!m[2].includes('SECURITY DEFINER')) continue;
        expect(`${p.file} ${m[1]}: ${m[2].includes('SET search_path = public') ? 'pinned' : 'NOT pinned'}`).toBe(`${p.file} ${m[1]}: pinned`);
      }
    }
  });

  it('the app role is created without the power to bypass RLS', () => {
    const initial = parsed[0].text + readFileSync(join(DIR, files[0]), 'utf8');
    expect(initial).toMatch(/NOBYPASSRLS/);
    expect(initial).not.toMatch(/suave_app[^;]*\bSUPERUSER\b/);
  });
});
