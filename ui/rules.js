"use strict";

(() => {
  const daily = "基础数据里的每日上限始终生效。可在这里设置更严格的上限或较低的建议值。";
  const consecutive = "只计算连续大节。中间有空档或休息达到 60 分钟，就重新计数。";
  const margin = "从课间扣除步行时间和学校的转场缓冲后，至少还要留出多少分钟。";
  // Kind, unit and bounds mirror the Rust rule schema.
  const types = {
    student_daily: ["班级每日课量", "大节", 1, 10, 3, daily],
    student_consecutive: ["班级连续上课", "大节", 1, 10, 2, consecutive],
    student_idle: ["班级每日空档", "大节", 0, 9, 0, "统计班级每天第一节到最后一节之间没有课的大节。设为 0 可尽量让课程紧凑。"],
    student_margin: ["学生转场余量", "分钟", 1, 60, 3, margin],
    course_spacing: ["同课程间隔", "天", 1, 4, 2, "同一个班在同一教学周内，同名课程至少相隔几天。设为 1 表示不同日，设为 2 则周一后最早排周三。"],
    daily_intensity: ["班级每日总强度", "分", 1, 50, 10, "按每天各大节的课程强度之和计算。可在「课程强度」中设置每门课的分值。"],
    teacher_daily: ["教师每日课量", "大节", 1, 10, 2, daily],
    teacher_consecutive: ["教师连续授课", "大节", 1, 10, 2, consecutive],
    teacher_days: ["教师每周授课天数", "天", 1, 5, 3, "按教学周统计每位教师实际有课的天数，方便集中授课。"],
    teacher_margin: ["教师转场余量", "分钟", 1, 60, 3, margin]
  };
  const isTeacher = kind => kind.startsWith("teacher_");
  const minimum = kind => kind.endsWith("_margin") || kind === "course_spacing";
  const dialog = $("rulesDialog");
  const current = () => draft.rules[selected];
  let draft, courseNames, selected, results, preview;

  function showTab(intensity) {
    $("rulesTab").setAttribute("aria-pressed", !intensity);
    $("intensityTab").setAttribute("aria-pressed", intensity);
    $("rulesPanel").hidden = intensity;
    $("intensityPanel").hidden = !intensity;
    if (intensity) {
      const enabled = draft.rules.some(r => r.kind === "daily_intensity" && r.enabled);
      $("configureIntensity").textContent = enabled ? "查看每日总强度规则" : "尚未启用每日总强度规则，前往设置";
      drawIntensity();
    }
  }

  function listRow(rule, i) {
    const [label, unit] = types[rule.kind];
    const who = isTeacher(rule.kind) ? "教师" : "班级";
    const scope = rule.targets.length ? rule.targets.join("、") : "全部" + who;
    const subjects = rule.courses.length ? " · " + rule.courses.join("、") : "";
    const hit = results?.get(rule.id)?.violations;
    const impact = !rule.enabled ? "已停用" : hit == null ? "待检查" : hit ? number(hit) + " 次" : "符合";
    return `<div class="rule-item" data-index="${i}" data-enabled="${rule.enabled}">
      <button role="switch" aria-label="启用第 ${i + 1} 条${label}" aria-checked="${rule.enabled}"></button>
      <button class="rule-select" aria-pressed="${i === selected}">
        <b>${label} <small>${rule.level === "soft" ? "软" : "硬"}</small></b>
        <span title="${esc(scope + subjects)}">${minimum(rule.kind) ? "≥" : "≤"} ${rule.limit} ${unit} · ${esc(scope + subjects)}</span>
        <em class="${hit && rule.enabled ? "rule-warn" : ""}">${impact}</em>
      </button>
    </div>`;
  }

  function drawList() {
    const active = draft.rules.filter(r => r.enabled);
    $("ruleAdd").disabled = draft.rules.length >= 128;
    $("ruleAdd").title = $("ruleAdd").disabled ? "最多可设置 128 条规则" : "";
    $("rulesCount").textContent = `已启用 ${active.length} / ${draft.rules.length}`;
    $("rulesList").innerHTML = draft.rules.map(listRow).join("");
    const hitCount = active.filter(r => results?.get(r.id)?.violations).length;
    $("rulesStatus").textContent = !results ? "草稿已修改，可先检查现有课表。"
      : (preview ? "草稿试算 · 课表未变" : "当前课表") +
        (hitCount ? ` · ${hitCount} 条规则未完全满足` : active.length ? " · 已满足全部启用规则" : " · 未启用附加规则");
  }

  function drawImpact() {
    const d = current();
    const result = results?.get(d.id);
    const box = $("ruleImpact");
    if (!d.enabled || !result) {
      box.textContent = d.enabled ? "检查当前课表，查看这条规则影响的课次与人数。" : "此规则已停用。打开左侧对应开关后，才会参与排课与检查。";
      return;
    }
    const { violations, affected, penalty, examples } = result;
    const value = penalty > 0 && penalty < 0.001 ? "<0.001" : penalty.toLocaleString("zh-CN", { maximumFractionDigits: 3 });
    const cost = d.level === "soft" ? ` · 加权扣分 ${esc(value)}` : "";
    box.innerHTML = `<strong class="${violations ? "rule-warn" : ""}">${preview ? "草稿试算" : "当前课表"} · 全学期违反 ${number(violations)} 次</strong>
      <span>影响 ${number(affected)} 人次${cost}</span>
      ${examples.length ? `<ul>${examples.map(x => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}`;
  }

  function invalidate() {
    results = null;
    drawList();
    if (current()) drawImpact();
  }

  function scopeNames(key) {
    if (key === "courses") return courseNames;
    const source = isTeacher(current().kind) ? school.teachers : school.groups;
    return source.map(x => x.name);
  }

  function scopeBlock(key, label) {
    const chosen = current()[key];
    const items = scopeNames(key).map((name, i) =>
      `<label><input type="checkbox" data-index="${i}" ${chosen.includes(name) ? "checked" : ""}><span>${esc(name)}</span></label>`);
    const search = items.length > 12 ? `<input type="search" aria-label="筛选${label}" placeholder="筛选${label}">` : "";
    return `<section data-scope="${key}" aria-label="适用${label}">
      <div class="row">适用${label}<button class="link" aria-label="不限${label}" aria-pressed="${!chosen.length}">不限</button>
        <span>${chosen.length ? "已选 " + chosen.length : ""}</span>${search}</div>
      <div class="rule-choices">${items.join("")}</div><p hidden>未找到匹配的${label}</p></section>`;
  }

  function showWeight() {
    const { kind, level } = current();
    const [name, key] = isTeacher(kind) ? ["教师意愿", "teacher"] :
      kind === "student_margin" ? ["学生少走路", "travel"] : ["课程节奏", "rhythm"];
    const weight = draft.weights[key];
    $("ruleWeight").disabled = level === "hard";
    $("weightExplanation").textContent = level === "hard"
      ? "必须满足这条规则才能生成课表。若排课失败，仍可保留现有安排。"
      : `权重越高，越优先减少违规。当前「${name}」总权重为 ${weight}${weight ? "。" : "，仅统计，本规则不计分。"}`;
  }

  function drawRule() {
    drawList();
    const d = current();
    $("ruleDetails").hidden = !d;
    $("noRules").hidden = !!d;
    if (!d) return;
    $("ruleKind").value = d.kind;
    const [, unit, min, max, , description] = types[d.kind];
    $("ruleDescription").textContent = description;
    $("limitLabel").textContent = minimum(d.kind) ? "最少" : "最多";
    options("ruleLimit", seq(max - min + 1).map(i => [i + min - 1, `${i + min - 1} ${unit}`]), d.limit);
    $("ruleWeight").value = d.weight;
    $("ruleLevel").value = d.level;
    showWeight();
    $("ruleScopes").innerHTML = scopeBlock("targets", isTeacher(d.kind) ? "教师" : "班级") +
      (d.kind === "course_spacing" ? scopeBlock("courses", "课程") : "");
    drawImpact();
    $("ruleDetails").scrollTop = 0;
  }

  function selectRule(i) {
    selected = i;
    drawRule();
    const button = $("rulesList").querySelector('[aria-pressed="true"]');
    (button || $("ruleAdd")).focus();
    button?.scrollIntoView({ block: "nearest" });
  }

  function drawIntensity() {
    const filter = $("courseQuery").value.trim().toLowerCase();
    const rows = courseNames.map((name, i) => {
      if (!name.toLowerCase().includes(filter)) return "";
      const score = Object.hasOwn(draft.intensity, name) ? draft.intensity[name] : 3;
      return `<div class="row"><span>${esc(name)}</span>
        <div class="segmented" role="group" aria-label="${esc(name)}的学习强度" data-index="${i}">
          ${seq(5).map(n => `<button aria-pressed="${score === n}" aria-label="${n} 分">${n}</button>`).join("")}
        </div></div>`;
    });
    $("intensityList").innerHTML = rows.join("") || "<p>没有匹配的课程</p>";
  }

  $("rules").onclick = () => {
    if (!school || !report) return;
    draft = structuredClone(school);
    draft.rules ??= structuredClone(sample.rules);
    for (const rule of draft.rules) {
      rule.courses ??= [];
      rule.targets ??= [];
    }
    draft.intensity = Object.assign(Object.create(null), draft.intensity);
    courseNames = [...new Set(school.lessons.map(l => l.course))];
    selected = 0;
    results = new Map(report.rule_results?.map(r => [r.id, r]));
    preview = false;
    $("courseQuery").value = "";
    showTab(false);
    drawRule();
    dialog.showModal();
    $("rulesList").scrollTop = 0;
  };
  $("rulesTab").onclick = () => showTab(false);
  $("intensityTab").onclick = () => showTab(true);
  $("courseQuery").oninput = drawIntensity;
  $("intensityList").onclick = e => {
    const button = e.target.closest("button");
    if (!button) return;
    const row = button.parentElement;
    draft.intensity[courseNames[row.dataset.index]] = +button.textContent;
    for (const b of row.children) b.setAttribute("aria-pressed", b === button);
    invalidate();
  };
  $("rulesList").onclick = e => {
    const button = e.target.closest("button");
    if (!button) return;
    const i = +button.parentElement.dataset.index;
    if (button.matches('[role="switch"]')) {
      draft.rules[i].enabled = !draft.rules[i].enabled;
      invalidate();
      $("rulesList").children[i].querySelector('[role="switch"]').focus();
    } else selectRule(i);
  };
  options("ruleKind", Object.entries(types).map(([k,v]) => [k,v[0]]));
  options("ruleWeight", seq(10).map(n => [n,n]));
  $("ruleKind").onchange = e => {
    const d = current(), kind = e.target.value;
    if (isTeacher(kind) !== isTeacher(d.kind)) d.targets = [];
    d.kind = kind;
    d.limit = types[kind][4];
    d.courses = [];
    results = null;
    drawRule();
  };
  $("ruleLimit").onchange = e => { current().limit = +e.target.value; invalidate(); };
  $("ruleWeight").onchange = e => { current().weight = +e.target.value; invalidate(); };
  $("ruleLevel").onchange = e => { current().level = e.target.value; showWeight(); invalidate(); };
  $("ruleScopes").onclick = e => {
    const button = e.target.closest("button");
    if (!button) return;
    const block = button.closest("[data-scope]");
    current()[block.dataset.scope] = [];
    for (const input of block.querySelectorAll(":checked")) input.checked = false;
    block.querySelector(".row span").textContent = "";
    button.setAttribute("aria-pressed", true);
    invalidate();
  };
  $("ruleScopes").oninput = e => {
    if (e.target.type !== "search") return;
    const block = e.target.closest("[data-scope]");
    const query = e.target.value.toLowerCase().trim();
    for (const label of block.querySelectorAll("label")) {
      label.hidden = !label.textContent.toLowerCase().includes(query);
    }
    block.querySelector("p").hidden = !!block.querySelector("label:not([hidden])");
  };
  $("ruleScopes").onchange = e => {
    if (e.target.type !== "checkbox") return;
    const block = e.target.closest("[data-scope]"), key = block.dataset.scope;
    const names = scopeNames(key);
    current()[key] = [...block.querySelectorAll(":checked")].map(el => names[el.dataset.index]);
    const count = current()[key].length;
    block.querySelector(".row span").textContent = count ? "已选 " + count : "";
    block.querySelector("button").setAttribute("aria-pressed", !count);
    invalidate();
  };
  function addRule(kind) {
    if (draft.rules.length >= 128) return alertError("最多可设置 128 条规则，请先删除一条。");
    let id = 1;
    while (draft.rules.some(rule => rule.id === "rule-" + id)) id++;
    draft.rules.push({ id: "rule-" + id, kind, targets: [], courses: [], enabled: true, weight: 5, limit: types[kind][4], level: "soft" });
    results = null;
    selectRule(draft.rules.length - 1);
    $("ruleKind").focus();
  }
  $("ruleAdd").onclick = () => addRule(Object.keys(types).find(k => !draft.rules.some(rule => rule.kind === k)) || "student_daily");
  $("configureIntensity").onclick = () => {
    showTab(false);
    const index = draft.rules.findIndex(r => r.kind === "daily_intensity");
    if (index < 0) addRule("daily_intensity");
    else selectRule(index);
  };
  $("ruleDelete").onclick = () => {
    draft.rules.splice(selected, 1);
    results = null;
    selectRule(Math.max(0, Math.min(selected, draft.rules.length - 1)));
  };
  $("rulesReset").onclick = () => $("confirmRulesReset").showModal();
  $("confirmReset").onclick = () => {
    draft.rules = structuredClone(sample.rules);
    $("confirmRulesReset").close();
    results = null;
    selectRule(0);
  };
  $("inspectRules").onclick = async () => {
    const btn = $("inspectRules");
    btn.disabled = true;
    btn.textContent = "检查中…";
    const snapshot = draft;
    const before = JSON.stringify(draft);
    try {
      const checks = await invoke("inspect_rules", { school: draft, assignments: report.assignments });
      // The dialog can still be edited or closed while this request is running.
      if (!dialog.open || draft !== snapshot || before !== JSON.stringify(draft)) return;
      results = new Map(checks.map(r => [r.id, r]));
      preview = true;
      showTab(false);
      drawRule();
    } catch (err) {
      if (dialog.open && draft === snapshot) alertError(err);
    } finally {
      btn.disabled = false;
      btn.textContent = "检查当前课表";
    }
  };
  $("applyRules").onclick = () => solve(draft, "rulesDialog");
})();
