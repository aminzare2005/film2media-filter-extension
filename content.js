(() => {
  const CARD_SELECTOR = ".entry, .item";
  const SLIDE_SELECTOR = ".splide__slide";
  const POST_ID_RE = /^\/(\d+)\//;

  let enabled = true;
  let filterPrefs = {};
  let filterCache = {};
  let blockedSet = new Set();
  let blockedCountryIds = [];
  let rafId = null;
  let lastReportedCount = -1;

  // Maps detached card Element -> { placeholder: Comment, postId: string }
  const detachedCards = new Map();

  function getDefaultFilterPrefs() {
    const prefs = {};
    for (const rule of globalThis.F2M_FILTERS || []) {
      prefs[rule.id] = Boolean(rule.defaultEnabled);
    }
    return prefs;
  }

  function recomputeActiveRules() {
    const nextIds = new Set();
    const nextCountries = [];
    const mergedPrefs = { ...getDefaultFilterPrefs(), ...filterPrefs };

    for (const rule of globalThis.F2M_FILTERS || []) {
      if (!mergedPrefs[rule.id]) continue;

      if (rule.type === "country" && Number.isFinite(rule.countryId)) {
        nextCountries.push(rule.countryId);
      }

      const cachedIds = filterCache[rule.id];
      if (Array.isArray(cachedIds)) {
        for (const id of cachedIds) {
          nextIds.add(String(id));
        }
      }
    }

    blockedSet = nextIds;
    blockedCountryIds = nextCountries;
  }

  function syncInterceptorState() {
    if (document.documentElement) {
      document.documentElement.dataset.f2mEnabled = String(enabled);
      document.documentElement.dataset.f2mCountries = JSON.stringify(blockedCountryIds);
    }
    window.postMessage(
      {
        source: "f2m-filter",
        type: "SET_CONFIG",
        enabled,
        blockedCountryIds
      },
      "*"
    );
  }

  function getCurrentPagePostId() {
    const match = location.pathname.match(POST_ID_RE);
    return match ? match[1] : null;
  }

  function extractPostId(link) {
    const rawHref = link.getAttribute("href");
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("javascript:")) {
      return null;
    }

    let url;
    try {
      url = new URL(rawHref, location.origin);
    } catch {
      return null;
    }

    if (url.origin !== location.origin) {
      return null;
    }

    const match = url.pathname.match(POST_ID_RE);
    return match ? match[1] : null;
  }

  function pruneDisconnectedPlaceholders() {
    for (const [card, entry] of detachedCards) {
      if (!entry.placeholder.isConnected) {
        detachedCards.delete(card);
      }
    }
  }

  function reportBadgeCount() {
    pruneDisconnectedPlaceholders();
    const count = enabled ? detachedCards.size : 0;
    if (count === lastReportedCount) return;
    lastReportedCount = count;

    try {
      chrome.runtime.sendMessage({ type: "SET_BADGE", count }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore if extension context was invalidated.
    }
  }

  function restoreAllDetached() {
    let restoredSlide = false;
    for (const [card, entry] of detachedCards) {
      if (entry.placeholder.isConnected) {
        if (card.matches(SLIDE_SELECTOR)) restoredSlide = true;
        entry.placeholder.replaceWith(card);
      }
    }
    detachedCards.clear();
    if (restoredSlide) {
      window.dispatchEvent(new Event("resize"));
    }
  }

  function restoreUnblockedDetached() {
    let restoredSlide = false;
    for (const [card, entry] of detachedCards) {
      if (!blockedSet.has(entry.postId)) {
        if (entry.placeholder.isConnected) {
          if (card.matches(SLIDE_SELECTOR)) restoredSlide = true;
          entry.placeholder.replaceWith(card);
        }
        detachedCards.delete(card);
      }
    }
    if (restoredSlide) {
      window.dispatchEvent(new Event("resize"));
    }
  }

  function scanPage() {
    rafId = null;

    if (!enabled || blockedSet.size === 0) {
      restoreAllDetached();
      reportBadgeCount();
      return;
    }

    restoreUnblockedDetached();

    const currentPageId = getCurrentPagePostId();
    const toDetach = new Map();
    const links = document.querySelectorAll("a[href]");

    for (const link of links) {
      const postId = extractPostId(link);
      if (!postId || !blockedSet.has(postId)) continue;

      if (currentPageId && postId === currentPageId && link.closest("main")) {
        continue;
      }

      // Prefer outer slider item (.splide__slide) before inner .entry/.item so no empty slide slot remains.
      const card = link.closest(SLIDE_SELECTOR) || link.closest(CARD_SELECTOR);
      if (card && !toDetach.has(card)) {
        toDetach.set(card, postId);
      }
    }

    let removedAnySlide = false;
    for (const [card, postId] of toDetach) {
      if (detachedCards.has(card) || !card.parentNode) continue;

      if (card.matches(SLIDE_SELECTOR)) {
        removedAnySlide = true;
      }

      const placeholder = document.createComment("f2m-filtered");
      card.parentNode.replaceChild(placeholder, card);
      detachedCards.set(card, { placeholder, postId });
    }

    if (removedAnySlide) {
      window.dispatchEvent(new Event("resize"));
    }

    reportBadgeCount();
  }

  function scheduleScan() {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(scanPage);
  }

  function applyState(nextEnabled, nextPrefs, nextCache) {
    if (typeof nextEnabled === "boolean") {
      enabled = nextEnabled;
    }
    if (nextPrefs && typeof nextPrefs === "object") {
      filterPrefs = nextPrefs;
    }
    if (nextCache && typeof nextCache === "object") {
      filterCache = nextCache;
    }
    recomputeActiveRules();
    syncInterceptorState();
    scheduleScan();
  }

  const observer = new MutationObserver(() => {
    scheduleScan();
  });

  if (document.documentElement) {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", scheduleScan, { once: true });
  }

  chrome.storage.local.get(
    { enabled: true, filterPrefs: getDefaultFilterPrefs(), filterCache: {} },
    (data) => {
      applyState(data.enabled, data.filterPrefs, data.filterCache);
    }
  );

  try {
    chrome.runtime.sendMessage(
      { type: "GET_STATE", origin: location.origin },
      (response) => {
        if (chrome.runtime.lastError || !response) return;
        applyState(response.enabled, response.filterPrefs, response.filterCache);
      }
    );
  } catch {
    // Ignore if extension context was invalidated.
  }

  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local") return;
    const nextEnabled = changes.enabled ? changes.enabled.newValue : enabled;
    const nextPrefs = changes.filterPrefs ? changes.filterPrefs.newValue : filterPrefs;
    const nextCache = changes.filterCache ? changes.filterCache.newValue : filterCache;
    applyState(nextEnabled, nextPrefs, nextCache);
  });

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === "GET_PAGE_STATS") {
      pruneDisconnectedPlaceholders();
      const hiddenCount = enabled ? detachedCards.size : 0;
      sendResponse({ hiddenCount });
      return false;
    }
    return false;
  });
})();
