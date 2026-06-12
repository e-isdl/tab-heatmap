// Tab Heatmap - Background Service Worker (v5)
// Shows heat level and trail on tab titles + top bar (no favicon changes)

const DEFAULT_SETTINGS = {
  baseHue: 30,
  previousHue: 210,
  thresholds: [10, 30, 60, 180, 600],
  maxOpacity: 0.9,
  showTrail: true,
  enabled: true,
};

const RESTRICTED = /^(chrome:\/\/|chrome-extension:\/\/|about:|edge:\/\/|brave:\/\/|data:|file:)/;

const HEAT_MARKERS = ['', '\u{1F7E1}', '\u{1F7E0}', '\u{1F534}', '\u{1F525}'];
const TRAIL_MARKER = '\u{1F535}';

let activeTabId = null;
let activeWindowId = null;
let lastActivated = Date.now();
let tabData = {};
let previousTabId = null;
let originalTitles = {};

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
      originalTitles[active.id] = active.title || '';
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
  if (tab.title) {
    tabData[tab.id].title = tab.title;
    if (!originalTitles[tab.id]) {
      originalTitles[tab.id] = tab.title;
    }
  }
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

async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || DEFAULT_SETTINGS;
}

async function saveTabData() {
  try {
    await chrome.storage.local.set({ tabData });
  } catch (e) {}
}

function stripMarkers(title) {
  return title.replace(/^[\u{1F7E1}\u{1F7E0}\u{1F534}\u{1F525}\u{1F535} ]+/u, '').trim();
}

async function updateTabTitle(tabId, heatLevel, isTrail) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const originalTitle = originalTitles[tabId] || tab.title || '';
    const baseTitle = stripMarkers(originalTitle);

    let marker = '';
    if (isTrail) {
      marker = TRAIL_MARKER + ' ';
    } else if (heatLevel > 0) {
      marker = HEAT_MARKERS[heatLevel] + ' ';
    }

    const newTitle = marker + baseTitle;

    if (tab.title !== newTitle) {
      await chrome.scripting.executeScript({
        target: { tabId },
        func: (title) => { document.title = title; },
        args: [newTitle],
      }).catch(() => {});
    }
  } catch (e) {}
}

async function clearTrail(tabId) {
  try {
    const settings = await getSettings();
    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);

    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { const el = document.getElementById('tab-heatmap-bar'); if (el) el.remove(); },
    }).catch(() => {});

    await injectHeatBar(tabId, heatLevel, false, settings.baseHue, settings.maxOpacity);
    await updateTabTitle(tabId, heatLevel, false);
  } catch (e) {}
}

async function applyTrail(tabId) {
  try {
    const settings = await getSettings();
    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);

    await injectHeatBar(tabId, heatLevel, true, settings.baseHue, settings.previousHue, settings.maxOpacity);
    await updateTabTitle(tabId, heatLevel, true);
  } catch (e) {}
}

async function injectHeatBar(tabId, heatLevel, isPrevious, baseHue, maxOpacity) {
  let heatHeight;

  if (heatLevel === 0) {
    heatHeight = 4;
  } else if (heatLevel === 1) {
    heatHeight = 6;
  } else if (heatLevel === 2) {
    heatHeight = 8;
  } else if (heatLevel === 3) {
    heatHeight = 10;
  } else {
    heatHeight = 12;
  }

  const barColor = isPrevious ? `hsl(210, 95%, 55%)` : `hsl(${baseHue}, 80%, 55%)`;
  const barHeight = isPrevious ? 10 : heatHeight;
  const fillPercent = Math.min(100, (heatLevel / 4) * 100);
  const fillWidth = isPrevious ? '100%' : fillPercent + '%';
  const shadowSize = isPrevious ? '10px' : '6px';
  const glowColor = isPrevious ? `hsl(210, 100%, 70%)` : `hsl(${baseHue}, 90%, 65%)`;

  await chrome.scripting.executeScript({
    target: { tabId },
    func: (color, height, width, shadow, glow) => {
      const existing = document.getElementById('tab-heatmap-bar');
      if (existing) existing.remove();

      const bar = document.createElement('div');
      bar.id = 'tab-heatmap-bar';
      bar.style.cssText = `position:fixed !important;top:0 !important;left:0 !important;width:100% !important;height:${height}px !important;z-index:2147483647 !important;pointer-events:none !important;background:transparent !important;border:none !important;margin:0 !important;padding:0 !important;`;

      const fill = document.createElement('div');
      fill.style.cssText = `position:absolute !important;top:0 !important;left:0 !important;height:100% !important;width:${width} !important;background:${color} !important;opacity:1 !important;box-shadow:0 0 ${shadow} ${glow}, 0 0 ${parseInt(shadow) + 4}px ${color} !important;border:none !important;margin:0 !important;padding:0 !important;`;

      bar.appendChild(fill);
      if (document.body) {
        document.body.appendChild(bar);
      } else {
        document.addEventListener('DOMContentLoaded', () => document.body.appendChild(bar));
      }
    },
    args: [barColor, barHeight, fillWidth, shadowSize, glowColor],
  }).catch(() => {});
}

async function refreshAllVisuals() {
  try {
    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (canInject(tab)) {
        await refreshTabVisuals(tab.id);
      }
    }
  } catch (e) {}
}

async function refreshTabVisuals(tabId) {
  try {
    const settings = await getSettings();
    if (!settings.enabled) return;

    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);
    const isTrailTab = settings.showTrail && tabId === previousTabId;

    await injectHeatBar(tabId, heatLevel, isTrailTab, settings.baseHue, settings.maxOpacity);
    await updateTabTitle(tabId, heatLevel, isTrailTab);
  } catch (e) {}
}

// Tab activated
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  try {
    await trackTime();

    const oldTabId = activeTabId;
    activeTabId = activeInfo.tabId;
    activeWindowId = activeInfo.windowId;

    if (previousTabId && previousTabId !== activeTabId) {
      await clearTrail(previousTabId);
    }

    if (oldTabId && oldTabId !== activeTabId) {
      previousTabId = oldTabId;
      await applyTrail(oldTabId);
    }

    const tab = await chrome.tabs.get(activeInfo.tabId);
    ensureTabData(tab);
    await refreshTabVisuals(activeInfo.tabId);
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

      if (previousTabId && previousTabId !== activeTabId) {
        await clearTrail(previousTabId);
      }

      if (oldTabId && oldTabId !== activeTabId) {
        previousTabId = oldTabId;
        await applyTrail(oldTabId);
      }

      ensureTabData(active);
      await refreshTabVisuals(active.id);
    }

    await saveTabData();
  } catch (e) {}
});

// Tab updated
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  try {
    if (changeInfo.url) {
      ensureTabData(tab);
      originalTitles[tabId] = tab.title || '';
      await saveTabData();
    }
    if (changeInfo.title) {
      const currentTitle = tab.title || '';
      if (!currentTitle.match(/^[\u{1F7E1}\u{1F7E0}\u{1F534}\u{1F525}\u{1F535} ]+/u)) {
        originalTitles[tabId] = currentTitle;
      }
    }
    if (changeInfo.status === 'complete') {
      await refreshTabVisuals(tabId);
    }
  } catch (e) {}
});

// Tab removed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    delete tabData[tabId];
    delete originalTitles[tabId];
    if (tabId === activeTabId) activeTabId = null;
    if (tabId === previousTabId) previousTabId = null;
    await saveTabData();
  } catch (e) {}
});

// Periodic refresh every 3 seconds
setInterval(async () => {
  await trackTime();
  await saveTabData();
  if (activeTabId) {
    await refreshTabVisuals(activeTabId);
  }
}, 3000);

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
        originalTitles = {};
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
