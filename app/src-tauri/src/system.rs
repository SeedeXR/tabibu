//! Platform facts the UI needs, gathered without Objective-C bindings:
//! home directory, Full Disk Access probe, and the bundle IDs of running apps
//! (the running-process guard input). Mirrors what the Swift `AppModel` did,
//! in pure Rust + the `plist` crate.

use serde::Serialize;
use std::path::{Path, PathBuf};
use tabibu_engine::ScanCtx;

// Battery + Startup now live in the shared `tabibu-sys` crate (the permanent home
// post-migration, reused by the egui app). Re-exported so Tauri call sites
// (`system::battery_info`, `system::startup_items`, and the returned types) are
// unchanged — zero regression.
pub use tabibu_sys::{battery_info, startup_items, BatteryInfo, StartupReport};
// The Full Disk Access probe has ONE implementation (tabibu-sys), kept current
// with macOS changes there.
pub use tabibu_sys::has_full_disk_access;

#[derive(Debug, Clone, Serialize)]
pub struct SystemInfo {
    pub home: String,
    pub full_disk_access: bool,
}

#[must_use]
pub fn home_dir() -> PathBuf {
    std::env::var_os("HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("/"))
}

#[must_use]
pub fn system_info() -> SystemInfo {
    let home = home_dir();
    SystemInfo {
        full_disk_access: has_full_disk_access(&home),
        home: home.to_string_lossy().into_owned(),
    }
}

// Running-process identities (bundle ids + bare executable names) come from the
// shared `tabibu-sys` crate — the SAME function the CLI uses, so the app and the
// terminal judge "is this cache in use?" identically.
pub use tabibu_sys::running_bundle_ids;

/// Build the standard junk-scan context (home roots + running-process guard).
#[must_use]
pub fn default_scan_ctx(extra_roots: &[String]) -> ScanCtx {
    let home = home_dir();
    let mut allowed_roots: Vec<PathBuf> = [".Trash", "Library/Caches", "Library/Logs", "Downloads"]
        .iter()
        .map(|r| home.join(r))
        .collect();
    // Developer cache dirs surfaced by DevCacheScanner (Xcode DerivedData/
    // DeviceSupport, CoreSimulator caches, ~/.npm/_cacache, ~/.cargo registry
    // cache, ~/.cache, ~/.gradle/caches, ~/go/pkg/mod). Single source of truth
    // with the scanner — scoped to the EXACT cache subdirs, never all of
    // ~/.gradle (holds gradle.properties signing keys) or ~/.cargo (holds the
    // git index/config) — so reclaim permits those leaves and nothing else.
    allowed_roots.extend(tabibu_junk::dev_cache_roots(&home));
    allowed_roots.push(std::env::temp_dir());
    // Darwin confined cache dir (/var/folders/<..>/C) — the EXACT root
    // UserCacheScanner now also scans for com.apple.* daemon / app caches — so
    // reclaim permits trashing those leaves (and nothing else there).
    if let Some(c) = tabibu_junk::darwin_user_cache_dir() {
        allowed_roots.push(c);
    }
    // Per-volume trashes only — the SPECIFIC `/Volumes/*/.Trashes/<uid>` dirs,
    // NOT all of `/Volumes`. Whitelisting the whole mount root would let
    // reclaim trash arbitrary external-drive files (the denylist has no
    // /Volumes coverage); narrowing to the trash dirs keeps the boundary tight.
    allowed_roots.extend(per_volume_trash_roots());
    // Sandboxed-app cache dirs (~/Library/Containers/<id>/Data/Library/Caches and
    // group containers) — the EXACT Caches subdirs `ContainerCacheScanner` emits,
    // so reclaim permits those and nothing else under the containers.
    allowed_roots.extend(tabibu_junk::container_cache_roots(&home));
    // Shared world-writable temp dirs (/private/tmp, /private/var/tmp) so
    // reclaim permits the user-owned stale entries TempScanner emits there.
    allowed_roots.extend(tabibu_junk::shared_temp_roots());
    // Chromium/Electron cache leaves under ~/Library/Application Support (the
    // EXACT dirs AppSupportCacheScanner emits) — so reclaim permits those and
    // nothing else under Application Support. (The Go module cache is covered by
    // dev_cache_roots above.)
    allowed_roots.extend(tabibu_junk::app_support_cache_roots(&home));
    // System-wide caches + logs that SystemCacheScanner / LogScanner surface
    // (user-owned entries only); reclaim permits exactly these roots.
    allowed_roots.push(PathBuf::from("/Library/Caches"));
    allowed_roots.push(PathBuf::from("/Library/Logs"));
    allowed_roots.push(PathBuf::from("/private/var/log"));
    allowed_roots.extend(extra_roots.iter().map(PathBuf::from));

    ScanCtx {
        home: home.clone(),
        allowed_roots,
        running_bundle_ids: running_bundle_ids(),
        full_disk_access: has_full_disk_access(&home),
    }
}

/// Per-volume Trash directories to add to the reclaim allowed-roots. Delegates
/// to `tabibu_junk::per_volume_trash_dirs` — the SAME derivation the Trash
/// scanner uses — so the scanned paths and the reclaim guard never drift.
#[must_use]
pub fn per_volume_trash_roots() -> Vec<PathBuf> {
    use std::os::unix::fs::MetadataExt;
    let home = home_dir();
    let Ok(uid) = std::fs::metadata(&home).map(|m| m.uid()) else {
        return Vec::new();
    };
    tabibu_junk::per_volume_trash_dirs(Path::new("/Volumes"), uid)
}

#[must_use]
pub fn undo_dir() -> String {
    home_dir()
        .join("Library/Application Support/Tabibu/undo")
        .to_string_lossy()
        .into_owned()
}

#[must_use]
pub fn telemetry_dir() -> PathBuf {
    home_dir().join("Library/Application Support/Tabibu/telemetry")
}
