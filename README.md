# Tab Heatmap

Chrome extension that colors tabs by time spent. Find your way back with a heat trail.

## What It Does

- **Heat coloring**: Tabs get colored based on how long you've looked at them. Cold (rarely visited) to hot (frequently visited).
- **Back-trail marker**: When you click a new tab, the previous tab gets a distinct color so you can find your way back instantly.
- **Customizable**: Change colors, intensity, and time thresholds to match your workflow.

## How It Works

1. Install the extension
2. Open Chrome tabs
3. The extension silently tracks focus time on each tab
4. Tabs show colored indicators in their favicons based on accumulated time
5. Click a new tab and the previous one lights up with a trail marker

## Heat Levels

| Level | Time | Visual |
|-------|------|--------|
| Cold | 0-10s | Faint dot |
| Warm | 10-30s | Light glow |
| Medium | 30-60s | Moderate glow |
| Hot | 60-180s | Strong glow |
| Inferno | 180s+ | Full intensity |

## Installation

### From Source (Developer Mode)

1. Open Chrome and go to `chrome://extensions/`
2. Enable "Developer mode" (top right toggle)
3. Click "Load unpacked"
4. Select the `tab-heatmap` folder
5. The extension icon appears in your toolbar

### Customization

Click the extension icon to open settings:

- **Heatmap Color**: Choose the base color for the heatmap (default: orange)
- **Back-Trail Color**: Choose the color for the previous-tab marker (default: blue)
- **Heat Thresholds**: Adjust how many seconds trigger each heat level
- **Max Intensity**: Control how opaque the hottest tabs get
- **Show Trail**: Toggle the back-trail marker on/off
- **Enable Coloring**: Turn the entire system on/off

## Color System

The extension uses one base color with varying opacity:

- **Heatmap**: A single hue (configurable) with opacity that increases with time
- **Back-trail**: A completely different hue (configurable) with a ring indicator
- Both colors are fully customizable via the popup

## Permissions

- `tabs`: Track tab focus and switch events
- `storage`: Save settings and tab data locally
- `favicon`: Modify tab favicons with colored indicators

All data stays local. No data is sent anywhere.

## File Structure

```
tab-heatmap/
  manifest.json      # Extension manifest (Manifest V3)
  background.js      # Service worker - tracks time, applies colors
  popup.html         # Settings popup UI
  popup.css          # Popup styles
  popup.js           # Popup logic
  icons/             # Extension icons
    icon16.png
    icon48.png
    icon128.png
```
