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
    fn new(req: &'a Request, graph: &Graph, overlaps: &'a Overlaps, cost: &[u32]) -> Self {
        let mut caps = Vec::new();
        let mut index = HashMap::new();
        for (id, &cap) in &req.engine_limits {
            index.insert(id, caps.len());
            caps.push(cap);
        }
        // Without per-engine limits no indexes or counters are needed.
        let engine = if caps.is_empty() {
            Vec::new()
        } else {
            let unlimited = caps.len();
            caps.push(super::MAX_TASKS);
            req.tasks
                .iter()
                .map(|t| index.get(&t.engine).copied().unwrap_or(unlimited))
                .collect()
        };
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
            // Completed and unreachable work cannot occupy a scope. Including
            // it in degree counts would change the independent candidate.
            let mut live = Writers::default();
            for (i, &remaining) in cost.iter().enumerate() {
                if remaining > 0 {
                    live.insert(i);
                }
            }
            locks.resize(cost.len(), Writers::default());
            for (i, row) in table.covered_by.iter().enumerate() {
                if !live.contains(i) {
                    continue;
                }
                for (word, &bits) in row.0.iter().enumerate() {
                    let mut bits = bits & live.0[word];
                    // A writer does not compete with its own scope.
                    if word == i / 64 {
                        bits &= !(1 << (i % 64));
                    }
                    locks[i].0[word] |= bits;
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
        let slots = self.req.max_parallel.max(self.running.len()) as u32;
        let mut load = vec![(0usize, 0u32); self.caps.len()];
        let mut total = 0u32;
        for &i in order.iter().chain(&self.running) {
            let t = &self.req.tasks[i];
            total += t.weight;
            if let Some(&e) = self.engine.get(i) {
                load[e].0 += usize::from(t.state != State::Queued);
                load[e].1 += t.weight;
            }
        }
        let mut bound = total.div_ceil(slots);
        for ((busy, weight), &cap) in load.into_iter().zip(&self.caps) {
            bound = bound.max(weight.div_ceil(cap.max(busy) as u32));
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

    fn admit(&mut self, i: usize) -> Result<(), Delay> {
        if self.active.len() >= self.limits.req.max_parallel {
            return Err(Delay::Parallel);
        }
        if self.locked.contains(i) || (self.limits.locks.is_empty() && self.conflict(i).is_some()) {
            return Err(Delay::Files);
        }
        if let Some(&e) = self.limits.engine.get(i)
            && self.busy[e] >= self.limits.caps[e]
        {
            return Err(Delay::Engine);
        }
        self.occupy(i);
        Ok(())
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
        if let Some(&e) = self.limits.engine.get(i) {
            self.busy[e] += 1;
        }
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
                if let Some(&e) = self.limits.engine.get(i) {
                    self.busy[e] -= 1;
                }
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
    pending: &mut [usize],
) -> Candidate<'a> {
    let req = limits.req;
    let mut result = Candidate::default();
    let mut pool = Pool::new(limits);
    for &i in &limits.running {
        pool.occupy(i);
    }
    // The real pump only needs this first pass. Share its exact decision
    // with the preview before allocating any event queue or timestamps.
    for &i in order {
        if pending[i] != 0 {
            continue;
        }
        match pool.admit(i) {
            Ok(()) => result.start.push(req.tasks[i].id.as_str()),
            Err(delay) => result
                .waiting
                .push(json!({"id":req.tasks[i].id,"reason":pool.reason(i,delay)})),
        }
    }
    if !req.simulate() || pool.active.is_empty() {
        return result;
    }
    let mut ends = vec![0; req.tasks.len()];
    for &i in &pool.active {
        ends[i] = result.timeline.record(&req.tasks[i], 0, req.timeline);
    }
    // Store only ready positions. Children enter the queue as soon as
    // their last unfinished dependency releases them.
    let mut position = vec![0; req.tasks.len()];
    let mut ready = BTreeSet::new();
    for (pos, &i) in order.iter().enumerate() {
        position[i] = pos;
        if pending[i] == 0 && ends[i] == 0 {
            ready.insert(pos);
        }
    }
    while let Some(now) = pool.active.iter().map(|&i| ends[i]).min() {
        result.timeline.peak_parallel = result.timeline.peak_parallel.max(pool.active.len());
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
        let before = pool.active.len();
        for &pos in &ready {
            let i = order[pos];
            match pool.admit(i) {
                Ok(()) => ends[i] = result.timeline.record(&req.tasks[i], now, req.timeline),
                Err(Delay::Parallel) => break,
                Err(_) => continue,
            }
        }
        for &i in &pool.active[before..] {
            ready.remove(&position[i]);
        }
    }
    result
}

pub(super) fn allocate<'a>(
    req: &'a Request,
    graph: &Graph,
    overlaps: &'a Overlaps,
    mut order: Vec<usize>,
    cost: &[u32],
    mut pending: Vec<usize>,
) -> Allocation<'a> {
    let limits = Limits::new(req, graph, overlaps, cost);
    let tasks = &req.tasks;
    let key = |i: usize| (Reverse(tasks[i].priority), Reverse(cost[i]), i);
    order.sort_unstable_by_key(|&i| key(i));
    let mut best = if req.scheduling == Scheduling::Balanced {
        simulate(&limits, graph, &order, &mut pending.clone())
    } else {
        simulate(&limits, graph, &order, &mut pending)
    };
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
            let trial = simulate(&limits, graph, &alternative, &mut pending.clone());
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
