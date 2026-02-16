/**
 * Popup script: Requests pixel data from background.js and renders the UI.
 */

// Friendly labels for advanced matching keys
const ADVANCED_MATCHING_LABELS = {
  em: 'Email', fn: 'First Name', ln: 'Last Name', ph: 'Phone',
  ge: 'Gender', db: 'Date of Birth', ct: 'City', st: 'State',
  zp: 'Zip Code', country: 'Country', external_id: 'External ID'
};

document.addEventListener('DOMContentLoaded', async () => {
  const summaryEl = document.getElementById('summary');
  const pixelListEl = document.getElementById('pixelList');
  const emptyStateEl = document.getElementById('emptyState');

  // Get the active tab
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab) {
    summaryEl.textContent = 'Unable to detect current tab.';
    return;
  }

  // Request pixel data from background
  chrome.runtime.sendMessage(
    { type: 'getPixelData', tabId: tab.id },
    (response) => {
      if (chrome.runtime.lastError) {
        summaryEl.textContent = 'Error loading pixel data.';
        return;
      }

      const data = response?.data;
      if (!data || Object.keys(data.pixels).length === 0) {
        summaryEl.textContent = 'No pixels found on this page.';
        emptyStateEl.style.display = 'flex';
        return;
      }

      renderPixelData(data, tab);
    }
  );

  /**
   * Render all pixel data into the popup.
   */
  function renderPixelData(data, tab) {
    const pixelIds = Object.keys(data.pixels);
    const domain = getDomain(tab.url);

    // Summary
    const pixelCount = pixelIds.length;
    summaryEl.textContent = `${pixelCount} pixel${pixelCount !== 1 ? 's' : ''} found on ${domain}`;

    // Render each pixel
    pixelIds.forEach((pixelId) => {
      const pixel = data.pixels[pixelId];
      const card = createPixelCard(pixel);
      pixelListEl.appendChild(card);
    });
  }

  /**
   * Create a pixel card element.
   */
  function createPixelCard(pixel) {
    const card = document.createElement('div');
    card.className = 'pixel-card';

    const pixelName = pixel.name || 'Facebook Pixel';

    card.innerHTML = `
      <div class="pixel-header">
        <div class="pixel-info">
          <div class="pixel-icon">
            <img src="../icons/icon32.png" width="32" height="32" alt="Pixel">
          </div>
          <div class="pixel-details">
            <div class="pixel-name">${escapeHtml(pixelName)}</div>
            <div class="pixel-id-row">
              <span class="pixel-id-label">Pixel ID:</span>
              <span class="pixel-id-value" data-pixel-id="${escapeHtml(pixel.id)}" title="Click to copy">${escapeHtml(pixel.id)}</span>
              <span class="pixel-id-copy">click to copy</span>
            </div>
          </div>
        </div>
      </div>
      <div class="event-list"></div>
    `;

    // Copy pixel ID on click
    const idValue = card.querySelector('.pixel-id-value');
    const idCopy = card.querySelector('.pixel-id-copy');
    idValue.addEventListener('click', () => {
      navigator.clipboard.writeText(pixel.id).then(() => {
        idCopy.textContent = 'copied!';
        idCopy.className = 'pixel-id-copied';
        setTimeout(() => {
          idCopy.textContent = 'click to copy';
          idCopy.className = 'pixel-id-copy';
        }, 2000);
      });
    });

    // Render events
    const eventList = card.querySelector('.event-list');
    if (pixel.events && pixel.events.length > 0) {
      pixel.events.forEach((event, index) => {
        const eventRow = createEventRow(event, `${pixel.id}-${index}`);
        eventList.appendChild(eventRow);
      });
    } else {
      const noEvents = document.createElement('div');
      noEvents.style.cssText = 'padding: 8px 0; color: #8a8d91; font-size: 12px; font-style: italic;';
      noEvents.textContent = 'Pixel detected but no events fired yet.';
      eventList.appendChild(noEvents);
    }

    return card;
  }

  /**
   * Create an expandable event row.
   */
  function createEventRow(event, uniqueId) {
    const row = document.createElement('div');
    row.className = 'event-row';

    const statusClass = event.status === 'error' ? 'event-status-error' :
                        event.status === 'warning' ? 'event-status-warning' :
                        'event-status-success';

    const statusIcon = event.status === 'error' ? '&#x2716;' :
                       event.status === 'warning' ? '&#x26A0;' :
                       '&#x2714;';

    row.innerHTML = `
      <div class="event-header">
        <span class="event-arrow">&#x25B6;</span>
        <span class="event-status ${statusClass}">${statusIcon}</span>
        <span class="event-name">${escapeHtml(event.eventName)}</span>
      </div>
      <div class="event-details" id="event-details-${uniqueId}"></div>
    `;

    // Toggle expand/collapse
    const header = row.querySelector('.event-header');
    const arrow = row.querySelector('.event-arrow');
    const details = row.querySelector('.event-details');

    header.addEventListener('click', () => {
      const isExpanded = details.classList.contains('expanded');
      if (isExpanded) {
        details.classList.remove('expanded');
        arrow.classList.remove('expanded');
      } else {
        if (!details.hasChildNodes()) {
          buildEventDetails(details, event);
        }
        details.classList.add('expanded');
        arrow.classList.add('expanded');
      }
    });

    return row;
  }

  /**
   * Build the expanded details content for an event.
   */
  function buildEventDetails(container, event) {
    // Advanced Matching Parameters
    if (event.advancedMatching && Object.keys(event.advancedMatching).length > 0) {
      const section = createParamSection(
        'Advanced Matching Parameters Sent',
        'advanced-matching',
        event.advancedMatching,
        true
      );
      container.appendChild(section);
    }

    // Custom Parameters
    if (event.customParams && Object.keys(event.customParams).length > 0) {
      const section = createParamSection(
        'Custom Parameters Sent',
        'custom-params',
        event.customParams,
        false
      );
      container.appendChild(section);
    }

    // Event Info
    const eventInfoData = {};
    if (event.urlCalled) eventInfoData['URL Called'] = event.urlCalled;
    if (event.loadTime != null) eventInfoData['Load Time'] = `${event.loadTime} ms`;
    if (event.eventInfo) {
      if (event.eventInfo.documentLocation) eventInfoData['Pixel Location'] = event.eventInfo.documentLocation;
      if (event.eventInfo.documentTitle) eventInfoData['Page Title'] = event.eventInfo.documentTitle;
      if (event.eventInfo.referrer) eventInfoData['Referrer'] = event.eventInfo.referrer;
      if (event.eventInfo.eventId) eventInfoData['Event ID'] = event.eventInfo.eventId;
    }
    if (event.cookies) {
      if (event.cookies.fbp) eventInfoData['_fbp Cookie'] = event.cookies.fbp;
      if (event.cookies.fbc) eventInfoData['_fbc Cookie'] = event.cookies.fbc;
    }

    if (Object.keys(eventInfoData).length > 0) {
      const section = createParamSection(
        'Event Info',
        'event-info-title',
        eventInfoData,
        true,
        new Set(['Event ID'])
      );
      container.appendChild(section);
    }

    // If no details at all
    if (!container.hasChildNodes()) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding: 8px 0; color: #8a8d91; font-size: 12px;';
      empty.textContent = 'No additional parameters sent.';
      container.appendChild(empty);
    }
  }

  /**
   * Create a parameter section with title and key-value rows.
   */
  function createParamSection(title, titleClass, params, hideValues, alwaysShowKeys) {
    const section = document.createElement('div');
    section.className = 'param-section';

    const titleEl = document.createElement('div');
    titleEl.className = `param-section-title ${titleClass}`;
    titleEl.textContent = title;
    section.appendChild(titleEl);

    for (const [key, value] of Object.entries(params)) {
      const row = document.createElement('div');
      row.className = 'param-row';

      const keyEl = document.createElement('span');
      keyEl.className = 'param-key';

      const label = ADVANCED_MATCHING_LABELS[key] || key;
      keyEl.textContent = `${key}: `;
      keyEl.title = label !== key ? label : '';

      row.appendChild(keyEl);

      // Check if value looks like JSON (array or object)
      const jsonFormatted = tryFormatJson(value);

      if (jsonFormatted) {
        // Show raw value by default with a toggle to pretty-print
        const rawValue = document.createElement('span');
        rawValue.className = 'param-value';
        rawValue.textContent = value;

        const codeBlock = document.createElement('pre');
        codeBlock.className = 'param-json';
        codeBlock.textContent = jsonFormatted;
        codeBlock.style.display = 'none';

        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'param-json-toggle';
        toggleBtn.textContent = '{...}';
        toggleBtn.title = 'Pretty-print JSON';

        toggleBtn.addEventListener('click', () => {
          if (codeBlock.style.display === 'none') {
            codeBlock.style.display = 'block';
            rawValue.style.display = 'none';
            toggleBtn.textContent = '—';
            toggleBtn.title = 'Collapse';
          } else {
            codeBlock.style.display = 'none';
            rawValue.style.display = '';
            toggleBtn.textContent = '{...}';
            toggleBtn.title = 'Pretty-print JSON';
          }
        });

        const valueWrap = document.createElement('div');
        valueWrap.className = 'param-value-wrap';
        valueWrap.appendChild(rawValue);
        valueWrap.appendChild(toggleBtn);
        valueWrap.appendChild(codeBlock);
        row.appendChild(valueWrap);
      } else if (hideValues && String(value).length > 20 && !(alwaysShowKeys && alwaysShowKeys.has(key))) {
        const showBtn = document.createElement('button');
        showBtn.className = 'param-show-btn';
        showBtn.textContent = 'Show';

        const hiddenValue = document.createElement('span');
        hiddenValue.className = 'param-hidden-value';
        hiddenValue.textContent = value;

        showBtn.addEventListener('click', () => {
          if (hiddenValue.style.display === 'none' || !hiddenValue.style.display) {
            hiddenValue.style.display = 'inline';
            showBtn.textContent = 'Hide';
          } else {
            hiddenValue.style.display = 'none';
            showBtn.textContent = 'Show';
          }
        });

        row.appendChild(showBtn);
        row.appendChild(hiddenValue);
      } else {
        const valueEl = document.createElement('span');
        valueEl.className = 'param-value';
        valueEl.textContent = value;
        row.appendChild(valueEl);
      }

      section.appendChild(row);
    }

    return section;
  }

  /**
   * Try to parse and pretty-format a JSON string. Returns formatted string or null.
   */
  function tryFormatJson(value) {
    const str = String(value).trim();
    if ((str.startsWith('[') && str.endsWith(']')) || (str.startsWith('{') && str.endsWith('}'))) {
      try {
        const parsed = JSON.parse(str);
        return JSON.stringify(parsed, null, 2);
      } catch {
        return null;
      }
    }
    return null;
  }

  /**
   * Extract domain from URL.
   */
  function getDomain(url) {
    try {
      return new URL(url).hostname;
    } catch {
      return url || 'this page';
    }
  }

  /**
   * Escape HTML to prevent XSS.
   */
  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str;
    return div.innerHTML;
  }
});
