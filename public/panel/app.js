const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
}

const initData = tg?.initData || "";
let currentJobStatusFilter = "";
const blobUrlCache = new Map();

const els = {
  userMeta: document.getElementById("user-meta"),
  authError: document.getElementById("auth-error"),
  refreshBtn: document.getElementById("refresh-btn"),
  kpiNodes: document.getElementById("kpi-nodes"),
  kpiActiveJobs: document.getElementById("kpi-active-jobs"),
  kpiCards: document.getElementById("kpi-cards"),
  kpiHits: document.getElementById("kpi-hits"),
  nodesList: document.getElementById("nodes-list"),
  jobsList: document.getElementById("jobs-list"),
  cardsList: document.getElementById("cards-list"),
  newJobForm: document.getElementById("new-job-form"),
  conceptInput: document.getElementById("concept-input"),
  forceRegenInput: document.getElementById("force-regen-input"),
  jobFormFeedback: document.getElementById("job-form-feedback"),
};

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function formatDuration(seconds) {
  if (typeof seconds !== "number" || Number.isNaN(seconds)) return "N/A";
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function statusBadgeClass(status) {
  switch (status) {
    case "completed":
    case "online":
      return "badge-ok";
    case "pending":
    case "dispatched":
    case "running":
      return "badge-warn";
    case "failed":
    case "offline":
      return "badge-err";
    default:
      return "badge-muted";
  }
}

async function apiFetch(path, options = {}) {
  const headers = new Headers(options.headers || {});
  headers.set("X-Telegram-Init-Data", initData);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  const resp = await fetch(path, { ...options, headers });
  const data = await resp.json().catch(() => ({ ok: false, error: `HTTP ${resp.status}` }));
  if (!resp.ok || data.ok === false) {
    throw new Error(data.error || `Request failed (${resp.status})`);
  }
  return data;
}

function showError(msg) {
  els.authError.textContent = msg;
  els.authError.classList.remove("hidden");
}

function clearError() {
  els.authError.classList.add("hidden");
}

function renderNodes(nodes) {
  if (!nodes || nodes.length === 0) {
    els.nodesList.innerHTML =
      '<div class="card empty">暫時未收到任何 Serv00 節點心跳。<br/>部署 Serv00 Runner 並呼叫 <code>POST /api/runner/heartbeat</code> 後會自動顯示喺度。</div>';
    return;
  }

  els.nodesList.innerHTML = nodes
    .map((node) => {
      const stateLabel = node.online ? "Online" : "Offline";
      const memText =
        node.mem_used_mb != null && node.mem_total_mb != null
          ? `${Math.round(node.mem_used_mb)} / ${Math.round(node.mem_total_mb)} MB`
          : "N/A";
      const customBlock =
        node.custom_data != null
          ? `<details open><summary style="font-size:0.78rem;color:var(--hint);cursor:pointer;">Serv00 Custom Data</summary><pre class="json-box">${escapeHtml(JSON.stringify(node.custom_data, null, 2))}</pre></details>`
          : "";

      return `
        <div class="card">
          <div class="card-header">
            <span class="card-title">${escapeHtml(node.node_id)}</span>
            <span class="badge ${statusBadgeClass(node.online ? "online" : "offline")}">${stateLabel} · ${node.age_sec}s 前</span>
          </div>
          <div class="metrics-grid">
            <div>CPU Load: <strong>${node.cpu_load != null ? node.cpu_load.toFixed(2) : "N/A"}</strong></div>
            <div>RAM: <strong>${escapeHtml(memText)}</strong></div>
            <div>Disk: <strong>${node.disk_used_pct != null ? `${node.disk_used_pct.toFixed(1)}%` : "N/A"}</strong></div>
            <div>Uptime: <strong>${escapeHtml(formatDuration(node.uptime_sec))}</strong></div>
            <div>Active Jobs: <strong>${node.active_jobs ?? 0}</strong></div>
            <div>Last Seen: <strong>${escapeHtml(new Date(node.last_heartbeat_at).toLocaleTimeString())}</strong></div>
          </div>
          ${customBlock}
          <div class="actions">
            <button class="btn btn-secondary btn-sm" data-snapshots="${escapeHtml(node.node_id)}" type="button">睇最近快照</button>
          </div>
          <div class="snapshots-slot" id="snapshots-${escapeHtml(node.node_id)}"></div>
        </div>
      `;
    })
    .join("");
}

function renderJobs(jobs) {
  if (!jobs || jobs.length === 0) {
    els.jobsList.innerHTML = '<div class="card empty">暫無符合條件嘅任務。</div>';
    return;
  }

  els.jobsList.innerHTML = jobs
    .map((job) => {
      const canRetry = ["failed", "cancelled", "dispatched"].includes(job.status);
      const canCancel = ["pending", "dispatched"].includes(job.status);
      const errBlock = job.error_message
        ? `<pre class="json-box" style="color:#fca5a5;">${escapeHtml(job.error_message)}</pre>`
        : "";

      return `
        <div class="card">
          <div class="card-header">
            <span class="card-title">${escapeHtml(job.concept_text)}</span>
            <span class="badge ${statusBadgeClass(job.status)}">${escapeHtml(job.status)}</span>
          </div>
          <div class="metrics-grid">
            <div>Job ID: <strong>${escapeHtml(job.id.slice(0, 8))}</strong></div>
            <div>Attempts: <strong>${job.attempts}/${job.max_attempts}</strong></div>
            <div>Node: <strong>${escapeHtml(job.serv00_node_id || "-")}</strong></div>
            <div>R2 Key: <strong>${escapeHtml(job.r2_key ? job.r2_key.split("/").pop() : "-")}</strong></div>
          </div>
          ${errBlock}
          <div class="actions">
            ${canRetry ? `<button class="btn btn-primary btn-sm" data-retry="${escapeHtml(job.id)}" type="button">重試派發</button>` : ""}
            ${canCancel ? `<button class="btn btn-secondary btn-sm" data-cancel="${escapeHtml(job.id)}" type="button">取消</button>` : ""}
          </div>
        </div>
      `;
    })
    .join("");
}

async function loadCardPreview(r2Key, imgEl) {
  try {
    if (blobUrlCache.has(r2Key)) {
      imgEl.src = blobUrlCache.get(r2Key);
      return;
    }
    const resp = await fetch(`/api/panel/images?key=${encodeURIComponent(r2Key)}`, {
      headers: { "X-Telegram-Init-Data": initData },
    });
    if (!resp.ok) return;
    const blob = await resp.blob();
    const url = URL.createObjectURL(blob);
    blobUrlCache.set(r2Key, url);
    imgEl.src = url;
  } catch {
    // Ignore preview load errors silently
  }
}

function renderCards(cards) {
  if (!cards || cards.length === 0) {
    els.cardsList.innerHTML =
      '<div class="card empty" style="grid-column:1/-1;">D1 暫時未有已快取嘅學習卡。</div>';
    return;
  }

  els.cardsList.innerHTML = cards
    .map(
      (card) => `
      <div class="card">
        <img class="card-preview" data-r2-key="${escapeHtml(card.r2_key)}" alt="${escapeHtml(card.concept_text)}" />
        <div class="card-header">
          <span class="card-title">${escapeHtml(card.concept_text)}</span>
          <span class="badge badge-ok">Hit ${card.hit_count}</span>
        </div>
        <div class="subtitle">${escapeHtml(card.caption || "")}</div>
        <div class="subtitle" style="margin-top:4px;">R2: ${escapeHtml(card.r2_key)}</div>
      </div>
    `,
    )
    .join("");

  els.cardsList.querySelectorAll("img[data-r2-key]").forEach((img) => {
    const key = img.getAttribute("data-r2-key");
    if (key) void loadCardPreview(key, img);
  });
}

async function loadJobsOnly() {
  const query = currentJobStatusFilter
    ? `?status=${encodeURIComponent(currentJobStatusFilter)}`
    : "";
  const data = await apiFetch(`/api/panel/jobs${query}`);
  renderJobs(data.jobs);
}

async function refreshAll() {
  if (!initData) {
    els.userMeta.textContent = "未偵測到 Telegram Mini App 環境";
    showError(
      "此面板係純 Telegram Mini App，請返去 Telegram Bot 輸入 /panel 並按按鈕開啟。",
    );
    return;
  }

  clearError();
  els.refreshBtn.disabled = true;
  try {
    const data = await apiFetch("/api/panel/overview");
    const displayName =
      data.user?.username
        ? `@${data.user.username}`
        : data.user?.first_name || `User ${data.user?.id}`;
    els.userMeta.textContent = `已驗證：${displayName} · 更新於 ${new Date().toLocaleTimeString()}`;

    const onlineCount = data.nodes.filter((n) => n.online).length;
    els.kpiNodes.textContent = `${onlineCount} / ${data.nodes.length}`;
    els.kpiActiveJobs.textContent = String(
      data.stats.jobs.pending + data.stats.jobs.dispatched + data.stats.jobs.running,
    );
    els.kpiCards.textContent = String(data.stats.totalCards);
    els.kpiHits.textContent = String(data.stats.totalCacheHits);

    renderNodes(data.nodes);
    renderCards(data.recent_cards);

    if (currentJobStatusFilter) {
      await loadJobsOnly();
    } else {
      renderJobs(data.recent_jobs);
    }
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  } finally {
    els.refreshBtn.disabled = false;
  }
}

// Tab switching
document.querySelectorAll(".tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.getAttribute("data-tab");
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    document.getElementById(`tab-${tab}`)?.classList.add("active");
  });
});

// Job status filter chips
document.getElementById("job-filters")?.addEventListener("click", async (e) => {
  const target = e.target.closest("[data-status]");
  if (!target) return;
  currentJobStatusFilter = target.getAttribute("data-status") || "";
  document
    .querySelectorAll("#job-filters .chip")
    .forEach((c) => c.classList.remove("active"));
  target.classList.add("active");
  try {
    await loadJobsOnly();
  } catch (err) {
    showError(err instanceof Error ? err.message : String(err));
  }
});

// Submit new job from panel
els.newJobForm?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const concept = els.conceptInput.value.trim();
  if (!concept) return;

  els.jobFormFeedback.textContent = "送出中...";
  try {
    const res = await apiFetch("/api/panel/jobs", {
      method: "POST",
      body: JSON.stringify({
        concept,
        force_regenerate: els.forceRegenInput.checked,
      }),
    });
    const kind = res.outcome?.kind;
    if (kind === "cache_hit") {
      els.jobFormFeedback.textContent = "已命中 D1 快取（可喺「學習卡」分頁查看，或勾選強制重新生成）。";
    } else if (kind === "already_in_flight") {
      els.jobFormFeedback.textContent = "此概念已經喺任務佇列處理中。";
    } else {
      els.jobFormFeedback.textContent = `已建立任務 #${res.outcome.job.id.slice(0, 8)}。`;
      els.conceptInput.value = "";
    }
    await refreshAll();
  } catch (err) {
    els.jobFormFeedback.textContent = `失敗：${err instanceof Error ? err.message : String(err)}`;
  }
});

// Delegate retry / cancel buttons
els.jobsList?.addEventListener("click", async (e) => {
  const retryBtn = e.target.closest("[data-retry]");
  if (retryBtn) {
    const id = retryBtn.getAttribute("data-retry");
    retryBtn.disabled = true;
    try {
      await apiFetch(`/api/panel/jobs/${encodeURIComponent(id)}/retry`, { method: "POST" });
      await refreshAll();
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
    return;
  }

  const cancelBtn = e.target.closest("[data-cancel]");
  if (cancelBtn) {
    const id = cancelBtn.getAttribute("data-cancel");
    cancelBtn.disabled = true;
    try {
      await apiFetch(`/api/panel/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
      await refreshAll();
    } catch (err) {
      showError(err instanceof Error ? err.message : String(err));
    }
  }
});

// Delegate snapshots toggle
els.nodesList?.addEventListener("click", async (e) => {
  const snapBtn = e.target.closest("[data-snapshots]");
  if (!snapBtn) return;
  const nodeId = snapBtn.getAttribute("data-snapshots");
  const slot = document.getElementById(`snapshots-${nodeId}`);
  if (!slot) return;

  if (slot.dataset.loaded === "1") {
    slot.innerHTML = "";
    slot.dataset.loaded = "0";
    return;
  }

  snapBtn.disabled = true;
  try {
    const data = await apiFetch(
      `/api/panel/nodes/${encodeURIComponent(nodeId)}/snapshots?limit=5`,
    );
    slot.innerHTML = `<pre class="json-box">${escapeHtml(JSON.stringify(data.snapshots, null, 2))}</pre>`;
    slot.dataset.loaded = "1";
  } catch (err) {
    slot.innerHTML = `<div class="feedback">讀取失敗：${escapeHtml(err instanceof Error ? err.message : String(err))}</div>`;
  } finally {
    snapBtn.disabled = false;
  }
});

els.refreshBtn?.addEventListener("click", () => {
  void refreshAll();
});

void refreshAll();
