# Second Sight

Your Obsidian vault as a 3D object: every point is a note. Drag to turn it, scroll to zoom, click a note to open it.

- **14 designs**, from a gas giant to a nautilus shell. Each new vault starts on the next one; change it in the settings.
- **Tools:** search, folder and tag filters, recent edits, orphans, dead ends and broken links, and the route between two notes.
- **A floating panel:** a small white square over any app, while Obsidian is open. Click it to search, read and edit notes.

Desktop only. **This is a beta: back up your vault first.**

## Install

**With BRAT (easiest, and it keeps the plugin up to date)**

1. In Obsidian, open Settings > Community plugins > Browse. Install and enable **BRAT**.
2. In BRAT's settings, click **Add beta plugin** and paste `https://github.com/by-calme/second-sight`.
3. Pick the latest version, click **Add plugin**, and close Settings.

**By hand**

1. Download the zip from the [latest release](https://github.com/by-calme/second-sight/releases/latest) and unzip it.
2. Follow `INSTALL.txt` inside. It takes about a minute.

## Your notes

Everything stays on your computer: the plugin makes no network requests. It only changes a note when you edit it yourself in the floating panel.

## Build

```
npm install
npm run build
npm test
```

## License

MIT, see [LICENSE](LICENSE). Uses [three.js](https://threejs.org), also MIT.
