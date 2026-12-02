use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Manager};

const PR_CACHE_DIR_NAME: &str = "pr-cache";
const MAX_CACHED_PRS: usize = 10;
const MAX_CACHE_BYTES: u64 = 100 * 1024 * 1024; // 100 MB
const CACHE_TTL: Duration = Duration::from_secs(7 * 24 * 60 * 60); // 7 days

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrCacheKey {
    pub owner: String,
    pub repo: String,
    pub number: u64,
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app cache directory: {e}"))?;
    Ok(base.join(PR_CACHE_DIR_NAME))
}

fn encode_part(part: &str) -> String {
    let mut out = String::with_capacity(part.len());
    for byte in part.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn decode_part(encoded: &str) -> Option<String> {
    let bytes = encoded.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            let val = u8::from_str_radix(hex, 16).ok()?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn entry_filename(owner: &str, repo: &str, number: u64) -> Result<String, String> {
    let owner = owner.trim();
    let repo = repo.trim();
    if owner.is_empty() || repo.is_empty() || number == 0 {
        return Err("Invalid PR cache key.".to_string());
    }
    Ok(format!(
        "{}__{}__{}.json",
        encode_part(owner),
        encode_part(repo),
        number
    ))
}

fn parse_entry_filename(file_name: &str) -> Option<PrCacheKey> {
    let stem = file_name.strip_suffix(".json")?;
    let mut parts = stem.split("__");
    let owner = decode_part(parts.next()?)?;
    let repo = decode_part(parts.next()?)?;
    let number_str = parts.next()?;
    if parts.next().is_some() {
        return None;
    }
    let number = number_str.parse::<u64>().ok()?;
    if owner.is_empty() || repo.is_empty() || number == 0 {
        return None;
    }
    Some(PrCacheKey {
        owner,
        repo,
        number,
    })
}

struct CacheFileMeta {
    path: PathBuf,
    key: PrCacheKey,
    modified: SystemTime,
    size: u64,
}

fn is_expired(modified: SystemTime, now: SystemTime, ttl: Duration) -> bool {
    match now.duration_since(modified) {
        Ok(age) => age > ttl,
        Err(_) => false,
    }
}

fn collect_and_prune(
    dir: &Path,
    now: SystemTime,
    max_entries: usize,
    max_bytes: u64,
    ttl: Duration,
) -> Result<Vec<CacheFileMeta>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let entries =
        fs::read_dir(dir).map_err(|e| format!("Failed to read PR cache directory: {e}"))?;

    let mut active = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.ends_with(".tmp") {
            let _ = fs::remove_file(&path);
            continue;
        }
        let Some(key) = parse_entry_filename(name) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
        if is_expired(modified, now, ttl) {
            let _ = fs::remove_file(&path);
            continue;
        }
        active.push(CacheFileMeta {
            path,
            key,
            modified,
            size: meta.len(),
        });
    }

    // Most recently accessed first.
    active.sort_by_key(|a| std::cmp::Reverse(a.modified));

    let mut total_bytes: u64 = active.iter().map(|m| m.size).sum();
    while active.len() > max_entries || (total_bytes > max_bytes && active.len() > 1) {
        if let Some(oldest) = active.pop() {
            total_bytes = total_bytes.saturating_sub(oldest.size);
            let _ = fs::remove_file(&oldest.path);
        }
    }

    Ok(active)
}

pub(crate) fn save_pr_cache_in_dir(
    dir: &Path,
    owner: &str,
    repo: &str,
    number: u64,
    data: &serde_json::Value,
    now: SystemTime,
) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("Failed to create PR cache directory: {e}"))?;
    let filename = entry_filename(owner, repo, number)?;
    let target = dir.join(&filename);
    let tmp = dir.join(format!("{filename}.tmp"));

    let serialized =
        serde_json::to_vec(data).map_err(|e| format!("Failed to serialize PR cache: {e}"))?;
    if serialized.len() as u64 > MAX_CACHE_BYTES {
        return Ok(());
    }

    fs::write(&tmp, serialized).map_err(|e| format!("Failed to write PR cache temp file: {e}"))?;
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Failed to finalize PR cache file: {e}"));
    }

    if let Ok(file) = fs::OpenOptions::new().write(true).open(&target) {
        let _ = file.set_modified(now);
    }

    let _ = collect_and_prune(dir, now, MAX_CACHED_PRS, MAX_CACHE_BYTES, CACHE_TTL);
    Ok(())
}

pub(crate) fn load_pr_cache_in_dir(
    dir: &Path,
    owner: &str,
    repo: &str,
    number: u64,
    now: SystemTime,
) -> Result<Option<serde_json::Value>, String> {
    let filename = entry_filename(owner, repo, number)?;
    let target = dir.join(filename);
    if !target.is_file() {
        return Ok(None);
    }

    let meta = fs::metadata(&target).map_err(|e| format!("Failed to stat PR cache file: {e}"))?;
    let modified = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
    if is_expired(modified, now, CACHE_TTL) {
        let _ = fs::remove_file(&target);
        return Ok(None);
    }

    let bytes = match fs::read(&target) {
        Ok(b) => b,
        Err(_) => return Ok(None),
    };
    let value: serde_json::Value = match serde_json::from_slice(&bytes) {
        Ok(v) => v,
        Err(_) => {
            let _ = fs::remove_file(&target);
            return Ok(None);
        }
    };

    if let Ok(file) = fs::OpenOptions::new().write(true).open(&target) {
        let _ = file.set_modified(now);
    }

    Ok(Some(value))
}

pub(crate) fn list_pr_cache_keys_in_dir(
    dir: &Path,
    now: SystemTime,
) -> Result<Vec<PrCacheKey>, String> {
    let active = collect_and_prune(dir, now, MAX_CACHED_PRS, MAX_CACHE_BYTES, CACHE_TTL)?;
    Ok(active.into_iter().map(|m| m.key).collect())
}

pub(crate) fn clear_pr_cache_in_dir(dir: &Path) -> Result<(), String> {
    if !dir.exists() {
        return Ok(());
    }
    let entries =
        fs::read_dir(dir).map_err(|e| format!("Failed to read PR cache directory: {e}"))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_file() {
            let _ = fs::remove_file(path);
        }
    }
    Ok(())
}

/// Persists a `PullRequestData` JSON payload to the app cache directory.
#[tauri::command]
pub async fn save_pr_cache(
    app: AppHandle,
    owner: String,
    repo: String,
    number: u64,
    data: serde_json::Value,
) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        save_pr_cache_in_dir(&dir, &owner, &repo, number, &data, SystemTime::now())
    })
    .await
    .map_err(|e| format!("PR cache save task failed: {e}"))?
}

/// Loads a persisted `PullRequestData` JSON payload from the app cache directory.
#[tauri::command]
pub async fn load_pr_cache(
    app: AppHandle,
    owner: String,
    repo: String,
    number: u64,
) -> Result<Option<serde_json::Value>, String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        load_pr_cache_in_dir(&dir, &owner, &repo, number, SystemTime::now())
    })
    .await
    .map_err(|e| format!("PR cache load task failed: {e}"))?
}

/// Lists all valid, non-expired PR cache keys ordered most-recently-accessed first.
#[tauri::command]
pub async fn list_pr_cache_keys(app: AppHandle) -> Result<Vec<PrCacheKey>, String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || list_pr_cache_keys_in_dir(&dir, SystemTime::now()))
        .await
        .map_err(|e| format!("PR cache list task failed: {e}"))?
}

/// Deletes all persisted PR cache files from the app cache directory.
#[tauri::command]
pub async fn clear_pr_cache(app: AppHandle) -> Result<(), String> {
    let dir = cache_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || clear_pr_cache_in_dir(&dir))
        .await
        .map_err(|e| format!("PR cache clear task failed: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn temp_cache_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("stroll_pr_cache_test_{name}_{nanos}"));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn round_trips_and_handles_underscores_in_repo_names() {
        let dir = temp_cache_dir("roundtrip");
        let now = SystemTime::now();
        let payload = json!({ "owner": "octo_org", "repo": "my__repo", "number": 42 });

        save_pr_cache_in_dir(&dir, "octo_org", "my__repo", 42, &payload, now).unwrap();
        let loaded = load_pr_cache_in_dir(&dir, "octo_org", "my__repo", 42, now).unwrap();
        assert_eq!(loaded, Some(payload));

        let keys = list_pr_cache_keys_in_dir(&dir, now).unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].owner, "octo_org");
        assert_eq!(keys[0].repo, "my__repo");
        assert_eq!(keys[0].number, 42);

        clear_pr_cache_in_dir(&dir).unwrap();
        assert!(list_pr_cache_keys_in_dir(&dir, now).unwrap().is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn evicts_expired_entries_on_load_and_list() {
        let dir = temp_cache_dir("ttl");
        let now = SystemTime::now();
        let expired_time = now - Duration::from_secs(8 * 24 * 60 * 60);

        save_pr_cache_in_dir(&dir, "org", "repo", 1, &json!({"n": 1}), expired_time).unwrap();
        save_pr_cache_in_dir(&dir, "org", "repo", 2, &json!({"n": 2}), now).unwrap();

        assert_eq!(
            load_pr_cache_in_dir(&dir, "org", "repo", 1, now).unwrap(),
            None
        );
        let keys = list_pr_cache_keys_in_dir(&dir, now).unwrap();
        assert_eq!(keys.len(), 1);
        assert_eq!(keys[0].number, 2);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn evicts_least_recently_accessed_over_max_entries() {
        let dir = temp_cache_dir("lru");
        let base = SystemTime::now() - Duration::from_secs(100);

        for i in 1..=12u64 {
            let t = base + Duration::from_secs(i);
            save_pr_cache_in_dir(&dir, "org", "repo", i, &json!({"n": i}), t).unwrap();
        }

        let keys = list_pr_cache_keys_in_dir(&dir, SystemTime::now()).unwrap();
        assert_eq!(keys.len(), MAX_CACHED_PRS);
        // PRs 1 and 2 were oldest and should be evicted; 12 down to 3 remain.
        let numbers: Vec<u64> = keys.iter().map(|k| k.number).collect();
        assert!(!numbers.contains(&1));
        assert!(!numbers.contains(&2));
        assert_eq!(numbers[0], 12);

        let _ = fs::remove_dir_all(&dir);
    }
}
