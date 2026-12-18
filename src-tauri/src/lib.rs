pub mod commands;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            commands::get_runtime_info,
            commands::open_in_local_editor,
            commands::ast::resolve_repo_symbol,
            commands::ast_equiv::analyze_ast_equivalence,
            commands::checkout::git_checkout_pr,
            commands::checkout::git_local_status,
            commands::csharp_index::index_csharp_types,
            commands::gh::get_gh_auth_token,
            commands::git::git_blame_line,
            commands::git::git_read_blobs,
            commands::git::inspect_local_repo,
            commands::keychain::save_github_token,
            commands::keychain::load_github_token,
            commands::keychain::delete_github_token,
            commands::pr_cache::save_pr_cache,
            commands::pr_cache::load_pr_cache,
            commands::pr_cache::list_pr_cache_keys,
            commands::pr_cache::clear_pr_cache,
            commands::pr_create::git_inspect_pr_branch,
            commands::pr_create::git_stage_and_commit,
            commands::pr_create::git_push_branch,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Stroll Tauri application");
}
