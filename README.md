<p align="center">
  <img src="images/banner.gif" width="100%" alt="Second Sight: an Obsidian vault as a turning planet, owl, ringed planet, shell, jellyfish and tree">
</p>

# Second Sight

An Obsidian plugin that turns your vault into a 3D object drawn in white lines on black. Every point is a note. Drag to turn it, scroll to zoom, click a note to open it.

Desktop only. **This is a beta: back up your vault first.**

## 14 designs

![All 14 designs: a galaxy, a brain, an owl, planets, a black hole, an emerald, an asteroid, a mountain, a jellyfish, the Moon, a shell and a tree](images/designs.png)

Each new vault starts on the next design. Change it any time in the settings.

## Find your way

![A search for "light": three matching notes light up on the tree, with the paths that lead to them](images/search.png)

- **Search** lights up the matching notes and draws the path to each one.
- **Route** shows how two notes are connected.
- **Garden** finds orphans, dead ends and broken links.
- **Recent edits**, and filters by folder and tag.

| Do this | To |
| --- | --- |
| Drag | Turn it, all the way round |
| Right-drag | Move it |
| Scroll | Zoom |
| Click a note | Open it |
| Shift-click a second note | See the route between them |
| `/` | Search |
| `0` | Reset the view |

## Your notes over any app

![The floating panel with a note open, over another window](images/panel.png)

While Obsidian is open, a small white square stays on top of your other apps. Click it to search, read and edit your notes without switching windows. You can turn it off in the settings.

## Install

**With BRAT (easiest, and it keeps the plugin up to date)**

1. In Obsidian, open Settings > Community plugins > Browse. Install and enable **BRAT**.
2. In BRAT's settings, click **Add beta plugin** and paste `https://github.com/by-calme/second-sight`.
3. Pick the latest version, click **Add plugin**, and close Settings.

**By hand**

1. Download the zip from the [latest release](https://github.com/by-calme/second-sight/releases/latest) and unzip it.
2. Follow `INSTALL.txt` inside. It takes about a minute.

## Privacy

Everything stays on your computer: the plugin makes no network requests. It only changes a note when you edit it yourself in the floating panel.

## Build

```
npm install
npm run build
npm test
```

## License

MIT, see [LICENSE](LICENSE). Uses [three.js](https://threejs.org), also MIT.
