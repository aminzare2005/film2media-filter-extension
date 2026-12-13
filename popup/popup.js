const DEFAULT_DOMAIN = "simindad.top";
const DEFAULT_ORIGIN = "https://simindad.top";

const toggleEnabledEl = document.getElementById("toggleEnabled");
const statusDotEl = document.getElementById("statusDot");
const pageHiddenCountEl = document.getElementById("pageHiddenCount");
const totalCachedCountEl = document.getElementById("totalCachedCount");
const filterListEl = document.getElementById("filterList");
const lastSyncTextEl = document.getElementById("lastSyncText");
const refreshBtnEl = document.getElementById("refreshBtn");
const domainListEl = document.getElementById("domainList");
const addDomainFormEl = document.getElementById("addDomainForm");
const domainInputEl = document.getElementById("domainInput");
const feedbackMsgEl = document.getElementById("feedbackMsg");

let activeTabOrigin = null;
let currentFilterPrefs = {};
let currentFilterCache = {};

function toPersianDigits(value) {
  return String(value).replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

function formatRelativeTime(timestamp) {
  if (!timestamp) return "هرگز";
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "لحظاتی پیش";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${toPersianDigits(diffMin)} دقیقه پیش`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${toPersianDigits(diffHour)} ساعت پیش`;
  const diffDay = Math.floor(diffHour / 24);
  return `${toPersianDigits(diffDay)} روز پیش`;
}

function showFeedback(text, isError = false) {
  feedbackMsgEl.textContent = text;
  feedbackMsgEl.classList.toggle("error", isError);
  feedbackMsgEl.hidden = !text;
}

function normalizeDomainInput(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const withProtocol = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed;
  try {
    parsed = new URL(withProtocol);
  } catch {
    return null;
  }

  if (!parsed.hostname || !parsed.hostname.includes(".")) {
    return null;
  }

  const rootHost = parsed.hostname.replace(/^www\./i, "").toLowerCase();
  return {
    origin: `${parsed.protocol}//${parsed.hostname.toLowerCase()}`,
    matchPattern: `*://*.${rootHost}/*`,
    displayHost: parsed.hostname.toLowerCase()
  };
}

function originToMatchPattern(origin) {
  try {
    const parsed = new URL(origin);
    const rootHost = parsed.hostname.replace(/^www\./i, "").toLowerCase();
    return `*://*.${rootHost}/*`;
  } catch {
    return null;
  }
}

function computeActiveCachedCount() {
  const idSet = new Set();
  for (const rule of globalThis.F2M_FILTERS || []) {
    const isChecked =
      rule.id in currentFilterPrefs
        ? Boolean(currentFilterPrefs[rule.id])
        : Boolean(rule.defaultEnabled);
    if (!isChecked) continue;

    const ids = currentFilterCache[rule.id];
    if (Array.isArray(ids)) {
      for (const id of ids) idSet.add(id);
    }
  }
  return idSet.size;
}

function renderFilters() {
  filterListEl.innerHTML = "";

  for (const rule of globalThis.F2M_FILTERS || []) {
    const isChecked =
      rule.id in currentFilterPrefs
        ? Boolean(currentFilterPrefs[rule.id])
        : Boolean(rule.defaultEnabled);

    const cachedIds = Array.isArray(currentFilterCache[rule.id])
      ? currentFilterCache[rule.id]
      : [];

    const li = document.createElement("li");

    const label = document.createElement("label");
    label.className = "filter-item";

    const wrap = document.createElement("span");
    wrap.className = "filter-label-wrap";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "filter-checkbox";
    checkbox.checked = isChecked;
    checkbox.addEventListener("change", async () => {
      currentFilterPrefs = {
        ...currentFilterPrefs,
        [rule.id]: checkbox.checked
      };
      await chrome.storage.local.set({ filterPrefs: currentFilterPrefs });
      totalCachedCountEl.textContent = toPersianDigits(computeActiveCachedCount());
      setTimeout(queryActiveTabStats, 120);
    });

    const textSpan = document.createElement("span");
    textSpan.textContent = rule.label;

    wrap.appendChild(checkbox);
    wrap.appendChild(textSpan);

    const countSpan = document.createElement("span");
    countSpan.className = "filter-count";
    countSpan.textContent = `${toPersianDigits(cachedIds.length)} مورد`;

    label.appendChild(wrap);
    label.appendChild(countSpan);
    li.appendChild(label);
    filterListEl.appendChild(li);
  }
}

function renderDomains(customDomains) {
  domainListEl.innerHTML = "";

  const defaultLi = document.createElement("li");
  defaultLi.className = "domain-item";
  defaultLi.innerHTML = `
    <span class="domain-name">${DEFAULT_DOMAIN}</span>
    <span class="domain-badge">پیش‌فرض</span>
  `;
  domainListEl.appendChild(defaultLi);

  for (const origin of customDomains) {
    let display = origin;
    try {
      display = new URL(origin).hostname;
    } catch {
      // Keep raw string if URL parsing fails.
    }

    const li = document.createElement("li");
    li.className = "domain-item";

    const nameSpan = document.createElement("span");
    nameSpan.className = "domain-name";
    nameSpan.textContent = display;

    const removeBtn = document.createElement("button");
    removeBtn.type = "button";
    removeBtn.className = "remove-btn";
    removeBtn.title = "حذف دامنه";
    removeBtn.textContent = "×";
    removeBtn.addEventListener("click", () => removeCustomDomain(origin));

    li.appendChild(nameSpan);
    li.appendChild(removeBtn);
    domainListEl.appendChild(li);
  }
}

function updateToggleUI(enabled) {
  toggleEnabledEl.checked = enabled;
  statusDotEl.classList.toggle("off", !enabled);
}

async function queryActiveTabStats() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !tab.id) return;

    if (tab.url && /^https?:/i.test(tab.url)) {
      activeTabOrigin = new URL(tab.url).origin;
    }

    chrome.tabs.sendMessage(tab.id, { type: "GET_PAGE_STATS" }, (response) => {
      if (chrome.runtime.lastError || !response) {
        pageHiddenCountEl.textContent = toPersianDigits(0);
        return;
      }
      pageHiddenCountEl.textContent = toPersianDigits(response.hiddenCount || 0);
    });
  } catch {
    pageHiddenCountEl.textContent = toPersianDigits(0);
  }
}

async function loadState() {
  await queryActiveTabStats();

  chrome.runtime.sendMessage(
    { type: "GET_STATE", origin: activeTabOrigin || DEFAULT_ORIGIN },
    (state) => {
      if (chrome.runtime.lastError || !state) return;
      currentFilterPrefs = state.filterPrefs || {};
      currentFilterCache = state.filterCache || {};

      updateToggleUI(Boolean(state.enabled));
      renderFilters();
      totalCachedCountEl.textContent = toPersianDigits(computeActiveCachedCount());
      lastSyncTextEl.textContent = formatRelativeTime(state.lastUpdated);
      renderDomains(Array.isArray(state.customDomains) ? state.customDomains : []);
    }
  );
}

async function removeCustomDomain(originToRemove) {
  const { customDomains = [] } = await chrome.storage.local.get({ customDomains: [] });
  const nextDomains = customDomains.filter((item) => item !== originToRemove);
  await chrome.storage.local.set({ customDomains: nextDomains });

  const pattern = originToMatchPattern(originToRemove);
  if (pattern) {
    try {
      await chrome.permissions.remove({ origins: [pattern] });
    } catch {
      // Ignore permission removal errors.
    }
  }

  chrome.runtime.sendMessage({ type: "SYNC_CUSTOM_DOMAINS" }, () => {
    void chrome.runtime.lastError;
  });
  renderDomains(nextDomains);
  showFeedback("دامنه با موفقیت حذف شد.");
}

toggleEnabledEl.addEventListener("change", async () => {
  const enabled = toggleEnabledEl.checked;
  updateToggleUI(enabled);
  await chrome.storage.local.set({ enabled });
  setTimeout(queryActiveTabStats, 120);
});

refreshBtnEl.addEventListener("click", () => {
  refreshBtnEl.disabled = true;
  refreshBtnEl.textContent = "در حال دریافت...";
  showFeedback("");

  chrome.runtime.sendMessage(
    { type: "FORCE_REFRESH", origin: activeTabOrigin || DEFAULT_ORIGIN },
    (result) => {
      refreshBtnEl.disabled = false;
      refreshBtnEl.textContent = "آپدیت کش";

      if (chrome.runtime.lastError || !result) {
        showFeedback("خطا در ارتباط با سرویس پس‌زمینه.", true);
        return;
      }

      if (result.ok) {
        currentFilterCache = result.filterCache || {};
        renderFilters();
        totalCachedCountEl.textContent = toPersianDigits(computeActiveCachedCount());
        lastSyncTextEl.textContent = formatRelativeTime(result.lastUpdated);
        showFeedback("لیست با موفقیت به‌روزرسانی شد.");
        setTimeout(queryActiveTabStats, 150);
      } else {
        showFeedback(`خطا در آپدیت کش: ${result.error || "نامشخص"}`, true);
      }
    }
  );
});

addDomainFormEl.addEventListener("submit", async (event) => {
  event.preventDefault();
  showFeedback("");

  const normalized = normalizeDomainInput(domainInputEl.value);
  if (!normalized) {
    showFeedback("لطفاً یک دامنه معتبر وارد کنید (مثلاً example.top).", true);
    return;
  }

  if (normalized.displayHost === DEFAULT_DOMAIN || normalized.displayHost === `www.${DEFAULT_DOMAIN}`) {
    showFeedback("این دامنه به صورت پیش‌فرض فعال است.", true);
    return;
  }

  let granted = false;
  try {
    granted = await chrome.permissions.request({
      origins: [normalized.matchPattern]
    });
  } catch {
    granted = false;
  }

  if (!granted) {
    showFeedback("دسترسی به دامنه تایید نشد.", true);
    return;
  }

  const { customDomains = [] } = await chrome.storage.local.get({ customDomains: [] });
  if (!customDomains.includes(normalized.origin)) {
    const nextDomains = [...customDomains, normalized.origin];
    await chrome.storage.local.set({ customDomains: nextDomains });
    renderDomains(nextDomains);
  }

  chrome.runtime.sendMessage({ type: "SYNC_CUSTOM_DOMAINS" }, (res) => {
    if (chrome.runtime.lastError || (res && !res.ok)) {
      showFeedback("دامنه ذخیره شد اما ثبت اسکریپت با خطا مواجه شد.", true);
      return;
    }
    domainInputEl.value = "";
    showFeedback("دامنه جدید اضافه و فعال شد.");
  });
});

document.addEventListener("DOMContentLoaded", loadState);
