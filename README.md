# Second Sight

Your Obsidian vault as a 3D object: every point is a note. Drag to turn it, scroll to zoom, click a note to open it.

- **14 designs**, from a gas giant to a nautilus shell. Each new vault starts on the next one; change it in the settings.
- **Tools:** search, folder and tag filters, recent edits, orphans, dead ends and broken links, and the route between two notes.
- **A floating panel:** a small white square over any app, while Obsidian is open. Click it to search, read and edit notes.

Desktop only. **This is a beta: back up your vault first.**

## Install by hand

1. Download `main.js`, `manifest.json` and `styles.css` from the latest release into a folder named `second-sight`.
2. In Obsidian, open Settings > Community plugins, and turn community plugins on.
3. Click the folder icon next to "Installed plugins" and move the `second-sight` folder there.
4. Click the refresh icon, switch on "Second Sight", and close Settings.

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
