//! Early scheduling checks only. Integration still validates the original
//! commits, attempts, review evidence and scope through the gate.
use super::{State, Task};
use serde_json::Value;
use std::collections::HashMap;

impl Task {
    pub(super) fn stale_reason(
        &self,
        parents: &[usize],
        tasks: &[Task],
        failed: &[bool],
    ) -> Option<String> {
        let raw = self.head_sha.is_some() || self.attempt.is_some() || !self.pins.is_null();
        let compact = self.revision.is_some() || self.input_revisions.is_some();
        if !raw && !compact {
            return None; // A topology-only plan carries no version claims.
        }

        let invalid = || format!("Task {} has stale or incomplete snapshot metadata", self.id);
        let revisions = self.input_revisions.as_deref().unwrap_or_default();
        let mut pins = HashMap::new();
        if compact {
            // The host interns each (headSha, attempt) pair for this call.
            // Zero is invalid. Positions follow the declared dependency order.
            if raw || self.revision.unwrap_or(0) == 0 || revisions.len() != parents.len() {
                return Some(invalid());
            }
        } else {
            if self.attempt.is_none()
                || self.head_sha.as_deref().is_none_or(|s| s.trim().is_empty())
            {
                return Some(invalid());
            }
            // Parse raw pins only on completed tasks. Bad recorded evidence
            // invalidates its owner without stopping unrelated workers.
            let entries = match &self.pins {
                Value::Null => &[][..],
                Value::Array(entries) => entries,
                _ => return Some(invalid()),
            };
            if entries.len() != parents.len() {
                return Some(invalid());
            }
            for pin in entries {
                let Some(id) = pin["id"].as_str() else {
                    return Some(invalid());
                };
                if pins.insert(id, pin).is_some() {
                    return Some(invalid());
                }
            }
        }
        for (slot, &i) in parents.iter().enumerate() {
            let parent = &tasks[i];
            let current = if compact {
                parent.revision == Some(revisions[slot])
            } else {
                pins.get(parent.id.as_str()).is_some_and(|pin| {
                    parent.attempt.is_some()
                        && pin["attempt"].as_u64() == parent.attempt.map(u64::from)
                        && pin["headSha"].as_str() == parent.head_sha.as_deref()
                })
            };
            if parent.state != State::Done || failed[i] || !current {
                return Some(format!(
                    "Task {} has stale input from {}",
                    self.id, parent.id
                ));
            }
        }
        None
    }
}
