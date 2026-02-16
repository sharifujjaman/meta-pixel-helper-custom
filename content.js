/**
 * Content script: Catches Facebook pixel error messages from page context.
 * Runs in all frames to catch errors from sandboxed iframes (e.g., Shopify).
 *
 * The main pixel detection is done via:
 * - webRequest API in the background service worker (network level)
 * - chrome.scripting.executeScript with world:'MAIN' (runtime level)
 */
(function () {
  window.addEventListener('message', (event) => {
    if (event.source !== window) return;

    const data = event.data;
    if (
      data != null &&
      typeof data === 'object' &&
      data.action === 'FB_LOG' &&
      data.logType === 'Meta Pixel Error' &&
      data.error != null
    ) {
      chrome.runtime.sendMessage({
        type: 'PIXEL_USER_ERROR',
        payload: {
          logMessage: data.logMessage,
          error: data.error,
          pixelId: data.pixelId ?? null,
          url: data.url
        }
      });
    }
  });
})();
