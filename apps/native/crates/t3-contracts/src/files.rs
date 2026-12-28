//! Project file wire types: `projects.listEntries` and `projects.readFile`.
//!
//! Mirrors `packages/contracts/src/project.ts` in the Oyins repo.

use serde::Deserialize;

#[derive(Clone, Debug, Deserialize)]
pub struct ProjectEntry {
    pub path: String,
    pub kind: String,
    #[serde(default)]
    pub ignored: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectListEntriesResult {
    #[serde(default)]
    pub entries: Vec<ProjectEntry>,
    #[serde(default)]
    pub truncated: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectReadFileResult {
    pub relative_path: String,
    #[serde(default)]
    pub contents: String,
    #[serde(default)]
    pub byte_length: u64,
    #[serde(default)]
    pub truncated: bool,
    #[serde(default)]
    pub exists: Option<bool>,
    #[serde(default)]
    pub read_only: Option<bool>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_entries_decode() {
        let result: ProjectListEntriesResult = serde_json::from_value(serde_json::json!({
            "entries": [
                {"path": "src/main.ts", "kind": "file"},
                {"path": "docs", "kind": "directory", "ignored": true}
            ],
            "truncated": false
        }))
        .expect("entries decode");
        assert_eq!(result.entries.len(), 2);
        assert_eq!(result.entries[1].kind, "directory");
    }

    #[test]
    fn read_file_decode() {
        let result: ProjectReadFileResult = serde_json::from_value(serde_json::json!({
            "relativePath": "a.txt", "contents": "hi", "byteLength": 2, "truncated": false
        }))
        .expect("read file decodes");
        assert_eq!(result.contents, "hi");
    }
}
