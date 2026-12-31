// Say what is going on in plain words: what happened, and what to do about it. The panel and the
// workbench show the Chinese text to a person; status hands the English text to the assistant.
// Everything here reads recorded state only. It never decides whether work may proceed.
import type { Run, Task } from "./harness.ts";
import { redact } from "./util.ts";

export interface Words {
  what: string;
  next: string;
}
export interface Advice {
  code: string;
  /** Someone has to act. False for "just wait". */
  act: boolean;
  zh: Words;
  en: Words;
}

/** Quiet for this long is worth mentioning. Models can think for minutes without printing anything. */
export const QUIET_MS = 5 * 60_000;

const say = (code: string, zh: [string, string], en: [string, string], act = true): Advice => ({
  code,
  act,
  // No gap between two Chinese characters where a name or a count was filled in.
  zh: { what: zh[0].replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, "$1"), next: zh[1] },
  en: { what: en[0], next: en[1] },
});

/** A check can be a whole script. Its beginning is enough to recognize it. */
const short = (command: string) => {
  const line = command.trim().replace(/\s+/g, " ");
  return line.length > 60 ? line.slice(0, 60) + "…" : line;
};
const minutes = (ms: number) => Math.max(1, Math.round(ms / 60_000));
const list = (items: string[], max = 3) =>
  items.slice(0, max).join("、") + (items.length > max ? ` 等 ${items.length} 个` : "");

// Why a worker CLI gave up, judged by what it printed. Order matters: a 401 can mention "model",
// and a rate limit can arrive as a "request failed".
const CAUSES: [string, RegExp, (engine: string) => [[string, string], [string, string]]][] = [
  [
    "login",
    /not (?:logged|signed) in|(?:please|must|need to) (?:log|sign) ?in|login required|unauthori[sz]ed|\b401\b|invalid (?:api|x-api)[- ]key|authentication[ _](?:failed|error|required)|token (?:has )?expired/i,
    (e) => [
      [`${e} 还没登录，或者登录已过期`, `在终端里打开 ${e} 登录一次，再让助手重试。`],
      [`${e} is not signed in`, "ask the user to sign in to that CLI, then retry"],
    ],
  ],
  [
    "step-plan",
    /no active step plan subscription/i,
    () => [
      ["Step Code 已连接，但当前账号没有有效的 Step Plan", "核对 step login 的账号及模型权限，或明确选择已经配置并获准使用的模型。"],
      ["Step Code reported no active Step Plan", "check the signed-in account and model access or choose a configured, authorized model"],
    ],
  ],
  [
    "qoder-model",
    /\b403\b.{0,160}qoder\.com\/pricing/i,
    () => [
      ["Qoder 拒绝了当前模型的请求", "用 qoder --list-models 核对可用模型，明确选择有权限的模型后重试。若仍被拒绝，请检查套餐或额度。"],
      ["Qoder denied access to the requested model", "check qoder --list-models and retry with an available model. Check plan access or credits if the error persists."],
    ],
  ],
  [
    "quota",
    /usage limit|rate.?limit|too many requests|\b429\b|quota|insufficient[ _](?:balance|credit|quota|funds)|out of credits|billing/i,
    (e) => [
      [`${e} 的额度用完了、账单有问题，或者请求太频繁`, "先到它的账户页看一眼额度和账单。恢复后再重试，或者让助手换一个你允许的引擎。"],
      [`${e} hit a usage or rate limit`, "check quota for the reset time, then retry or switch to an engine the user approves"],
    ],
  ],
  [
    "model",
    /(?:unknown|invalid|unsupported) model|model\b.{0,80}\b(?:not (?:found|exist|supported|available)|does not exist|is not available)/i,
    (e) => [
      [`${e} 不认识这个模型名，或者你的账号用不了它`, "点「更换模型和档位」换一个模型，再让助手重试。"],
      [`${e} rejected the model name`, "retry with a model this account can use"],
    ],
  ],
  [
    "network",
    /ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|getaddrinfo|could not resolve|connection (?:refused|reset|error|timed out)|network (?:error|is unreachable)|fetch failed|certificate/i,
    (e) => [
      [`${e} 连不上服务器`, "检查网络或代理，再让助手重试。"],
      [`${e} could not reach its server`, "check the network or proxy, then retry"],
    ],
  ],
  [
    "version",
    /unexpected argument|unknown (?:option|flag|argument|command)|unrecognized (?:option|argument|subcommand)|no such (?:option|command)/i,
    (e) => [
      [`这台电脑上的 ${e} 版本不匹配，看不懂启动参数`, `更新 ${e} 到最新版，再让助手重试。`],
      [`the installed ${e} does not accept the launch flags`, "update that CLI, then retry"],
    ],
  ],
];

function waitingAdvice(reason: string | undefined, retry: boolean): Advice {
  const wait = "不用操作，轮到它会自动开始。";
  const text = (zh: string, en: string) => say("waiting", [zh, wait], [en, "no action needed"], false);
  const m = (re: RegExp) => re.exec(reason ?? "")?.[1];
  const parent = m(/^Waiting for (.+)$/), shared = m(/^Shared files with (.+)$/), engine = m(/^Engine limit reached for (.+)$/);
  if (parent) return text(`在等 ${parent} 做完，它要用那边的结果`, `waiting for ${parent}`);
  if (shared) return text(`要改的文件和 ${shared} 重叠，先等它做完，免得互相覆盖`, `shares files with ${shared}`);
  if (engine) return text(`${engine} 同时能开的数量满了，正在排队`, `engine limit reached for ${engine}`);
  if (reason === "Global worker limit reached") return text("所有运行共用的并发名额已满，正在排队", "global worker limit reached");
  if (reason === "maxParallel reached") return text("这次运行的并发名额已满，正在排队", "this run's worker limit was reached");
  return text(retry ? "返工已安排，正在排队" : "前面的工人还在忙，正在排队", reason ?? "waiting for a free slot");
}

/** What a person should know about one task, or null when it is simply working or done. */
export function explainTask(t: Task, engine: string, now = Date.now()): Advice | null {
  const error = t.error ?? "";
  const kept = "已经做的改动都留着。";
  switch (t.state) {
    case "queued":
      return waitingAdvice(t.waitingFor, t.attempts.length > 0);
    case "running": {
      const quiet = now - (t.progress.at ?? now);
      if (quiet < QUIET_MS) return null;
      return say(
        "quiet",
        [`已经 ${minutes(quiet)} 分钟没有新动静`, `有的模型思考时不出声，可以再等等。满 ${t.timeoutMin} 分钟会自动停下。`],
        [`no output for ${minutes(quiet)} min`, `it stops on its own at ${t.timeoutMin} min; cancel it if that is too long`],
        false,
      );
    }
    case "blocked": {
      if (/maxTokens/.test(error)) {
        return say(
          "budget",
          ["这次运行的 token 预算用完了，所以没开始", "想继续的话，让助手提高预算后再重试。"],
          ["the run's token budget is spent", "raise maxTokens in a new dispatch wave, then retry"],
        );
      }
      const stale = /^Dependency ([A-Za-z0-9_-]+) is stale\./.exec(error)?.[1];
      if (stale) {
        return say(
          "stale",
          [`${stale} 使用的上游结果已过期，本任务尚未启动`, `先查看过期清单，按依赖顺序刷新到 ${stale}，再重试本任务。`],
          [`never started because ${stale} used outdated inputs`, `inspect insights.schedule.stale, refresh through ${stale} in dependency order, then retry this task`],
        );
      }
      const parent = /^Dependency (\S+) /.exec(error)?.[1];
      return say(
        "blocked",
        [parent ? `${parent} 没通过，所以它还没开始` : "前置条件没满足，所以没开始", parent ? `先修好 ${parent}，再让助手重试这个任务。` : "让助手查看原因后重试。"],
        [parent ? `never started because ${parent} did not pass` : "never started", parent ? `fix ${parent} first, then retry this task` : "resolve the cause, then retry"],
        !parent, // the task to act on is the parent
      );
    }
    case "timeout":
      return say(
        "timeout",
        [`超过 ${t.timeoutMin} 分钟的时限，已经停下`, kept + "让助手把任务拆小，或者延长时限再重试。"],
        [`hit the ${t.timeoutMin} min limit; partial work is kept`, "split the task or retry with a longer timeoutMin"],
      );
    case "interrupted":
      return say(
        "interrupted",
        ["助手的会话中途断开，它跟着停了", kept + "让助手重试，它会接着做。"],
        ["stopped when the previous harness session ended; its work is kept", "retry to continue"],
      );
    case "cancelled":
      return say(
        "cancelled",
        ["已按要求停下", kept + "想继续就让助手重试。"],
        ["cancelled on request", "retry only if the user still wants it"],
        false,
      );
    case "failed":
      return failure(t, engine, error);
    default:
      return null;
  }
}

function failure(t: Task, engine: string, error: string): Advice {
  const files = t.outOfScope ?? [];
  if (/^Files outside scope/.test(error)) {
    return say(
      "scope",
      [`改到了约定范围以外的文件：${list(files)}`, "看看这些改动该不该有。不该有就让助手返工，确实需要就放宽范围另派一个任务。"],
      [`changed files outside its scope: ${files.slice(0, 5).join(", ")}`, "retry with feedback to undo them, or dispatch a task whose files include them"],
    );
  }
  if (/^A report-only task changed files/.test(error)) {
    return say(
      "scope",
      ["它只该写报告，却改了文件", "先看看改了什么，再让助手另派一个任务。"],
      ["a report-only task changed files", "inspect the patch and use a new task"],
    );
  }
  if (/^Acceptance requires explicit file scope/.test(error)) {
    return say(
      "files",
      ["这次改动需要验收，但没写明它能改哪些文件", "让助手补上文件范围再重试。"],
      ["acceptance needs an explicit file scope", "retry with files"],
    );
  }
  if (/^Review requests changes/.test(error)) {
    return say(
      "review",
      ["复核没通过，要求修改", "让助手按复核意见返工，再复核一遍。"],
      ["the reviewer asked for changes", "retry the author with the findings, then re-run this review"],
    );
  }
  if (/^Research worker returned no report/.test(error)) {
    return say("report", ["它没有交报告", "让助手重试，并说明想看到什么结论。"], ["returned no report", "retry and say what the report must contain"]);
  }
  if (/^setup command failed/.test(error)) {
    return say(
      "setup",
      ["开工前的准备步骤没跑通，比如安装依赖", "让助手先看准备步骤的报错，修好再重试。"],
      ["the setup command failed", "fix the setup command, then retry"],
    );
  }
  if (/^Check `/.test(error)) {
    return say(
      "check",
      [`改完了，但检查没通过：${short(t.verifyResult?.command ?? t.verify ?? "")}`, "让助手把报错交给它返工，改好后会再检查一遍。"],
      ["finished, but its check failed", "read the check output in result, then retry with specific feedback"],
    );
  }
  if (/Verification checkout changed/.test(error)) {
    return say(
      "snapshot",
      ["检查过程中文件又变了，这次检查不算数", "让助手把检查命令改成只读的，再重试。"],
      ["the check itself changed files", "use a check that leaves the worktree clean, then retry"],
    );
  }
  const last = t.attempts.at(-1);
  // Only what the CLI reported as an error counts. A report may well discuss logins and rate limits,
  // and paths contain task names.
  const reason = error.replace(/ See .*\.stderr\.txt$/, "");
  const said = [reason, last?.isError ? last.resultText?.slice(-2000) : "", last?.stderr].filter(Boolean).join("\n")
    .replaceAll(t.worktree || "\0", "");
  for (const [code, pattern, words] of CAUSES) {
    if (pattern.test(said)) {
      const [zh, en] = words(engine);
      return say(code, zh, en);
    }
  }
  if (/not found|not installed/i.test(error) && !last) {
    return say(
      "missing",
      [`没有在这台电脑上找到 ${engine}`, "装好它，或者让助手换一个已经装好的引擎。"],
      [`${engine} is not installed`, "install it or retry with another engine"],
    );
  }
  // Quote the worker, never our own summary of its exit.
  const line = lastWords(last?.stderr) ?? lastWords(last?.resultText) ??
    (/^Worker exited with code/.test(reason) ? undefined : lastWords(reason));
  if (!line && last?.exitCode === 137) {
    return say(
      "killed",
      [`${engine} 被系统强行结束了，常见原因是内存不够`, "关掉一些占内存的程序，或者减少同时开工的数量，再让助手重试。"],
      ["the worker was killed by the system (exit 137), often for lack of memory", "lower maxParallel or free memory, then retry"],
    );
  }
  const silent = last?.exitCode === undefined ? "" : `，没有留下说明（退出码 ${last.exitCode}）`;
  return say(
    "worker",
    [`${engine} 中途退出了${line ? `，最后一句是「${line}」` : silent}`, "让助手查看日志后重试。连续失败就换个做法或换个引擎。"],
    [`the worker stopped early${line ? `; last output: ${line}` : ` without output (exit ${last?.exitCode ?? "unknown"})`}`, "read result, then retry with a changed approach"],
  );
}

function lastWords(text?: string): string | undefined {
  const line = text?.trim().split("\n").filter((l) => l.trim()).at(-1)?.trim();
  return line ? redact(line).slice(0, 160).replace(/[.。]+$/, "") : undefined;
}

type Gate = { missing: string[] } | undefined;
const GATES: Record<string, [string, string]> = {
  audit: ["代码复核", "audit"],
  ci: ["CI", "ci"],
  smoke: ["运行验证", "smoke"],
  integration: ["重新集成", "integration"],
};

/** One line for the whole run: where it stands and whose move it is. */
export function explainRun(run: Run, gate?: Gate, gone = false): Advice {
  const tasks = run.tasks;
  const count = (...states: string[]) => tasks.filter((t) => states.includes(t.state)).length;
  const working = count("preparing", "running", "finishing"), queued = count("queued"), done = count("done");
  const stuck = tasks.filter((t) => ["failed", "timeout", "interrupted", "blocked"].includes(t.state));
  // Blocked tasks only wait for the one that failed, so name that one.
  const causes = stuck.filter((t) => t.state !== "blocked");
  const names = list((causes.length ? causes : stuck).map((t) => t.id));
  const held = causes.length ? stuck.length - causes.length : 0;
  const I = run.integration;
  if (working || queued) {
    const parts = [working ? `${working} 个在干活` : "", queued ? `${queued} 个在排队` : "", done ? `${done} 个已完成` : ""].filter(Boolean);
    if (stuck.length) {
      return say(
        "mixed",
        [`${parts.join("，")}。${names} 需要处理`, "可以先处理卡住的，其他人会继续做。"],
        [`still working; needs attention: ${stuck.map((t) => t.id).join(", ")}`, "handle those tasks while the others continue"],
      );
    }
    return say("working", [parts.join("，"), "不用守着，做完这里会更新。"], ["still working", "wait"], false);
  }
  if (gone) {
    return say(
      "missing-project",
      ["找不到这个项目的文件夹", "它可能被移动或删除了，也可能是所在的磁盘没有接上。不再需要的话，可以清理这条记录。"],
      ["the project folder was not found", "ask whether it was moved, deleted or is on a disconnected disk; cleanup works without it"],
      false,
    );
  }
  if (I?.conflict) {
    return say(
      "conflict",
      [`合并 ${I.conflict.taskId} 时，有 ${I.conflict.files.length} 个文件两边都改了`, "让助手解决冲突后继续集成。你的项目文件还没动。"],
      [`merge conflict in ${I.conflict.taskId}`, "resolve it in the integration worktree, then integrate with continue: true"],
    );
  }
  const writers = tasks.filter((t) => t.changed?.length && !t.auditFor);
  if (run.landedSha && run.landedSha === I?.headSha || writers.length && writers.every((t) => t.landed) && !stuck.length) {
    // Nobody tells us when the user commits, so this must not read like an open task forever.
    return say(
      "landed",
      [`改动已经写进你的项目${stuck.length ? `，但 ${names} 没有完成` : ""}`, "还没提交的话，先看一眼 git diff，跑一遍测试，满意了再提交。之后可以清理这条记录。"],
      [`landed as uncommitted changes${stuck.length ? `; not finished: ${stuck.map((t) => t.id).join(", ")}` : ""}`, "let the user review and commit, then cleanup"],
      false,
    );
  }
  if (stuck.length) {
    return say(
      "stuck",
      [
        `${names} 没有完成${held ? `，后面 ${held} 个任务因此没开始` : ""}${done ? `。已完成 ${done} 个` : ""}`,
        "先看下面写的原因，再让助手重试。",
      ],
      [`not finished: ${stuck.map((t) => t.id).join(", ")}`, "see the reasons above, then retry"],
    );
  }
  if (!done) return say("stopped", ["这次运行已经停下", "想继续就让助手重试。"], ["the run was stopped", "retry only if the user asks"], false);
  if (!writers.length) {
    return say("reports", ["报告都交齐了，没有改动文件", "让助手把结论讲给你听。"], ["all reports are in; no files changed", "summarize the results for the user"]);
  }
  const loose = writers.filter((t) => !t.landed && !(t.merged && I?.merged.includes(t.id)));
  if (loose.length && writers.some((t) => t.landed)) {
    return say(
      "integrate",
      [`${list(writers.filter((t) => t.landed).map((t) => t.id))} 已经写进你的项目，${list(loose.map((t) => t.id))} 还没有`, "让助手看过剩下的补丁后，再决定要不要写回。"],
      [`landed in part; still outside the project: ${loose.map((t) => t.id).join(", ")}`, "review the remaining patches, then integrate or land them"],
    );
  }
  if (loose.length) {
    return say(
      "integrate",
      [`${done} 个任务都完成了，改动还在各自的工作区`, "让助手看过补丁后合并到一起检查。你的项目文件还没动。"],
      ["all tasks are done but not merged", "review the patches, then integrate"],
    );
  }
  if (I?.verifyResult && !I.verifyResult.ok) {
    return say(
      "joint-check",
      ["合到一起后，检查没通过", "让助手找出是哪个改动引起的并返工。你的项目文件还没动。"],
      ["the combined check failed", "retry the task that caused it, then integrate again"],
    );
  }
  const missing = run.requireAcceptance ? gate?.missing ?? ["audit", "ci", "smoke"] : [];
  if (missing.length) {
    return say(
      "acceptance",
      [`已经合并，写回之前还差：${missing.map((k) => GATES[k]?.[0] ?? k).join("、")}`, "这次改动风险较高，让助手把这几项做完。"],
      [`merged; acceptance still needs ${missing.join(", ")}`, "use acceptance to finish them before land"],
    );
  }
  if (!I?.verifyResult && !run.requireAcceptance) {
    return say(
      "unchecked",
      ["已经合并到一起，但还没有跑过检查", "建议让助手先跑一遍测试，再写进你的项目。"],
      ["merged, but no check was run on the combined result", "run integrate with taskIds: [] and verify, then preview land"],
    );
  }
  return say(
    "land",
    ["合并和检查都通过了，可以写回", "让助手先预览，再写进你的项目。写回后不会自动提交。"],
    ["merged and checked", "preview with land dryRun: true, then land"],
  );
}

// The same checks serve the assistant (English) and the workbench (a person). Translate the ones a
// person can run into; anything else keeps its original wording so it can still be searched for.
const PLAIN: [RegExp, string | ((m: RegExpExecArray) => string)][] = [
  [/^A study needs a question/, "请先写下研究问题，尽量控制在 2700 个汉字以内。"],
  [/^Attach up to 12/, "最多添加 12 个文本文件。"],
  [/^Choose distinct plain input filenames/, "有文件重名，或者文件名里有特殊字符。请改成简单的名字，例如 data.csv。"],
  [/^Attach nonempty UTF-8 text/, "附件里有空文件，或者总大小超过了 1 MB。"],
  [/^(?:Choose at most 24 distinct sources|Select at most 24 sources)/, "资料最多 24 项，附件也算在内。"],
  [/Invalid DOI/, "这个 DOI 不对，格式应该像 10.1038/s41586-020-2649-2。"],
  [/^Sources need a DOI/, "请填写 DOI，或者以 https:// 开头的链接。"],
  [/Use a public HTTPS hostname/, "请填写以 https:// 开头的公开链接，不要带账号或端口。"],
  [/GitHub code sources need/, "GitHub 链接需要指到具体仓库，例如 https://github.com/numpy/numpy。"],
  [/^Public search needs/, "请填写 1 至 240 个字符的关键词，并至少勾选一个检索服务。"],
  [/^Select a local study engine/, "请选择这台电脑上能用的引擎。"],
  [/maxTokens must be/, "Token 预算需要是大于 0 的整数。"],
  [/^Protocol differs from the supplied hypothesis/, "登记的方案和你填写的假设对不上，请让工人按原假设重做。"],
  [/^DEEPSEEK_API_KEY is not set/, "还没有设置 DeepSeek 的密钥（DEEPSEEK_API_KEY）。设置好以后，重新打开工作台。"],
  [/^(.+?) (?:needs .+ set|CLI not found)/, (m) => `没有找到可用的 ${m[1]}。请先装好并登录，或者换一个引擎。`],
  [/is not installed/, "选中的引擎还没有安装。请先装好，或者换一个引擎。"],
  [/^recovery requires evidence and change/, "“新证据”和“本次调整”都要填，每项 5 至 1600 个字。"],
  [/^Repeated recovery proposal/, "这个调整方案已经试过了，没有成功。请换一个能验证的新做法。"],
  [/^Repeated \w+ failure/, "同样的问题已经连续出现两次。请在“新证据”里写明你核对到了什么，再说明这次要怎么改。"],
  [/^Study token budget exhausted|^maxTokens reached/, "这次研究的 token 预算已经用完。需要更多预算时，请新建一次研究。"],
  [/^Repair failed or stale stages/, "还有没通过或已经过期的阶段。先重试它们，等通过后再继续后面的阶段。"],
  [/^Wait for active downstream tasks/, "后面的阶段正在用它的结果。等那些阶段停下来再重试。"],
  [/^Task .+ is (?:queued|preparing|running|finishing)/, "这个阶段还在进行中，等它结束再操作。"],
  [/^Study is not ready/, "研究还没有完成，暂时不能导出稿件。"],
  [/^Stale view or study outside/, "页面上的版本已经过期，或者这项研究不是在这里创建的。请刷新运行记录。"],
  [/^Retry this task through the assistant/, "这个任务不能在面板里重试，请让助手来处理。"],
  [/^feedback is required/, "请写一句想让它怎么改。"],
  [/^Stale dependency|Already integrated or non-clean/, "它依据的上一步已经更新，请让助手用最新内容重做。"],
  [/ is blocked; |cannot be retried/, "这个任务现在不能重试，请让助手来处理。"],
  [/^Project folder not found/, "找不到这个项目的文件夹。它可能被移动或删除了，也可能是所在的磁盘没有接上。"],
  [/^Work not landed yet/, "没写回的改动和刚才显示的不一样了。请重新点「清理」确认一次。"],
  [/^Tasks still active/, "还有任务在进行，请先停止它们。"],
  [/^Unknown run/, "找不到这次研究，它的记录可能已经清理。"],
  [/is being driven by another harness server/, "这项研究正由另一个窗口或应用运行，请到那边操作。"],
  [/^This run was cleaned up/, "这次研究已经清理，不能再继续。"],
  [/^Working tree changed since/, "项目文件在验收之后又改过，请重新集成一次。"],
  [/^Failed to spawn .*(?:git)|git .*(?:not found|No such file)/i, "这台电脑上没有找到 Git，请先安装 Git 2.38 或更新的版本。"],
];

export function plainError(message: string): string {
  for (const [pattern, words] of PLAIN) {
    const m = pattern.exec(message);
    if (m) return typeof words === "string" ? words : words(m);
  }
  return /\p{Script=Han}/u.test(message) ? message : "没有成功，原始信息：" + message;
}
