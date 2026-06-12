// Tab Heatmap - Background Service Worker
// Tracks tab focus time and applies heat-based coloring

const DEFAULT_SETTINGS = {
  // Base color for heatmap (hue 0-360)
  baseHue: 30,
  // Previous tab marker color (distinct from heatmap)
  previousHue: 200,
  // Time thresholds in seconds for heat levels
  thresholds: [10, 30, 60, 180, 600],
  // Max opacity for hottest tabs
  maxOpacity: 0.85,
  // Whether to show heat trail (previous tab marker)
  showTrail: true,
  // Whether coloring is enabled
  enabled: true,
};

// State
let activeTabId = null;
let activeWindowId = null;
let lastActivated = Date.now();
let tabData = {}; // { tabId: { totalTime, lastFocused, url, title } }
let previousTabId = null;

// Initialize
async function init() {
  const stored = await chrome.storage.local.get(['tabData', 'settings']);
  tabData = stored.tabData || {};
  const settings = stored.settings || DEFAULT_SETTINGS;

  // Clean up tabs that no longer exist
  const tabs = await chrome.tabs.query({});
  const activeIds = new Set(tabs.map(t => t.id));
  for (const id of Object.keys(tabData)) {
    if (!activeIds.has(parseInt(id))) {
      delete tabData[id];
    }
  }

  // Start tracking current active tab
  const [active] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (active) {
    activeTabId = active.id;
    activeWindowId = active.windowId;
    lastActivated = Date.now();
    ensureTabData(active);
  }

  await saveTabData();
  await refreshAllTabColors();
}

function ensureTabData(tab) {
  if (!tabData[tab.id]) {
    tabData[tab.id] = {
      totalTime: 0,
      lastFocused: Date.now(),
      url: tab.url || '',
      title: tab.title || '',
      favIconUrl: tab.favIconUrl || '',
    };
  }
  tabData[tab.id].url = tab.url || tabData[tab.id].url;
  tabData[tab.id].title = tab.title || tabData[tab.id].title;
  tabData[tab.id].favIconUrl = tab.favIconUrl || tabData[tab.id].favIconUrl;
}

// Track time when switching tabs
async function trackTime() {
  if (activeTabId !== null) {
    const elapsed = (Date.now() - lastActivated) / 1000;
    if (tabData[activeTabId]) {
      tabData[activeTabId].totalTime += elapsed;
      tabData[activeTabId].lastFocused = Date.now();
    }
  }
  lastActivated = Date.now();
}

// Calculate heat level (0-4) based on total time
function getHeatLevel(totalTime, thresholds) {
  let level = 0;
  for (let i = 0; i < thresholds.length; i++) {
    if (totalTime >= thresholds[i]) {
      level = i + 1;
    }
  }
  return Math.min(level, 4);
}

// Generate a colored favicon Data URL
function generateHeatFavicon(baseHue, heatLevel, maxOpacity, isPrevious) {
  const canvasSize = 32;
  const circleRadius = 12;
  const cx = canvasSize / 2;
  const cy = canvasSize / 2;

  // Calculate opacity based on heat level (0=cold, 4=hot)
  let opacity;
  if (heatLevel === 0) {
    opacity = 0.15;
  } else {
    opacity = 0.2 + (heatLevel / 4) * (maxOpacity - 0.2);
  }

  // Use previous tab color if this is the previous tab
  const hue = isPrevious ? DEFAULT_SETTINGS.previousHue : baseHue;

  // Generate SVG as data URL
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvasSize}" height="${canvasSize}" viewBox="0 0 ${canvasSize} ${canvasSize}">
    <circle cx="${cx}" cy="${cy}" r="${circleRadius}" fill="hsl(${hue}, 80%, 55%)" opacity="${opacity}"/>
    ${isPrevious ? `<circle cx="${cx}" cy="${cy}" r="${circleRadius - 3}" fill="none" stroke="hsl(${hue}, 90%, 70%)" stroke-width="1.5" opacity="0.9"/>` : ''}
  </svg>`;

  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Apply color to a single tab
async function applyTabColor(tabId) {
  const settings = await getSettings();
  if (!settings.enabled) return;

  const data = tabData[tabId];
  if (!data) return;

  const heatLevel = getHeatLevel(data.totalTime, settings.thresholds);
  const isPrevious = settings.showTrail && tabId === previousTabId;
  const faviconUrl = generateHeatFavicon(
    settings.baseHue,
    heatLevel,
    settings.maxOpacity,
    isPrevious
  );

  try {
    await chrome.tabs.captureVisibleTab(null, { format: 'png' }, () => {
      // Ignore errors from captureVisibleTab
    });
  } catch (e) {
    // captureVisibleTab can fail, that's ok
  }

  // Set the favicon
  try {
    await chrome.tabs.executeScript(tabId, {
      code: `
        (function() {
          const existing = document.getElementById('tab-heatmap-favicon');
          if (existing) existing.remove();
          const link = document.createElement('link');
          link.id = 'tab-heatmap-favicon';
          link.rel = 'icon';
          link.type = 'image/svg+xml';
          link.href = '${faviconUrl}';
          document.head.appendChild(link);
        })();
      `,
    });
  } catch (e) {
    // Script injection can fail on chrome:// pages, that's ok
  }
}

// Refresh all visible tab colors
async function refreshAllTabColors() {
  const settings = await getSettings();
  if (!settings.enabled) return;

  const tabs = await chrome.tabs.query({});
  for (const tab of tabs) {
    if (tab.url && !tab.url.startsWith('chrome://') && !tab.url.startsWith('chrome-extension://')) {
      await applyTabColor(tab.id);
    }
  }
}

// Get settings from storage
async function getSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return settings || DEFAULT_SETTINGS;
}

// Save tab data to storage
async function saveTabData() {
  await chrome.storage.local.set({ tabData });
}

// Event Listeners

// Tab activated (clicked/switched to)
chrome.tabs.onActivated.addListener(async (activeInfo) => {
  await trackTime();

  const previousTabIdOld = activeTabId;
  activeTabId = activeInfo.tabId;
  activeWindowId = activeInfo.windowId;

  // Set previous tab marker
  if (previousTabIdOld && previousTabIdOld !== activeTabId) {
    previousTabId = previousTabIdOld;
    await applyTabColor(previousTabId);
  }

  // Ensure we have data for the new active tab
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    ensureTabData(tab);
    await applyTabColor(activeInfo.tabId);
  } catch (e) {
    // Tab might not exist anymore
  }

  await saveTabData();
});

// Window focus changed
chrome.windows.onFocusChanged.addListener(async (windowId) => {
  await trackTime();

  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    // Browser lost focus
    activeTabId = null;
    activeWindowId = null;
    return;
  }

  activeWindowId = windowId;

  // Find the active tab in the newly focused window
  const [active] = await chrome.tabs.query({ active: true, windowId });
  if (active) {
    activeTabId = active.id;
    ensureTabData(active);
    await applyTabColor(active.id);
  }

  await saveTabData();
});

// Tab updated (URL changed, loaded, etc.)
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  if (changeInfo.url || changeInfo.favIconUrl) {
    ensureTabData(tab);
    await saveTabData();
  }

  if (changeInfo.status === 'complete') {
    await applyTabColor(tabId);
  }
});

// Tab removed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  delete tabData[tabId];
  if (tabId === activeTabId) {
    activeTabId = null;
  }
  if (tabId === previousTabId) {
    previousTabId = null;
  }
  await saveTabData();
});

// Periodic save and refresh (every 5 seconds)
setInterval(async () => {
  await trackTime();
  await saveTabData();
  await refreshAllTabColors();
}, 5000);

// Message handler for popup communication
chrome.runtime.onMessage.addListener(async (message, sender, sendResponse) => {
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
  }

  if (message.type === 'UPDATE_SETTINGS') {
    await chrome.storage.local.set({ settings: message.settings });
    await refreshAllTabColors();
    sendResponse({ ok: true });
  }

  if (message.type === 'GET_SETTINGS') {
    const settings = await getSettings();
    sendResponse({ settings });
  }

  if (message.type === 'RESET_DATA') {
    tabData = {};
    previousTabId = null;
    await saveTabData();
    await refreshAllTabColors();
    sendResponse({ ok: true });
  }

  return true; // Keep message channel open for async response
});

// Initialize on install
chrome.runtime.onInstalled.addListener(() => {
  init();
});

// Initialize on startup
chrome.runtime.onStartup.addListener(() => {
  init();
});

// Start
init();
