(() => {
  let isEnabled = document.documentElement?.dataset?.f2mEnabled !== "false";
  let blockedCountrySet = parseCountrySet(document.documentElement?.dataset?.f2mCountries);

  function parseCountrySet(raw) {
    if (!raw) return new Set();
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? new Set(parsed.map(Number)) : new Set();
    } catch {
      return new Set();
    }
  }

  window.addEventListener("message", (event) => {
    if (
      event.source === window &&
      event.data &&
      event.data.source === "f2m-filter" &&
      event.data.type === "SET_CONFIG"
    ) {
      isEnabled = Boolean(event.data.enabled);
      blockedCountrySet = Array.isArray(event.data.blockedCountryIds)
        ? new Set(event.data.blockedCountryIds.map(Number))
        : new Set();
    }
  });

  function isQuickSearchUrl(input) {
    try {
      const rawUrl =
        typeof input === "string"
          ? input
          : input && typeof input.url === "string"
            ? input.url
            : String(input || "");
      const parsed = new URL(rawUrl, location.origin);
      return parsed.pathname.endsWith("/quick-search") || parsed.pathname.includes("/quick-search");
    } catch {
      return false;
    }
  }

  function shouldFilterHit(hit) {
    if (!hit || !Array.isArray(hit.country_ids) || blockedCountrySet.size === 0) {
      return false;
    }
    return hit.country_ids.some((id) => blockedCountrySet.has(Number(id)));
  }

  function filterHits(data) {
    if (!Array.isArray(data) || blockedCountrySet.size === 0) return data;
    return data.filter((hit) => !shouldFilterHit(hit));
  }

  // Wrap window.fetch
  const originalFetch = window.fetch;
  if (typeof originalFetch === "function") {
    window.fetch = async function (input) {
      const response = await originalFetch.apply(this, arguments);
      if (!isEnabled || blockedCountrySet.size === 0 || !isQuickSearchUrl(input)) {
        return response;
      }

      try {
        const cloned = response.clone();
        const data = await cloned.json();
        if (!Array.isArray(data)) {
          return response;
        }

        const filtered = filterHits(data);
        const headers = new Headers(response.headers);
        headers.delete("content-length");

        return new Response(JSON.stringify(filtered), {
          status: response.status,
          statusText: response.statusText,
          headers
        });
      } catch {
        return response;
      }
    };
  }

  // Wrap XMLHttpRequest (used by jQuery.ajax in Film2Media)
  const xhrProto = XMLHttpRequest.prototype;
  const originalOpen = xhrProto.open;
  const originalSend = xhrProto.send;
  const textDesc = Object.getOwnPropertyDescriptor(xhrProto, "responseText");
  const respDesc = Object.getOwnPropertyDescriptor(xhrProto, "response");

  xhrProto.open = function (_method, url) {
    this._f2mIsQuickSearch = isQuickSearchUrl(url);
    this._f2mCache = null;
    return originalOpen.apply(this, arguments);
  };

  function getFilteredPayload(xhr) {
    const cacheKey = Array.from(blockedCountrySet).sort().join(",");
    if (xhr._f2mCache && xhr._f2mCacheKey === cacheKey) {
      return xhr._f2mCache;
    }

    const rawText = textDesc && textDesc.get ? textDesc.get.call(xhr) : null;
    if (typeof rawText !== "string" || !rawText) {
      return null;
    }

    try {
      const parsed = JSON.parse(rawText);
      if (!Array.isArray(parsed)) {
        return null;
      }
      const filtered = filterHits(parsed);
      const filteredText = JSON.stringify(filtered);
      xhr._f2mCacheKey = cacheKey;
      xhr._f2mCache = { filtered, filteredText };
      return xhr._f2mCache;
    } catch {
      return null;
    }
  }

  xhrProto.send = function () {
    if (this._f2mIsQuickSearch && textDesc && respDesc) {
      Object.defineProperty(this, "responseText", {
        configurable: true,
        get() {
          const raw = textDesc.get.call(this);
          if (
            !isEnabled ||
            blockedCountrySet.size === 0 ||
            this.readyState !== 4 ||
            this.status < 200 ||
            this.status >= 300
          ) {
            return raw;
          }
          const payload = getFilteredPayload(this);
          return payload ? payload.filteredText : raw;
        }
      });

      Object.defineProperty(this, "response", {
        configurable: true,
        get() {
          const raw = respDesc.get.call(this);
          if (
            !isEnabled ||
            blockedCountrySet.size === 0 ||
            this.readyState !== 4 ||
            this.status < 200 ||
            this.status >= 300
          ) {
            return raw;
          }
          if (this.responseType === "json") {
            if (Array.isArray(raw)) {
              return filterHits(raw);
            }
            return raw;
          }
          if (this.responseType === "" || this.responseType === "text") {
            const payload = getFilteredPayload(this);
            return payload ? payload.filteredText : raw;
          }
          return raw;
        }
      });
    }

    return originalSend.apply(this, arguments);
  };
})();
