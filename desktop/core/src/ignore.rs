//! The user's ignore rules (Settings → Sync), for every account: names that are never synced, in either direction.
//! A rule is a name, not a path: "*.tmp", "node_modules/", "build-?". `*` is any run of characters, `?` one
//! character, a trailing "/" means folders only. Matching ignores case and Unicode form.

use regex::Regex;
use serde_json::Value;
use unicode_normalization::UnicodeNormalization;

/// The rule as stored, or None when it is not one (empty, a path, too long, or one that would leave out everything).
pub fn clean_rule(raw: &Value) -> Option<String> {
    let s = raw.as_str()?;
    clean_rule_str(s)
}

/// [`clean_rule`] for a string.
pub fn clean_rule_str(raw: &str) -> Option<String> {
    let r: String = raw.trim().nfc().collect();
    let body = r.strip_suffix('/').unwrap_or(&r);
    if body.is_empty()
        || body.encode_utf16().count() > 200
        || body.contains(['/', '\\', '\0'])
        || body == "."
        || body == ".."
    {
        return None;
    }
    // "*", "*?": every name
    if body.contains('*') && body.chars().all(|c| c == '*' || c == '?') {
        return None;
    }
    Some(r)
}

/// The stored rules that are valid, without repeats, at most 200.
pub fn clean_rules(raw: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    if let Some(a) = raw.as_array() {
        for x in a {
            if let Some(r) = clean_rule(x)
                && !out.contains(&r)
                && out.len() < 200
            {
                out.push(r);
            }
        }
    }
    out
}

struct Compiled {
    rule: String,
    dir_only: bool,
    re: Regex,
}

/// Compiled rules.
pub struct Rules {
    pub list: Vec<String>,
    res: Vec<Compiled>,
}

impl Rules {
    pub fn new(list: &[String]) -> Rules {
        let res = list
            .iter()
            .filter_map(|r| {
                let dir_only = r.ends_with('/');
                let body = if dir_only { &r[..r.len() - 1] } else { &r[..] };
                let mut src = String::from("(?is)^");
                for c in body.chars() {
                    match c {
                        '*' => src.push_str(".*"),
                        '?' => src.push('.'),
                        c => src.push_str(&regex::escape(&c.to_string())),
                    }
                }
                src.push('$');
                Regex::new(&src).ok().map(|re| Compiled {
                    rule: r.clone(),
                    dir_only,
                    re,
                })
            })
            .collect();
        Rules {
            list: list.to_vec(),
            res,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.res.is_empty()
    }

    /// The rule that leaves out an item called `name` (`dir`: a folder), or None.
    pub fn matches(&self, name: &str, dir: bool) -> Option<&str> {
        if self.res.is_empty() {
            return None;
        }
        let n: String = name.nfc().collect();
        self.res
            .iter()
            .find(|x| (!x.dir_only || dir) && x.re.is_match(&n))
            .map(|x| x.rule.as_str())
    }

    /// For a path from the file watcher, kind unknown: is it inside an ignored folder, or a file the rules leave out?
    pub fn covers(&self, rel: &str) -> bool {
        if self.res.is_empty() || rel.is_empty() {
            return false;
        }
        let parts: Vec<&str> = rel.split('/').collect();
        for p in &parts[..parts.len() - 1] {
            if self.matches(p, true).is_some() {
                return true;
            }
        }
        self.matches(parts[parts.len() - 1], false).is_some()
    }
}

/// Same as `Rules::new` (named like the TypeScript original).
pub fn compile_rules(list: &[String]) -> Rules {
    Rules::new(list)
}
