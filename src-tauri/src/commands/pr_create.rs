//! Local git operations supporting PR creation from Stroll:
//! - Inspecting the current branch relative to a base branch (commits, diff stats,
//!   uncommitted files, PR template, remote branches).
//! - Staging and committing selected uncommitted files.
//! - Pushing the current branch to `origin`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;

use super::git::parse_remote_owner_repo;
use super::hidden_command;

const MAX_TEMPLATE_BYTES: usize = 64 * 1024;
const MAX_COMMITS: usize = 100;

const PR_TEMPLATE_PATHS: &[&str] = &[
    ".github/pull_request_template.md",
    ".github/PULL_REQUEST_TEMPLATE.md",
    "docs/pull_request_template.md",
    "docs/PULL_REQUEST_TEMPLATE.md",
    "pull_request_template.md",
    "PULL_REQUEST_TEMPLATE.md",
];

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitInspectPrBranchRequest {
    pub repo_path: String,
    pub base_branch: Option<String>,
}

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalCommitInfo {
    pub oid: String,
    pub short_oid: String,
    pub subject: String,
    pub body: String,
}

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalChangedFile {
    pub path: String,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalUncommittedFile {
    pub path: String,
    pub status: String,
    pub staged: bool,
    pub untracked: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LocalPrBranchInfo {
    pub owner_repo: Option<String>,
    pub head_branch: Option<String>,
    pub default_branch: String,
    pub base_branch: String,
    pub remote_branches: Vec<String>,
    pub has_upstream: bool,
    pub ahead_of_upstream: usize,
    pub commits: Vec<LocalCommitInfo>,
    pub changed_files: Vec<LocalChangedFile>,
    pub uncommitted_files: Vec<LocalUncommittedFile>,
    pub pr_template: Option<String>,
    pub merge_base_oid: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitStageAndCommitRequest {
    pub repo_path: String,
    pub paths: Vec<String>,
    pub message: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitCommitResult {
    pub commit_oid: String,
    pub short_oid: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GitPushBranchRequest {
    pub repo_path: String,
    pub branch: String,
    pub set_upstream: bool,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitPushResult {
    pub branch: String,
    pub remote: String,
}

fn run_git_raw(repo: &str, args: &[&str]) -> Result<String, String> {
    let output = hidden_command("git")
        .arg("-C")
        .arg(repo)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::null())
        .output()
        .map_err(|e| format!("Failed to run git: {e}"))?;

    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).into_owned())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let msg = stderr.trim();
        Err(if msg.is_empty() {
            format!(
                "git {} failed with status {}",
                args.first().copied().unwrap_or_default(),
                output.status
            )
        } else {
            format!(
                "git {} failed: {msg}",
                args.first().copied().unwrap_or_default()
            )
        })
    }
}

fn run_git(repo: &str, args: &[&str]) -> Result<String, String> {
    run_git_raw(repo, args).map(|out| out.trim().to_string())
}

fn git_ref_exists(repo: &str, rev: &str) -> bool {
    run_git(repo, &["rev-parse", "--verify", "--quiet", rev]).is_ok()
}

fn detect_default_branch(repo: &str, remote_branches: &[String]) -> String {
    if let Ok(sym) = run_git(
        repo,
        &["symbolic-ref", "--quiet", "refs/remotes/origin/HEAD"],
    ) {
        if let Some(stripped) = sym.strip_prefix("refs/remotes/origin/") {
            if !stripped.is_empty() {
                return stripped.to_string();
            }
        }
    }
    for candidate in ["main", "master", "develop"] {
        if remote_branches.iter().any(|b| b == candidate)
            || git_ref_exists(repo, &format!("refs/heads/{candidate}"))
        {
            return candidate.to_string();
        }
    }
    remote_branches
        .first()
        .cloned()
        .unwrap_or_else(|| "main".to_string())
}

fn list_remote_branches(repo: &str) -> Vec<String> {
    let Ok(raw) = run_git_raw(
        repo,
        &[
            "for-each-ref",
            "--format=%(refname:short)",
            "refs/remotes/origin",
        ],
    ) else {
        return Vec::new();
    };
    let mut branches: Vec<String> = raw
        .lines()
        .filter_map(|line| {
            let trimmed = line.trim();
            let name = trimmed.strip_prefix("origin/")?;
            if name.is_empty() || name == "HEAD" {
                return None;
            }
            Some(name.to_string())
        })
        .collect();
    branches.sort();
    branches.dedup();
    branches
}

fn resolve_base_ref(repo: &str, base_branch: &str) -> Option<String> {
    let remote_ref = format!("refs/remotes/origin/{base_branch}");
    if git_ref_exists(repo, &remote_ref) {
        return Some(format!("origin/{base_branch}"));
    }
    let local_ref = format!("refs/heads/{base_branch}");
    if git_ref_exists(repo, &local_ref) {
        return Some(base_branch.to_string());
    }
    None
}

/// Infers the most likely PR base branch for `HEAD` when no explicit base is requested.
///
/// Precedence:
/// 1. `default_branch` when on a detached HEAD or directly on `default_branch`.
/// 2. `branch.<head>.gh-merge-base` git config if it points to an existing remote branch.
/// 3. Closest remote branch on `origin` whose merge-base with `HEAD` is strictly ahead of
///    `merge-base(default_branch, HEAD)` and strictly behind `HEAD` (handling stacked PRs
///    and release branches without ever picking a child branch).
/// 4. Fallback to `default_branch`.
fn detect_base_branch(
    repo: &str,
    head_branch: Option<&str>,
    default_branch: &str,
    remote_branches: &[String],
) -> String {
    let Some(head) = head_branch else {
        return default_branch.to_string();
    };
    if head == default_branch {
        return default_branch.to_string();
    }

    let config_key = format!("branch.{head}.gh-merge-base");
    if let Ok(configured) = run_git(repo, &["config", "--get", &config_key]) {
        let trimmed = configured.trim();
        if !trimmed.is_empty()
            && trimmed != head
            && (trimmed == default_branch || remote_branches.iter().any(|b| b == trimmed))
        {
            return trimmed.to_string();
        }
    }

    let Ok(head_oid) = run_git(repo, &["rev-parse", "--verify", "HEAD"]) else {
        return default_branch.to_string();
    };

    let default_ref = resolve_base_ref(repo, default_branch);
    let default_mb = default_ref
        .as_deref()
        .and_then(|r| run_git(repo, &["merge-base", r, "HEAD"]).ok());

    if default_mb.as_deref() == Some(head_oid.as_str()) {
        return default_branch.to_string();
    }

    let mut args: Vec<&str> = vec!["for-each-ref", "--sort=-committerdate", "--count=40"];
    let contains_arg;
    if let Some(ref mb) = default_mb {
        contains_arg = format!("--contains={mb}");
        args.push(&contains_arg);
    }
    args.push("--format=%(refname:short)\t%(objectname)");
    args.push("refs/remotes/origin");

    let Ok(raw) = run_git_raw(repo, &args) else {
        return default_branch.to_string();
    };

    let mut best: Option<(usize, bool, String)> = None;

    for line in raw.lines() {
        let Some((ref_short, tip_oid)) = line.split_once('\t') else {
            continue;
        };
        let Some(branch_name) = ref_short.strip_prefix("origin/") else {
            continue;
        };
        if branch_name.is_empty()
            || branch_name == "HEAD"
            || branch_name == default_branch
            || branch_name == head
        {
            continue;
        }

        let Ok(mb) = run_git(repo, &["merge-base", ref_short, "HEAD"]) else {
            continue;
        };
        // Skip branches at or ahead of HEAD (e.g. child branches) so base..HEAD is non-empty.
        if mb == head_oid {
            continue;
        }
        if let Some(ref d_mb) = default_mb {
            if mb == *d_mb {
                continue;
            }
            if run_git(repo, &["merge-base", "--is-ancestor", d_mb, &mb]).is_err() {
                continue;
            }
        }

        let range = format!("{mb}..HEAD");
        let Ok(ahead_str) = run_git(repo, &["rev-list", "--count", &range]) else {
            continue;
        };
        let Ok(ahead) = ahead_str.parse::<usize>() else {
            continue;
        };
        if ahead == 0 {
            continue;
        }

        let is_exact_tip = tip_oid.trim() == mb;
        let is_better = match &best {
            None => true,
            Some((best_ahead, best_exact, _)) => {
                ahead < *best_ahead || (ahead == *best_ahead && is_exact_tip && !*best_exact)
            }
        };
        if is_better {
            best = Some((ahead, is_exact_tip, branch_name.to_string()));
        }
    }

    best.map(|(_, _, name)| name)
        .unwrap_or_else(|| default_branch.to_string())
}

pub fn parse_porcelain_uncommitted(raw: &str) -> Vec<LocalUncommittedFile> {
    let mut files = Vec::new();
    let entries: Vec<&str> = raw.split('\0').collect();
    let mut i = 0;
    while i < entries.len() {
        let entry = entries[i];
        i += 1;
        if entry.len() < 4 {
            continue;
        }
        let bytes = entry.as_bytes();
        let x = bytes[0] as char;
        let y = bytes[1] as char;
        let path = entry[3..].to_string();
        // Renames/copies in porcelain -z emit an extra NUL-terminated original path.
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            i += 1;
        }
        if x == '!' && y == '!' {
            continue;
        }
        let untracked = x == '?' && y == '?';
        let staged = !untracked && x != ' ';
        let status = if untracked {
            "untracked"
        } else if x == 'A' || y == 'A' {
            "added"
        } else if x == 'D' || y == 'D' {
            "deleted"
        } else if x == 'R' || y == 'R' {
            "renamed"
        } else {
            "modified"
        }
        .to_string();

        files.push(LocalUncommittedFile {
            path,
            status,
            staged,
            untracked,
        });
    }
    files
}

fn parse_commits(raw: &str) -> Vec<LocalCommitInfo> {
    let mut out = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim();
        if trimmed.is_empty() {
            continue;
        }
        let parts: Vec<&str> = trimmed.split('\x1f').collect();
        if parts.len() < 3 {
            continue;
        }
        let oid = parts[0].trim().to_string();
        let short_oid = oid.chars().take(7).collect();
        let subject = parts[1].trim().to_string();
        let body = parts[2].trim().to_string();
        out.push(LocalCommitInfo {
            oid,
            short_oid,
            subject,
            body,
        });
    }
    out
}

fn read_changed_files(repo: &str, base_ref: &str) -> Vec<LocalChangedFile> {
    let range = format!("{base_ref}...HEAD");
    let mut stats_by_path: HashMap<String, (usize, usize)> = HashMap::new();
    if let Ok(numstat) = run_git_raw(repo, &["diff", "--numstat", &range]) {
        for line in numstat.lines() {
            let mut cols = line.splitn(3, '\t');
            let Some(add_s) = cols.next() else { continue };
            let Some(del_s) = cols.next() else { continue };
            let Some(path) = cols.next() else { continue };
            let additions = add_s.parse::<usize>().unwrap_or(0);
            let deletions = del_s.parse::<usize>().unwrap_or(0);
            stats_by_path.insert(path.to_string(), (additions, deletions));
        }
    }

    let mut files = Vec::new();
    if let Ok(name_status) = run_git_raw(repo, &["diff", "--name-status", &range]) {
        for line in name_status.lines() {
            let parts: Vec<&str> = line.split('\t').collect();
            if parts.len() < 2 {
                continue;
            }
            let code = parts[0];
            let path = if (code.starts_with('R') || code.starts_with('C')) && parts.len() >= 3 {
                parts[2].to_string()
            } else {
                parts[1].to_string()
            };
            let status = match code.chars().next().unwrap_or('M') {
                'A' => "added",
                'D' => "removed",
                'R' => "renamed",
                _ => "modified",
            }
            .to_string();
            let (additions, deletions) = stats_by_path.get(&path).copied().unwrap_or((0, 0));
            files.push(LocalChangedFile {
                path,
                status,
                additions,
                deletions,
            });
        }
    }
    files
}

fn read_pr_template(repo_path: &str) -> Option<String> {
    let root = Path::new(repo_path);
    for rel in PR_TEMPLATE_PATHS {
        let candidate = root.join(rel);
        if candidate.is_file() {
            if let Ok(bytes) = std::fs::read(&candidate) {
                let slice = if bytes.len() > MAX_TEMPLATE_BYTES {
                    &bytes[..MAX_TEMPLATE_BYTES]
                } else {
                    &bytes[..]
                };
                let text = String::from_utf8_lossy(slice).trim().to_string();
                if !text.is_empty() {
                    return Some(text);
                }
            }
        }
    }
    None
}

#[tauri::command]
pub fn git_inspect_pr_branch(
    request: GitInspectPrBranchRequest,
) -> Result<LocalPrBranchInfo, String> {
    let repo = request.repo_path.trim();
    if repo.is_empty() || !Path::new(repo).is_dir() {
        return Err("Linked repository path does not exist.".to_string());
    }

    let owner_repo = run_git(repo, &["remote", "get-url", "origin"])
        .ok()
        .and_then(|url| parse_remote_owner_repo(&url));

    let head_branch = run_git(repo, &["symbolic-ref", "--quiet", "--short", "HEAD"]).ok();
    let remote_branches = list_remote_branches(repo);
    let default_branch = detect_default_branch(repo, &remote_branches);
    let base_branch = request
        .base_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            detect_base_branch(repo, head_branch.as_deref(), &default_branch, &remote_branches)
        });

    let has_upstream = run_git(
        repo,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .is_ok();

    let base_ref = resolve_base_ref(repo, &base_branch);
    let merge_base_oid = base_ref
        .as_deref()
        .and_then(|bref| run_git(repo, &["merge-base", bref, "HEAD"]).ok());

    let commits = if let Some(ref bref) = base_ref {
        let range = format!("{bref}..HEAD");
        let max_arg = format!("-n{MAX_COMMITS}");
        run_git_raw(
            repo,
            &[
                "log",
                "--reverse",
                &max_arg,
                "--format=%H%x1f%s%x1f%b%x1e",
                &range,
            ],
        )
        .map(|raw| parse_commits(&raw))
        .unwrap_or_default()
    } else {
        Vec::new()
    };

    let ahead_of_upstream = if has_upstream {
        run_git(repo, &["rev-list", "--count", "@{u}..HEAD"])
            .ok()
            .and_then(|s| s.parse::<usize>().ok())
            .unwrap_or(0)
    } else {
        commits.len()
    };

    let changed_files = base_ref
        .as_deref()
        .map(|bref| read_changed_files(repo, bref))
        .unwrap_or_default();

    let uncommitted_files = run_git_raw(repo, &["status", "--porcelain=v1", "-z"])
        .map(|raw| parse_porcelain_uncommitted(&raw))
        .unwrap_or_default();

    let pr_template = read_pr_template(repo);

    Ok(LocalPrBranchInfo {
        owner_repo,
        head_branch,
        default_branch,
        base_branch,
        remote_branches,
        has_upstream,
        ahead_of_upstream,
        commits,
        changed_files,
        uncommitted_files,
        pr_template,
        merge_base_oid,
    })
}

fn validate_repo_relative_path(path: &str) -> Result<(), String> {
    if path.is_empty() || path.starts_with('-') {
        return Err(format!("Invalid file path: {path}"));
    }
    let p = Path::new(path);
    if p.is_absolute()
        || p.components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(format!("Path escapes repository: {path}"));
    }
    Ok(())
}

#[tauri::command]
pub fn git_stage_and_commit(request: GitStageAndCommitRequest) -> Result<GitCommitResult, String> {
    let repo = request.repo_path.trim();
    if repo.is_empty() || !Path::new(repo).is_dir() {
        return Err("Linked repository path does not exist.".to_string());
    }
    let message = request.message.trim();
    if message.is_empty() {
        return Err("Commit message cannot be empty.".to_string());
    }
    if request.paths.is_empty() {
        return Err("Select at least one file to commit.".to_string());
    }
    for path in &request.paths {
        validate_repo_relative_path(path)?;
    }

    // Stage the selected paths (including deletions and untracked files).
    let mut add_args: Vec<&str> = vec!["add", "-A", "--"];
    for path in &request.paths {
        add_args.push(path.as_str());
    }
    run_git_raw(repo, &add_args)?;

    // Commit only the selected paths so unrelated pre-staged changes are not swept in.
    let mut commit_args: Vec<&str> = vec!["commit", "--only", "-m", message, "--"];
    for path in &request.paths {
        commit_args.push(path.as_str());
    }
    run_git_raw(repo, &commit_args)?;

    let commit_oid = run_git(repo, &["rev-parse", "HEAD"])?;
    let short_oid = commit_oid.chars().take(7).collect();
    Ok(GitCommitResult {
        commit_oid,
        short_oid,
    })
}

#[tauri::command]
pub fn git_push_branch(request: GitPushBranchRequest) -> Result<GitPushResult, String> {
    let repo = request.repo_path.trim();
    if repo.is_empty() || !Path::new(repo).is_dir() {
        return Err("Linked repository path does not exist.".to_string());
    }
    let branch = request.branch.trim();
    if branch.is_empty() || branch.starts_with('-') {
        return Err("Invalid branch name.".to_string());
    }

    let current = run_git(repo, &["symbolic-ref", "--quiet", "--short", "HEAD"])
        .map_err(|_| "Cannot push from a detached HEAD.".to_string())?;
    if current != branch {
        return Err(format!(
            "Repository is on '{current}', not '{branch}'. Refresh and try again."
        ));
    }

    let refspec = format!("refs/heads/{branch}:refs/heads/{branch}");
    if request.set_upstream {
        run_git_raw(repo, &["push", "--set-upstream", "origin", &refspec])?;
    } else {
        run_git_raw(repo, &["push", "origin", &refspec])?;
    }

    Ok(GitPushResult {
        branch: branch.to_string(),
        remote: "origin".to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    fn init_temp_repo() -> (std::path::PathBuf, std::path::PathBuf) {
        let base = std::env::temp_dir().join(format!(
            "stroll_pr_create_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let remote = base.join("remote.git");
        let work = base.join("work");
        fs::create_dir_all(&remote).unwrap();
        fs::create_dir_all(&work).unwrap();

        let git = |dir: &Path, args: &[&str]| {
            let out = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(args)
                .env("GIT_AUTHOR_NAME", "Test")
                .env("GIT_AUTHOR_EMAIL", "test@example.com")
                .env("GIT_COMMITTER_NAME", "Test")
                .env("GIT_COMMITTER_EMAIL", "test@example.com")
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };

        git(&remote, &["init", "--bare", "--initial-branch=main"]);
        git(&work, &["init", "--initial-branch=main"]);
        git(&work, &["config", "user.name", "Test"]);
        git(&work, &["config", "user.email", "test@example.com"]);
        git(&work, &["config", "commit.gpgsign", "false"]);
        git(
            &work,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        );
        fs::write(work.join("README.md"), "# Hello\n").unwrap();
        fs::create_dir_all(work.join(".github")).unwrap();
        fs::write(
            work.join(".github/pull_request_template.md"),
            "## Summary\n\n- \n",
        )
        .unwrap();
        git(&work, &["add", "."]);
        git(&work, &["commit", "-m", "Initial commit"]);
        git(&work, &["push", "-u", "origin", "main"]);
        (base, work)
    }

    #[test]
    fn parses_porcelain_uncommitted_entries() {
        let raw = " M src/app.ts\0?? src/new.ts\0A  src/staged.ts\0D  src/old.ts\0";
        let files = parse_porcelain_uncommitted(raw);
        assert_eq!(files.len(), 4);
        assert_eq!(files[0].path, "src/app.ts");
        assert_eq!(files[0].status, "modified");
        assert!(!files[0].staged);
        assert!(!files[0].untracked);

        assert_eq!(files[1].path, "src/new.ts");
        assert_eq!(files[1].status, "untracked");
        assert!(files[1].untracked);

        assert_eq!(files[2].path, "src/staged.ts");
        assert_eq!(files[2].status, "added");
        assert!(files[2].staged);

        assert_eq!(files[3].path, "src/old.ts");
        assert_eq!(files[3].status, "deleted");
        assert!(files[3].staged);
    }

    #[test]
    fn inspects_commits_stages_selected_and_pushes() {
        let (base, work) = init_temp_repo();
        let work_str = work.to_string_lossy().to_string();

        run_git(&work_str, &["checkout", "-b", "feat/demo"]).unwrap();
        fs::write(work.join("feature.ts"), "export const x = 1\n").unwrap();
        fs::write(work.join("scratch.txt"), "ignore me\n").unwrap();

        let before = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(before.head_branch.as_deref(), Some("feat/demo"));
        assert_eq!(before.default_branch, "main");
        assert_eq!(before.commits.len(), 0);
        assert_eq!(before.uncommitted_files.len(), 2);
        assert!(before
            .pr_template
            .as_deref()
            .unwrap()
            .contains("## Summary"));

        let commit = git_stage_and_commit(GitStageAndCommitRequest {
            repo_path: work_str.clone(),
            paths: vec!["feature.ts".to_string()],
            message: "Add demo feature".to_string(),
        })
        .unwrap();
        assert_eq!(commit.short_oid.len(), 7);

        let after_commit = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(after_commit.commits.len(), 1);
        assert_eq!(after_commit.commits[0].subject, "Add demo feature");
        assert_eq!(after_commit.changed_files.len(), 1);
        assert_eq!(after_commit.changed_files[0].path, "feature.ts");
        assert_eq!(after_commit.uncommitted_files.len(), 1);
        assert_eq!(after_commit.uncommitted_files[0].path, "scratch.txt");
        assert!(!after_commit.has_upstream);
        assert_eq!(after_commit.ahead_of_upstream, 1);

        let push = git_push_branch(GitPushBranchRequest {
            repo_path: work_str.clone(),
            branch: "feat/demo".to_string(),
            set_upstream: true,
        })
        .unwrap();
        assert_eq!(push.branch, "feat/demo");

        let after_push = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str,
            base_branch: None,
        })
        .unwrap();
        assert!(after_push.has_upstream);
        assert_eq!(after_push.ahead_of_upstream, 0);

        let _ = fs::remove_dir_all(base);
    }

    #[test]
    fn detects_stacked_and_default_base_branches() {
        let (base, work) = init_temp_repo();
        let work_str = work.to_string_lossy().to_string();

        // Create an unrelated feature branch off main and push it.
        run_git(&work_str, &["checkout", "-b", "feat/unrelated"]).unwrap();
        fs::write(work.join("unrelated.ts"), "export const u = 1\n").unwrap();
        run_git(&work_str, &["add", "unrelated.ts"]).unwrap();
        run_git(&work_str, &["commit", "-m", "Unrelated work"]).unwrap();
        run_git(&work_str, &["push", "-u", "origin", "feat/unrelated"]).unwrap();

        // Create part-1 off main and push it.
        run_git(&work_str, &["checkout", "main"]).unwrap();
        run_git(&work_str, &["checkout", "-b", "feat/part-1"]).unwrap();
        fs::write(work.join("part1.ts"), "export const p1 = 1\n").unwrap();
        run_git(&work_str, &["add", "part1.ts"]).unwrap();
        run_git(&work_str, &["commit", "-m", "Part 1"]).unwrap();
        run_git(&work_str, &["push", "-u", "origin", "feat/part-1"]).unwrap();

        // Create part-2 off part-1 and push it.
        run_git(&work_str, &["checkout", "-b", "feat/part-2"]).unwrap();
        fs::write(work.join("part2.ts"), "export const p2 = 2\n").unwrap();
        run_git(&work_str, &["add", "part2.ts"]).unwrap();
        run_git(&work_str, &["commit", "-m", "Part 2"]).unwrap();
        run_git(&work_str, &["push", "-u", "origin", "feat/part-2"]).unwrap();

        // Create part-3 off part-2 (not pushed yet).
        run_git(&work_str, &["checkout", "-b", "feat/part-3"]).unwrap();
        fs::write(work.join("part3.ts"), "export const p3 = 3\n").unwrap();
        run_git(&work_str, &["add", "part3.ts"]).unwrap();
        run_git(&work_str, &["commit", "-m", "Part 3"]).unwrap();

        // part-3 should detect part-2 (closest ancestor on origin), with 1 commit.
        let part3_info = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(part3_info.base_branch, "feat/part-2");
        assert_eq!(part3_info.commits.len(), 1);
        assert_eq!(part3_info.commits[0].subject, "Part 3");

        // Explicit base_branch override should still be respected.
        let part3_override = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: Some("main".to_string()),
        })
        .unwrap();
        assert_eq!(part3_override.base_branch, "main");
        assert_eq!(part3_override.commits.len(), 3);

        // part-2 should detect part-1 (not its child, and not main).
        run_git(&work_str, &["checkout", "feat/part-2"]).unwrap();
        let part2_info = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(part2_info.base_branch, "feat/part-1");
        assert_eq!(part2_info.commits.len(), 1);
        assert_eq!(part2_info.commits[0].subject, "Part 2");

        // part-1 (middle of stack) should detect main, never its child feat/part-2.
        run_git(&work_str, &["checkout", "feat/part-1"]).unwrap();
        let part1_info = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(part1_info.base_branch, "main");
        assert_eq!(part1_info.commits.len(), 1);

        // Even if part-1 receives a follow-up commit, part-2 still detects part-1.
        fs::write(work.join("part1_extra.ts"), "export const p1b = 1\n").unwrap();
        run_git(&work_str, &["add", "part1_extra.ts"]).unwrap();
        run_git(&work_str, &["commit", "-m", "Part 1 follow-up"]).unwrap();
        run_git(&work_str, &["push", "origin", "feat/part-1"]).unwrap();

        run_git(&work_str, &["checkout", "feat/part-2"]).unwrap();
        let part2_after_parent_update = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str.clone(),
            base_branch: None,
        })
        .unwrap();
        assert_eq!(part2_after_parent_update.base_branch, "feat/part-1");
        assert_eq!(part2_after_parent_update.commits.len(), 1);

        // gh-merge-base config override is respected when pointing to a valid remote branch.
        run_git(
            &work_str,
            &["config", "branch.feat/part-3.gh-merge-base", "main"],
        )
        .unwrap();
        run_git(&work_str, &["checkout", "feat/part-3"]).unwrap();
        let part3_gh_config = git_inspect_pr_branch(GitInspectPrBranchRequest {
            repo_path: work_str,
            base_branch: None,
        })
        .unwrap();
        assert_eq!(part3_gh_config.base_branch, "main");

        let _ = fs::remove_dir_all(base);
    }
}
