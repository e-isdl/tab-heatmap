// Tab Heatmap - Background Service Worker (v2)
// Adds a visible heat bar at the top of each tab

const DEFAULT_SETTINGS = {
  baseHue: 30,
  previousHue: 210,
  thresholds: [10, 30, 60, 180, 600],
  maxOpacity: 0.85,
  showTrail: true,
  enabled: true,
};

const RESTRICTED = /^(chrome:\/\/|chrome-extension:\/\/|about:|edge:\/\/|brave:\/\/|data:|file:)/;

let activeTabId = null;
let activeWindowId = null;
let lastActivated = Date.now();
let tabData = {};
let previousTabId = null;

async function init() {
  try {
    const stored = await chrome.storage.local.get(['tabData']);
    tabData = stored.tabData || {};

    const tabs = await chrome.tabs.query({});
    const activeIds = new Set(tabs.map(t => t.id));
    for (const id of Object.keys(tabData)) {
      if (!activeIds.has(parseInt(id))) delete tabData[id];
    }

    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active) {
      activeTabId = active.id;
      activeWindowId = active.windowId;
      lastActivated = Date.now();
      ensureTabData(active);
    }

    await saveTabData();
  } catch (e) {}
}

function ensureTabData(tab) {
  if (!tab || !tab.id) return;
  if (!tabData[tab.id]) {
    tabData[tab.id] = { totalTime: 0, lastFocused: Date.now(), url: '', title: '' };
  }
  if (tab.url) tabData[tab.id].url = tab.url;
  if (tab.title) tabData[tab.id].title = tab.title;
}

async function trackTime() {
  if (activeTabId !== null && tabData[activeTabId]) {
    const elapsed = (Date.now() - lastActivated) / 1000;
    tabData[activeTabId].totalTime += elapsed;
    tabData[activeTabId].lastFocused = Date.now();
  }
  lastActivated = Date.now();
}

function getHeatLevel(totalTime, thresholds) {
  let level = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (totalTime >= thresholds[i]) level = i + 1;
  }
  return Math.min(level, 4);
}

function canInject(tab) {
  if (!tab || !tab.url) return false;
  return !RESTRICTED.test(tab.url);
}

// Generate the injection script
function buildInjectionScript(heatLevel, isPrevious, baseHue, previousHue, maxOpacity) {
  // Calculate heat bar properties
  let heatOpacity, heatHeight, heatColor;
  if (heatLevel === 0) {
    heatOpacity = 0.2;
    heatHeight = 3;
    heatColor = `hsl(${baseHue}, 60%, 50%)`;
  } else {
    heatOpacity = 0.4 + (heatLevel / 4) * (maxOpacity - 0.4);
    heatHeight = 3 + (heatLevel / 4) * 5; // 3px to 8px
    heatColor = `hsl(${baseHue}, 80%, 55%)`;
  }

  // If this is the previous tab, show trail instead
  const barColor = isPrevious ? `hsl(${previousHue}, 90%, 60%)` : heatColor;
  const barHeight = isPrevious ? 8 : heatHeight;
  const barOpacity = isPrevious ? 1.0 : heatOpacity;

  // Progress fills based on heat level (0-4 mapped to 0-100%)
  const fillPercent = Math.min(100, (heatLevel / 4) * 100);

  return `
    (function() {
      // Remove existing bar
      var existing = document.getElementById('tab-heatmap-bar');
      if (existing) existing.remove();

      // Create container
      var bar = document.createElement('div');
      bar.id = 'tab-heatmap-bar';
      bar.style.cssText = `
        position: fixed;
        top: 0;
        left: 0;
        width: 100%;
        height: ${barHeight}px;
        z-index: 2147483647;
        pointer-events: none;
        background: transparent;
      `;

      // Create fill element
      var fill = document.createElement('div');
      fill.style.cssText = `
        position: absolute;
        top: 0;
        left: 0;
        height: 100%;
        width: ${isPrevious ? '100%' : fillPercent + '%'};
        background: ${barColor};
        opacity: ${barOpacity};
        transition: width 0.5s ease, background 0.3s ease;
        box-shadow: 0 0 ${isPrevious ? '8' : '4'}px ${barColor};
      `;

      bar.appendChild(fill);
      document.body.appendChild(bar);
    })();
  `;
}

// Build favicon injection script
function buildFaviconScript(hue, heatLevel, maxOpacity, isPrevious) {
  const size = 32;
  const r = 12;
  const cx = size / 2;
  const cy = size / 2;

  let opacity;
  if (heatLevel === 0) {
    opacity = 0.3;
  } else {
    opacity = 0.4 + (heatLevel / 4) * (maxOpacity - 0.4);
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="hsl(${hue}, 80%, 55%)" opacity="${opacity}"/>
    ${isPrevious ? `<circle cx="${cx}" cy="${cy}" r="${r - 2}" fill="none" stroke="hsl(${hue}, 90%, 70%)" stroke-width="2" opacity="1"/>` : ''}
  </svg>`;

  const faviconUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

  return `
    (function() {
      var existing = document.getElementById('tab-heatmap-favicon');
      if (existing) existing.remove();
      var link = document.createElement('link');
      link.id = 'tab-heatmap-favicon';
      link.rel = 'icon';
      link.type = 'image/svg+xml';
      link.href = '${faviconUrl}';
      document.head.appendChild(link);
    })();
  `;
}

async function applyTabVisuals(tabId) {
  try {
    const settings = await getSettings();
    if (!settings.enabled) return;

    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);
    const isPrevious = settings.showTrail && tabId === previousTabId;

    // Inject top bar
    const barScript = buildInjectionScript(
      heatLevel, isPrevious,
      settings.baseHue, settings.previousHue, settings.maxOpacity
    );

    await chrome.scripting.executeScript({
      target: { tabId },
      func: (code) => { eval(code); },
      args: [barScript],
    }).catch(() => {});

    // Inject favicon
    const favHue = isPrevious ? settings.previousHue : settings.baseHue;
    const favScript = buildFaviconScript(
      favHue, heatLevel, settings.maxOpacity, isPrevious
    );

    await chrome.scripting.executeScript({
      target: { tabId },
      func: (code) => { eval(code); },
      args: [favScript],
    }).catch(() => {});
  } catch (e) {}
}

async function removeTabVisuals(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => {
        var bar = document.getElementById('tab-heatmap-bar');
        if (bar) bar.remove();
        var fav = document.getElementById('tab-heatmap-favicon');
        if (fav) fav.remove();
      },
    }).catch(() => {});
  } catch (e) {}
}

async function refreshAllVisuals() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (canInject(tab)) {
        await applyTabVisuals(tab.id);
      }
    }
  } catch (e) {}
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || DEFAULT_SETTINGS;
}

async function saveTabData() {
  try {
    await chrome.storage.local.set({ tabData });
  } catch (e) {}
}

// Tab activated
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    await trackTime();

    const oldTabId = activeTabId;
    activeTabId = activeInfo.tabId;
    activeWindowId = activeInfo.windowId;

    // Clear trail from old previous tab
    if (previousTabId && previousTabId !== activeTabId && previousTabId !== oldTabId) {
      await applyTabVisuals(previousTabId);
    }

    // Set new previous tab (the tab we just left)
    if (oldTabId && oldTabId !== activeTabId) {
      previousTabId = oldTabId;
      await applyTabVisuals(oldTabId);
    }

    // Update new active tab
    const tab = await chrome.tabs.get(activeInfo.tabId);
    ensureTabData(tab);
    await applyTabVisuals(activeInfo.tabId);
    await saveTabData();
  } catch (e) {}
});

// Window focus changed
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  try {
    await trackTime();

    if (windowId === chrome.windows.WINDOW_ID_NONE) {
      activeTabId = null;
      activeWindowId = null;
      return;
    }

    activeWindowId = windowId;

    const [active] = await chrome.tabs.query({ active: true, windowId });
    if (active) {
      const oldTabId = activeTabId;
      activeTabId = active.id;

      if (oldTabId && oldTabId !== activeTabId) {
        previousTabId = oldTabId;
        await applyTabVisuals(oldTabId);
      }

      ensureTabData(active);
      await applyTabVisuals(active.id);
    }

    await saveTabData();
  } catch (e) {}
});

// Tab updated
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  try {
    if (changeInfo.url || changeInfo.title) {
      ensureTabData(tab);
      await saveTabData();
    }
    if (changeInfo.status === 'complete') {
      await applyTabVisuals(tabId);
    }
  } catch (e) {}
});

// Tab removed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    delete tabData[tabId];
    if (tabId === activeTabId) activeTabId = null;
    if (tabId === previousTabId) previousTabId = null;
    await saveTabData();
  } catch (e) {}
});

// Periodic refresh (every 5 seconds to update bars as time increases)
setInterval(async () => {
  await trackTime();
  await saveTabData();

  // Refresh active tab visuals
  if (activeTabId) {
    await applyTabVisuals(activeTabId);
  }
}, 5000);

// Message handler
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    try {
      if (message.type === 'GET_STATS') {
        const tabs = await chrome.tabs.query({});
        let totalTime = 0;
        let hotTabs = 0;
        const settings = await getSettings();

        for (const tab of tabs) {
          const data = tabData[tab.id];
          if (data) {
            totalTime += data.totalTime;
            const level = getHeatLevel(data.totalTime, settings.thresholds);
            if (level >= 3) hotTabs++;
          }
        }

        sendResponse({
          totalTabs: tabs.length,
          totalTime: Math.round(totalTime),
          hotTabs,
          activeTabId,
          previousTabId,
        });
      } else if (message.type === 'UPDATE_SETTINGS') {
        await chrome.storage.local.set({ settings: message.settings });
        await refreshAllVisuals();
        sendResponse({ ok: true });
      } else if (message.type === 'GET_SETTINGS') {
        const settings = await getSettings();
        sendResponse({ settings });
      } else if (message.type === 'RESET_DATA') {
        tabData = {};
        previousTabId = null;
        await saveTabData();
        await refreshAllVisuals();
        sendResponse({ ok: true });
      }
    } catch (e) {
      sendResponse({ error: e.message });
    }
  })();
  return true;
});

chrome.runtime.onInstalled.addListener(() => init());
chrome.runtime.onStartup.addListener(() => init());

init();
