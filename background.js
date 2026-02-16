/**
 * Meta Pixel Helper - Background Service Worker
 *
 * Detection strategy (matching the official Meta Pixel Helper):
 * 1. webRequest.onBeforeRequest monitors facebook.com/tr* URLs with requestBody
 * 2. webRequest.onCompleted tracks load times
 * 3. chrome.scripting.executeScript polls for window.fbq runtime pixels (allFrames)
 * 4. webNavigation tracks page navigations for cleanup
 */

// ── URL patterns to monitor (same as official extension) ──
const PIXEL_URL_PATTERNS = [
  '*://www.facebook.com/tr*',
  '*://facebook.com/tr*',
  '*://connect.facebook.net/*',
  '*://www.facebook.com/events*',
  '*://facebook.com/events*'
];

// ── Known advanced matching keys ──
const UD_KEYS = ['em', 'fn', 'ln', 'ph', 'ge', 'db', 'ct', 'st', 'zp', 'country', 'external_id'];

// ── Standard events ──
const STANDARD_EVENTS = new Set([
  'PageView', 'ViewContent', 'Search', 'AddToCart', 'AddToWishlist',
  'InitiateCheckout', 'AddPaymentInfo', 'Purchase', 'Lead',
  'CompleteRegistration', 'Contact', 'CustomizeProduct', 'Donate',
  'FindLocation', 'Schedule', 'StartTrial', 'SubmitApplication', 'Subscribe'
]);

// ── Per-tab data storage ──
// Map<tabId, { url, pixels: { [pixelId]: { id, name, events[] } }, totalEvents }>
const tabData = new Map();

// Pending requests for load time calculation
const pendingRequests = new Map();

// Runtime pixel polling intervals
const pollingIntervals = new Map();

// ── Helpers ──

function getTabData(tabId) {
  if (!tabData.has(tabId)) {
    tabData.set(tabId, { url: '', pixels: {}, totalEvents: 0 });
  }
  return tabData.get(tabId);
}

function updateBadge(tabId) {
  const data = tabData.get(tabId);
  if (data && data.totalEvents > 0) {
    chrome.action.setBadgeText({ text: String(data.totalEvents), tabId });
    chrome.action.setBadgeBackgroundColor({ color: '#1877F2', tabId });
  } else {
    chrome.action.setBadgeText({ text: '', tabId });
  }
}

/**
 * Parse URL params + optional requestBody into a unified URLSearchParams.
 */
function normalizeRequest(details) {
  const urlObj = new URL(details.url);
  const params = new URLSearchParams(urlObj.search);

  const pixelId = params.get('id');

  // If we have id in URL, use URL params
  if (pixelId) {
    return params;
  }

  // Otherwise try requestBody (POST data)
  if (details.requestBody) {
    if (details.requestBody.formData) {
      const formParams = new URLSearchParams();
      for (const [key, values] of Object.entries(details.requestBody.formData)) {
        if (Array.isArray(values)) {
          formParams.set(key, values[0]);
        }
      }
      if (formParams.get('id') || formParams.get('ev')) {
        // Merge URL params into form params
        for (const [key, value] of params.entries()) {
          if (!formParams.has(key)) formParams.set(key, value);
        }
        return formParams;
      }
    }
    if (details.requestBody.raw && details.requestBody.raw.length > 0) {
      try {
        const decoder = new TextDecoder();
        const body = decoder.decode(details.requestBody.raw[0].bytes);
        const bodyParams = new URLSearchParams(body);
        if (bodyParams.get('id') || bodyParams.get('ev')) {
          for (const [key, value] of params.entries()) {
            if (!bodyParams.has(key)) bodyParams.set(key, value);
          }
          return bodyParams;
        }
      } catch (e) { /* ignore */ }
    }
  }

  return null;
}

/**
 * Parse pixel event data from URLSearchParams.
 */
function parsePixelEvent(params, requestUrl) {
  const pixelId = params.get('id');
  const eventName = params.get('ev');

  if (!pixelId || !eventName) return null;

  // Extract advanced matching (ud[key])
  const advancedMatching = {};
  for (const key of UD_KEYS) {
    const value = params.get(`ud[${key}]`);
    if (value) advancedMatching[key] = value;
  }

  // Extract custom data (cd[key])
  const customParams = {};
  for (const [key, value] of params.entries()) {
    if (key.startsWith('cd[') && key.endsWith(']')) {
      customParams[key.slice(3, -1)] = value;
    }
  }

  return {
    pixelId,
    eventName,
    timestamp: params.get('ts') ? parseInt(params.get('ts'), 10) : Date.now(),
    urlCalled: requestUrl,
    isStandardEvent: STANDARD_EVENTS.has(eventName),
    advancedMatching,
    customParams,
    eventInfo: {
      documentLocation: params.get('dl') || '',
      documentTitle: params.get('dt') || '',
      referrer: params.get('rl') || '',
      screenWidth: params.get('sw') || '',
      screenHeight: params.get('sh') || '',
      pixelVersion: params.get('v') || '',
      eventId: params.get('eid') || '',
    },
    cookies: {
      fbp: params.get('fbp') || '',
      fbc: params.get('fbc') || '',
    },
    loadTime: null,
    status: 'success',
    requestId: null
  };
}

// ── webRequest: onBeforeRequest ──
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    // Skip non-tab and extension-initiated requests
    if (details.tabId < 0) return;
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) return;

    const url = details.url;

    // Only process /tr requests (not connect.facebook.net script loads)
    if (!url.includes('facebook.com/tr')) return;

    const params = normalizeRequest(details);
    if (!params) return;

    const parsed = parsePixelEvent(params, url);
    if (!parsed) return;

    parsed.requestId = details.requestId;

    // Store pending request for load time tracking
    pendingRequests.set(details.requestId, {
      tabId: details.tabId,
      pixelId: parsed.pixelId,
      eventName: parsed.eventName,
      requestStartTime: details.timeStamp
    });

    const data = getTabData(details.tabId);
    const { pixelId } = parsed;

    if (!data.pixels[pixelId]) {
      data.pixels[pixelId] = { id: pixelId, name: null, events: [] };
    }

    data.pixels[pixelId].events.push(parsed);
    data.totalEvents++;

    updateBadge(details.tabId);
  },
  { urls: PIXEL_URL_PATTERNS },
  ['requestBody']
);

// ── webRequest: onCompleted (track load time) ──
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId < 0) return;

    const pending = pendingRequests.get(details.requestId);
    if (pending) {
      const loadTime = (details.timeStamp - pending.requestStartTime).toFixed(2);
      // Find the event and update its load time
      const data = tabData.get(pending.tabId);
      if (data && data.pixels[pending.pixelId]) {
        const events = data.pixels[pending.pixelId].events;
        for (let i = events.length - 1; i >= 0; i--) {
          if (events[i].requestId === details.requestId) {
            events[i].loadTime = loadTime;
            break;
          }
        }
      }
      pendingRequests.delete(details.requestId);
      return;
    }

    // Fallback: try to catch requests we missed in onBeforeRequest
    const url = details.url;
    if (!url.includes('facebook.com/tr')) return;

    try {
      const urlObj = new URL(url);
      const params = new URLSearchParams(urlObj.search);
      const parsed = parsePixelEvent(params, url);
      if (!parsed) return;

      // Check not already captured
      const data = tabData.get(details.tabId);
      if (data) {
        const alreadyCaptured = Object.values(data.pixels)
          .flatMap(p => p.events)
          .some(e => e.urlCalled === url && e.eventName === parsed.eventName);
        if (alreadyCaptured) return;
      }

      const tabEntry = getTabData(details.tabId);
      if (!tabEntry.pixels[parsed.pixelId]) {
        tabEntry.pixels[parsed.pixelId] = { id: parsed.pixelId, name: null, events: [] };
      }
      parsed.loadTime = '0';
      tabEntry.pixels[parsed.pixelId].events.push(parsed);
      tabEntry.totalEvents++;
      updateBadge(details.tabId);
    } catch (e) { /* ignore */ }
  },
  { urls: PIXEL_URL_PATTERNS }
);

// ── webRequest: onErrorOccurred ──
chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    pendingRequests.delete(details.requestId);
  },
  { urls: PIXEL_URL_PATTERNS }
);

// ── Runtime Pixel Polling (like official extension) ──
// Uses chrome.scripting.executeScript to read window.fbq from page context

function startPolling(tabId) {
  stopPolling(tabId);
  // Poll every 3 seconds
  const intervalId = setInterval(() => checkForRuntimePixels(tabId), 3000);
  pollingIntervals.set(tabId, intervalId);
  // Also run immediately
  checkForRuntimePixels(tabId);
}

function stopPolling(tabId) {
  const intervalId = pollingIntervals.get(tabId);
  if (intervalId) {
    clearInterval(intervalId);
    pollingIntervals.delete(tabId);
  }
}

async function checkForRuntimePixels(tabId) {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: () => {
        try {
          // Check for fbq runtime
          if (!window.fbq) return [];

          const pixels = [];

          // Method 1: fbq.instance.pixelsByID (most reliable)
          if (window.fbq.instance && window.fbq.instance.pixelsByID) {
            const pixelsByID = window.fbq.instance.pixelsByID;
            for (const id in pixelsByID) {
              if (Object.prototype.hasOwnProperty.call(pixelsByID, id)) {
                pixels.push({ id, name: pixelsByID[id].name || null });
              }
            }
          }

          // Method 2: fbq._pixelById
          if (pixels.length === 0 && window.fbq._pixelById) {
            for (const id in window.fbq._pixelById) {
              if (Object.prototype.hasOwnProperty.call(window.fbq._pixelById, id)) {
                pixels.push({ id, name: window.fbq._pixelById[id].name || null });
              }
            }
          }

          // Method 3: fbq.getState()
          if (pixels.length === 0 && typeof window.fbq.getState === 'function') {
            try {
              const state = window.fbq.getState();
              if (state && state.pixels) {
                state.pixels.forEach(p => {
                  pixels.push({ id: p.id, name: p.name || null });
                });
              }
            } catch (e) { /* ignore */ }
          }

          return pixels;
        } catch (e) {
          return [];
        }
      },
      world: 'MAIN'  // Run in page context to access window.fbq
    });

    if (!results) return;

    const data = getTabData(tabId);

    for (const frameResult of results) {
      if (!frameResult.result || !Array.isArray(frameResult.result)) continue;
      for (const pixel of frameResult.result) {
        if (!pixel.id) continue;
        if (!data.pixels[pixel.id]) {
          data.pixels[pixel.id] = { id: pixel.id, name: pixel.name || 'Facebook Pixel', events: [] };
        } else if (pixel.name && !data.pixels[pixel.id].name) {
          data.pixels[pixel.id].name = pixel.name;
        }
      }
    }
  } catch (e) {
    // Tab might have been closed or navigated - stop polling
    if (e.message && (e.message.includes('No tab') || e.message.includes('Cannot access'))) {
      stopPolling(tabId);
    }
  }
}

// ── Navigation tracking ──

chrome.webNavigation.onBeforeNavigate.addListener((details) => {
  // Only main frame navigation resets data
  if (details.frameId !== 0) return;
  tabData.delete(details.tabId);
  pendingRequests.forEach((val, key) => {
    if (val.tabId === details.tabId) pendingRequests.delete(key);
  });
  updateBadge(details.tabId);
});

chrome.webNavigation.onCompleted.addListener((details) => {
  // Start polling for runtime pixels after page load
  if (details.frameId === 0) {
    startPolling(details.tabId);
  }
});

// ── Tab cleanup ──

chrome.tabs.onRemoved.addListener((tabId) => {
  tabData.delete(tabId);
  stopPolling(tabId);
  pendingRequests.forEach((val, key) => {
    if (val.tabId === tabId) pendingRequests.delete(key);
  });
});

// Also start polling when tabs are updated (handles SPA navigations)
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    startPolling(tabId);
  }
});

// ── Message handling ──

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'getPixelData') {
    const tabId = message.tabId;
    const data = tabData.get(tabId);
    sendResponse({
      data: data || { url: '', pixels: {}, totalEvents: 0 }
    });
    return true;
  }

  if (message.type === 'pixelDetected' && sender.tab) {
    const tabId = sender.tab.id;
    const data = getTabData(tabId);
    data.url = sender.tab.url || '';

    if (message.pixelId) {
      if (!data.pixels[message.pixelId]) {
        data.pixels[message.pixelId] = {
          id: message.pixelId,
          name: message.pixelName || 'Facebook Pixel',
          events: []
        };
      } else if (message.pixelName) {
        data.pixels[message.pixelId].name = message.pixelName;
      }
    }
    sendResponse({ ok: true });
    return true;
  }
});

console.log('[Meta Pixel Helper] Service worker initialized');
