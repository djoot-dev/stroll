use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use tree_sitter::{Language, Node, Parser};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HunkLineInput {
    pub id: String,
    pub old_lines: Vec<usize>,
    pub new_lines: Vec<usize>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeAstEquivalenceRequest {
    pub path: String,
    pub base_content: String,
    pub head_content: String,
    pub hunks: Vec<HunkLineInput>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum EquivalenceKind {
    None,
    FormatOnly,
    ImportOrder,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HunkEquivalenceResult {
    pub id: String,
    pub kind: EquivalenceKind,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AnalyzeAstEquivalenceResponse {
    pub supported: bool,
    pub file_mechanical_only: bool,
    pub hunks: Vec<HunkEquivalenceResult>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct AstToken {
    kind: String,
    text: String,
    start_line: usize,
    end_line: usize,
    is_trailing_comma: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LangKind {
    TypeScript,
    Tsx,
    JavaScript,
    Rust,
    Python,
    CSharp,
}

fn lang_for_path(path: &str) -> Option<(LangKind, Language)> {
    let ext = path.rsplit('.').next()?.to_ascii_lowercase();
    match ext.as_str() {
        "ts" | "mts" | "cts" => Some((
            LangKind::TypeScript,
            tree_sitter_typescript::LANGUAGE_TYPESCRIPT.into(),
        )),
        "tsx" => Some((LangKind::Tsx, tree_sitter_typescript::LANGUAGE_TSX.into())),
        "js" | "jsx" | "mjs" | "cjs" => {
            Some((LangKind::JavaScript, tree_sitter_javascript::LANGUAGE.into()))
        }
        "rs" => Some((LangKind::Rust, tree_sitter_rust::LANGUAGE.into())),
        "py" => Some((LangKind::Python, tree_sitter_python::LANGUAGE.into())),
        "cs" => Some((LangKind::CSharp, tree_sitter_c_sharp::LANGUAGE.into())),
        _ => None,
    }
}

fn is_comment_node(kind: &str) -> bool {
    matches!(kind, "comment" | "line_comment" | "block_comment")
}

fn is_import_node(lang: LangKind, kind: &str) -> bool {
    match lang {
        LangKind::TypeScript | LangKind::Tsx | LangKind::JavaScript => kind == "import_statement",
        LangKind::Rust => kind == "use_declaration",
        LangKind::Python => matches!(kind, "import_statement" | "import_from_statement"),
        LangKind::CSharp => kind == "using_directive",
    }
}

fn is_trailing_comma_safe(lang: LangKind, node: Node) -> bool {
    if node.kind() != "," {
        return false;
    }
    let Some(parent) = node.parent() else {
        return false;
    };
    if lang == LangKind::Python && matches!(parent.kind(), "tuple" | "tuple_pattern") {
        // In Python, `(x,)` is a 1-tuple whereas `(x)` is not.
        return false;
    }
    if let Some(next) = node.next_named_sibling().or_else(|| node.next_sibling()) {
        // If there's a non-comment sibling after the comma, check if it's a closing delimiter.
        let mut cur = Some(next);
        while let Some(sib) = cur {
            if is_comment_node(sib.kind()) {
                cur = sib.next_sibling();
                continue;
            }
            return matches!(sib.kind(), ")" | "]" | "}" | ">");
        }
    }
    false
}

fn collect_tokens(node: Node, source: &str, lang: LangKind, out: &mut Vec<AstToken>) {
    if is_comment_node(node.kind()) {
        return;
    }
    if node.child_count() == 0 {
        let text = node.utf8_text(source.as_bytes()).unwrap_or("");
        if text.trim().is_empty() {
            return;
        }
        out.push(AstToken {
            kind: node.kind().to_string(),
            text: text.to_string(),
            start_line: node.start_position().row + 1,
            end_line: node.end_position().row + 1,
            is_trailing_comma: is_trailing_comma_safe(lang, node),
        });
        return;
    }

    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        collect_tokens(child, source, lang, out);
    }
}

fn has_error_on_lines(node: Node, lines: &HashSet<usize>) -> bool {
    if lines.is_empty() || !node.has_error() {
        return false;
    }
    let start_line = node.start_position().row + 1;
    let end_line = node.end_position().row + 1;
    let overlaps = (start_line..=end_line).any(|l| lines.contains(&l));
    if !overlaps {
        return false;
    }
    if node.is_error() || node.is_missing() {
        return true;
    }
    let mut cursor = node.walk();
    for child in node.children(&mut cursor) {
        if has_error_on_lines(child, lines) {
            return true;
        }
    }
    false
}

fn tokens_for_lines<'a>(
    tokens: &'a [AstToken],
    lines: &HashSet<usize>,
) -> Vec<(&'a str, &'a str)> {
    tokens
        .iter()
        .filter(|t| !t.is_trailing_comma)
        .filter(|t| (t.start_line..=t.end_line).any(|l| lines.contains(&l)))
        .map(|t| (t.kind.as_str(), t.text.as_str()))
        .collect()
}

fn normalized_import_signatures(
    root: Node,
    source: &str,
    lang: LangKind,
    lines: &HashSet<usize>,
) -> Option<Vec<Vec<(String, String)>>> {
    if lines.is_empty() {
        return None;
    }
    let mut signatures = Vec::new();
    let mut covered_lines = HashSet::new();
    let mut cursor = root.walk();

    for child in root.children(&mut cursor) {
        if is_comment_node(child.kind()) {
            continue;
        }
        let start_line = child.start_position().row + 1;
        let end_line = child.end_position().row + 1;
        let overlaps = (start_line..=end_line).any(|l| lines.contains(&l));
        if !overlaps {
            continue;
        }
        if !is_import_node(lang, child.kind()) {
            return None;
        }
        for l in start_line..=end_line {
            covered_lines.insert(l);
        }
        let mut import_tokens = Vec::new();
        collect_tokens(child, source, lang, &mut import_tokens);
        let sig: Vec<(String, String)> = import_tokens
            .into_iter()
            .filter(|t| !t.is_trailing_comma)
            .map(|t| (t.kind, t.text))
            .collect();
        signatures.push(sig);
    }

    if signatures.is_empty() {
        return None;
    }
    signatures.sort();
    Some(signatures)
}

pub fn analyze_ast_equivalence_impl(
    request: &AnalyzeAstEquivalenceRequest,
) -> Result<AnalyzeAstEquivalenceResponse, String> {
    let Some((lang_kind, ts_lang)) = lang_for_path(&request.path) else {
        return Ok(AnalyzeAstEquivalenceResponse {
            supported: false,
            file_mechanical_only: false,
            hunks: request
                .hunks
                .iter()
                .map(|h| HunkEquivalenceResult {
                    id: h.id.clone(),
                    kind: EquivalenceKind::None,
                    reason: None,
                })
                .collect(),
        });
    };

    let mut parser = Parser::new();
    parser
        .set_language(&ts_lang)
        .map_err(|e| format!("Failed to configure tree-sitter language: {e}"))?;

    let base_tree = parser
        .parse(&request.base_content, None)
        .ok_or_else(|| "Failed to parse base file".to_string())?;
    let head_tree = parser
        .parse(&request.head_content, None)
        .ok_or_else(|| "Failed to parse head file".to_string())?;

    let mut base_tokens = Vec::new();
    collect_tokens(
        base_tree.root_node(),
        &request.base_content,
        lang_kind,
        &mut base_tokens,
    );

    let mut head_tokens = Vec::new();
    collect_tokens(
        head_tree.root_node(),
        &request.head_content,
        lang_kind,
        &mut head_tokens,
    );

    let mut results = Vec::with_capacity(request.hunks.len());

    for hunk in &request.hunks {
        let old_set: HashSet<usize> = hunk.old_lines.iter().copied().collect();
        let new_set: HashSet<usize> = hunk.new_lines.iter().copied().collect();

        if old_set.is_empty() && new_set.is_empty() {
            results.push(HunkEquivalenceResult {
                id: hunk.id.clone(),
                kind: EquivalenceKind::None,
                reason: None,
            });
            continue;
        }

        if has_error_on_lines(base_tree.root_node(), &old_set)
            || has_error_on_lines(head_tree.root_node(), &new_set)
        {
            results.push(HunkEquivalenceResult {
                id: hunk.id.clone(),
                kind: EquivalenceKind::None,
                reason: None,
            });
            continue;
        }

        let old_slice = tokens_for_lines(&base_tokens, &old_set);
        let new_slice = tokens_for_lines(&head_tokens, &new_set);

        if old_slice == new_slice {
            let reason = if old_slice.is_empty() {
                "Comments or whitespace only".to_string()
            } else {
                "Formatting or whitespace only — identical AST tokens".to_string()
            };
            results.push(HunkEquivalenceResult {
                id: hunk.id.clone(),
                kind: EquivalenceKind::FormatOnly,
                reason: Some(reason),
            });
            continue;
        }

        if let (Some(base_imports), Some(head_imports)) = (
            normalized_import_signatures(
                base_tree.root_node(),
                &request.base_content,
                lang_kind,
                &old_set,
            ),
            normalized_import_signatures(
                head_tree.root_node(),
                &request.head_content,
                lang_kind,
                &new_set,
            ),
        ) {
            if base_imports == head_imports {
                results.push(HunkEquivalenceResult {
                    id: hunk.id.clone(),
                    kind: EquivalenceKind::ImportOrder,
                    reason: Some("Reordered imports only — identical import set".to_string()),
                });
                continue;
            }
        }

        results.push(HunkEquivalenceResult {
            id: hunk.id.clone(),
            kind: EquivalenceKind::None,
            reason: None,
        });
    }

    let file_mechanical_only = !results.is_empty()
        && results
            .iter()
            .all(|r| r.kind != EquivalenceKind::None);

    Ok(AnalyzeAstEquivalenceResponse {
        supported: true,
        file_mechanical_only,
        hunks: results,
    })
}

#[tauri::command]
pub fn analyze_ast_equivalence(
    request: AnalyzeAstEquivalenceRequest,
) -> Result<AnalyzeAstEquivalenceResponse, String> {
    analyze_ast_equivalence_impl(&request)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_format_only_line_wrap_and_trailing_comma_in_ts() {
        let base = "export function greet(a: string, b: string) {\n  return foo(a, b)\n}\n";
        let head = "export function greet(\n  a: string,\n  b: string,\n) {\n  return foo(\n    a,\n    b,\n  )\n}\n";

        let resp = analyze_ast_equivalence_impl(&AnalyzeAstEquivalenceRequest {
            path: "src/greet.ts".to_string(),
            base_content: base.to_string(),
            head_content: head.to_string(),
            hunks: vec![HunkLineInput {
                id: "hunk-0".to_string(),
                old_lines: vec![1, 2],
                new_lines: vec![1, 2, 3, 4, 5, 6, 7, 8],
            }],
        })
        .unwrap();

        assert!(resp.supported);
        assert!(resp.file_mechanical_only);
        assert_eq!(resp.hunks[0].kind, EquivalenceKind::FormatOnly);
    }

    #[test]
    fn detects_comment_only_addition_as_format_only() {
        let base = "const x = 1\n";
        let head = "// Explain why\nconst x = 1\n";

        let resp = analyze_ast_equivalence_impl(&AnalyzeAstEquivalenceRequest {
            path: "src/a.ts".to_string(),
            base_content: base.to_string(),
            head_content: head.to_string(),
            hunks: vec![HunkLineInput {
                id: "hunk-0".to_string(),
                old_lines: vec![],
                new_lines: vec![1],
            }],
        })
        .unwrap();

        assert_eq!(resp.hunks[0].kind, EquivalenceKind::FormatOnly);
        assert!(resp.file_mechanical_only);
    }

    #[test]
    fn detects_reordered_imports_in_ts() {
        let base = "import { z } from './z'\nimport { a } from './a'\n\nexport const x = a + z\n";
        let head = "import { a } from './a'\nimport { z } from './z'\n\nexport const x = a + z\n";

        let resp = analyze_ast_equivalence_impl(&AnalyzeAstEquivalenceRequest {
            path: "src/a.ts".to_string(),
            base_content: base.to_string(),
            head_content: head.to_string(),
            hunks: vec![HunkLineInput {
                id: "hunk-0".to_string(),
                old_lines: vec![1, 2],
                new_lines: vec![1, 2],
            }],
        })
        .unwrap();

        assert_eq!(resp.hunks[0].kind, EquivalenceKind::ImportOrder);
        assert!(resp.file_mechanical_only);
    }

    #[test]
    fn does_not_flag_added_import_or_logic_change() {
        let base = "import { a } from './a'\nexport const x = a + 1\n";
        let head = "import { a } from './a'\nimport { b } from './b'\nexport const x = a + 2\n";

        let resp = analyze_ast_equivalence_impl(&AnalyzeAstEquivalenceRequest {
            path: "src/a.ts".to_string(),
            base_content: base.to_string(),
            head_content: head.to_string(),
            hunks: vec![
                HunkLineInput {
                    id: "hunk-0".to_string(),
                    old_lines: vec![],
                    new_lines: vec![2],
                },
                HunkLineInput {
                    id: "hunk-1".to_string(),
                    old_lines: vec![2],
                    new_lines: vec![3],
                },
            ],
        })
        .unwrap();

        assert_eq!(resp.hunks[0].kind, EquivalenceKind::None);
        assert_eq!(resp.hunks[1].kind, EquivalenceKind::None);
        assert!(!resp.file_mechanical_only);
    }

    #[test]
    fn preserves_python_single_element_tuple_distinction() {
        let base = "x = (a,)\n";
        let head = "x = (a)\n";

        let resp = analyze_ast_equivalence_impl(&AnalyzeAstEquivalenceRequest {
            path: "script.py".to_string(),
            base_content: base.to_string(),
            head_content: head.to_string(),
            hunks: vec![HunkLineInput {
                id: "hunk-0".to_string(),
                old_lines: vec![1],
                new_lines: vec![1],
            }],
        })
        .unwrap();

        assert_eq!(resp.hunks[0].kind, EquivalenceKind::None);
    }
}
