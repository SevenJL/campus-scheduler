"use strict";

(() => {
  const nav = document.querySelector("header nav");
  nav.insertAdjacentHTML("afterbegin", `
    <button id="historyBtn">
      <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2"/></svg>历史版本
    </button>`);
  document.body.insertAdjacentHTML("beforeend", `
    <dialog id="historyDialog" aria-labelledby="historyTitle">
      <div class="heading">
        <h2 id="historyTitle">历史版本</h2>
        <button class="close" aria-label="关闭">${icon("close")}</button>
      </div>
      <p>在本机保留最近 30 个版本。恢复后会一并使用当时的课程安排、偏好和约束，当前版本仍可从历史中找回。</p>
      <div class="history-layout">
        <div id="historyList" aria-label="已保存的版本"></div>
        <section id="historyPreview" aria-live="polite"></section>
      </div>
      <footer>
        <button class="close">取消</button>
        <button class="primary" id="applyHistory" disabled>恢复此版本</button>
      </footer>
    </dialog>`);
  const dialog = $("historyDialog");
  const preview = $("historyPreview");
  const list = $("historyList");
  let selected, request = 0;
  for (const b of dialog.querySelectorAll(".close")) b.onclick = () => dialog.close();
  dialog.onclose = () => { request++; selected = null; };

  async function showVersion(button) {
    const seq = ++request;
    const id = +button.dataset.id;
    selected = null;
    $("applyHistory").disabled = true;
    for (const row of list.children) row.setAttribute("aria-pressed", row === button);
    preview.textContent = "正在检查保存的课表…";
    try {
      const project = await invoke("load_plan", {id});
      if (seq !== request) return;
      if (!project) throw new Error("此版本已不在本机历史中，请关闭后重新打开。");
      const {school: s, report: r} = project;
      const active = s.rules.filter(rule => rule.enabled);
      const hard = active.filter(rule => rule.level === "hard").length;
      preview.innerHTML = `<h3>${esc(s.title)}</h3>
        <p>${s.weeks} 周 · ${s.lessons.length} 个教学任务 · ${s.teachers.length} 位教师</p>
        <dl>${rows([
          ["已启用规则", `${hard} 条硬约束 · ${active.length - hard} 条软约束`],
          ["锁定课次", s.lessons.filter(l => l.lock).length],
          ["教师满意度", pct(r.satisfaction)],
          ["最低满意度", pct(r.worst)],
          ["平均转场步行", walking(r)],
          ["紧张转场", number(r.tight) + " 人次"],
          ["学生空档", number(r.idle) + " 人节"]
        ])}</dl>
        <p class="history-verified">${icon("check")}已重新检查全部硬约束</p>`;
      selected = project;
      $("applyHistory").disabled = id === currentVersion;
    } catch (e) {
      if (seq === request) preview.textContent = String(e);
    }
  }
  $("historyBtn").onclick = async () => {
    const seq = ++request;
    list.replaceChildren();
    preview.textContent = "正在读取本机版本…";
    $("applyHistory").disabled = true;
    dialog.showModal();
    try {
      const versions = await invoke("list_history");
      if (seq !== request) return;
      if (!versions.length) {
        preview.textContent = "本机尚无保存的方案。排课成功后将自动保存。";
        return;
      }
      list.innerHTML = versions.map(v => {
        const time = new Date(v.saved_at).toLocaleString("zh-CN", {hour12:false});
        return `<button data-id="${v.id}"><strong>版本 ${v.id}${v.id === currentVersion ? " · 当前" : ""}</strong>
          <span>${esc(v.title)}</span><small>${esc(time)}</small></button>`;
      }).join("");
      await showVersion(list.firstElementChild);
    } catch (e) {
      if (seq === request) preview.textContent = String(e);
    }
  };
  list.onclick = event => {
    const button = event.target.closest("button");
    if (button) showVersion(button);
  };
  $("applyHistory").onclick = async () => {
    if (selected && await restoreProject(selected)) dialog.close();
  };
})();
