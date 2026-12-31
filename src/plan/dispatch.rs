//! The first allocation is the real scheduling decision. Optional previews
//! continue from that exact allocation, advancing only at completion events.
use super::{Graph, Mode, Overlaps, Request, State, Task, writer};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Timeline<'a> {
    makespan: u32,
    peak_parallel: usize,
    tasks: Vec<Interval<'a>>,
}

#[derive(Serialize)]
struct Interval<'a> {
    id: &'a str,
    start: u32,
    end: u32,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    active: bool,
}

enum Delay {
    Parallel,
    Files,
    Engine,
}

struct Pool<'a> {
    request: &'a Request,
    overlaps: &'a Overlaps,
    active: Vec<usize>,
    busy: HashMap<&'a str, usize>,
    // The normal pump only needs one scan of active writers. For a multi-
    // event simulation count conflicts on entry/exit to avoid cubic scans.
    conflicts: Option<Vec<u16>>,
}

impl<'a> Pool<'a> {
    fn new(request: &'a Request, overlaps: &'a Overlaps) -> Self {
        let indexed =
            request.timeline && request.workflow == Mode::Adaptive && !overlaps.warnings.is_empty();
        Self {
            request,
            overlaps,
            active: vec![],
            busy: HashMap::new(),
            conflicts: indexed.then(|| vec![0; request.tasks.len()]),
        }
    }

    fn delay(&self, i: usize) -> Option<Delay> {
        let t = &self.request.tasks[i];
        if self.active.len() >= self.request.max_parallel {
            return Some(Delay::Parallel);
        }
        if self.request.workflow == Mode::Adaptive
            && writer(t)
            && !self.overlaps.warnings.is_empty()
            && self.conflicts.as_ref().map_or_else(
                || self.conflicting_writer(i).is_some(),
                |count| count[i] != 0,
            )
        {
            return Some(Delay::Files);
        }
        if self
            .request
            .engine_limits
            .get(&t.engine)
            .is_some_and(|limit| self.busy.get(t.engine.as_str()).copied().unwrap_or(0) >= *limit)
        {
            return Some(Delay::Engine);
        }
        None
    }

    fn conflicting_writer(&self, i: usize) -> Option<usize> {
        self.active
            .iter()
            .copied()
            .find(|&j| self.overlaps.conflicts(i, j))
    }

    fn reason(&self, i: usize, delay: Delay) -> String {
        let tasks = &self.request.tasks;
        match delay {
            Delay::Parallel => "maxParallel reached".into(),
            Delay::Files => {
                let other = self.conflicting_writer(i).expect("counted active writer");
                format!("Shared files with {}", tasks[other].id)
            }
            Delay::Engine => format!("Engine limit reached for {}", tasks[i].engine),
        }
    }

    fn account(&mut self, i: usize, entering: bool) {
        let t = &self.request.tasks[i];
        if self.request.engine_limits.contains_key(&t.engine) {
            let count = self.busy.entry(&t.engine).or_default();
            if entering { *count += 1 } else { *count -= 1 }
        }
        if writer(t)
            && let Some(counts) = &mut self.conflicts
        {
            for (j, count) in counts.iter_mut().enumerate() {
                if self.overlaps.conflicts(i, j) {
                    if entering { *count += 1 } else { *count -= 1 }
                }
            }
        }
    }

    fn occupy(&mut self, i: usize) {
        self.active.push(i);
        self.account(i, true);
    }

    fn complete(&mut self, now: u32, ends: &[u32], graph: &Graph, pending: &mut [usize]) {
        for k in (0..self.active.len()).rev() {
            let i = self.active[k];
            if ends[i] == now {
                self.active.swap_remove(k);
                self.account(i, false);
                for &child in &graph.children[i] {
                    // A queued child may already be blocked by another
                    // parent or the budget. Only live children have a count.
                    if pending[child] > 0 {
                        pending[child] -= 1;
                    }
                }
            }
        }
    }
}

impl<'a> Timeline<'a> {
    fn record(&mut self, task: &'a Task, now: u32) -> u32 {
        let end = now + task.weight;
        self.tasks.push(Interval {
            id: &task.id,
            start: now,
            end,
            active: task.state != State::Queued,
        });
        self.makespan = self.makespan.max(end);
        end
    }
}

pub(super) fn allocate<'a>(
    request: &'a Request,
    graph: &Graph,
    overlaps: &Overlaps,
    ranked: &[usize],
    mut pending: Vec<usize>,
    waiting: &mut Vec<Value>,
) -> (Vec<&'a str>, Option<Value>) {
    let tasks = &request.tasks;
    let mut pool = Pool::new(request, overlaps);
    let mut timeline = Timeline::default();
    let mut ends = vec![0; tasks.len()];
    for &i in graph.waves.iter().flatten() {
        if matches!(
            tasks[i].state,
            State::Preparing | State::Running | State::Finishing
        ) {
            pool.occupy(i);
            if request.timeline {
                ends[i] = timeline.record(&tasks[i], 0);
            }
        }
    }
    let mut start = vec![];
    let mut now = 0;
    loop {
        for &i in ranked {
            if pending[i] != 0 || ends[i] != 0 {
                continue;
            }
            if let Some(delay) = pool.delay(i) {
                if now == 0 {
                    waiting.push(json!({"id":tasks[i].id, "reason":pool.reason(i, delay)}));
                }
                continue;
            }
            pool.occupy(i);
            if now == 0 {
                start.push(tasks[i].id.as_str());
            }
            if request.timeline {
                ends[i] = timeline.record(&tasks[i], now);
            }
        }
        if !request.timeline {
            return (start, None);
        }
        timeline.peak_parallel = timeline.peak_parallel.max(pool.active.len());
        let Some(next) = pool.active.iter().map(|&i| ends[i]).min() else {
            return (start, Some(json!(timeline)));
        };
        // Release simultaneous completions together before considering a
        // newly ready child. Never impose a barrier on a slower sibling.
        now = next;
        pool.complete(now, &ends, graph, &mut pending);
    }
}
