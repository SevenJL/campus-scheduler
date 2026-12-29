"use strict";

const $ = id => document.getElementById(id);
const invoke = (name, args) => window.__TAURI__.core.invoke(name, args);
const days = ["周一", "周二", "周三", "周四", "周五"];
const factors = ["teacher", "travel", "rhythm"];
const preference = { prefer: "优先", avoid: "尽量避开", blocked: "不可用" };
const number = n => n.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
const pct = n => n == null ? "—" : number(n) + "%";
const walking = r => r.transitions ? number(r.walking) + " 分" : "—";
const esc = v => String(v).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
const icon = name => `<svg aria-hidden="true"><use href="#${name}"/></svg>`;
const clock = m => [Math.floor(m / 60), m % 60].map(n => String(n).padStart(2, "0")).join(":");
const time = p => `${clock(p.start)}–${clock(p.end)}`;
const seq = n => Array.from({ length: n }, (_, i) => i + 1);
const rows = data => data.map(([key, val]) => `<dt>${esc(key)}</dt><dd>${esc(val)}</dd>`).join("");
function options(id, entries, value) {
  const el = $(id);
  el.replaceChildren(...entries.map(([v, label]) => new Option(label, v)));
  if (entries.some(([v]) => String(v) === String(value))) el.value = value;
}

let school, report, backup, walk, sample, currentVersion;
let mode = "groups", selectedLesson, teacherDraft, brush = "prefer", toastTimer;

function alertError(err, title = "无法应用本次更改") {
  $("errorTitle").textContent = title;
  $("reason").textContent = String(err);
  $("error").showModal();
}

function notify(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 3000);
}

function shortestWalk(data) {
  const dist = structuredClone(data.walk);
  for (let k = 0; k < dist.length; k++) {
    for (let i = 0; i < dist.length; i++) {
      for (let j = 0; j < dist.length; j++) {
        dist[i][j] = Math.min(dist[i][j], dist[i][k] + dist[k][j]);
      }
    }
  }
  return dist;
}

// Keep drafts and the live timetable separate until Rust has checked a complete solution.
async function solve(candidate, dialog, repair = false, persist = true) {
  $("busy").showModal();
  let next;
  try {
    next = await invoke("solve", { school: candidate, previous: repair ? report.assignments : null, persist });
  } catch (e) {
    $("busy").close();
    alertError(e);
    return;
  }
  $("busy").close();
  if (dialog) $(dialog).close();
  backup = report ? { school, report, comparable: dialog !== "editor" } : null;
  displayProject(next);
  if (backup) {
    notify(backup.comparable ? `课表已更新，${countChanges()} 个教学任务调整了时间或教室` : "已载入新方案，可撤销本次更改");
  }
}

function displayProject(project) {
  ({school, report, version: currentVersion} = project);
  refresh();
  if (project.warning) alertError(project.warning, "本机保存失败");
}

async function restoreProject(project, undo = false) {
  $("busy").showModal();
  let next;
  try {
    next = await invoke("restore_plan", { school: project.school, assignments: project.report.assignments });
  } catch (e) {
    $("busy").close();
    alertError(e, "无法恢复课表");
    return false;
  }
  $("busy").close();
  backup = undo ? null : {school, report, comparable: false};
  displayProject(next);
  notify(undo ? "已恢复上一次的课表和配置" : "已恢复历史课表与规则，可撤销本次更改");
  return true;
}

function countChanges() {
  return school.lessons.filter(({ id }) => {
    const a = report.assignments[id], b = backup.report.assignments[id];
    return a.day !== b.day || a.period !== b.period || a.room !== b.room;
  }).length;
}

function refresh() {
  $("title").textContent = school.title;
  $("title").title = school.title;
  if ($("historyBtn")) {
    $("historyBtn").title = currentVersion ? "本机已保存 · 版本 " + currentVersion : "当前课表未保存";
    $("historyBtn").classList.toggle("unsaved", !currentVersion);
  }
  $("restore").disabled = !backup;
  $("status").hidden = false;
  $("mean").textContent = pct(report.satisfaction);
  $("walking").textContent = walking(report);
  $("details").innerHTML = rows([
    ["最低教师满意度", pct(report.worst)],
    ["转场紧张", number(report.tight) + " 人次"],
    ["学生空档", number(report.idle) + " 人节"]
  ]);
  const caption = report.notes.length ? `查看 ${report.notes.length} 条排课提示` : "查看指标说明";
  $("attention").innerHTML = (backup?.comparable ? "对比上次结果与排课提示" : caption) + icon("right");
  walk = shortestWalk(school);
  options("week", seq(school.weeks).map(w => [w, `第 ${w} 周`]), $("week").value);
  resetWeights();
  changeMode(mode);
}

function changeMode(type) {
  mode = type;
  for (const id of ["groups", "teachers"]) $(id).setAttribute("aria-pressed", id === mode);
  options("owner", school[mode].map(o => [o.name, o.name]), $("owner").value);
  drawCalendar();
}

function drawCalendar() {
  const week = +$("week").value, name = $("owner").value;
  const blocked = mode === "teachers" ? school.teachers.find(t => t.name === name)?.blocked : [];
  $("prev").disabled = week <= 1;
  $("next").disabled = week >= school.weeks;
  const colors = [...new Set(school.lessons.map(l => l.course))];
  const rooms = new Map(school.rooms.map(r => [r.name, school.buildings.indexOf(r.building)]));
  const grid = school.periods.map(() => days.map(() => null));
  let count = 0, locked = 0;
  school.lessons.forEach((l, i) => {
    if (!l.weeks.includes(week) || !(mode === "groups" ? l.groups.includes(name) : l.teacher === name)) return;
    const p = report.assignments[l.id];
    grid[p.period - 1][p.day - 1] = { l, i, p };
    count++;
    if (l.lock) locked++;
  });
  $("summary").textContent = `本周 ${count} 大节 · 已锁定 ${locked} 节`;
  const prev = [];
  $("grid").innerHTML = grid.map((row, t) => {
    const period = school.periods[t];
    const cells = row.map((item, d) => {
      if (!item) return blocked?.includes(`${d + 1}-${t + 1}`) ? '<td class="unavailable">不可用</td>' : "<td></td>";
      const { l, i, p } = item;
      const owner = mode === "groups" ? l.teacher : l.groups.join("、");
      let trip = "";
      if (prev[d]) {
        const last = prev[d];
        const gap = period.start - school.periods[last.period - 1].end;
        const minutes = walk[rooms.get(last.room)][rooms.get(p.room)];
        const spare = gap - minutes - school.buffer;
        const desc = `从 ${last.room} 步行 ${minutes} 分钟，扣除 ${school.buffer} 分钟缓冲后余 ${spare} 分钟`;
        if (minutes || spare < 3) {
          trip = `<span class="trip ${spare < 3 ? "tight" : ""}" title="${esc(desc)}">${icon("walk")}${minutes} 分${spare < 3 ? " · 紧" : ""}</span>`;
        }
      }
      prev[d] = p;
      return `<td><button class="lesson c${colors.indexOf(l.course) % 7}" data-lesson="${i}">
        <b><span>${esc(l.course)}</span>${l.lock ? icon("lock") : ""}</b>
        <span>${esc(owner)}</span>
        <small>${icon("pin")}<span>${esc(p.room)}</span>${trip}</small>
      </button></td>`;
    });
    return `<tr><th scope="row">第 ${t + 1} 节<small>${time(period)}</small></th>${cells.join("")}</tr>`;
  }).join("");
}

function resetWeights() {
  for (const id of factors) {
    $(id).value = school.weights[id];
    $(id).oninput();
  }
}

function editLesson(index) {
  selectedLesson = index;
  const l = school.lessons[index], p = report.assignments[l.id];
  const size = school.groups.filter(g => l.groups.includes(g.name)).reduce((n, g) => n + g.size, 0);
  $("course").textContent = l.course + (l.lock ? " · 已锁定" : "");
  $("lessonDetails").innerHTML = rows([
    ["任课教师", l.teacher], ["上课班级", l.groups.join("、") + " · " + size + " 人"],
    ["教学周", l.weeks.length === school.weeks ? `第 1–${school.weeks} 周` : l.weeks.join("、")],
    ["当前安排", `${days[p.day - 1]} · ${time(school.periods[p.period - 1])} · ${p.room}`],
    ["教室类型", l.kind],
    ...(l.allowed?.length ? [["可选时段", l.allowed.map(s => {
      const [day, period] = s.split("-");
      return days[day - 1] + "第" + period + "节";
    }).join("、")]] : [])
  ]);
  options("day", days.map((d, i) => [i + 1, d]), p.day);
  options("period", school.periods.map((s, i) => [i + 1, `第 ${i + 1} 节 · ${time(s)}`]), p.period);
  options("room", school.rooms.filter(r => r.kind === l.kind && r.capacity >= size)
    .map(r => [r.name, `${r.name} · ${r.building} · ${r.capacity} 座`]), p.room);
  $("unlock").hidden = !l.lock;
  $("lessonDialog").showModal();
}

function setLock(lock) {
  const change = structuredClone(school);
  change.lessons[selectedLesson].lock = lock;
  solve(change, "lessonDialog", true);
}

function drawPreferences() {
  const teacher = teacherDraft.teachers[+$("person").value];
  options("maxDaily", seq(school.periods.length).map(n => [n, n]), Math.min(teacher.max_daily, school.periods.length));
  $("availability").innerHTML = school.periods.map((period, t) => {
    const slots = days.map((d, i) => {
      const slot = `${i + 1}-${t + 1}`;
      const key = Object.keys(preference).find(k => teacher[k]?.includes(slot));
      const label = preference[key] || "普通";
      return `<td><button data-slot="${slot}" class="${key || ""}" aria-label="${d}第${t + 1}节 ${label}">${label}</button></td>`;
    });
    return `<tr><th>${time(period)}</th>${slots.join("")}</tr>`;
  }).join("");
}

function toggleSlot(slot) {
  const teacher = teacherDraft.teachers[+$("person").value];
  const clear = teacher[brush]?.includes(slot);
  for (const k of Object.keys(preference)) teacher[k] = (teacher[k] || []).filter(s => s !== slot);
  if (!clear) teacher[brush].push(slot);
  drawPreferences();
  $("availability").querySelector(`[data-slot="${slot}"]`).focus();
}

function download(text, type, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

function exportCsv() {
  const rows = [["任务编号", "课程", "教师", "班级", "教学周", "星期", "大节", "时间", "教室", "教学楼", "已锁定"]];
  for (const l of school.lessons) {
    const p = report.assignments[l.id];
    rows.push([l.id, l.course, l.teacher, l.groups.join("、"), l.weeks.join("、"), days[p.day - 1], p.period,
      time(school.periods[p.period - 1]), p.room, school.rooms.find(r => r.name === p.room).building, l.lock ? "是" : "否"]);
  }
  const cell = value => {
    const s = String(value).replaceAll('"', '""');
    return '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s + '"';
  };
  download("\uFEFF" + rows.map(r => r.map(cell).join(",")).join("\r\n"), "text/csv;charset=utf-8", "全校课表.csv");
}

document.querySelectorAll(".close").forEach(b => b.onclick = () => b.closest("dialog").close());
$("busy").oncancel = e => e.preventDefault();
$("groups").onclick = () => changeMode("groups");
$("teachers").onclick = () => changeMode("teachers");
$("owner").onchange = $("week").onchange = drawCalendar;
$("prev").onclick = () => { $("week").selectedIndex--; drawCalendar(); };
$("next").onclick = () => { $("week").selectedIndex++; drawCalendar(); };
$("grid").onclick = event => {
  const target = event.target.closest("[data-lesson]");
  if (target) editLesson(+target.dataset.lesson);
};
$("lockLesson").onclick = () => setLock({ day: +$("day").value, period: +$("period").value, room: $("room").value });
$("unlock").onclick = () => setLock(null);
$("restore").onclick = () => restoreProject(backup, true);
for (const id of factors) $(id).oninput = () => { $(id).previousElementSibling.value = $(id).value; };
$("reset").onclick = resetWeights;
$("solve").onclick = () => {
  const weights = Object.fromEntries(factors.map(id => [id, +$(id).value]));
  solve({ ...school, weights });
};
$("attention").onclick = () => {
  $("comparison").replaceChildren();
  if (backup?.comparable) {
    const prior = backup.report;
    $("comparison").innerHTML = `<h3>上次 → 本次 · 调整了 ${countChanges()} 个教学任务</h3><dl>${rows([
      ["教师满意度", pct(prior.satisfaction) + " → " + pct(report.satisfaction)],
      ["最低教师满意度", pct(prior.worst) + " → " + pct(report.worst)],
      ["平均转场步行", walking(prior) + " → " + walking(report)],
      ["转场紧张（人次）", number(prior.tight) + " → " + number(report.tight)],
      ["学生空档（人节）", number(prior.idle) + " → " + number(report.idle)]
    ])}</dl>`;
  }
  $("notes").innerHTML = report.notes.map(text => `<li>${esc(text)}</li>`).join("");
  $("method").textContent = `概览统计整个学期。教师满意度取有偏好教师的平均值。平均步行按学生当天相邻课程的 ${number(report.transitions)} 次转场计算，扣除 ${school.buffer} 分钟缓冲后余量不足 3 分钟计为紧张。空档按同日首末课之间的空闲大节和学生人数累计。\n\n评估 ${number(report.evaluations)} 次，耗时 ${number(report.elapsed_ms)} 毫秒。当前结果为可行方案，未保证全局最优。`;
  const active = school.rules.filter(rule => rule.enabled).length;
  const hits = report.rule_results.filter(rule => rule.violations).length;
  $("method").textContent += `\n\n已启用 ${active} 条附加规则，其中 ${hits} 条软约束未全部满足。可在「约束中心」查看影响人数与课次。`;
  $("review").showModal();
};
$("preferences").onclick = () => {
  teacherDraft = structuredClone(school);
  const i = mode === "teachers" ? $("owner").selectedIndex : 0;
  options("person", school.teachers.map((p, i) => [i, p.name]), i);
  drawPreferences();
  $("teacherDialog").showModal();
};
$("brush").innerHTML = Object.entries(preference).map(([k, label]) =>
  `<button data-key="${k}" class="${k}" aria-pressed="${brush === k}">${label}</button>`).join("");
$("brush").onclick = event => {
  if (!event.target.dataset.key) return;
  brush = event.target.dataset.key;
  for (const b of $("brush").children) b.setAttribute("aria-pressed", b.dataset.key === brush);
};
$("person").onchange = drawPreferences;
$("maxDaily").onchange = () => { teacherDraft.teachers[+$("person").value].max_daily = +$("maxDaily").value; };
$("availability").onclick = event => {
  if (event.target.dataset.slot) toggleSlot(event.target.dataset.slot);
};
$("applyTeachers").onclick = () => solve(teacherDraft, "teacherDialog");
$("csv").onclick = exportCsv;
$("data").onclick = () => {
  $("json").value = JSON.stringify(school || sample, null, 2);
  $("editor").showModal();
};
$("openFile").onclick = () => $("file").click();
$("file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try { $("json").value = await file.text(); }
  catch (e) { alertError(e); }
  event.target.value = "";
};
$("example").onclick = () => { $("json").value = JSON.stringify(sample, null, 2); };
$("download").onclick = () => download($("json").value, "application/json", "排课配置.json");
$("applyData").onclick = () => {
  try { solve(JSON.parse($("json").value), "editor"); }
  catch (e) { alertError("JSON 格式有误，请检查括号、逗号和引号。\n" + e.message); }
};

async function init() {
  if (!window.__TAURI__) {
    alertError("请通过知序排课桌面程序打开此页面。");
    return;
  }
  $("busy").showModal();
  try {
    sample = await invoke("sample");
    const prior = await invoke("load_plan", {id: null});
    $("busy").close();
    if (prior) displayProject(prior);
    else await solve(sample);
  } catch (error) {
    $("busy").close();
    if (!sample) throw error;
    // A corrupted snapshot must never be silently replaced by the demo.
    await solve(sample, null, false, false);
    alertError("已临时打开示例，原版本仍保留在本机。可从历史版本选择其他课表。\n" + error, "上次课表未能打开");
  }
}
window.addEventListener("DOMContentLoaded", () => init().catch(err => alertError(err, "启动失败")));
