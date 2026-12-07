// The user's ignore rules (Settings → Sync), for every account: names that are never synced, in either direction.
// A rule is a name, not a path: "*.tmp", "node_modules/", "build-?". `*` is any run of characters, `?` one character,
// a trailing "/" means folders only. Matching ignores case and Unicode form. No Electron here (tests import it).

/** The rule as stored, or null when it is not one (empty, a path, too long, or one that would leave out everything). */
export function cleanRule(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const r = raw.trim().normalize('NFC');
  const body = r.endsWith('/') ? r.slice(0, -1) : r;
  if (!body || body.length > 200 || /[/\\\0]/.test(body) || body === '.' || body === '..') return null;
  if (/^[*?]*\*[*?]*$/.test(body)) return null; // "*", "*?": every name
  return r;
}

/** The stored rules that are valid, without repeats, at most 200. */
export function cleanRules(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const x of raw) {
    const r = cleanRule(x);
    if (r && !out.includes(r) && out.length < 200) out.push(r);
  }
  return out;
}

export interface Rules {
  list: string[];
  /** The rule that leaves out an item called `name` (`dir`: a folder), or null. */
  match(name: string, dir: boolean): string | null;
  /** For a path from the file watcher, kind unknown: is it inside an ignored folder, or a file the rules leave out? */
  covers(rel: string): boolean;
}

export function compileRules(list: string[]): Rules {
  const res = list.map((r) => {
    const dirOnly = r.endsWith('/');
    const body = dirOnly ? r.slice(0, -1) : r;
    const src = [...body].map((c) => (c === '*' ? '.*' : c === '?' ? '.' : c.replace(/[.+^${}()|[\]\\]/g, '\\$&'))).join('');
    return { r, dirOnly, re: new RegExp(`^${src}$`, 'is') };
  });
  const match = (name: string, dir: boolean) => {
    if (!res.length) return null;
    const n = name.normalize('NFC');
    for (const x of res) if ((!x.dirOnly || dir) && x.re.test(n)) return x.r;
    return null;
  };
  return {
    list,
    match,
    covers(rel) {
      if (!res.length || !rel) return false;
      const parts = rel.split('/');
      for (let i = 0; i < parts.length - 1; i++) if (match(parts[i], true)) return true;
      return match(parts[parts.length - 1], false) !== null;
    },
  };
}
