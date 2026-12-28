//! Terminal wire types: `terminal.open/attach/write/resize` payloads and the attach stream.
//!
//! Mirrors `packages/contracts/src/terminal.ts` in the Oyins repo. Decoding is lenient:
//! unknown fields are ignored so a newer server does not break this client.

use serde::Deserialize;

#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalSnapshot {
    pub thread_id: String,
    pub terminal_id: String,
    pub cwd: String,
    pub worktree_path: Option<String>,
    pub status: String,
    pub pid: Option<i64>,
    pub history: String,
    pub label: String,
    pub exit_code: Option<i64>,
    pub error: Option<String>,
    pub cols: Option<u64>,
    pub rows: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(tag = "type")]
pub enum TerminalStreamEvent {
    #[serde(rename = "snapshot")]
    Snapshot { snapshot: TerminalSnapshot },
    #[serde(rename = "output")]
    Output {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
        data: String,
    },
    #[serde(rename = "exited")]
    Exited {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
        #[serde(rename = "exitCode", default)]
        exit_code: Option<i64>,
        #[serde(rename = "exitSignal", default)]
        exit_signal: Option<String>,
    },
    #[serde(rename = "closed")]
    Closed {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
    },
    #[serde(rename = "error")]
    Error {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
        message: String,
    },
    #[serde(rename = "cleared")]
    Cleared {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
    },
    #[serde(rename = "restarted")]
    Restarted { snapshot: TerminalSnapshot },
    #[serde(rename = "activity")]
    Activity {
        #[serde(rename = "threadId", default)]
        thread_id: String,
        #[serde(rename = "terminalId", default)]
        terminal_id: String,
        #[serde(rename = "hasRunningSubprocess", default)]
        has_running_subprocess: bool,
        #[serde(default)]
        label: String,
    },
}

impl TerminalStreamEvent {
    pub fn thread_id(&self) -> &str {
        match self {
            TerminalStreamEvent::Snapshot { snapshot } => &snapshot.thread_id,
            TerminalStreamEvent::Restarted { snapshot } => &snapshot.thread_id,
            TerminalStreamEvent::Output { thread_id, .. }
            | TerminalStreamEvent::Exited { thread_id, .. }
            | TerminalStreamEvent::Closed { thread_id, .. }
            | TerminalStreamEvent::Error { thread_id, .. }
            | TerminalStreamEvent::Cleared { thread_id, .. }
            | TerminalStreamEvent::Activity { thread_id, .. } => thread_id,
        }
    }

    pub fn terminal_id(&self) -> &str {
        match self {
            TerminalStreamEvent::Snapshot { snapshot } => &snapshot.terminal_id,
            TerminalStreamEvent::Restarted { snapshot } => &snapshot.terminal_id,
            TerminalStreamEvent::Output { terminal_id, .. }
            | TerminalStreamEvent::Exited { terminal_id, .. }
            | TerminalStreamEvent::Closed { terminal_id, .. }
            | TerminalStreamEvent::Error { terminal_id, .. }
            | TerminalStreamEvent::Cleared { terminal_id, .. }
            | TerminalStreamEvent::Activity { terminal_id, .. } => terminal_id,
        }
    }
}

/// Parses one attach-stream value; returns `None` for shapes this client does not know.
pub fn parse_terminal_event(value: &serde_json::Value) -> Option<TerminalStreamEvent> {
    serde_json::from_value(value.clone()).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_snapshot_decodes_with_unknown_fields_ignored() {
        let event = parse_terminal_event(&json!({
            "type": "snapshot",
            "snapshot": {
                "threadId": "t1", "terminalId": "term-1-personal",
                "cwd": "/tmp/p", "worktreePath": null, "status": "running",
                "pid": 42, "history": "hello\r\n", "label": "zsh",
                "exitCode": null, "sequence": 7, "someFutureField": true
            }
        }))
        .expect("snapshot parses");
        assert_eq!(event.thread_id(), "t1");
        assert_eq!(event.terminal_id(), "term-1-personal");
        match event {
            TerminalStreamEvent::Snapshot { snapshot } => {
                assert_eq!(snapshot.history, "hello\r\n");
                assert_eq!(snapshot.pid, Some(42));
            }
            other => panic!("expected snapshot, got {other:?}"),
        }
    }

    #[test]
    fn an_output_event_decodes() {
        let event = parse_terminal_event(&json!({
            "type": "output", "threadId": "t1", "terminalId": "term-1", "data": "abc"
        }))
        .expect("output parses");
        assert!(matches!(event, TerminalStreamEvent::Output { .. }));
    }
}
