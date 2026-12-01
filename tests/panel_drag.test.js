import assert from "node:assert/strict";
import test from "node:test";

import { installFeedView } from "../web/js/media_feed/feed_view.js";
import { installFloatingPanel } from "../web/js/media_feed/floating_panel.js";
import { installLayout } from "../web/js/media_feed/layout.js";
import { installMediaItems } from "../web/js/media_feed/media_items.js";
import { installPanelDrag } from "../web/js/media_feed/panel_drag.js";
import { createMediaFeedRuntime } from "../web/js/media_feed/runtime.js";
import { installSettings } from "../web/js/media_feed/settings.js";
import { installSettingsStorage } from "../web/js/media_feed/settings_storage.js";
import { createMediaFeedState } from "../web/js/media_feed/state.js";

function createContext() {
  const settingValues = [];
  const context = {
    app: {
      extensionManager: { workflow: { activeWorkflow: null } },
      ui: { settings: { setSettingValue: (id, value) => settingValues.push([id, value]) } },
    },
    api: { apiURL: (path) => `/api${path}` },
    ICONS: {},
    state: createMediaFeedState(),
    runtime: createMediaFeedRuntime(),
    services: { ensureMediaFeedStyles() {} },
    actions: {},
  };
  for (const install of [
    installMediaItems,
    installLayout,
    installSettingsStorage,
    installSettings,
    installFeedView,
    installFloatingPanel,
    installPanelDrag,
  ]) install(context);
  return { ...context, settingValues };
}

function createMemoryStorage() {
  const values = new Map();
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
    removeItem(key) { values.delete(key); },
  };
}

function withWindow(callback) {
  const originalWindow = globalThis.window;
  globalThis.window = { localStorage: createMemoryStorage(), innerWidth: 1600, innerHeight: 900 };
  try {
    return callback();
  } finally {
    globalThis.window = originalWindow;
  }
}

function createRoot(size) {
  const properties = new Map();
  return {
    dataset: {},
    classList: { contains: (name) => name === "cmf-fallback" },
    style: {
      setProperty: (name, value) => properties.set(name, value),
      getPropertyValue: (name) => properties.get(name) || "",
    },
    getBoundingClientRect: () => ({ ...size }),
    properties,
  };
}

test("free panel geometry normalizes stored fractions and keeps the dock to return to", () => {
  const { actions } = createContext();
  assert.deepEqual(actions.normalizeFreePanel({ x: -1, y: 2, length: "0.3", orientation: "VERTICAL", dock: "free" }), {
    x: 0,
    y: 1,
    length: 0.3,
    orientation: "vertical",
    dock: "bottom",
  });
  assert.deepEqual(actions.normalizeFreePanel("broken"), {
    x: 0.25,
    y: 0.4,
    length: 0.5,
    orientation: "horizontal",
    dock: "bottom",
  });
  assert.equal(actions.normalizePlacement("FREE"), "free");
});

test("free placement persists with its orientation and remembers the previous edge", () => {
  withWindow(() => {
    const { actions, state, runtime } = createContext();
    // A placement chosen by the user after setup.
    runtime.setupComplete = true;
    actions.syncFloatingPanel = () => {};
    actions.setPlacement("left");
    state.freePanel = { ...state.freePanel, orientation: "vertical", x: 0.5, y: 0.45, length: 0.5 };
    actions.setPlacement("free");

    assert.equal(state.freePanel.dock, "left");
    assert.equal(actions.isVerticalPlacement(), true);

    const reloaded = createContext();
    reloaded.actions.loadSettings();
    assert.equal(reloaded.state.placement, "free");
    assert.deepEqual(reloaded.state.freePanel, {
      x: 0.5,
      y: 0.45,
      length: 0.5,
      orientation: "vertical",
      dock: "left",
    });
  });
});

test("docked panels expose only the edge facing the canvas for resizing", () => {
  const { actions, state } = createContext();
  const expected = { bottom: "top", top: "bottom", left: "right", right: "left", free: "top right bottom left" };
  for (const [placement, edges] of Object.entries(expected)) {
    state.placement = placement;
    const root = createRoot({});
    actions.applyFallbackPlacement(root);
    assert.equal(root.dataset.resizeEdges, edges, placement);
  }

  state.placement = "free";
  state.freePanel = { ...state.freePanel, orientation: "vertical" };
  const root = createRoot({});
  actions.applyFallbackPlacement(root);
  assert.equal(root.dataset.orientation, "vertical");
});

test("free geometry stays inside the workspace without rewriting the stored position", () => {
  withWindow(() => {
    const { actions, state } = createContext();
    state.placement = "free";
    state.freePanel = { x: 0.9, y: 0.95, length: 0.5, orientation: "horizontal", dock: "bottom" };
    const workspace = { left: 100, top: 50, right: 1100, bottom: 850, width: 1000, height: 800 };
    const root = createRoot({ width: 500, height: 200 });

    const geometry = actions.applyFreePanelGeometry(root, workspace);
    assert.equal(root.properties.get("--cmf-free-length"), "800px");
    assert.equal(root.properties.get("--cmf-free-left"), "600px");
    assert.equal(root.properties.get("--cmf-free-top"), "650px");
    assert.equal(geometry.left, 600);
    assert.equal(state.freePanel.x, 0.9, "clamping is applied only to the displayed position");

    state.freePanel = { ...state.freePanel, length: 0.05 };
    actions.applyFreePanelGeometry(root, workspace);
    assert.equal(root.properties.get("--cmf-free-length"), "480px", "free panels keep a usable length");

    state.placement = "bottom";
    assert.equal(actions.applyFreePanelGeometry(root, workspace), null);
  });
});

test("free panels stay put when ComfyUI resizes the workspace during a run", () => {
  withWindow(() => {
    const { actions, state } = createContext();
    state.placement = "free";
    state.freePanel = { x: 0.25, y: 0.5, length: 0.5, orientation: "horizontal", dock: "bottom" };
    const root = createRoot({ width: 800, height: 200 });

    actions.applyFreePanelGeometry(root, { left: 0, top: 40, right: 1600, bottom: 900, width: 1600, height: 860 });
    const before = [root.properties.get("--cmf-free-left"), root.properties.get("--cmf-free-top")];
    // A progress bar pushes the workspace down while the prompt runs.
    actions.applyFreePanelGeometry(root, { left: 0, top: 72, right: 1600, bottom: 900, width: 1600, height: 828 });
    assert.deepEqual([root.properties.get("--cmf-free-left"), root.properties.get("--cmf-free-top")], before);
    assert.deepEqual(before, ["400px", "450px"]);
  });
});

test("corner handles use diagonal cursors and edges keep straight ones", () => {
  const { actions } = createContext();
  assert.equal(actions.resizeCursor(["top"]), "ns-resize");
  assert.equal(actions.resizeCursor(["right"]), "ew-resize");
  assert.equal(actions.resizeCursor(["top", "left"]), "nwse-resize");
  assert.equal(actions.resizeCursor(["bottom", "right"]), "nwse-resize");
  assert.equal(actions.resizeCursor(["top", "right"]), "nesw-resize");
  assert.equal(actions.resizeCursor(["bottom", "left"]), "nesw-resize");
});

test("dropping near a workspace edge targets the closest dock", () => {
  const { actions } = createContext();
  const workspace = { left: 100, top: 50, right: 1100, bottom: 850 };
  assert.equal(actions.dockTargetAt(600, 840, workspace), "bottom");
  assert.equal(actions.dockTargetAt(110, 400, workspace), "left");
  assert.equal(actions.dockTargetAt(1150, 60, workspace), "right");
  assert.equal(actions.dockTargetAt(600, 400, workspace), null);
  assert.equal(actions.dockTargetAt(110, 840, workspace), "bottom");
  assert.equal(
    actions.dockTargetAt(110, 400, workspace, new Set(["left"])),
    null,
    "a zone the drag started in stays inactive until the pointer leaves it",
  );
});

test("the placement replayed before setup keeps the saved free panel", () => {
  withWindow(() => {
    const { actions, state, runtime } = createContext();
    const saved = { x: 0.1, y: 0.2, length: 0.3, orientation: "vertical", dock: "left" };
    window.localStorage.setItem("comfyui-media-feed:placement", "free");
    window.localStorage.setItem("comfyui-media-feed:free-panel", JSON.stringify(saved));

    // ComfyUI calls onChange with the stored value while registering settings.
    runtime.placementSettingSeen = true;
    actions.setPlacement("free");
    actions.loadSettings();

    assert.equal(state.placement, "free");
    assert.deepEqual(state.freePanel, saved);
    assert.deepEqual(JSON.parse(window.localStorage.getItem("comfyui-media-feed:free-panel")), saved);
  });
});

test("panel size changes refit only free panels inside the workspace", () => {
  withWindow(() => {
    const { actions, state } = createContext();
    let frames = 0;
    window.requestAnimationFrame = () => ++frames;
    state.placement = "bottom";
    actions.scheduleFreePanelBoundsUpdate();
    assert.equal(frames, 0, "docked panels are anchored by CSS");
    state.placement = "free";
    actions.scheduleFreePanelBoundsUpdate();
    assert.equal(frames, 1);

    // A taller panel near the bottom is shown inside the workspace while the
    // stored position stays where the user left it.
    state.freePanel = { x: 0.25, y: 0.8, length: 0.5, orientation: "horizontal", dock: "bottom" };
    const root = createRoot({ width: 800, height: 472 });
    actions.applyFreePanelGeometry(root, { left: 0, top: 40, right: 1600, bottom: 900, width: 1600, height: 860 });
    assert.equal(root.properties.get("--cmf-free-top"), "428px");
    assert.equal(state.freePanel.y, 0.8);
  });
});

test("only the pointer that started a drag can end it", () => {
  const originalDocument = globalThis.document;
  const createElement = () => {
    const listeners = new Map();
    return {
      dataset: {},
      style: {},
      setAttribute() {},
      addEventListener: (type, listener) => listeners.set(type, listener),
      dispatch: (type, event) => listeners.get(type)?.({ preventDefault() {}, stopPropagation() {}, ...event }),
      setPointerCapture() {},
    };
  };
  globalThis.document = { createElement, querySelector: () => null, documentElement: { dataset: {} }, body: { appendChild() {} } };
  try {
    withWindow(() => {
      Object.assign(window, { addEventListener() {}, removeEventListener() {}, setTimeout: () => 1, clearTimeout() {} });
      const { actions, state, runtime } = createContext();
      state.placement = "free";
      const spacer = createElement();
      const toolbar = { prepend() {}, querySelector: () => spacer };
      const root = createRoot({ left: 100, top: 100, right: 900, bottom: 300, width: 800, height: 200 });
      Object.assign(root, { querySelector: () => toolbar, appendChild() {} });
      runtime.floatingView = { root };
      actions.floatingWorkspaceTarget = () => null;
      const handles = [];
      const create = document.createElement;
      document.createElement = () => {
        const element = create();
        handles.push(element);
        return element;
      };
      actions.bindFloatingPanelFrame({ root });
      const bottom = handles.find((element) => element.dataset.edge === "bottom");

      bottom.dispatch("pointerdown", { button: 0, pointerId: 1, clientX: 500, clientY: 300 });
      assert.equal(bottom.dataset.active, "true");
      bottom.dispatch("pointerup", { pointerId: 2 });
      bottom.dispatch("pointercancel", { pointerId: 2 });
      bottom.dispatch("lostpointercapture", { pointerId: 2 });
      assert.equal(bottom.dataset.active, "true", "a second touch leaves the drag running");
      bottom.dispatch("pointerup", { pointerId: 1 });
      assert.equal(bottom.dataset.active, undefined);
    });
  } finally {
    globalThis.document = originalDocument;
  }
});
