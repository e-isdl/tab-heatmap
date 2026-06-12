// Tab Heatmap - Background Service Worker
// Tracks tab focus time and applies heat-based coloring

const DEFAULT_SETTINGS = {
  baseHue: 30,
  previousHue: 200,
  thresholds: [10, 30, 60, 180, 600],
  maxOpacity: 0.85,
  showTrail: true,
  enabled: true,
};

const RESTRICTED_URLS = /^(chrome:\/\/|chrome-extension:\/\/|about:|edge:\/\/|brave:\/\/)/;

let activeTabId = null;
let activeWindowId = null;
let lastActivated = Date.now();
let tabData = {};
let previousTabId = null;

async function init() {
  const stored = await chrome.storage.local.get(['tabData', 'settings']);
  tabData = stored.tabData || {};

  try {
    const tabs = await chrome.tabs.query({});
    const activeIds = new Set(tabs.map(t => t.id));
    for (const id of Object.keys(tabData)) {
      if (!activeIds.has(parseInt(id))) {
        delete tabData[id];
      }
    }

    const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (active) {
      activeTabId = active.id;
      activeWindowId = active.windowId;
      lastActivated = Date.now();
      ensureTabData(active);
    }

    await saveTabData();
  } catch (e) {
    // Init might fail during service worker startup
  }
}

function ensureTabData(tab) {
  if (!tab || !tab.id) return;
  if (!tabData[tab.id]) {
    tabData[tab.id] = {
      totalTime: 0,
      lastFocused: Date.now(),
      url: tab.url || '',
      title: tab.title || '',
    };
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
    if (totalTime >= thresholds[i]) {
      level = i + 1;
    }
  }
  return Math.min(level, 4);
}

function generateHeatFavicon(baseHue, heatLevel, maxOpacity, isPrevious) {
  const size = 32;
  const r = 12;
  const cx = size / 2;
  const cy = size / 2;

  let opacity;
  if (heatLevel === 0) {
    opacity = 0.15;
  } else {
    opacity = 0.2 + (heatLevel / 4) * (maxOpacity - 0.2);
  }

  const hue = isPrevious ? DEFAULT_SETTINGS.previousHue : baseHue;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="hsl(${hue}, 80%, 55%)" opacity="${opacity}"/>
    ${isPrevious ? `<circle cx="${cx}" cy="${cy}" r="${r - 3}" fill="none" stroke="hsl(${hue}, 90%, 70%)" stroke-width="1.5" opacity="0.9"/>` : ''}
  </svg>`;

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function canInjectScript(tab) {
  if (!tab || !tab.url) return false;
  if (RESTRICTED_URLS.test(tab.url)) return false;
  if (tab.url.startsWith('data:')) return false;
  if (tab.url.startsWith('file:')) return false;
  return true;
}

async function applyTabColor(tabId) {
  try {
    const settings = await getSettings();
    if (!settings.enabled) return;

    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInjectScript(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);
    const isPrevious = settings.showTrail && tabId === previousTabId;
    const faviconUrl = generateHeatFavicon(
      settings.baseHue,
      heatLevel,
      settings.maxOpacity,
      isPrevious
    );

    await chrome.scripting.executeScript({
      target: { tabId },
      func: (url) => {
        const existing = document.getElementById('tab-heatmap-favicon');
        if (existing) existing.remove();
        const link = document.createElement('link');
        link.id = 'tab-heatmap-favicon';
        link.rel = 'icon';
        link.type = 'image/svg+xml';
        link.href = url;
        document.head.appendChild(link);
      },
      args: [faviconUrl],
    });
  } catch (e) {
    // Silently ignore - tab may have navigated, closed, or be restricted
  }
}

async function refreshAllTabColors() {
  try {
    const settings = await getSettings();
    if (!settings.enabled) return;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (canInjectScript(tab)) {
        await applyTabColor(tab.id);
      }
    }
  } catch (e) {
    // Refresh might fail during service worker lifecycle
  }
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || DEFAULT_SETTINGS;
}

async function saveTabData() {
  try {
    await chrome.storage.local.set({ tabData });
  } catch (e) {
    // Storage might fail if quota exceeded
  }
}

// Tab activated
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    await trackTime();

    const prevTabId = activeTabId;
    activeTabId = activeInfo.tabId;
    activeWindowId = activeInfo.windowId;

    if (prevTabId && prevTabId !== activeTabId) {
      previousTabId = prevTabId;
      await applyTabColor(prevTabId);
    }

    const tab = await chrome.tabs.get(activeInfo.tabId);
    ensureTabData(tab);
    await applyTabColor(activeInfo.tabId);
    await saveTabData();
  } catch (e) {
    // Tab might not exist
  }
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
      activeTabId = active.id;
      ensureTabData(active);
      await applyTabColor(active.id);
    }

    await saveTabData();
  } catch (e) {
    // Window might not exist
  }
});

// Tab updated
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  try {
    if (changeInfo.url || changeInfo.title) {
      ensureTabData(tab);
      await saveTabData();
    }

    if (changeInfo.status === 'complete') {
      await applyTabColor(tabId);
    }
  } catch (e) {
    // Tab update handling failed
  }
});

// Tab removed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    delete tabData[tabId];
    if (tabId === activeTabId) activeTabId = null;
    if (tabId === previousTabId) previousTabId = null;
    await saveTabData();
  } catch (e) {
    // Cleanup failed
  }
});

// Periodic save (every 10 seconds, no forced refresh)
setInterval(async () => {
  await trackTime();
  await saveTabData();
}, 10000);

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
        await refreshAllTabColors();
        sendResponse({ ok: true });
      } else if (message.type === 'GET_SETTINGS') {
        const settings = await getSettings();
        sendResponse({ settings });
      } else if (message.type === 'RESET_DATA') {
        tabData = {};
        previousTabId = null;
        await saveTabData();
        await refreshAllTabColors();
        sendResponse({ ok: true });
      }
    } catch (e) {
      sendResponse({ error: e.message });
    }
  })();
  return true;
});

// Init on install and startup
chrome.runtime.onInstalled.addListener(() => init());
chrome.runtime.onStartup.addListener(() => init());

init();
