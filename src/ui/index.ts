// The interaction layer. Plain DOM and three only: must not import 'obsidian'.
import type { GraphData, GraphNode, VaultSnapshot } from "../graph-data";
import type { CameraView, MotionLevel, MountUI } from "../render/contract";
import { gardenReport } from "../tools/garden";
import { GardenCard } from "./garden";
import { FilterPanel } from "./filters";
import { Glide } from "./glide";
import { Hud } from "./hud";
import { Labels, type Box } from "./labels";
import { FreeOrbit } from "./orbit";
import { RouteCard } from "./route";
import { matchNotes, pathsFromCore, searchIndex, type SearchEntry } from "./search";
import { SearchBox } from "./searchbox";
import { plural } from "./text";

const LARGE_VAULT = 5000;
const NARROW = 700; // the panel starts collapsed and gets out of the way below this
const SEARCH_W = 320;
const INSET = 12;
const IDLE_MS = 6000; // no input for this long starts the idle turn
const TURN_SPEED = 0.2; // OrbitControls units: 0.2 = one turn in 5 minutes
const ZOOM_RATE = 0.0008; // natural log of distance per wheel pixel
const ZOOM_TAU = 90; // ms
const CLOCK_MS = 30_000; // how often relative times are redrawn
const CLICK_SLOP = 4;
const MATCH_MAX = 12; // search paths and match labels
const CLUSTER_MAX = 40; // note labels in a hovered cluster
const CALLOUT_MAX = 8; // the brain design: callouts on screen at once
const OWL_CALLOUT_MAX = 5; // the owl: a few, so it stays clear
const EARTH_CALLOUT_MAX = 5; // the globe: a few, so it stays clear
const JUPITER_CALLOUT_MAX = 5; // the gas giant: a few, so it stays clear
const SATURN_CALLOUT_MAX = 5; // the ringed planet: a few, so it stays clear
const BLACKHOLE_CALLOUT_MAX = 5; // the black hole: a few, so it stays clear
const EMERALD_CALLOUT_MAX = 5; // the gemstone: a few, so it stays clear
const ASTEROID_CALLOUT_MAX = 5; // the asteroid: a few, so it stays clear
const EVEREST_CALLOUT_MAX = 5; // the mountain: a few, so it stays clear
const JELLYFISH_CALLOUT_MAX = 5; // the jellyfish: a few, so it stays clear
const MOON_CALLOUT_MAX = 5; // the Moon: a few, so it stays clear
const NAUTILUS_CALLOUT_MAX = 5; // the nautilus shell: a few, so it stays clear
const TREE_CALLOUT_MAX = 5; // the oak: a few, so it stays clear
const ORBIT_STEP = (5 * Math.PI) / 180;
const PAN_STEP = 40;
const ZOOM_STEP = 0.87;

export const mountUI: MountUI = (host, initial, initialSnapshot) => {
  const { renderer, container } = host;
  const { canvas, camera } = renderer;
  const doc = container.ownerDocument;
  const cleanups: (() => void)[] = [];

  function listen<K extends keyof HTMLElementEventMap>(
    target: EventTarget,
    type: K,
    fn: (e: HTMLElementEventMap[K]) => void,
  ): void {
    target.addEventListener(type, fn as EventListener);
    cleanups.push(() => target.removeEventListener(type, fn as EventListener));
  }

  const make = (className: string, parent: HTMLElement): HTMLDivElement => {
    const el = doc.createElement("div");
    el.className = className;
    parent.appendChild(el);
    cleanups.push(() => el.remove());
    return el;
  };

  // ---- state
  let graph: GraphData = initial;
  let snapshot: VaultSnapshot = initialSnapshot;
  let anchorId: string | null = null; // the last note chosen: where Shift-click routes from
  let pendingFocus: string | null = null; // focusNote before the pane had a size
  let signature = "";
  let byId = new Map<string, GraphNode>();
  let byFolder = new Map<string, GraphNode[]>(); // degree order
  let order: GraphNode[] = []; // degree order, for the keyboard cursor
  let numbers = new Map<string, number>(); // the brain's callouts: each note's stable number
  let index: SearchEntry[] = [];
  let filtered: ReadonlySet<string> | null = null; // folder and tag filter
  let visible: ReadonlySet<string> | null = null; // filter and search together
  let visibleFolders: Set<string> | null = null;
  let found: { ids: string[]; at: number } | null = null; // the running search
  let cursorId: string | null = null; // keyboard cursor
  let overId: string | null = null; // star under the pointer
  let overRegion: string | null = null; // cluster or core under the pointer
  let sentRegion: string | null = null;
  let sentHovered: string | null = null;
  let selectedId: string | null = null;
  let recentId: string | null = null; // picked in Recent edits: framed and named, opens on the next pick
  let idle = 0;
  let zoom = 0; // wheel travel still to apply, in natural log of distance
  let clock = 0;
  let narrow: boolean | null = null;
  let blocked: Box[] = [];
  let pointer: { x: number; y: number } | null = null;
  let touched = false; // the user has moved the camera
  let framed = false; // the default view was applied with a real pane size
  let disposed = false;

  const isVisible = (id: string): boolean => visible === null || visible.has(id);

  // ---- DOM. The panel goes before the canvas so Tab reaches filters, then the graph.
  container.classList.add("ng-host");
  canvas.classList.add("ng-canvas");
  canvas.tabIndex = 0;
  canvas.setAttribute("role", "application");
  canvas.setAttribute(
    "aria-label",
    "Note graph. Arrow keys orbit, Shift and arrows pan, plus and minus zoom, 0 resets. " +
      "Tab steps through notes, Enter opens one, slash searches, Escape then Tab leaves the graph. " +
      "Shift-click a second note to route to it from the last one chosen.",
  );
  make("ng-ring", container);
  // Search, then the panel, then the graph: that is the Tab order.
  const top = make("ng-top", container);
  const side = make("ng-dock", container);
  container.insertBefore(top, canvas);
  container.insertBefore(side, canvas);
  const labels = new Labels(container);
  const empty = make("ng-empty", container);
  empty.append(doc.createElement("strong"), doc.createElement("span"));
  empty.children[0].textContent = "No notes to show yet";
  empty.children[1].textContent = "Add a Markdown note to this vault and it appears here as a star.";
  const notice = make("ng-notice", container);
  notice.setAttribute("role", "status");
  const live = make("ng-sr", container);
  live.setAttribute("aria-live", "polite");

  // ---- camera
  const controls = new FreeOrbit(camera, canvas);
  const reduced = doc.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;
  let motion: MotionLevel = host.motion ?? (reduced ? "off" : "full");
  controls.enableDamping = motion !== "off";
  controls.dampingFactor = 0.07;
  controls.rotateSpeed = 1; // a drag over the full height is one full turn
  controls.panSpeed = 0.7;
  controls.zoomSpeed = 0.7; // pinch and middle drag; the wheel is eased below
  controls.autoRotateSpeed = TURN_SPEED;
  const glide = new Glide(camera.position, controls.target, camera.up);
  /** Where the camera was before a search, a route or a picked note moved it, and whether the user had put it there. */
  type Place = { view: CameraView; over: boolean; touched: boolean };
  let before: Place | null = null;
  let returning: Place | null = null; // the place it is gliding back to

  function limits(): void {
    const R = renderer.radius;
    controls.minDistance = 0.25 * R;
    controls.maxDistance = 5 * R;
    controls.maxTargetRadius = 1.5 * R; // panning cannot lose the galaxy
  }

  function resetView(): void {
    glide.cancel();
    before = null;
    zoom = 0;
    const view = renderer.defaultView();
    // Drop any damped motion still in flight, so it cannot carry the camera off the reset view.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    camera.up.set(0, 1, 0);
    camera.position.fromArray(view.position);
    controls.target.fromArray(view.target);
    controls.update();
    controls.enableDamping = damping;
  }

  /** Move the camera so these notes are in view. goBack() undoes it. */
  function frame(ids: string[]): void {
    if (!ids.length) return;
    before ??= glide.running && returning ? returning : {
      view: { position: camera.position.toArray(), target: controls.target.toArray() },
      over: camera.up.y < 0,
      touched,
    };
    moveTo(renderer.frameView(ids));
    touched = true;
  }

  /** What frame() was showing is over: return to where the camera was. */
  function goBack(): void {
    if (!before) return; // also when it is on its way back already
    const place = (returning = before);
    before = null;
    moveTo(place.view, place.over);
    touched = place.touched;
  }

  /** The user moves the camera by hand. With nothing left to leave, this is where they want it. */
  function takeOver(): void {
    glide.cancel();
    touched = true;
    if (!found && !route.current) before = null;
  }

  function moveTo(view: CameraView, over = false): void {
    zoom = 0;
    // Drop damped motion still in flight, so it cannot fight the move.
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    controls.update();
    if (motion === "off") {
      glide.cancel();
      camera.up.set(0, over ? -1 : 1, 0);
      camera.position.fromArray(view.position);
      controls.target.fromArray(view.target);
      controls.update();
    } else glide.start(view, over);
    controls.enableDamping = damping;
    renderer.requestRender();
  }

  /** Apply one exact keyboard step (no damping, so it also lands without animation frames). */
  function step(move: () => void): void {
    takeOver();
    const damping = controls.enableDamping;
    controls.enableDamping = false;
    move();
    controls.update();
    controls.enableDamping = damping;
    renderer.requestRender();
    layout();
  }

  // ---- filters and search
  const hud = new Hud(side, { pick: pickNote, toggle: () => arrange(), motion: host.cycleMotion });
  hud.setMotion(host.motionSetting ?? motion);
  container.appendChild(hud.hint);
  const filters: FilterPanel = new FilterPanel(hud.body, (next) => {
    filtered = next;
    applyVisible(false);
  });
  const search = new SearchBox(top, {
    query: (text) => {
      if (text) route.clear(); // search and route never show at once
      applyVisible(true);
      if (!text) live.textContent = "";
    },
    step: (dir) => stepMatch(dir),
    open: (newTab) => {
      const id = found?.ids[found.at];
      if (id) host.openNote(id, newTab);
    },
    focus: () => {
      makeRoom();
      setPointer(null, null);
    },
    leave: () => {
      clearTools();
      canvas.focus({ preventScroll: true });
    },
  });
  const garden = new GardenCard(hud.garden.body, hud.garden.figure, {
    mark: (markers) => {
      renderer.setMarkers(markers);
      renderer.requestRender();
    },
    pick: pickNote,
    folderName: (f) => filters.folderName(f),
  });
  const route: RouteCard = new RouteCard(hud.route.body, hud.route.figure, {
    index: () => index,
    graph: () => graph,
    node: (id) => byId.get(id),
    folderName: (f) => filters.folderName(f),
    pick: pickNote,
    show: showRoute,
    focus: () => setPointer(null, null),
  });
  cleanups.push(
    () => filters.dispose(),
    () => hud.dispose(),
    () => search.dispose(),
    () => labels.dispose(),
  );

  /** Combine the filter and the search, then tell the renderer. `move` = the query changed. */
  function applyVisible(move: boolean): void {
    const query = search.value;
    const searched = found !== null;
    if (move) recentId = null;
    if (query) {
      const before = found?.ids[found.at];
      const all = matchNotes(index, query);
      const ids = filtered ? all.filter((id) => filtered!.has(id)) : all;
      // A new query starts at the top match; a data or filter change keeps the place.
      found = { ids, at: move || !before ? 0 : Math.max(0, ids.indexOf(before)) };
      visible = new Set(ids);
    } else {
      found = null;
      visible = filtered;
      if (searched) goBack();
    }
    search.setCount(found ? found.ids.length : null);
    visibleFolders = visible ? new Set(graph.nodes.filter((n) => isVisible(n.id)).map((n) => n.folder)) : null;
    renderer.setFilter(visible);
    if (found || searched) renderer.setPaths(found ? pathsFromCore(graph, found.ids.slice(0, MATCH_MAX)) : []);
    if (cursorId && !isVisible(cursorId)) cursorId = null;
    if (overId && !isVisible(overId)) overId = null;
    if (move && found) {
      setPointer(null, null);
      frame(found.ids);
    }
    measure();
    update();
    renderer.requestRender();
  }

  function stepMatch(dir: 1 | -1): void {
    if (!found?.ids.length) return;
    const count = found.ids.length;
    found.at = (found.at + dir + count) % count;
    const n = byId.get(found.ids[found.at])!;
    setPointer(null, null);
    frame([n.id]);
    live.textContent = `${n.name}, ${filters.folderName(n.folder)}, ${found.at + 1} of ${count}`;
  }

  function showRoute(ids: string[] | null, attempted: boolean, move: boolean): void {
    if (attempted) search.clear();
    recentId = null;
    // A search that just replaced the route draws its own paths.
    if (!found) renderer.setPaths(ids ? [ids] : []);
    if (ids && move) frame(ids);
    else if (!attempted) goBack();
    update();
    renderer.requestRender();
  }

  /** Escape: drop the route and the garden markers. False when neither was showing. */
  function clearTools(): boolean {
    const routed = route.clear();
    const marked = garden.clear();
    if (routed || marked) {
      recentId = null;
      update();
    }
    return routed || marked;
  }

  function routeTo(id: string): void {
    if (!anchorId || !byId.has(anchorId)) {
      anchorId = id;
      live.textContent = `${byId.get(id)!.name} is the start. Shift-click another note to route to it.`;
      return frame([id]);
    }
    if (anchorId === id) return;
    if (container.clientWidth >= NARROW) hud.setOpen(true);
    setPointer(null, null);
    route.between(anchorId, id);
  }

  /** First pick: glide to the note and name it. Picking it again opens it. */
  function pickNote(id: string, newTab: boolean): void {
    const n = byId.get(id);
    if (!n) return;
    if (recentId === id) return host.openNote(id, newTab);
    recentId = id;
    anchorId = id;
    cursorId = null;
    setPointer(null, null);
    frame([id]);
    live.textContent = `${n.name}, ${filters.folderName(n.folder)}. Choose again to open.`;
  }

  // ---- labels
  /** Labels keep clear of the HUD. Measured on change, not on every frame. */
  function measure(): void {
    const origin = canvas.getBoundingClientRect();
    blocked = [hud.el, search.el, hud.hint]
      .filter((el) => el.offsetWidth > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
      });
  }

  /** Centre the search field, sliding it right when the panel would sit under it. */
  function arrange(): void {
    const width = container.clientWidth;
    container.classList.toggle("ng-panel-open", hud.isOpen);
    if (width && !search.el.hidden) {
      const clear = hud.el.offsetWidth
        ? hud.el.getBoundingClientRect().right - container.getBoundingClientRect().left + INSET
        : INSET;
      const w = Math.max(0, Math.min(SEARCH_W, width - clear - INSET));
      top.style.width = `${w}px`;
      top.style.left = `${Math.max(clear, Math.min((width - w) / 2, width - w - INSET))}px`;
    }
    measure();
    layout();
  }

  /** In a narrow pane the open panel would cover the graph, so using the graph closes it. */
  function makeRoom(): void {
    if (container.clientWidth < NARROW) hud.setOpen(false);
  }

  /** The cluster or core being looked at: the keyboard cursor's, else the pointer's. */
  function hoveredRegion(): string | null {
    const cursor = cursorId ? byId.get(cursorId) : undefined;
    return cursor ? cursor.folder : overRegion;
  }

  /**
   * The brain design (its renderer marks the container): callouts on the most linked notes on the
   * near half of the brain, at most CALLOUT_MAX, the hovered note always among them. A search,
   * a route or a hovered folder narrows them to its notes. The galaxy never comes here.
   */
  function layoutCallouts(): void {
    const cursor = (cursorId && byId.get(cursorId)) || null;
    const region = hoveredRegion();
    const over = (overId && byId.get(overId)) || null;
    const recent = (!cursor && region === null && recentId && byId.get(recentId)) || null;
    const match = found ? byId.get(found.ids[found.at]) ?? null : null;
    const full = cursor ?? over ?? recent ?? match;
    let pool: GraphNode[];
    if (found) pool = found.ids.slice(0, MATCH_MAX).map((id) => byId.get(id)!).filter(Boolean);
    else if (route.current) pool = route.current.map((id) => byId.get(id)!).filter(Boolean);
    else if (region !== null && region !== "") pool = byFolder.get(region) ?? [];
    else pool = order;
    // The brain sits at the world's origin: notes past its middle are on the far half. The other designs'
    // project() hides notes facing away or behind the model, so they need no such cut.
    // The owl's: notes on feathers turned away or behind the head or body are off screen.
    const owl = container.classList.contains("ng-owl");
    // And the globe's: notes on ground turned away from the viewer are off screen (it is convex).
    const earth = container.classList.contains("ng-earth");
    // And the gas giant's: notes on ground turned away are off screen (the spheroid is convex).
    const jupiter = container.classList.contains("ng-jupiter");
    // And the ringed planet's: notes on the globe turned away, or behind it, are off screen.
    const saturn = container.classList.contains("ng-saturn");
    // And the black hole's: notes ride orbits in a flat disk, lensed where it passes behind the hole; project() hides none.
    const blackhole = container.classList.contains("ng-blackhole");
    // And the gemstone's: notes on facets turned away are off screen (the crown is convex).
    const emerald = container.classList.contains("ng-emerald");
    // And the asteroid's: notes on ground turned away are off screen (the rock is nearly convex).
    const asteroid = container.classList.contains("ng-asteroid");
    // And the mountain's: notes on ground turned away, or behind a ridge, are off screen; project() hides them.
    const everest = container.classList.contains("ng-everest");
    // And the jellyfish's: notes on the bell turned away are off screen; those on arms and tentacles show from the side.
    const jellyfish = container.classList.contains("ng-jellyfish");
    // And the Moon's: notes on ground turned away are off screen (the ball is convex).
    const moon = container.classList.contains("ng-moon");
    // And the nautilus shell's: notes on the near half turned away are off screen; once it opens they sit in their chambers.
    const nautilus = container.classList.contains("ng-nautilus");
    // And the oak's: notes on the trunk or a main limb that hide them from the eye are off screen; project() hides them.
    const tree = container.classList.contains("ng-tree");
    const near = tree || nautilus || moon || jellyfish || everest || asteroid || emerald || blackhole || saturn || jupiter || earth || owl ? Infinity : camera.position.length();
    const keepOut = blocked;
    labels.layout(renderer, {
      regions: region === "",
      full,
      pinFull: cursor !== null,
      notes: visible ? pool.filter((n) => isVisible(n.id)) : pool,
      max: tree ? TREE_CALLOUT_MAX : nautilus ? NAUTILUS_CALLOUT_MAX : moon ? MOON_CALLOUT_MAX : jellyfish ? JELLYFISH_CALLOUT_MAX : everest ? EVEREST_CALLOUT_MAX : asteroid ? ASTEROID_CALLOUT_MAX : emerald ? EMERALD_CALLOUT_MAX : blackhole ? BLACKHOLE_CALLOUT_MAX : saturn ? SATURN_CALLOUT_MAX : jupiter ? JUPITER_CALLOUT_MAX : earth ? EARTH_CALLOUT_MAX : owl ? OWL_CALLOUT_MAX : CALLOUT_MAX,
      folderName: (f) => filters.folderName(f),
      regionVisible: (f) => visibleFolders === null || visibleFolders.has(f),
      blocked: keepOut,
      callouts: { number: (n) => numbers.get(n.id) ?? 0, nearer: near },
    });
  }

  /** Text appears only for what is being pointed at, stepped through or searched for. */
  function layout(): void {
    if (disposed) return;
    if (container.classList.contains("ng-tree") || container.classList.contains("ng-nautilus") || container.classList.contains("ng-brain") || container.classList.contains("ng-owl") || container.classList.contains("ng-earth") || container.classList.contains("ng-jupiter") || container.classList.contains("ng-saturn") || container.classList.contains("ng-blackhole") || container.classList.contains("ng-emerald") || container.classList.contains("ng-asteroid") || container.classList.contains("ng-everest") || container.classList.contains("ng-jellyfish") || container.classList.contains("ng-moon")) return layoutCallouts();
    const cursor = (cursorId && byId.get(cursorId)) || null;
    const region = hoveredRegion();
    const over = (overId && byId.get(overId)) || null;
    const recent = (!cursor && region === null && recentId && byId.get(recentId)) || null;
    let full: GraphNode | null = cursor ?? recent;
    let notes: GraphNode[] = [];
    let max = CLUSTER_MAX;
    if (region !== null && region !== "") {
      // Filtering first keeps a sparse search result from falling outside the labelled few.
      const members = byFolder.get(region) ?? [];
      notes = visible ? members.filter((n) => isVisible(n.id)) : members;
      full ??= over?.folder === region ? over : null;
    } else if (region === null && !found && route.current) {
      notes = route.current.map((id) => byId.get(id)!).filter(Boolean);
      full ??= over;
      max = CLUSTER_MAX;
    } else if (region === null && found && !recent) {
      notes = found.ids.slice(0, MATCH_MAX).map((id) => byId.get(id)!);
      full = byId.get(found.ids[found.at]) ?? null;
      max = MATCH_MAX;
    }
    labels.layout(renderer, {
      regions: region === "",
      full,
      pinFull: cursor !== null || (region === null && full !== null),
      notes,
      max,
      folderName: (f) => filters.folderName(f),
      regionVisible: (f) => visibleFolders === null || visibleFolders.has(f),
      blocked,
    });
  }

  /** Push the hover state to the renderer and redraw the labels. */
  function update(): void {
    const region = hoveredRegion();
    const hovered = cursorId ?? overId ?? recentId ?? found?.ids[found.at] ?? null;
    if (region !== sentRegion) renderer.setHoveredRegion((sentRegion = region));
    if (hovered !== sentHovered) renderer.setHovered((sentHovered = hovered));
    canvas.style.cursor = overId !== null && !cursorId ? "pointer" : "";
    layout();
  }

  function setPointer(id: string | null, region: string | null): void {
    if (id === null && region === null) pointer = null;
    overId = id;
    overRegion = region;
    update();
  }

  function pointAt(p: { x: number; y: number }): void {
    cursorId = null;
    setPointer(renderer.pick(p.x, p.y), renderer.pickRegion(p.x, p.y));
  }

  // ---- data
  function load(next: GraphData, nextSnapshot: VaultSnapshot): void {
    snapshot = nextSnapshot;
    // Obsidian resolves metadata after every save; skip the rebuild when nothing changed.
    // Edit times are left out: a save must not rebuild the galaxy, only the panel.
    const nextSignature = JSON.stringify([next.nodes.map((n) => [n.id, n.tags, n.degree]), next.links]);
    if (nextSignature === signature) {
      graph = next;
      byId = new Map(next.nodes.map((n) => [n.id, n]));
      hud.setData(next);
      // Unresolved links and link directions can change without the graph changing.
      garden.update(gardenReport(snapshot, next), next);
      return;
    }
    signature = nextSignature;
    const wasEmpty = byId.size === 0;
    graph = next;
    renderer.setData(next);
    byId = new Map(next.nodes.map((n) => [n.id, n]));
    const byDegree = (a: GraphNode, b: GraphNode): number => b.degree - a.degree || a.name.localeCompare(b.name);
    order = [...next.nodes].sort(byDegree);
    numbers = new Map(next.nodes.map((n, i) => [n.id, i + 1]));
    byFolder = new Map();
    for (const n of order) {
      const list = byFolder.get(n.folder);
      if (list) list.push(n);
      else byFolder.set(n.folder, [n]);
    }
    index = searchIndex(next.nodes);
    labels.forget();

    limits();
    if (wasEmpty && !touched) framed = false;
    empty.hidden = next.nodes.length > 0;
    search.el.hidden = next.nodes.length === 0;
    notice.hidden = next.nodes.length <= LARGE_VAULT;
    hud.setData(next);
    if (recentId && !byId.has(recentId)) recentId = null;
    notice.textContent = `Large vault: ${plural(next.nodes.length, "note")}. Point at a cluster to read its names.`;
    if (cursorId && !byId.has(cursorId)) cursorId = null;
    overId = null;
    overRegion = null;
    sentRegion = sentHovered = null; // setData rebuilt the renderer's state
    renderer.setHoveredRegion(null);
    renderer.setHovered(null);
    renderer.setSelected(selectedId);
    filters.setData(next, renderer.regionAnchors()); // re-applies filter, search and paths
    if (anchorId && !byId.has(anchorId)) anchorId = null;
    garden.update(gardenReport(snapshot, next), next);
    if (garden.active) renderer.setMarkers(garden.markers); // setData rebuilt the renderer's state
    route.update();
    fit();
    arrange();
    if (pointer) pointAt(pointer);
    else update();
  }

  /** Match the renderer to the pane, and frame the galaxy the first time the pane has a size. */
  function fit(): void {
    if (!container.clientWidth || !container.clientHeight) return;
    renderer.resize();
    if (!framed) {
      framed = true;
      resetView();
      const wanted = pendingFocus;
      pendingFocus = null;
      if (wanted) focusNote(wanted);
    }
    renderer.requestRender();
  }

  function focusNote(id: string): void {
    if (!byId.has(id)) return;
    if (!framed) {
      pendingFocus = id;
      return;
    }
    search.clear();
    recentId = null;
    pickNote(id, false);
  }

  // ---- pointer
  let press: { id: number; x: number; y: number; moved: boolean } | null = null;
  let pointersDown = 0;

  const local = (e: PointerEvent): { x: number; y: number } => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  // ---- idle turn: any input anywhere in the view stops it at once
  const stir = (): void => {
    idle = 0;
    controls.autoRotate = false;
  };
  for (const type of ["pointerdown", "pointermove", "wheel", "keydown", "focusin"]) {
    container.addEventListener(type, stir, { capture: true, passive: true });
    cleanups.push(() => container.removeEventListener(type, stir, { capture: true }));
  }

  // The wheel is eased so zoom has the same weight as orbit (OrbitControls would jump).
  const onWheel = (e: WheelEvent): void => {
    if (e.target !== canvas) return;
    e.preventDefault();
    e.stopPropagation();
    takeOver();
    const pixels = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1) * (e.ctrlKey ? 10 : 1);
    zoom = Math.max(-1.2, Math.min(1.2, zoom + pixels * ZOOM_RATE));
    if (motion === "off") applyZoom(Infinity);
    renderer.requestRender();
  };
  container.addEventListener("wheel", onWheel, { capture: true, passive: false });
  cleanups.push(() => container.removeEventListener("wheel", onWheel, { capture: true }));

  function applyZoom(dtMs: number): boolean {
    if (!zoom) return false;
    const part = Math.abs(zoom) < 0.002 ? zoom : zoom * (1 - Math.exp(-dtMs / ZOOM_TAU));
    zoom -= part;
    const offset = camera.position.clone().sub(controls.target);
    const length = offset.length() * Math.exp(part);
    offset.setLength(Math.max(controls.minDistance, Math.min(controls.maxDistance, length)));
    camera.position.copy(controls.target).add(offset);
    return true;
  }

  listen(canvas, "pointerdown", (e) => {
    canvas.focus({ preventScroll: true });
    takeOver();
    zoom = 0;
    recentId = null;
    makeRoom();
    pointersDown++;
    const p = local(e);
    // A second finger means a pinch, never a click.
    press = pointersDown === 1 && e.button === 0 ? { id: e.pointerId, ...p, moved: false } : null;
  });
  listen(canvas, "pointermove", (e) => {
    const p = local(e);
    if (press && press.id === e.pointerId && Math.hypot(p.x - press.x, p.y - press.y) >= CLICK_SLOP) {
      press.moved = true;
    }
    if (e.pointerType === "touch") return;
    if (e.buttons) {
      if (press?.moved) setPointer(null, null);
      return;
    }
    pointer = p;
    recentId = null;
    pointAt(p);
  });
  listen(canvas, "pointerup", (e) => {
    pointersDown = Math.max(0, pointersDown - 1);
    const started = press;
    press = null;
    if (!started || started.id !== e.pointerId || e.button !== 0 || started.moved) return;
    const p = local(e);
    if (Math.hypot(p.x - started.x, p.y - started.y) >= CLICK_SLOP) return;
    const id = renderer.pick(p.x, p.y);
    if (!id) return search.clear(); // a click beside the notes leaves the search
    if (e.shiftKey) return routeTo(id);
    anchorId = id;
    host.openNote(id, e.metaKey || e.ctrlKey);
  });
  listen(canvas, "pointercancel", () => {
    pointersDown = Math.max(0, pointersDown - 1);
    press = null;
  });
  listen(canvas, "pointerleave", () => {
    setPointer(null, null);
  });
  listen(canvas, "blur", () => {
    if (!cursorId) return;
    cursorId = null;
    update();
  });

  // ---- keyboard
  let releaseTab = false; // after Escape, the next Tab leaves the graph

  function announce(n: GraphNode): void {
    live.textContent = `${n.name}, ${filters.folderName(n.folder)}, ${plural(n.degree, "link")}`;
  }

  /** Move the keyboard cursor; false when there is nothing further, so Tab can leave. */
  function moveCursor(dir: 1 | -1): boolean {
    const list = visible ? order.filter((n) => isVisible(n.id)) : order;
    const at = cursorId ? list.findIndex((n) => n.id === cursorId) : -1;
    const next = list[at < 0 ? (dir > 0 ? 0 : -1) : at + dir];
    cursorId = next?.id ?? null;
    if (next) {
      recentId = null;
      makeRoom();
      setPointer(null, null);
      announce(next);
    } else update();
    return next !== undefined;
  }

  listen(canvas, "keydown", (e) => {
    const handled = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (e.key === "Enter") {
      const id = cursorId ?? overId;
      if (id) {
        handled();
        host.openNote(id, e.metaKey || e.ctrlKey);
      }
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // leave app shortcuts alone
    if (e.key === "/") {
      handled();
      search.focus();
      return;
    }
    if (e.key === "Tab") {
      if (releaseTab && !e.shiftKey) {
        releaseTab = false;
        return;
      }
      // Shift+Tab with no cursor goes straight back to the filters.
      if (e.shiftKey && !cursorId) return;
      if (moveCursor(e.shiftKey ? -1 : 1)) handled();
      return;
    }
    if (e.key === "Shift") return;
    releaseTab = false;
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [1, 0],
      ArrowRight: [-1, 0],
      ArrowUp: [0, 1],
      ArrowDown: [0, -1],
    };
    const arrow = arrows[e.key];
    if (arrow) {
      handled();
      const [x, y] = arrow;
      step(() => {
        if (e.shiftKey) controls.pan(x * PAN_STEP, y * PAN_STEP);
        else if (x) controls.rotateLeft(x * ORBIT_STEP);
        else controls.rotateUp(y * ORBIT_STEP);
      });
    } else if (e.key === "+" || e.key === "=") {
      handled();
      step(() => controls.dollyIn(ZOOM_STEP));
    } else if (e.key === "-" || e.key === "_") {
      handled();
      step(() => controls.dollyOut(ZOOM_STEP));
    } else if (e.key === "0" || e.key === "Home") {
      handled();
      resetView();
      renderer.requestRender();
      layout();
    } else if (e.key === "Escape") {
      handled();
      clearTools();
      search.clear();
      goBack(); // from a note picked in Recent edits or Garden
      cursorId = null;
      recentId = null;
      setPointer(null, null);
      live.textContent = "";
      makeRoom();
      releaseTab = true;
    }
  });
  listen(hud.el, "keydown", (e) => {
    if (e.key !== "Escape") return;
    const cleared = clearTools(); // the first Escape clears, the next closes the panel
    if (!cleared && !hud.isOpen) return;
    e.preventDefault();
    e.stopPropagation();
    if (cleared) return;
    recentId = null;
    update();
    hud.setOpen(false);
  });

  // ---- visibility: run the render loop only while the graph can be seen
  let wanted = true;
  let intersecting = true;
  let running = false;

  function syncActive(): void {
    if (disposed) return;
    const next =
      wanted &&
      intersecting &&
      container.clientWidth > 0 &&
      container.clientHeight > 0 &&
      doc.visibilityState !== "hidden";
    if (next === running) return;
    running = next;
    stir();
    if (next) {
      fit();
      hud.refresh(Date.now());
    }
    renderer.setActive(next);
    if (next) layout();
  }

  const view = doc.defaultView ?? window;
  const resizer = new view.ResizeObserver(() => {
    const width = container.clientWidth;
    if (width && narrow !== width < NARROW) {
      // The default applies when the pane crosses the threshold; the user's choice holds until then.
      narrow = width < NARROW;
      container.classList.toggle("ng-narrow", narrow);
      hud.setOpen(!narrow);
    }
    labels.forget();
    fit();
    syncActive();
    arrange();
  });
  resizer.observe(container);
  const watcher = new view.IntersectionObserver((entries) => {
    intersecting = entries[entries.length - 1].isIntersecting;
    syncActive();
  });
  watcher.observe(container);
  cleanups.push(
    () => resizer.disconnect(),
    () => watcher.disconnect(),
  );
  listen(doc, "visibilitychange" as keyof HTMLElementEventMap, syncActive);

  cleanups.push(
    renderer.onTick((dt) => {
      const gliding = glide.running;
      glide.tick(dt);
      const zooming = applyZoom(dt);
      idle += Math.min(dt, 100);
      // Hold still while something is being read: a hover, a search, the cursor, a recent note.
      const reading =
        overId !== null || overRegion !== null || found || cursorId || recentId || garden.active || route.current;
      // A design that turns its own model (the brain) does the turning: no camera turn on top.
      const modelTurns = renderer.turning !== undefined;
      const turning = motion === "full" && !modelTurns && idle >= IDLE_MS && !press && !reading;
      // Forget the resting pointer, so the turning galaxy does not pop labels under it.
      if (turning && !controls.autoRotate) pointer = null;
      controls.autoRotate = turning;
      if (controls.update(Math.min(dt, 64) / 1000) || gliding || zooming || turning || renderer.turning) {
        renderer.requestRender();
        // Zooming, damping or gliding moves stars under a resting pointer.
        if (pointer && !cursorId) pointAt(pointer);
      }
      if ((clock += dt) >= CLOCK_MS) {
        clock = 0;
        hud.refresh(Date.now());
      }
      layout();
    }),
  );

  load(initial, initialSnapshot);
  syncActive();

  return {
    setData: load,
    setSelected(id) {
      selectedId = id;
      if (id && byId.has(id)) anchorId = id;
      renderer.setSelected(id);
      layout();
    },
    setActive(active) {
      wanted = active;
      syncActive();
    },
    setMotion(level, setting) {
      hud.setMotion(setting ?? level);
      if (level === motion) return;
      motion = level;
      controls.enableDamping = level !== "off";
      controls.autoRotate = false;
      if (level === "off") glide.finish(); // nothing may be left half way
      renderer.setMotion(level);
      renderer.requestRender();
    },
    focusNote,
    dispose() {
      if (disposed) return;
      disposed = true;
      renderer.setActive(false);
      controls.dispose();
      for (const undo of cleanups.splice(0)) undo();
      container.classList.remove("ng-host", "ng-narrow", "ng-panel-open");
      renderer.dispose();
    },
  };
};

