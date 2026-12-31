//! Compare deterministic dispatch orders using the same admission tests as
//! the live pump. No worker is launched or preempted by a simulation.
use super::{Graph, Mode, Overlaps, Request, Scheduling, State, Task, Writers};
use serde::Serialize;
use serde_json::{Value, json};
use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap};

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

pub(super) struct Allocation<'a> {
    pub start: Vec<&'a str>,
    pub waiting: Vec<Value>,
    pub timeline: Option<Value>,
    pub optimization: Option<Value>,
}

// Shared by every candidate. Index engine limits once rather than hashing
// strings for every ready task at every virtual completion.
struct Limits<'a> {
    req: &'a Request,
    engine: Vec<usize>,
    caps: Vec<usize>,
    overlap: Option<&'a Overlaps>,
    locks: Vec<Writers>,
    running: Vec<usize>,
}

impl<'a> Limits<'a> {
    fn new(req: &'a Request, graph: &Graph, overlaps: &'a Overlaps) -> Self {
        let mut caps = vec![super::MAX_TASKS]; // unlimited engines share slot zero
        let mut index = HashMap::new();
        for (id, &cap) in &req.engine_limits {
            index.insert(id, caps.len());
            caps.push(cap);
        }
        let engine = req
            .tasks
            .iter()
            .map(|t| index.get(&t.engine).copied().unwrap_or(0))
            .collect();
        let running = graph
            .waves
            .iter()
            .flatten()
            .copied()
            .filter(|&i| {
                matches!(
                    req.tasks[i].state,
                    State::Preparing | State::Running | State::Finishing
                )
            })
            .collect();
        let overlap =
            (req.workflow == Mode::Adaptive && !overlaps.warnings.is_empty()).then_some(overlaps);
        // Store both directions only for simulations. A worker can then
        // reserve every conflicting file scope with one bitset union.
        let mut locks = Vec::new();
        if let Some(table) = overlap.filter(|_| req.simulate()) {
            locks = table.covered_by.clone();
            for (i, row) in table.covered_by.iter().enumerate() {
                for (word, &bits) in row.0.iter().enumerate() {
                    let mut bits = bits;
                    while bits != 0 {
                        locks[word * 64 + bits.trailing_zeros() as usize].insert(i);
                        bits &= bits - 1;
                    }
                }
            }
        }
        Self {
            req,
            engine,
            caps,
            overlap,
            locks,
            running,
        }
    }

    // Bound the solve using dependency length and available parallelism.
    // Existing workers can temporarily exceed newly lowered limits.
    fn lower_bound(&self, order: &[usize], cost: &[u32]) -> u32 {
        let mut busy = vec![0; self.caps.len()];
        let mut load = vec![0u32; self.caps.len()];
        for &i in &self.running {
            busy[self.engine[i]] += 1;
        }
        for &i in order.iter().chain(&self.running) {
            load[self.engine[i]] += self.req.tasks[i].weight;
        }
        let slots = self.req.max_parallel.max(self.running.len()) as u32;
        let mut bound = load.iter().sum::<u32>().div_ceil(slots);
        for e in 1..load.len() {
            bound = bound.max(load[e].div_ceil(self.caps[e].max(busy[e]) as u32));
        }
        bound.max(cost.iter().copied().max().unwrap_or(0))
    }
}

enum Delay {
    Parallel,
    Files,
    Engine,
}

struct Pool<'a> {
    limits: &'a Limits<'a>,
    active: Vec<usize>,
    busy: Vec<usize>,
    locked: Writers,
}

impl<'a> Pool<'a> {
    fn new(limits: &'a Limits<'a>) -> Self {
        Self {
            limits,
            active: vec![],
            busy: vec![0; limits.caps.len()],
            locked: Writers::default(),
        }
    }

    fn conflict(&self, i: usize) -> Option<usize> {
        let overlap = self.limits.overlap?;
        self.active
            .iter()
            .copied()
            .find(|&j| overlap.conflicts(i, j))
    }

    fn delay(&self, i: usize) -> Option<Delay> {
        if self.active.len() >= self.limits.req.max_parallel {
            return Some(Delay::Parallel);
        }
        if self.locked.contains(i) || (self.limits.locks.is_empty() && self.conflict(i).is_some()) {
            return Some(Delay::Files);
        }
        let e = self.limits.engine[i];
        (self.busy[e] >= self.limits.caps[e]).then_some(Delay::Engine)
    }

    fn reason(&self, i: usize, delay: Delay) -> String {
        let tasks = &self.limits.req.tasks;
        match delay {
            Delay::Parallel => "maxParallel reached".into(),
            Delay::Files => {
                let other = self.conflict(i).expect("active writer holds the scope");
                format!("Shared files with {}", tasks[other].id)
            }
            Delay::Engine => format!("Engine limit reached for {}", tasks[i].engine),
        }
    }

    fn occupy(&mut self, i: usize) {
        self.active.push(i);
        self.busy[self.limits.engine[i]] += 1;
        if let Some(row) = self.limits.locks.get(i) {
            self.locked.include(row);
        }
    }

    fn complete(&mut self, now: u32, ends: &[u32], mut release: impl FnMut(usize)) {
        // Rebuild the union from survivors. Two active workers can both
        // block a third writer even when they do not intersect each other.
        self.locked = Writers::default();
        self.active.retain(|&i| {
            if ends[i] == now {
                self.busy[self.limits.engine[i]] -= 1;
                release(i);
                return false;
            }
            if let Some(row) = self.limits.locks.get(i) {
                self.locked.include(row);
            }
            true
        });
    }
}

impl<'a> Timeline<'a> {
    fn record(&mut self, task: &'a Task, now: u32, render: bool) -> u32 {
        let end = now + task.weight;
        if render {
            self.tasks.push(Interval {
                id: &task.id,
                start: now,
                end,
                active: task.state != State::Queued,
            });
        }
        self.makespan = self.makespan.max(end);
        end
    }
}

#[derive(Default)]
struct Candidate<'a> {
    start: Vec<&'a str>,
    waiting: Vec<Value>,
    timeline: Timeline<'a>,
}

fn simulate<'a>(
    limits: &Limits<'a>,
    graph: &Graph,
    order: &[usize],
    mut pending: Vec<usize>,
) -> Candidate<'a> {
    let req = limits.req;
    let mut result = Candidate::default();
    let mut pool = Pool::new(limits);
    let mut ends = vec![0; req.tasks.len()];
    for &i in &limits.running {
        pool.occupy(i);
        ends[i] = result.timeline.record(&req.tasks[i], 0, req.timeline);
    }
    // Store only ready positions. Children enter the queue as soon as
    // their last unfinished dependency releases them.
    let mut position = vec![0; req.tasks.len()];
    let mut ready = BTreeSet::new();
    for (pos, &i) in order.iter().enumerate() {
        position[i] = pos;
        if pending[i] == 0 {
            ready.insert(pos);
        }
    }
    let mut now = 0;
    loop {
        let before = pool.active.len();
        for &pos in &ready {
            let i = order[pos];
            if let Some(delay) = pool.delay(i) {
                if now == 0 {
                    result
                        .waiting
                        .push(json!({"id":req.tasks[i].id,"reason":pool.reason(i,delay)}));
                } else if matches!(delay, Delay::Parallel) {
                    break;
                }
                continue;
            }
            pool.occupy(i);
            if now == 0 {
                result.start.push(req.tasks[i].id.as_str());
            }
            if req.simulate() {
                ends[i] = result.timeline.record(&req.tasks[i], now, req.timeline);
            }
        }
        if !req.simulate() || pool.active.is_empty() {
            return result;
        }
        for &i in &pool.active[before..] {
            ready.remove(&position[i]);
        }
        result.timeline.peak_parallel = result.timeline.peak_parallel.max(pool.active.len());
        now = pool.active.iter().map(|&i| ends[i]).min().unwrap();
        pool.complete(now, &ends, |i| {
            for &child in &graph.children[i] {
                // Only schedulable children have a pending count.
                if pending[child] > 0 {
                    pending[child] -= 1;
                    if pending[child] == 0 {
                        ready.insert(position[child]);
                    }
                }
            }
        });
    }
}

pub(super) fn allocate<'a>(
    req: &'a Request,
    graph: &Graph,
    overlaps: &'a Overlaps,
    mut order: Vec<usize>,
    cost: &[u32],
    pending: Vec<usize>,
) -> Allocation<'a> {
    let limits = Limits::new(req, graph, overlaps);
    let tasks = &req.tasks;
    let key = |i: usize| (Reverse(tasks[i].priority), Reverse(cost[i]), i);
    order.sort_unstable_by_key(|&i| key(i));
    let mut best = simulate(&limits, graph, &order, pending.clone());
    let mut optimization = None;
    if req.scheduling == Scheduling::Balanced {
        let baseline = best.timeline.makespan;
        let bound = limits.lower_bound(&order, cost);
        let mut strategy = "critical";
        // At most four deterministic schedules. Priority is always the
        // primary key. A tie keeps the earlier result, including its reasons.
        for name in ["downstream", "shortest", "independent"] {
            if best.timeline.makespan <= bound {
                break;
            }
            if name == "independent" && limits.locks.is_empty() {
                continue;
            }
            let mut alternative = order.clone();
            alternative.sort_by_cached_key(|&i| {
                let rank = match name {
                    "downstream" => u32::MAX - (cost[i] - tasks[i].weight),
                    "shortest" => tasks[i].weight,
                    _ => limits.locks[i].0.iter().map(|v| v.count_ones()).sum(),
                };
                (Reverse(tasks[i].priority), rank, Reverse(cost[i]), i)
            });
            if alternative == order {
                continue;
            }
            let trial = simulate(&limits, graph, &alternative, pending.clone());
            if trial.timeline.makespan < best.timeline.makespan {
                best = trial;
                strategy = name;
            }
        }
        optimization = Some(json!({"strategy":strategy,"baselineMakespan":baseline,
            "makespan":best.timeline.makespan,"lowerBound":bound}));
    }
    Allocation {
        start: best.start,
        waiting: best.waiting,
        timeline: req.timeline.then(|| json!(best.timeline)),
        optimization,
    }
}
