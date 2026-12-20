//! Rebuildable dev-artifact scanner — READ-ONLY.
//!
//! Walks a project tree (or a whole home) and reports build/dependency
//! directories that can be **regenerated from source** across common stacks:
//! Rust `target/`, Node `node_modules/`, Python `__pycache__`/`.venv`,
//! Gradle/Java `build`/`.gradle`, Xcode `DerivedData`, CocoaPods `Pods/`,
//! Flutter `.dart_tool/`, Terraform `.terraform/`, Lean `.lake/`, graphify
//! `graphify-out/`, PyInstaller `build/`, and C/C++ build trees from CMake,
//! Meson, autotools, waf or plain make (`build`, `build_*`, `build-asan`, `obj`, … —
//! any name), and so on.
//!
//! Safety invariant: a directory is only flagged when it is unambiguously an
//! artifact (e.g. `node_modules`), its parent holds a matching project manifest
//! (e.g. `target/` next to `Cargo.toml`), and/or its own contents prove what it
//! is (`.venv` holds `pyvenv.cfg`) — so we never flag a hand-authored folder
//! that merely happens to be named `build` or `dist`. C/C++ build trees are
//! matched by content alone: a `CMakeCache.txt` / Meson `meson-info.json` /
//! autotools `config.status` naming a DIFFERENT, still-existing source tree, or
//! pure Makefile output whose every object's source is still in the project.
//! Recognized artifact dirs are NOT descended into (their contents are counted
//! once, as a unit). Symlinks are never followed.

use std::path::{Path, PathBuf};

use serde::Serialize;
use tabibu_engine::CancelToken;

/// One rebuildable artifact directory.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct DevArtifact {
    pub path: PathBuf,
    /// Stable kind id, e.g. `"rust-target"`, `"node-modules"`.
    pub kind: &'static str,
    pub size_bytes: u64,
    /// How to regenerate it, shown to the user.
    pub rebuild: &'static str,
}

struct Rule {
    /// Exact directory name to match.
    name: &'static str,
    kind: &'static str,
    rebuild: &'static str,
    /// If non-empty, the artifact's PARENT must contain at least one of these
    /// files (a project manifest) — the guard against false positives for
    /// generic names like `build`/`dist`/`target`.
    markers: &'static [&'static str],
    /// If non-empty, the artifact dir ITSELF must contain at least one of these
    /// — proof of what it holds (a venv's `pyvenv.cfg`, graphify's `graph.json`).
    inner: &'static [&'static str],
}

const RULES: &[Rule] = &[
    Rule {
        name: "node_modules",
        kind: "node-modules",
        rebuild: "npm/yarn/pnpm install",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: "target",
        kind: "rust-target",
        rebuild: "cargo build",
        markers: &["Cargo.toml"],
        inner: &[],
    },
    Rule {
        name: "target",
        kind: "maven-target",
        rebuild: "mvn package",
        markers: &["pom.xml"],
        inner: &[],
    },
    Rule {
        name: ".next",
        kind: "next-build",
        rebuild: "next build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".nuxt",
        kind: "nuxt-build",
        rebuild: "nuxt build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".svelte-kit",
        kind: "sveltekit-build",
        rebuild: "vite build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".turbo",
        kind: "turbo-cache",
        rebuild: "regenerated on build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".parcel-cache",
        kind: "parcel-cache",
        rebuild: "regenerated on build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: "dist",
        kind: "dist",
        rebuild: "your build step",
        markers: &["package.json", "pyproject.toml", "setup.py"],
        inner: &[],
    },
    Rule {
        name: "build",
        kind: "build-output",
        rebuild: "your build step",
        markers: &[
            "package.json",
            "build.gradle",
            "build.gradle.kts",
            // No CMakeLists.txt here: a CMake build tree is recognized by its own
            // CMakeCache.txt (any name) in `native_build`, never by name alone.
            "pubspec.yaml",
            "pom.xml",
        ],
        inner: &[],
    },
    Rule {
        name: "__pycache__",
        kind: "python-cache",
        rebuild: "regenerated on run",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".pytest_cache",
        kind: "pytest-cache",
        rebuild: "regenerated on test",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".mypy_cache",
        kind: "mypy-cache",
        rebuild: "regenerated on check",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".ruff_cache",
        kind: "ruff-cache",
        rebuild: "regenerated on lint",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".gradle",
        kind: "gradle-cache",
        rebuild: "gradle build",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".dart_tool",
        kind: "dart-tool",
        rebuild: "dart/flutter pub get",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: "Pods",
        kind: "cocoapods",
        rebuild: "pod install",
        markers: &["Podfile"],
        inner: &[],
    },
    Rule {
        name: ".venv",
        kind: "python-venv",
        rebuild: "recreate the venv",
        markers: &[],
        // PEP 405: a real virtualenv holds pyvenv.cfg; a hand-named "venv" doesn't.
        inner: &["pyvenv.cfg"],
    },
    Rule {
        name: "venv",
        kind: "python-venv",
        rebuild: "recreate the venv",
        markers: &[],
        // PEP 405: a real virtualenv holds pyvenv.cfg; a hand-named "venv" doesn't.
        inner: &["pyvenv.cfg"],
    },
    Rule {
        name: ".terraform",
        kind: "terraform",
        rebuild: "terraform init",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: "DerivedData",
        kind: "xcode-derived",
        rebuild: "Xcode rebuild",
        markers: &[],
        inner: &[],
    },
    Rule {
        name: ".lake",
        kind: "lean-lake",
        rebuild: "lake build",
        markers: &["lakefile.lean", "lakefile.toml"],
        inner: &[],
    },
    Rule {
        // Pre-2024 Lake kept dependencies here instead of `.lake/packages`.
        name: "lake-packages",
        kind: "lean-lake",
        rebuild: "lake build",
        markers: &["lakefile.lean", "lakefile.toml"],
        inner: &[],
    },
    Rule {
        name: "graphify-out",
        kind: "graphify-out",
        rebuild: "re-run graphify (re-extraction spends LLM tokens)",
        markers: &[],
        inner: &["graph.json"],
    },
];

/// Scan each root for rebuildable artifact directories, largest first.
///
/// `home` scopes the exclusions (below); pass the user's home directory. Roots
/// are canonicalized so the denylist check sees absolute paths.
#[must_use]
pub fn scan(roots: &[PathBuf], home: &Path, cancel: &CancelToken) -> Vec<DevArtifact> {
    let mut out = Vec::new();
    for root in roots {
        // Make the root absolute (lexically — no symlink resolution, so returned
        // paths aren't rewritten) so `denylist::denied`, which rejects relative
        // paths, judges children correctly. Fall back to the root as given.
        let root = std::path::absolute(root).unwrap_or_else(|_| root.clone());
        walk(&root, home, cancel, &mut out);
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.size_bytes));
    out
}

/// Directories the scan must never descend into or flag: the user's `~/Library`
/// (app/OS-managed data — its `node_modules`/caches belong to installed apps,
/// not to source projects, and `tabibu-junk` handles Library caches), the
/// top-level `~/.dotdir`s, and the engine denylist's user-data trees — EXCEPT
/// `~/Documents` and `~/Desktop`, where developers commonly keep projects (those
/// we scan; `reclaim` permits recognized rebuildable artifacts there). The other
/// protected trees (Pictures, Movies, Music, Mail, iCloud, …) hold no build
/// output and are huge, so skipping them is both safer and much faster.
fn excluded(path: &Path, home: &Path) -> bool {
    if path == home.join("Library") || is_home_dotdir(path, home) {
        return true;
    }
    // Lexical is enough here: the walk reports on-disk names and never follows
    // symlinks; reclaim re-judges every pick with the resolving `denied`.
    if tabibu_engine::denylist::denied_lexical(path, home).is_some() {
        return !path.starts_with(home.join("Documents"))
            && !path.starts_with(home.join("Desktop"));
    }
    false
}

/// A hidden directory directly under home (`~/.vscode`, `~/.npm`, `~/.nvm`,
/// `~/.gradle`, `~/.cache`, …) — tool/app-managed state, not a source project,
/// and its `node_modules`/caches belong to those tools. A project's OWN deeper
/// dot-dirs (`~/code/app/.venv`, `.next`) are unaffected — only the top level
/// of home is pruned, and an explicit `scan <that dir>` still descends it.
fn is_home_dotdir(path: &Path, home: &Path) -> bool {
    path.parent() == Some(home)
        && path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with('.'))
}

/// Match a directory `name` against the ruleset, given its `parent` (for the
/// manifest-marker check). `None` if it isn't a recognized artifact.
fn rule_for(name: &str, parent: &Path) -> Option<&'static Rule> {
    RULES.iter().find(|r| {
        r.name == name
            && (r.markers.is_empty() || r.markers.iter().any(|m| parent.join(m).exists()))
            && (r.inner.is_empty() || r.inner.iter().any(|m| parent.join(name).join(m).exists()))
    })
}

/// A build tree proven regenerable by its CONTENT, whatever it is named:
/// CMake / Meson / autotools out-of-source trees ([`recorded_build`]), plain
/// Makefile output ([`make_build`]) and PyInstaller work dirs. `makefile` is the
/// PARENT's Makefile (parsed once per directory) and `specs` the parent's
/// `*.spec` stems — both from the listing the walk already read.
fn verified_build(
    dir: &Path,
    name: &str,
    makefile: Option<&Makefile>,
    specs: &[String],
) -> Option<(&'static str, &'static str)> {
    if let Some(hit) = recorded_build(dir) {
        return Some(hit);
    }
    if name == "build" && !specs.is_empty() && pyinstaller_build(dir, specs) {
        return Some(("pyinstaller-build", "pyinstaller <app>.spec"));
    }
    makefile
        .is_some_and(|mk| make_build(dir, name, mk))
        .then_some(("make-build", "make"))
}

/// PyInstaller's default workpath: `build/<app>/Analysis-00.toc` beside
/// `<app>.spec`. Every entry of `build/` must be such a work dir (Finder's
/// `.DS_Store` aside) — anything else kept there is not PyInstaller's.
fn pyinstaller_build(dir: &Path, specs: &[String]) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    entries.into_iter().all(|e| {
        e.is_ok_and(|e| {
            let n = e.file_name();
            n == ".DS_Store"
                || (specs.iter().any(|s| n == s.as_str())
                    && e.path().join("Analysis-00.toc").is_file())
        })
    })
}

/// A C/C++ out-of-source build tree, whatever it is named (`build`, `build_ci`,
/// `build-asan`, `cmake-build-debug`, `out/release`, `~/builds/x`, …).
/// Recognized by CONTENT only, and only when regenerable: the tree's own record
/// of its source dir (CMake's `CMAKE_HOME_DIRECTORY`, Meson's
/// `directories.source`, autotools' `srcdir` in `config.status`, waf's `top_dir`
/// in `.lock-waf_*`) must name a
/// DIFFERENT, still-existing directory holding the project file; the tree must
/// not hold a project file itself; and it must be a dedicated build dir
/// ([`dedicated_build_dir`]). An in-source build, a COPY of such a project
/// (`cp -r proj proj-v2` — its cache still names `proj`), a build dir that
/// contains its own source, or one whose source is gone is never flagged —
/// deleting those would lose source or leave nothing to rebuild from.
fn recorded_build(dir: &Path) -> Option<(&'static str, &'static str)> {
    let (kind, rebuild, project_file, marker, src) =
        if let Ok(cache) = std::fs::read_to_string(dir.join("CMakeCache.txt")) {
            let src = cache
                .lines()
                .find_map(|l| l.strip_prefix("CMAKE_HOME_DIRECTORY:INTERNAL="))?;
            let src = PathBuf::from(src);
            (
                "cmake-build",
                "re-run cmake, then build",
                "CMakeLists.txt",
                "CMakeFiles",
                src,
            )
        } else if let Ok(status) = std::fs::read_to_string(dir.join("config.status")) {
            // `srcdir='..'` — relative to the build dir (absolute if configured so).
            let src = status
                .lines()
                .find_map(|l| l.strip_prefix("srcdir='")?.strip_suffix('\''))?;
            let src = dir.join(src);
            (
                "autotools-build",
                "re-run configure, then make",
                "configure",
                "config.log",
                src,
            )
        } else if dir.join("c4che").is_dir() {
            // waf (Ardour…): the build dir keeps a copy of the source's
            // `.lock-waf_<platform>_build`, naming both trees. ONLY the
            // `out_dir`/`top_dir` lines are read — the file also records the whole
            // configure-time environment (tokens and keys included).
            let lock = std::fs::read_dir(dir)
                .ok()?
                .flatten()
                .find(|e| e.file_name().to_string_lossy().starts_with(".lock-waf_"))?;
            let text = std::fs::read_to_string(lock.path()).ok()?;
            let field = |key: &str| {
                text.lines().find_map(|l| {
                    l.strip_prefix(key)?
                        .strip_prefix(" = '")?
                        .strip_suffix('\'')
                        .map(PathBuf::from)
                })
            };
            // A copied or moved tree still names its old out_dir → not this one.
            let out = std::fs::canonicalize(field("out_dir")?).ok()?;
            if out != std::fs::canonicalize(dir).ok()? {
                return None;
            }
            // config.log, not c4che: waf writes it first, and a big configure
            // (Ardour's) runs for minutes before c4che appears.
            let src = field("top_dir")?;
            (
                "waf-build",
                "./waf configure build",
                "wscript",
                "config.log",
                src,
            )
        } else {
            let info = std::fs::read(dir.join("meson-info/meson-info.json")).ok()?;
            let info: serde_json::Value = serde_json::from_slice(&info).ok()?;
            let src = PathBuf::from(info["directories"]["source"].as_str()?);
            (
                "meson-build",
                "meson setup, then build",
                "meson.build",
                "meson-private",
                src,
            )
        };
    // Resolve both sides (the cache records real paths; the walk's are lexical).
    let (dir, src) = (
        std::fs::canonicalize(dir).ok()?,
        std::fs::canonicalize(src).ok()?,
    );
    let regenerable = !src.starts_with(&dir)
        && src.join(project_file).is_file()
        && !dir.join(project_file).exists()
        && dedicated_build_dir(&dir, marker);
    regenerable.then_some((kind, rebuild))
}

/// The dir holds only what configure and the build made: nothing at its top
/// level is older than `marker` (CMakeFiles / meson-private / config.log —
/// created by the FIRST configure and never recreated), dotfiles such as a
/// tracked `.gitkeep` aside, and no source file sits at its top level. A
/// populated folder someone ran configure in (`cd ~/Documents &&
/// ../src/proj/configure`), or a source dir configured in place, fails —
/// trashing it as a "build" would take everything else in it. Without birth
/// times nothing can be vouched for, so the check fails closed.
fn dedicated_build_dir(dir: &Path, marker: &str) -> bool {
    let born = |p: &Path| std::fs::symlink_metadata(p).and_then(|m| m.created()).ok();
    let (Some(made), Ok(entries)) = (born(&dir.join(marker)), std::fs::read_dir(dir)) else {
        return false;
    };
    let slack = std::time::Duration::from_secs(60);
    entries.into_iter().all(|e| {
        e.is_ok_and(|e| {
            let name = e.file_name();
            let name = name.to_string_lossy();
            let source = e.file_type().is_ok_and(|t| t.is_file())
                && Path::new(&*name)
                    .extension()
                    .and_then(|x| x.to_str())
                    .is_some_and(|x| COMPILED.contains(&x));
            name.starts_with('.') || (!source && born(&e.path()).is_some_and(|b| b + slack >= made))
        })
    })
}

const MAKEFILES: &[&str] = &["Makefile", "makefile", "GNUmakefile"];
/// Sources a compiler turns into objects.
const COMPILED: &[&str] = &[
    "c", "cc", "cpp", "cxx", "c++", "m", "mm", "s", "S", "asm", "f", "f90",
];
/// Most entries a Make check will read before refusing to vouch for a tree.
const MAKE_BUDGET: usize = 200_000;

/// Just enough of a Makefile to tie a directory's files to it: every value each
/// variable is given (`BUILD ?= build`, and `BUILD=build-asan` in a recipe or
/// on a line), and every rule's targets and normal prerequisites.
// ponytail: no conditionals, includes, functions or multi-level `$(V)` chains —
// a Makefile that needs them just doesn't vouch for anything (fails closed).
struct Makefile {
    vars: std::collections::HashMap<String, Vec<String>>,
    rules: Vec<(Vec<String>, Vec<String>)>,
}

impl Makefile {
    fn parse(text: &str) -> Self {
        let ident =
            |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
        let mut vars = std::collections::HashMap::<String, Vec<String>>::new();
        let mut rules = Vec::new();
        for line in text.lines() {
            let mut set = |n: &str, v: &str| vars.entry(n.into()).or_default().push(v.into());
            for (n, v) in line.split_whitespace().filter_map(|t| t.split_once('=')) {
                if ident(n) && !v.is_empty() {
                    set(n, v); // `BUILD=x` — a recipe's `$(MAKE) BUILD=x` or `make BUILD=x`
                }
            }
            if line.starts_with('\t') {
                continue; // recipe
            }
            if let Some((lhs, rhs)) = line.split_once('=') {
                // `override BUILD ?= build`, `OBJ := obj`, `X = y`
                let lhs = lhs.trim_end_matches(['?', ':', '+', '!']).trim_end();
                let lhs = lhs.rsplit(' ').next().unwrap_or(lhs);
                if ident(lhs) {
                    if let Some(v) = rhs.split_whitespace().next() {
                        set(lhs, v);
                    }
                    continue;
                }
            }
            if let Some((targets, prereqs)) = line.split_once(':') {
                let prereqs = prereqs.split('|').next().unwrap_or(""); // drop order-only
                let words = |s: &str| s.split_whitespace().map(str::to_owned).collect::<Vec<_>>();
                rules.push((words(targets), words(prereqs)));
            }
        }
        Self { vars, rules }
    }

    /// Every way `s` expands, each `$(V)` / `${V}` replaced by each value V is
    /// given. An unknown variable expands to nothing (vouches for nothing).
    fn expand(&self, s: &str, depth: u8) -> Vec<String> {
        let Some(i) = s.find("$(").or_else(|| s.find("${")) else {
            return vec![s.to_owned()];
        };
        let close = if s[i + 1..].starts_with('(') {
            ')'
        } else {
            '}'
        };
        let (Some(j), true) = (s[i..].find(close).map(|j| i + j), depth < 4) else {
            return Vec::new();
        };
        let values = self.vars.get(&s[i + 2..j]).map_or(&[][..], Vec::as_slice);
        values
            .iter()
            .flat_map(|v| self.expand(&format!("{}{v}{}", &s[..i], &s[j + 1..]), depth + 1))
            .collect()
    }

    /// Rules whose target lands in the dir named `dir_name`, as (target path
    /// inside it, prerequisites): `$(BUILD)/%.o: src/%.c` → (`%.o`, [`src/%.c`]).
    /// `build-asan`/`build_debug` count as variants of a `build` output dir
    /// (made by `make BUILD=build-asan`).
    fn targets_in<'a>(&'a self, dir_name: &str) -> Vec<(String, &'a [String])> {
        let mut out = Vec::new();
        for (targets, prereqs) in &self.rules {
            for t in targets.iter().flat_map(|t| self.expand(t, 0)) {
                let Some((first, rest)) = t.split_once('/') else {
                    continue;
                };
                let variant = dir_name
                    .strip_prefix(first)
                    .is_some_and(|r| r.is_empty() || r.starts_with(['-', '_', '.']));
                if variant && !first.is_empty() {
                    out.push((rest.to_owned(), prereqs.as_slice()));
                }
            }
        }
        out
    }
}

/// Plain Makefile output: EVERY file in the dir is something the parent's
/// Makefile makes there — an object its pattern rule compiles from a source
/// that exists (`$(BUILD)/%.o: src/%.c` + `src/util.c` → `build/util.o`), an
/// explicit target (`$(BUILD)/hello`, `libfoo.a`), a compiler sidecar of a made
/// object (`util.d`, `.gcda`, `.gcno`), or debug info of a made target
/// (`hello.dSYM/…`) — and at least one object was compiled. Anything else (a
/// vendored `libssl.a`, a script, notes) refuses the whole dir.
fn make_build(dir: &Path, name: &str, mk: &Makefile) -> bool {
    let Some(project) = dir.parent() else {
        return false;
    };
    let rules = mk.targets_in(name);
    // Cheap gate before reading the tree: a dir no pattern rule compiles into
    // (`src/`, `.git/`, `node_modules/` beside the Makefile) is never walked.
    if !rules.iter().any(|(t, _)| t.contains('%')) {
        return false;
    }
    // `Some(true)` = compiled from a source, `Some(false)` = an explicit target.
    let made = |rel: &str| -> Option<bool> {
        rules
            .iter()
            .find_map(|(target, prereqs)| match target.split_once('%') {
                None => (target == rel).then_some(false),
                Some((pre, suf)) => {
                    let stem = rel.strip_prefix(pre)?.strip_suffix(suf)?;
                    let has_source = prereqs.iter().filter(|p| p.contains('%')).any(|p| {
                        mk.expand(p, 0)
                            .iter()
                            .any(|p| project.join(p.replace('%', stem)).is_file())
                    });
                    (!stem.is_empty() && has_source).then_some(true)
                }
            })
    };
    let (mut compiled, mut foreign) = (0, false);
    let mut budget = MAKE_BUDGET;
    let complete = each_file(dir, &mut budget, &mut |p| {
        let Some(rel) = p.strip_prefix(dir).ok().and_then(Path::to_str) else {
            foreign = true;
            return;
        };
        let sidecar_of = |ext: &str| {
            rel.strip_suffix(ext)
                .is_some_and(|base| made(&format!("{base}.o")) == Some(true))
        };
        let ok = if p.file_name().is_some_and(|n| n == ".DS_Store") {
            true
        } else if let Some((bundle, _)) = rel.split_once(".dSYM/") {
            made(bundle).is_some()
        } else if let Some(from_source) = made(rel) {
            compiled += usize::from(from_source);
            true
        } else {
            [".d", ".gcda", ".gcno"].iter().any(|e| sidecar_of(e))
        };
        foreign |= !ok;
    });
    complete && !foreign && compiled > 0
}

/// Calls `f` on every regular file under `dir`, never following symlinks.
/// `false` if anything could not be read (an unread file can't be vouched for)
/// or once `budget` entries have been seen — too big to vouch for.
fn each_file(dir: &Path, budget: &mut usize, f: &mut dyn FnMut(&Path)) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in entries {
        let Some(left) = budget.checked_sub(1) else {
            return false;
        };
        *budget = left;
        let Ok(entry) = entry else { return false };
        let (path, Ok(ft)) = (entry.path(), entry.file_type()) else {
            return false;
        };
        if ft.is_dir() {
            if !each_file(&path, budget, f) {
                return false;
            }
        } else if ft.is_file() {
            f(&path);
        }
    }
    true
}

fn walk(dir: &Path, home: &Path, cancel: &CancelToken, out: &mut Vec<DevArtifact>) {
    if cancel.is_cancelled() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let entries: Vec<_> = entries.flatten().collect();
    // This dir's Makefile and *.spec stems, for judging its children (see
    // `verified_build`) — taken from the listing, so no extra opens.
    let file_named = |n: &str| entries.iter().find(|e| e.file_name() == n);
    let makefile = MAKEFILES
        .iter()
        .find_map(|m| file_named(m))
        .and_then(|e| std::fs::read_to_string(e.path()).ok())
        .map(|text| Makefile::parse(&text));
    let specs: Vec<String> = entries
        .iter()
        .filter_map(|e| {
            e.file_name()
                .to_str()?
                .strip_suffix(".spec")
                .map(str::to_owned)
        })
        .collect();
    for entry in entries {
        if cancel.is_cancelled() {
            return;
        }
        let Ok(ft) = entry.file_type() else { continue };
        if ft.is_symlink() || !ft.is_dir() {
            continue;
        }
        let path = entry.path();
        if excluded(&path, home) {
            continue;
        }
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if name.ends_with(".app") && path.join("Contents/Info.plist").exists() {
            // An installed app bundle (e.g. in ~/Applications): its node_modules
            // or build dirs are the app itself — nothing can "rebuild" them. The
            // Info.plist check keeps a source repo merely NAMED `todo.app` scanned.
            continue;
        }
        let hit = verified_build(&path, &name, makefile.as_ref(), &specs)
            .or_else(|| rule_for(&name, dir).map(|r| (r.kind, r.rebuild)));
        if let Some((kind, rebuild)) = hit {
            // Physical (allocated) bytes, like the rest of the app — the
            // logical length overstates what trashing actually frees.
            let size =
                tabibu_walk::size_tree(&path, cancel, Some(0)).map_or(0, |node| node.alloc_bytes);
            out.push(DevArtifact {
                path,
                kind,
                size_bytes: size,
                rebuild,
            });
            // Prune: an artifact dir is counted as a unit, not descended into.
            continue;
        }
        walk(&path, home, cancel, out);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn touch(p: &Path) {
        fs::create_dir_all(p.parent().unwrap()).unwrap();
        fs::write(p, b"x").unwrap();
    }

    #[test]
    fn finds_unambiguous_and_manifest_gated_artifacts() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // Rust project: target/ next to Cargo.toml → flagged.
        touch(&root.join("proj/Cargo.toml"));
        touch(&root.join("proj/target/debug/app"));
        // Node: node_modules is unambiguous → flagged.
        touch(&root.join("web/package.json"));
        touch(&root.join("web/node_modules/left-pad/index.js"));
        // A hand-made "target" with NO Cargo.toml sibling → NOT flagged.
        touch(&root.join("notes/target/keep.txt"));

        let arts = scan(&[root.to_path_buf()], root, &CancelToken::new());
        let kinds: Vec<_> = arts.iter().map(|a| a.kind).collect();
        assert!(
            kinds.contains(&"rust-target"),
            "target next to Cargo.toml is flagged"
        );
        assert!(
            kinds.contains(&"node-modules"),
            "node_modules is always flagged"
        );
        assert!(
            !arts.iter().any(|a| a.path.starts_with(root.join("notes"))),
            "a 'target' with no manifest sibling must NOT be flagged"
        );
    }

    #[test]
    fn prunes_into_artifact_dirs_and_is_read_only() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // A node_modules that itself contains a nested node_modules — must be
        // reported ONCE (parent), not descended into.
        touch(&root.join("app/package.json"));
        touch(&root.join("app/node_modules/pkg/node_modules/dep/index.js"));

        let arts = scan(&[root.to_path_buf()], root, &CancelToken::new());
        let nm: Vec<_> = arts.iter().filter(|a| a.kind == "node-modules").collect();
        assert_eq!(
            nm.len(),
            1,
            "the outer node_modules is counted once, not descended"
        );
        assert_eq!(nm[0].path, root.join("app/node_modules"));
        // Read-only: everything still there.
        assert!(root
            .join("app/node_modules/pkg/node_modules/dep/index.js")
            .exists());
    }

    #[test]
    fn empty_tree_finds_nothing() {
        let dir = tempfile::tempdir().unwrap();
        assert!(scan(&[dir.path().to_path_buf()], dir.path(), &CancelToken::new()).is_empty());
    }

    #[test]
    fn excludes_library_and_denylisted_trees() {
        let dir = tempfile::tempdir().unwrap();
        let home = dir.path();
        // A real project artifact in an ordinary place → flagged.
        touch(&home.join("code/app/package.json"));
        touch(&home.join("code/app/node_modules/x/i.js"));
        // App-managed node_modules under ~/Library → must be skipped.
        touch(&home.join("Library/Application Support/Code/ext/node_modules/y/i.js"));
        // Projects under ~/Documents and ~/Desktop → developers keep code here,
        // so these ARE scanned (reclaim permits recognized artifacts there).
        touch(&home.join("Documents/proj/node_modules/z/i.js"));
        touch(&home.join("Desktop/hack/node_modules/q/i.js"));
        // A media tree (~/Movies — denylisted, no build output) → skipped.
        touch(&home.join("Movies/edit/node_modules/m/i.js"));
        // Tool-managed top-level dot-dir (~/.vscode/…/node_modules) → skipped.
        touch(&home.join(".vscode/extensions/e/node_modules/w/i.js"));
        // A project's OWN deeper .venv is still found.
        touch(&home.join("code/api/.venv/pyvenv.cfg"));
        // An installed app's bundled node_modules is the app, not build output…
        touch(&home.join("Applications/Tool.app/Contents/Info.plist"));
        touch(&home.join("Applications/Tool.app/Contents/Resources/app/node_modules/n/i.js"));
        // …but a source repo that is merely NAMED like one is still a project.
        touch(&home.join("code/todo.app/node_modules/t/i.js"));

        let arts = scan(&[home.to_path_buf()], home, &CancelToken::new());
        let has = |needle: &str| {
            arts.iter()
                .any(|a| a.path.to_string_lossy().contains(needle))
        };
        assert!(arts
            .iter()
            .any(|a| a.path.ends_with("code/app/node_modules")));
        assert!(has("/Documents/"), "~/Documents projects ARE scanned");
        assert!(has("/Desktop/"), "~/Desktop projects ARE scanned");
        assert!(
            arts.iter().any(|a| a.path.ends_with("code/api/.venv")),
            "a project's own deeper .venv is still found"
        );
        assert!(
            !has("/.vscode/"),
            "top-level ~/.vscode (tool-managed) is excluded"
        );
        assert!(!has("/Library/"), "~/Library trees are excluded");
        assert!(!has("/Movies/"), "media trees (~/Movies) are excluded");
        assert!(!has("Tool.app/"), "real app bundles are never entered");
        assert!(has("code/todo.app/"), "a repo named *.app is still scanned");
    }

    #[test]
    fn maven_target_is_labeled_maven_not_rust() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        touch(&root.join("svc/pom.xml"));
        touch(&root.join("svc/target/classes/App.class"));
        let arts = scan(&[root.to_path_buf()], root, &CancelToken::new());
        let t = arts
            .iter()
            .find(|a| a.path.ends_with("svc/target"))
            .unwrap();
        assert_eq!(t.kind, "maven-target");
        assert_eq!(t.rebuild, "mvn package");
    }

    #[test]
    fn venv_needs_pyvenv_cfg_to_be_flagged() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        // A hand-named "venv" folder (no pyvenv.cfg) → NOT a virtualenv.
        touch(&root.join("notes/venv/reading.md"));
        // A real virtualenv → flagged.
        touch(&root.join("proj/venv/pyvenv.cfg"));
        touch(&root.join("proj/venv/lib/python/site.py"));

        let arts = scan(&[root.to_path_buf()], root, &CancelToken::new());
        assert!(
            arts.iter()
                .any(|a| a.path.ends_with("proj/venv") && a.kind == "python-venv"),
            "a real venv (has pyvenv.cfg) is flagged"
        );
        assert!(
            !arts.iter().any(|a| a.path.ends_with("notes/venv")),
            "a folder named venv without pyvenv.cfg is NOT flagged"
        );
    }

    #[test]
    fn native_lean_and_graphify_artifacts_need_proof_of_regenerability() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let cache = |build: &str, src: &Path| {
            touch(&root.join(build).join("CMakeFiles/x.o"));
            fs::write(
                root.join(build).join("CMakeCache.txt"),
                format!("# cache\nCMAKE_HOME_DIRECTORY:INTERNAL={}\n", src.display()),
            )
            .unwrap();
        };
        // C/C++: out-of-source CMake trees under ANY name → flagged.
        touch(&root.join("cv/CMakeLists.txt"));
        for b in ["cv/build", "cv/build_ci", "cv/build-asan", "cv/out/release"] {
            cache(b, &root.join("cv"));
        }
        // In-source build (cache in the source tree itself) → NOT flagged.
        touch(&root.join("insrc/CMakeLists.txt"));
        cache("insrc", &root.join("insrc"));
        // A COPY of an in-source-built project: its cache still names the
        // original, but the copy is a source tree itself → NOT flagged.
        touch(&root.join("insrc-copy/CMakeLists.txt"));
        cache("insrc-copy", &root.join("insrc"));
        // Source deleted → nothing to rebuild from → NOT flagged.
        cache("orphan/build", &root.join("gone"));
        // A populated folder outside the source tree someone ran cmake in → NOT.
        touch(&root.join("papers/thesis.docx"));
        age(&root.join("papers/thesis.docx")); // it was there long before cmake
        cache("papers", &root.join("cv"));
        // A dedicated build dir OUTSIDE the source tree (`cmake -S cv -B
        // builds/cv`) → flagged; an old tracked `.gitkeep` doesn't change that.
        cache("builds/cv", &root.join("cv"));
        touch(&root.join("cv/build/.gitkeep"));
        age(&root.join("cv/build/.gitkeep"));
        // A `build` next to CMakeLists.txt but with no cache → NOT flagged.
        touch(&root.join("cv2/CMakeLists.txt"));
        touch(&root.join("cv2/build/notes.txt"));
        // Hand-written tooling merely NAMED build-* → NOT flagged.
        touch(&root.join("web/package.json"));
        touch(&root.join("web/build-pdf/gen.mjs"));
        // Meson tree → flagged.
        touch(&root.join("mes/meson.build"));
        touch(&root.join("mes/builddir/meson-private/coredata.dat"));
        fs::create_dir_all(root.join("mes/builddir/meson-info")).unwrap();
        fs::write(
            root.join("mes/builddir/meson-info/meson-info.json"),
            format!(
                r#"{{"directories":{{"source":"{}"}}}}"#,
                root.join("mes").display()
            ),
        )
        .unwrap();
        // Lean: .lake next to a lakefile → flagged; without one → NOT.
        touch(&root.join("proofs/lakefile.toml"));
        touch(&root.join("proofs/.lake/build/lib/A.olean"));
        touch(&root.join("stray/.lake/build/x"));
        // graphify-out holding graph.json → flagged; without it → NOT.
        touch(&root.join("p1/graphify-out/graph.json"));
        touch(&root.join("p2/graphify-out/notes.md"));

        let arts = scan(std::slice::from_ref(&root), &root, &CancelToken::new());
        let kind_of = |rel: &str| {
            arts.iter()
                .find(|a| a.path == root.join(rel))
                .map(|a| a.kind)
        };
        for b in [
            "cv/build",
            "cv/build_ci",
            "cv/build-asan",
            "cv/out/release",
            "builds/cv",
        ] {
            assert_eq!(kind_of(b), Some("cmake-build"), "{b}");
        }
        assert_eq!(kind_of("mes/builddir"), Some("meson-build"));
        assert_eq!(kind_of("proofs/.lake"), Some("lean-lake"));
        assert_eq!(kind_of("p1/graphify-out"), Some("graphify-out"));
        for never in [
            "insrc",
            "insrc-copy",
            "papers",
            "orphan/build",
            "cv2/build",
            "web/build-pdf",
            "stray/.lake",
            "p2/graphify-out",
        ] {
            assert_eq!(kind_of(never), None, "{never} must not be flagged");
        }
        assert!(
            !arts
                .iter()
                .any(|a| a.path.starts_with(root.join("cv/build/CMakeFiles"))),
            "a build tree is reported once, not descended"
        );
    }

    /// Back-date a file: on APFS an mtime earlier than the birth time moves the
    /// birth time back too — how a file that predates configure looks.
    fn age(p: &Path) {
        let old = std::time::UNIX_EPOCH + std::time::Duration::from_secs(1_600_000_000);
        fs::File::options()
            .write(true)
            .open(p)
            .unwrap()
            .set_modified(old)
            .unwrap();
    }

    #[test]
    fn make_autotools_and_pyinstaller_builds_need_their_sources() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let w = |rel: &str, body: &str| {
            fs::create_dir_all(root.join(rel).parent().unwrap()).unwrap();
            fs::write(root.join(rel), body).unwrap();
        };
        // Plain Make: every file is something the Makefile makes in build/ —
        // objects its pattern rules compile from existing sources (both `%.o`
        // and `%.cpp.o` naming), the linked target, and a compiler sidecar.
        w(
            "mk/Makefile",
            "BUILD ?= build\n$(BUILD)/hello: $(OBJS)\n$(BUILD)/%.o: src/%.c | $(BUILD)\n\
             $(BUILD)/%.cpp.o: src/%.cpp\n",
        );
        w("mk/src/main.c", "");
        w("mk/src/util.cpp", "");
        for f in [
            "main.o",
            "util.cpp.o",
            "main.d",
            "util.cpp.d",
            "hello",
            "hello.dSYM/Contents/Info.plist",
        ] {
            w(&format!("mk/build/{f}"), "");
        }
        // The same project's ASan tree from `make BUILD=build-asan`.
        w("mk/build-asan/main.o", "");
        w("mk/build-asan/hello", "");
        // A sibling-named variant via a variable assigned in a recipe.
        w(
            "mk2/Makefile",
            "OBJ = obj\n$(OBJ)/%.o: %.c\nrel:\n\t$(MAKE) OBJ=out-release\n",
        );
        w("mk2/main.c", "");
        w("mk2/out-release/main.o", "");
        // Traps — none may be flagged:
        // a vendored lib/ of prebuilt objects: nothing compiles into lib/, even
        // with an unrelated rule elsewhere and a same-named source around;
        w(
            "v/Makefile",
            "OBJ := obj\nLIBS := lib/crypto.o\n$(OBJ)/%.o: src/%.c\n",
        );
        w("v/src/crypto.c", "");
        w("v/lib/crypto.o", "");
        // a real output dir that ALSO holds a vendored library (not a target);
        w("vl/Makefile", "build/%.o: %.c\n");
        w("vl/main.c", "");
        w("vl/build/main.o", "");
        w("vl/build/libssl.a", "");
        // …a hand-written script (executable, but nothing makes it);
        w("sc/Makefile", "out/%.o: %.c\n");
        w("sc/a.c", "");
        w("sc/out/a.o", "");
        w("sc/out/publish", "#!/bin/sh\n");
        fs::set_permissions(
            root.join("sc/out/publish"),
            std::os::unix::fs::PermissionsExt::from_mode(0o755),
        )
        .unwrap();
        // …data or notes;
        w("h/Makefile", "OUT = out\n$(OUT)/%.o: %.c\n");
        w("h/a.c", "");
        w("h/out/a.o", "");
        w("h/out/data.csv", "");
        // …an object whose source is gone (make can't recreate it);
        w("g/Makefile", "out/%.o: %.c\n");
        w("g/out/lost.o", "");
        // …an unreadable subdir: what can't be read can't be vouched for;
        w("u/Makefile", "out/%.o: %.c\n");
        w("u/a.c", "");
        w("u/out/a.o", "");
        w("u/out/private/notes.md", "");
        let perms = |rel: &str, mode| {
            let mode = std::os::unix::fs::PermissionsExt::from_mode(mode);
            fs::set_permissions(root.join(rel), mode).unwrap();
        };
        perms("u/out/private", 0o000);
        // …an object dir no rule compiles into.
        w("n/Makefile", "all:\n");
        w("n/a.c", "");
        w("n/obj/a.o", "");
        // Autotools, configured out of tree (srcdir='..') → flagged; in-tree
        // (srcdir='.') → the source dir itself, never.
        w("at/configure", "");
        w("at/_build/config.log", "");
        w("at/_build/config.status", "ac_pwd='x'\nsrcdir='..'\n");
        w("at/_build/main.o", "");
        w("intree/configure", "");
        w("intree/sub/config.log", "");
        w("intree/sub/config.status", "srcdir='.'\n");
        // A populated folder configured from elsewhere (`cd notes &&
        // ../at/configure`): its files predate configure → never.
        w("notes/thesis.docx", "");
        age(&root.join("notes/thesis.docx"));
        w("notes/config.log", "");
        w("notes/config.status", "srcdir='../at'\n");
        // A source dir configured in place of a build dir, all the same day
        // (`cd at2/src && ../configure`): top-level sources → never.
        w("at2/configure", "");
        w("at2/src/main.c", "");
        w("at2/src/config.log", "");
        w("at2/src/config.status", "srcdir='..'\n");
        // waf (Ardour): the build dir's copy of `.lock-waf_*` names itself as
        // out_dir and the source as top_dir → flagged. A copied/moved build dir
        // (out_dir names another place) or a top_dir without a wscript → never.
        let lock = |build: &str, top: &str| {
            let out = root.join(build).display().to_string();
            let top = root.join(top).display().to_string();
            format!("argv = ['./waf']\nenviron = {{'SECRET': 'x'}}\nout_dir = '{out}'\ntop_dir = '{top}'\n")
        };
        w("wf/wscript", "");
        w("wf/build/config.log", "");
        w("wf/build/c4che/_cache.py", "");
        w("wf/build/.lock-waf_darwin_build", &lock("wf/build", "wf"));
        w("wf/build/src/main.c.1.o", "");
        w("wf2/wscript", "");
        w("wf2/build-copy/config.log", "");
        w("wf2/build-copy/c4che/_cache.py", "");
        w(
            "wf2/build-copy/.lock-waf_darwin_build",
            &lock("wf/build", "wf2"),
        );
        w("wf3/build/config.log", "");
        w("wf3/build/c4che/_cache.py", "");
        w(
            "wf3/build/.lock-waf_darwin_build",
            &lock("wf3/build", "wf3"),
        );
        // PyInstaller: build/<app>/Analysis-00.toc next to <app>.spec → flagged;
        // a build/ beside a .spec without the work dir → not.
        w("py/app.spec", "");
        w("py/build/app/Analysis-00.toc", "");
        w("py2/app.spec", "");
        w("py2/build/keep.txt", "");
        // …or with other things kept in build/ beside the work dir → not.
        w("py3/app.spec", "");
        w("py3/build/app/Analysis-00.toc", "");
        w("py3/build/release-notes.md", "");

        let arts = scan(std::slice::from_ref(&root), &root, &CancelToken::new());
        perms("u/out/private", 0o755); // so the tempdir can be cleaned up
        let kind_of = |rel: &str| {
            arts.iter()
                .find(|a| a.path == root.join(rel))
                .map(|a| a.kind)
        };
        assert_eq!(kind_of("mk/build"), Some("make-build"));
        assert_eq!(kind_of("mk/build-asan"), Some("make-build"));
        assert_eq!(kind_of("mk2/out-release"), Some("make-build"));
        assert_eq!(kind_of("at/_build"), Some("autotools-build"));
        assert_eq!(kind_of("py/build"), Some("pyinstaller-build"));
        assert_eq!(kind_of("wf/build"), Some("waf-build"));
        for never in [
            "v/lib",
            "vl/build",
            "sc/out",
            "h/out",
            "g/out",
            "u/out",
            "n/obj",
            "intree",
            "intree/sub",
            "notes",
            "at2/src",
            "wf2/build-copy",
            "wf3/build",
            "py2/build",
            "py3/build",
        ] {
            assert_eq!(kind_of(never), None, "{never} must not be flagged");
        }
    }
}
