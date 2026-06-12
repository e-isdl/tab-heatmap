// Tab Heatmap - Background Service Worker (v4)
// Shows heat level and trail on tab titles + top bar

const DEFAULT_SETTINGS = {
  baseHue: 30,
  previousHue: 210,
  thresholds: [10, 30, 60, 180, 600],
  maxOpacity: 0.9,
  showTrail: true,
  enabled: true,
};

const RESTRICTED = /^(chrome:\/\/|chrome-extension:\/\/|about:|edge:\/\/|brave:\/\/|data:|file:)/;

// Emoji markers for heat levels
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

// Update tab title with heat marker
async function updateTabTitle(tabId, heatLevel, isTrail) {
  try {
    const tab = await chrome.tabs.get(tabId);
    const originalTitle = originalTitles[tabId] || tab.title || '';
    // Strip existing markers
    const baseTitle = originalTitle.replace(/^[\u{1F7E1}\u{1F7E0}\u{1F534}\u{1F525}\u{1F535} ]+/u, '').trim();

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

// Clear trail from a specific tab
async function clearTrail(tabId) {
  try {
    const settings = await getSettings();
    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);

    // Remove bar
    await chrome.scripting.executeScript({
      target: { tabId },
      func: () => { const el = document.getElementById('tab-heatmap-bar'); if (el) el.remove(); },
    }).catch(() => {});

    // Reapply heat bar without trail
    await injectHeatBar(tabId, heatLevel, false, settings.baseHue, settings.previousHue, settings.maxOpacity);

    // Reapply favicon without trail
    await injectFavicon(tabId, settings.baseHue, heatLevel, settings.maxOpacity, false);

    // Update title without trail
    await updateTabTitle(tabId, heatLevel, false);
  } catch (e) {}
}

// Apply trail to a specific tab
async function applyTrail(tabId) {
  try {
    const settings = await getSettings();
    const data = tabData[tabId];
    if (!data) return;

    const tab = await chrome.tabs.get(tabId);
    if (!canInject(tab)) return;

    const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);

    // Apply heat bar with trail
    await injectHeatBar(tabId, heatLevel, true, settings.baseHue, settings.previousHue, settings.maxOpacity);

    // Apply favicon with trail
    await injectFavicon(tabId, settings.previousHue, heatLevel, settings.maxOpacity, true);

    // Update title with trail marker
    await updateTabTitle(tabId, heatLevel, true);
  } catch (e) {}
}

async function injectHeatBar(tabId, heatLevel, isPrevious, baseHue, previousHue, maxOpacity) {
  let heatOpacity, heatHeight, heatColor;

  if (heatLevel === 0) {
    heatOpacity = 0.25;
    heatHeight = 4;
    heatColor = `hsl(${baseHue}, 60%, 50%)`;
  } else if (heatLevel === 1) {
    heatOpacity = 0.4;
    heatHeight = 6;
    heatColor = `hsl(${baseHue}, 70%, 50%)`;
  } else if (heatLevel === 2) {
    heatOpacity = 0.6;
    heatHeight = 8;
    heatColor = `hsl(${baseHue}, 75%, 52%)`;
  } else if (heatLevel === 3) {
    heatOpacity = 0.8;
    heatHeight = 10;
    heatColor = `hsl(${baseHue}, 80%, 55%)`;
  } else {
    heatOpacity = 1.0;
    heatHeight = 12;
    heatColor = `hsl(${baseHue}, 85%, 55%)`;
  }

  const barColor = isPrevious ? `hsl(${previousHue}, 95%, 55%)` : heatColor;
  const barHeight = isPrevious ? 10 : heatHeight;
  const barOpacity = isPrevious ? 1.0 : heatOpacity;
  const fillPercent = Math.min(100, (heatLevel / 4) * 100);
  const fillWidth = isPrevious ? '100%' : fillPercent + '%';
  const shadowSize = isPrevious ? '10px' : '6px';
  const glowColor = isPrevious ? `hsl(${previousHue}, 100%, 70%)` : `hsl(${baseHue}, 90%, 65%)`;

  await chrome.scripting.executeScript({
    target: { tabId },
    func: (color, height, opacity, width, shadow, glow) => {
      const existing = document.getElementById('tab-heatmap-bar');
      if (existing) existing.remove();

      const bar = document.createElement('div');
      bar.id = 'tab-heatmap-bar';
      bar.style.cssText = `position:fixed !important;top:0 !important;left:0 !important;width:100% !important;height:${height}px !important;z-index:2147483647 !important;pointer-events:none !important;background:transparent !important;border:none !important;margin:0 !important;padding:0 !important;`;

      const fill = document.createElement('div');
      fill.style.cssText = `position:absolute !important;top:0 !important;left:0 !important;height:100% !important;width:${width} !important;background:${color} !important;opacity:${opacity} !important;box-shadow:0 0 ${shadow} ${glow}, 0 0 ${parseInt(shadow) + 4}px ${color} !important;border:none !important;margin:0 !important;padding:0 !important;`;

      bar.appendChild(fill);
      if (document.body) {
        document.body.appendChild(bar);
      } else {
        document.addEventListener('DOMContentLoaded', () => document.body.appendChild(bar));
      }
    },
    args: [barColor, barHeight, barOpacity, fillWidth, shadowSize, glowColor],
  }).catch(() => {});
}

async function injectFavicon(tabId, hue, heatLevel, maxOpacity, isPrevious) {
  const size = 32;
  const r = 12;
  let opacity;
  if (heatLevel === 0) {
    opacity = 0.4;
  } else {
    opacity = 0.5 + (heatLevel / 4) * (maxOpacity - 0.5);
  }

  let circle = `<circle cx="16" cy="16" r="${r}" fill="hsl(${hue}, 80%, 55%)" opacity="${opacity}"/>`;
  if (isPrevious) {
    circle += `<circle cx="16" cy="16" r="${r - 2}" fill="none" stroke="hsl(${hue}, 95%, 70%)" stroke-width="2.5" opacity="1"/>`;
    circle += `<circle cx="16" cy="16" r="${r - 5}" fill="none" stroke="hsl(${hue}, 100%, 80%)" stroke-width="1" opacity="0.8"/>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${circle}</svg>`;
  const faviconUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);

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

    await injectHeatBar(tabId, heatLevel, isTrailTab, settings.baseHue, settings.previousHue, settings.maxOpacity);

    const favHue = isTrailTab ? settings.previousHue : settings.baseHue;
    await injectFavicon(tabId, favHue, heatLevel, settings.maxOpacity, isTrailTab);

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

    // Clear trail from old previous tab
    if (previousTabId && previousTabId !== activeTabId) {
      await clearTrail(previousTabId);
    }

    // Set new previous tab and apply trail
    if (oldTabId && oldTabId !== activeTabId) {
      previousTabId = oldTabId;
      await applyTrail(oldTabId);
    }

    // Update new active tab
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
