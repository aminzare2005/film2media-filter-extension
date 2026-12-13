importScripts("filters-config.js");

const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_ORIGIN = "https://simindad.top";
const CUSTOM_ISOLATED_ID = "f2m-custom-isolated";
const CUSTOM_MAIN_ID = "f2m-custom-main";

let syncPromise = null;

function getDefaultFilterPrefs() {
  const prefs = {};
  for (const rule of globalThis.F2M_FILTERS || []) {
    prefs[rule.id] = Boolean(rule.defaultEnabled);
  }
  return prefs;
}

function isValidHttpOrigin(value) {
  if (typeof value !== "string" || !value) return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

function originToMatchPattern(origin) {
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.replace(/^www\./i, "");
    return `*://*.${host}/*`;
  } catch {
    return null;
  }
}

async function getStoredState() {
  const defaultPrefs = getDefaultFilterPrefs();
  const data = await chrome.storage.local.get({
    enabled: true,
    filterPrefs: defaultPrefs,
    filterCache: {},
    lastUpdated: 0,
    customDomains: []
  });

  const mergedPrefs = { ...defaultPrefs, ...(data.filterPrefs || {}) };

  return {
    enabled: typeof data.enabled === "boolean" ? data.enabled : true,
    filterPrefs: mergedPrefs,
    filterCache: data.filterCache && typeof data.filterCache === "object" ? data.filterCache : {},
    lastUpdated: typeof data.lastUpdated === "number" ? data.lastUpdated : 0,
    customDomains: Array.isArray(data.customDomains) ? data.customDomains : []
  };
}

function isCacheValid(state) {
  if (!state.lastUpdated || Date.now() - state.lastUpdated > CACHE_TTL_MS) {
    return false;
  }
  const rules = globalThis.F2M_FILTERS || [];
  if (rules.length === 0) return true;

  for (const rule of rules) {
    const ids = state.filterCache[rule.id];
    if (!Array.isArray(ids) || ids.length === 0) {
      return false;
    }
  }
  return true;
}

function getActiveBlockedCount(state) {
  const idSet = new Set();
  for (const rule of globalThis.F2M_FILTERS || []) {
    if (!state.filterPrefs[rule.id]) continue;
    const ids = state.filterCache[rule.id];
    if (Array.isArray(ids)) {
      for (const id of ids) idSet.add(id);
    }
  }
  return idSet.size;
}

async function fetchCountryIdsFromOrigin(origin, countryId) {
  const response = await fetch(`${origin}/quick-search`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      q: "",
      country: [countryId],
      limit: 5000
    })
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${origin}`);
  }

  const payload = await response.json();
  if (!Array.isArray(payload)) {
    throw new Error("Unexpected /quick-search response format");
  }

  const uniqueIds = new Set();
  for (const item of payload) {
    if (item && item.post_id != null) {
      const id = Number(item.post_id);
      if (Number.isFinite(id) && id > 0) {
        uniqueIds.add(id);
      }
    }
  }

  return Array.from(uniqueIds);
}

async function syncFilters(activeOrigin, force = false) {
  const state = await getStoredState();

  if (!force && isCacheValid(state)) {
    return {
      ok: true,
      filterCache: state.filterCache,
      lastUpdated: state.lastUpdated,
      activeCount: getActiveBlockedCount(state),
      fromCache: true
    };
  }

  if (syncPromise) {
    return syncPromise;
  }

  syncPromise = (async () => {
    const candidates = [];
    if (isValidHttpOrigin(activeOrigin)) {
      candidates.push(activeOrigin);
    }
    if (!candidates.includes(DEFAULT_ORIGIN)) {
      candidates.push(DEFAULT_ORIGIN);
    }
    for (const domain of state.customDomains) {
      if (isValidHttpOrigin(domain) && !candidates.includes(domain)) {
        candidates.push(domain);
      }
    }

    const rules = (globalThis.F2M_FILTERS || []).filter((r) => r.type === "country");
    let lastError = null;

    for (const origin of candidates) {
      try {
        const nextCache = { ...state.filterCache };
        for (const rule of rules) {
          nextCache[rule.id] = await fetchCountryIdsFromOrigin(origin, rule.countryId);
        }
        const lastUpdated = Date.now();
        await chrome.storage.local.set({ filterCache: nextCache, lastUpdated });
        const nextState = { ...state, filterCache: nextCache, lastUpdated };
        return {
          ok: true,
          filterCache: nextCache,
          lastUpdated,
          activeCount: getActiveBlockedCount(nextState),
          fromCache: false
        };
      } catch (err) {
        lastError = err;
      }
    }

    // Keep existing stale cache on network failure.
    return {
      ok: false,
      filterCache: state.filterCache,
      lastUpdated: state.lastUpdated,
      activeCount: getActiveBlockedCount(state),
      error: lastError ? lastError.message : "Sync failed"
    };
  })();

  try {
    return await syncPromise;
  } finally {
    syncPromise = null;
  }
}

async function syncCustomDomainScripts() {
  const { customDomains } = await getStoredState();
  const matches = Array.from(
    new Set(customDomains.map(originToMatchPattern).filter(Boolean))
  );

  try {
    await chrome.scripting.unregisterContentScripts({
      ids: [CUSTOM_ISOLATED_ID, CUSTOM_MAIN_ID]
    });
  } catch {
    // Ignore if not currently registered.
  }

  if (matches.length === 0) {
    return;
  }

  await chrome.scripting.registerContentScripts([
    {
      id: CUSTOM_ISOLATED_ID,
      matches,
      js: ["filters-config.js", "content.js"],
      css: ["content.css"],
      runAt: "document_start",
      world: "ISOLATED"
    },
    {
      id: CUSTOM_MAIN_ID,
      matches,
      js: ["page-interceptor.js"],
      runAt: "document_start",
      world: "MAIN"
    }
  ]);
}

async function updateBadge(tabId, count) {
  if (typeof tabId !== "number" || tabId < 0) return;

  const { enabled } = await getStoredState();
  const text = enabled && count > 0 ? String(count) : "";

  try {
    await chrome.action.setBadgeText({ tabId, text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ tabId, color: "#96F207" });
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ tabId, color: "#121417" });
      }
    }
  } catch {
    // Ignore if tab closed before badge update completed.
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  const current = await chrome.storage.local.get(null);
  const defaults = {};
  if (typeof current.enabled !== "boolean") defaults.enabled = true;
  if (!current.filterPrefs || typeof current.filterPrefs !== "object") {
    defaults.filterPrefs = getDefaultFilterPrefs();
  }
  if (!current.filterCache || typeof current.filterCache !== "object") {
    defaults.filterCache = {};
  }
  if (typeof current.lastUpdated !== "number") defaults.lastUpdated = 0;
  if (!Array.isArray(current.customDomains)) defaults.customDomains = [];

  if (Object.keys(defaults).length > 0) {
    await chrome.storage.local.set(defaults);
  }

  await syncCustomDomainScripts();
});

chrome.runtime.onStartup.addListener(async () => {
  await syncCustomDomainScripts();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message !== "object") return false;

  if (message.type === "GET_STATE") {
    (async () => {
      let origin = message.origin;
      if (!origin && sender.tab && sender.tab.url) {
        try {
          origin = new URL(sender.tab.url).origin;
        } catch {
          origin = null;
        }
      }

      const syncResult = await syncFilters(origin, false);
      const state = await getStoredState();
      sendResponse({
        enabled: state.enabled,
        filterPrefs: state.filterPrefs,
        filterCache: syncResult.filterCache,
        lastUpdated: syncResult.lastUpdated,
        customDomains: state.customDomains,
        activeCount: getActiveBlockedCount(state)
      });
    })();
    return true;
  }

  if (message.type === "FORCE_REFRESH") {
    (async () => {
      const syncResult = await syncFilters(message.origin, true);
      sendResponse(syncResult);
    })();
    return true;
  }

  if (message.type === "SET_BADGE") {
    updateBadge(sender.tab?.id, Number(message.count) || 0);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === "SYNC_CUSTOM_DOMAINS") {
    (async () => {
      try {
        await syncCustomDomainScripts();
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({ ok: false, error: err.message });
      }
    })();
    return true;
  }

  return false;
});
