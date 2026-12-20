//! Rebuildable dev-artifact scanner — READ-ONLY.
//!
//! Walks a project tree (or a whole home) and reports build/dependency
//! directories that can be **regenerated from source** across common stacks:
//! Rust `target/`, Node `node_modules/`, Python `__pycache__`/`.venv`,
//! Gradle/Java `build`/`.gradle`, Xcode `DerivedData`, CocoaPods `Pods/`,
//! Flutter `.dart_tool/`, Terraform `.terraform/`, Lean `.lake/`, graphify
//! `graphify-out/`, and C/C++ CMake/Meson build trees (`build`, `build_*`,
//! `build-asan`, … — any name), and so on.
//!
//! Safety invariant: a directory is only flagged when it is unambiguously an
//! artifact (e.g. `node_modules`), its parent holds a matching project manifest
//! (e.g. `target/` next to `Cargo.toml`), and/or its own contents prove what it
//! is (`.venv` holds `pyvenv.cfg`) — so we never flag a hand-authored folder
//! that merely happens to be named `build` or `dist`. C/C++ build trees are
//! matched by content alone: a `CMakeCache.txt` / Meson `meson-info.json` that
//! names a DIFFERENT, still-existing source tree (so it can be regenerated).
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

/// A C/C++ out-of-source build tree, whatever it is named (`build`, `build_ci`,
/// `build-asan`, `cmake-build-debug`, `out/release`, …). Recognized by CONTENT
/// only, and only when regenerable: the tree's own record of its source dir
/// (CMake's `CMAKE_HOME_DIRECTORY`, Meson's `directories.source`) must name a
/// DIFFERENT directory that still holds the project file, and the tree must not
/// hold a project file itself. An in-source build (the cache sits in the source
/// tree), a COPY of such a project (`cp -r proj proj-v2` — its cache still names
/// `proj`), a build dir that contains its own source, or one whose source is gone
/// is never flagged — deleting those would lose source or leave nothing to
/// rebuild from.
fn native_build(dir: &Path) -> Option<(&'static str, &'static str)> {
    let (kind, rebuild, project_file, src) =
        if let Ok(cache) = std::fs::read_to_string(dir.join("CMakeCache.txt")) {
            let src = cache
                .lines()
                .find_map(|l| l.strip_prefix("CMAKE_HOME_DIRECTORY:INTERNAL="))?;
            (
                "cmake-build",
                "re-run cmake, then build",
                "CMakeLists.txt",
                PathBuf::from(src),
            )
        } else {
            let info = std::fs::read(dir.join("meson-info/meson-info.json")).ok()?;
            let info: serde_json::Value = serde_json::from_slice(&info).ok()?;
            let src = info["directories"]["source"].as_str()?;
            (
                "meson-build",
                "meson setup, then build",
                "meson.build",
                PathBuf::from(src),
            )
        };
    // Resolve both sides (the cache records real paths; the walk's are lexical).
    let (dir, src) = (
        std::fs::canonicalize(dir).ok()?,
        std::fs::canonicalize(src).ok()?,
    );
    let regenerable = !src.starts_with(&dir)
        && src.join(project_file).is_file()
        && !dir.join(project_file).exists();
    regenerable.then_some((kind, rebuild))
}

fn walk(dir: &Path, home: &Path, cancel: &CancelToken, out: &mut Vec<DevArtifact>) {
    if cancel.is_cancelled() {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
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
        let hit = native_build(&path).or_else(|| rule_for(&name, dir).map(|r| (r.kind, r.rebuild)));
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
        for b in ["cv/build", "cv/build_ci", "cv/build-asan", "cv/out/release"] {
            assert_eq!(kind_of(b), Some("cmake-build"), "{b}");
        }
        assert_eq!(kind_of("mes/builddir"), Some("meson-build"));
        assert_eq!(kind_of("proofs/.lake"), Some("lean-lake"));
        assert_eq!(kind_of("p1/graphify-out"), Some("graphify-out"));
        for never in [
            "insrc",
            "insrc-copy",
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
}
