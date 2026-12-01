import {
  DEFAULT_ITEM_HEIGHT,
  FALLBACK_BOTTOM_PLACEMENT_GAP,
  FALLBACK_MIN_BOTTOM_INSET,
  FALLBACK_MIN_BOTTOM_RIGHT_INSET,
  FALLBACK_MIN_LEFT_INSET,
  FALLBACK_MIN_RIGHT_BOTTOM_INSET,
  FALLBACK_MIN_RIGHT_INSET,
  FALLBACK_MIN_TOP_INSET,
  FREE_PANEL_MIN_LENGTH,
  FREE_PANEL_UNDOCK_MAX_RATIO,
  PANEL_DOCK_ARM_DISTANCE,
  PANEL_DOCK_SNAP_DISTANCE,
  PANEL_FRAME_HIDE_DELAY_MS,
  PANEL_KEYBOARD_LARGE_STEP,
  PANEL_KEYBOARD_STEP,
  PANEL_MOVE_THRESHOLD,
  PANEL_UNDOCK_THRESHOLD,
  PLACEMENT_SETTING_ID,
} from "./constants.js";

const EDGES = ["top", "right", "bottom", "left"];
// Corners combine their two edges and appear only on free panels.
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const OUTWARD = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] };
// Mirror the docked-placement offsets in styles/base.js for the dock preview.
const SIDE_OUTSET = 5;
const TOP_PLACEMENT_OFFSET = 13;
const TOP_EDGE_LIFT = 30;
const VERTICAL_PANEL_EXTRA_WIDTH = 28;
const VERTICAL_PANEL_MIN_WIDTH = 156;
const HORIZONTAL_PANEL_EXTRA_HEIGHT = 72;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

// Moves and resizes the floating panel. Docked panels resize from the edge
// facing the canvas; free panels resize from every edge and corner and keep their
// position as workspace fractions.
export function installPanelDrag(context) {
  const { ICONS, state, runtime, actions } = context;

  let drag = null;
  let frameHideTimer = 0;

  function showPanelFrame() {
    window.clearTimeout(frameHideTimer);
    frameHideTimer = 0;
    const root = floatingRoot();
    if (root) root.dataset.frameVisible = "true";
  }

  function hidePanelFrameLater() {
    window.clearTimeout(frameHideTimer);
    frameHideTimer = window.setTimeout(() => {
      frameHideTimer = 0;
      const root = floatingRoot();
      if (root && !drag) delete root.dataset.frameVisible;
    }, PANEL_FRAME_HIDE_DELAY_MS);
  }

  function floatingRoot() {
    return runtime.floatingView?.root || null;
  }

  function workspaceRect() {
    const rect = actions.floatingWorkspaceTarget()?.getBoundingClientRect();
    if (rect && rect.width > 0 && rect.height > 0) return rect;
    const width = window.innerWidth;
    const height = window.innerHeight;
    return { left: 0, top: 0, right: width, bottom: height, width, height };
  }

  function isVerticalFreePanel() {
    return state.freePanel.orientation === "vertical";
  }

  function freeLengthLimits(ws) {
    const orientation = isVerticalFreePanel() ? "vertical" : "horizontal";
    const max = orientation === "vertical" ? ws.height : ws.width;
    return { min: Math.min(FREE_PANEL_MIN_LENGTH[orientation], max), max };
  }

  // Fractions are relative to the window, not the workspace: ComfyUI resizes
  // the workspace while it runs (progress bars, panels), and the floating
  // panel must stay put. The workspace only bounds the displayed position.
  function windowRect() {
    return { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
  }

  // Applies the stored fractions as pixels kept inside the workspace. The
  // stored values stay untouched so a temporarily small window does not
  // overwrite the user's placement.
  function applyFreePanelGeometry(root = floatingRoot(), ws = workspaceRect(), view = windowRect()) {
    if (!root || state.placement !== "free") return null;
    const windowLength = isVerticalFreePanel() ? view.height : view.width;
    const limits = freeLengthLimits(ws);
    const length = clamp(state.freePanel.length * windowLength, limits.min, limits.max);
    root.style.setProperty("--cmf-free-length", `${Math.round(length)}px`);

    const rect = root.getBoundingClientRect();
    const left = clamp(view.left + state.freePanel.x * view.width, ws.left, Math.max(ws.left, ws.right - rect.width));
    const top = clamp(view.top + state.freePanel.y * view.height, ws.top, Math.max(ws.top, ws.bottom - rect.height));
    root.style.setProperty("--cmf-free-left", `${Math.round(left)}px`);
    root.style.setProperty("--cmf-free-top", `${Math.round(top)}px`);
    return { left, top, length, width: rect.width, height: rect.height };
  }

  function setFreePanelPixels({ left, top, length }, ws = workspaceRect()) {
    const view = windowRect();
    const windowLength = isVerticalFreePanel() ? view.height : view.width;
    state.freePanel = actions.normalizeFreePanel({
      ...state.freePanel,
      x: (left - view.left) / view.width,
      y: (top - view.top) / view.height,
      length: length === undefined ? state.freePanel.length : length / windowLength,
    });
    return applyFreePanelGeometry(floatingRoot(), ws, view);
  }

  // Stores what is visible, so a clamped panel reloads where it was released.
  function captureFreePanelGeometry() {
    const ws = workspaceRect();
    const geometry = applyFreePanelGeometry(floatingRoot(), ws);
    if (geometry) setFreePanelPixels(geometry, ws);
  }

  function savePanelState(previousPlacement) {
    if (state.placement === "free") captureFreePanelGeometry();
    actions.saveFreePanel();
    actions.savePlacement();
    if (state.placement !== previousPlacement) {
      actions.syncComfySettingValue(PLACEMENT_SETTING_ID, state.placement);
    }
  }

  function previewPlacement(placement) {
    actions.applyPlacement(placement);
    actions.updateViews(false);
    applyFreePanelGeometry();
  }

  function cssPixels(root, name, fallback) {
    const value = Number.parseFloat(root.style.getPropertyValue(name));
    return Number.isFinite(value) ? value : fallback;
  }

  // Approximates the docked bounds from the measured insets; it only guides the drop.
  function dockPreviewRect(placement) {
    const root = floatingRoot();
    const width = window.innerWidth;
    const height = window.innerHeight;
    const left = cssPixels(root, "--cmf-safe-left", FALLBACK_MIN_LEFT_INSET) - SIDE_OUTSET;
    const right = width - (cssPixels(root, "--cmf-edge-right", FALLBACK_MIN_RIGHT_INSET) - SIDE_OUTSET);
    const placementTop = FALLBACK_MIN_TOP_INSET + TOP_PLACEMENT_OFFSET;
    const currentRect = drag?.rect;
    const horizontalThickness = drag?.startVertical === false && currentRect
      ? currentRect.height
      : state.itemHeight + HORIZONTAL_PANEL_EXTRA_HEIGHT;
    const verticalThickness = Math.max(VERTICAL_PANEL_MIN_WIDTH, state.itemWidth + VERTICAL_PANEL_EXTRA_WIDTH);

    if (placement === "bottom") {
      const bottom = height - cssPixels(root, "--cmf-placement-bottom", FALLBACK_BOTTOM_PLACEMENT_GAP);
      const bottomRight = width - cssPixels(root, "--cmf-safe-right", FALLBACK_MIN_BOTTOM_RIGHT_INSET);
      return { left, top: bottom - horizontalThickness, width: bottomRight - left, height: horizontalThickness };
    }
    if (placement === "top") {
      return { left, top: placementTop - TOP_EDGE_LIFT, width: right - left, height: horizontalThickness };
    }
    if (placement === "left") {
      const top = placementTop - TOP_EDGE_LIFT;
      const bottom = height - cssPixels(root, "--cmf-safe-bottom", FALLBACK_MIN_BOTTOM_INSET);
      return { left, top, width: verticalThickness, height: bottom - top };
    }
    const bottom = height - cssPixels(root, "--cmf-safe-right-bottom", FALLBACK_MIN_RIGHT_BOTTOM_INSET);
    return { left: right - verticalThickness, top: placementTop, width: verticalThickness, height: bottom - placementTop };
  }

  function showDockPreview(placement) {
    drag.dockTarget = placement;
    let preview = runtime.panelDockPreview;
    if (!placement) {
      if (preview) preview.hidden = true;
      return;
    }
    if (!preview) {
      preview = document.createElement("div");
      preview.className = "cmf-dock-preview";
      document.body.appendChild(preview);
      runtime.panelDockPreview = preview;
    }
    const rect = dockPreviewRect(placement);
    preview.style.left = `${Math.round(rect.left)}px`;
    preview.style.top = `${Math.round(rect.top)}px`;
    preview.style.width = `${Math.max(0, Math.round(rect.width))}px`;
    preview.style.height = `${Math.max(0, Math.round(rect.height))}px`;
    preview.hidden = false;
  }

  function dockZonesAt(x, y, ws) {
    const distances = { top: y - ws.top, bottom: ws.bottom - y, left: x - ws.left, right: ws.right - x };
    return new Map(EDGES
      .filter((edge) => distances[edge] <= PANEL_DOCK_SNAP_DISTANCE)
      .map((edge) => [edge, distances[edge]]));
  }

  // Zones listed in `disarmed` are ignored; see moveTo.
  function dockTargetAt(x, y, ws, disarmed = new Set()) {
    const distances = dockZonesAt(x, y, ws);
    let target = null;
    for (const edge of distances.keys()) {
      if (disarmed.has(edge)) continue;
      if (!target || distances.get(edge) < distances.get(target)) target = edge;
    }
    return target;
  }

  function undock() {
    const ws = workspaceRect();
    const vertical = drag.startVertical;
    const workspaceLength = vertical ? ws.height : ws.width;
    const currentLength = vertical ? drag.rect.height : drag.rect.width;
    const orientation = vertical ? "vertical" : "horizontal";
    state.freePanel = { ...state.freePanel, orientation, dock: state.placement };
    const limits = freeLengthLimits(ws);
    const length = clamp(
      Math.min(currentLength, workspaceLength * FREE_PANEL_UNDOCK_MAX_RATIO),
      limits.min,
      limits.max,
    );
    // Keep the grabbed point at the same relative spot on the shorter panel.
    if (vertical) drag.grabY = (drag.grabY / currentLength) * length;
    else drag.grabX = (drag.grabX / currentLength) * length;
    const windowLength = vertical ? window.innerHeight : window.innerWidth;
    state.freePanel = actions.normalizeFreePanel({ ...state.freePanel, length: length / windowLength });
    previewPlacement("free");
  }

  function moveTo(event) {
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.active) {
      const threshold = drag.startPlacement === "free" ? PANEL_MOVE_THRESHOLD : PANEL_UNDOCK_THRESHOLD;
      if (Math.hypot(dx, dy) < threshold) return;
      drag.active = true;
      setDraggingState("move", "grabbing");
      if (state.placement !== "free") undock();
    }
    const ws = workspaceRect();
    // The grip can start inside a neighboring edge's zone, such as the left
    // zone of a bottom feed. That zone arms once the pointer heads toward its
    // edge, or leaves it, so dragging away never docks there by accident.
    const zones = dockZonesAt(event.clientX, event.clientY, ws);
    for (const [edge, startDistance] of drag.disarmedZones) {
      if (!zones.has(edge) || zones.get(edge) <= startDistance - PANEL_DOCK_ARM_DISTANCE) {
        drag.disarmedZones.delete(edge);
      }
    }
    showDockPreview(dockTargetAt(event.clientX, event.clientY, ws, drag.disarmedZones));
    setFreePanelPixels({ left: event.clientX - drag.grabX, top: event.clientY - drag.grabY }, ws);
  }

  function isThicknessEdge(edge) {
    const vertical = actions.isVerticalPlacement();
    return vertical ? edge === "left" || edge === "right" : edge === "top" || edge === "bottom";
  }

  // Free panels keep the sides opposite the dragged edges still. Docked
  // panels are anchored by CSS.
  function anchoredPosition(edges, start, width, height) {
    return {
      left: edges.includes("left") ? start.right - width : start.left,
      top: edges.includes("top") ? start.bottom - height : start.top,
    };
  }

  function resizeTo(event) {
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    const outward = (edge) => dx * OUTWARD[edge][0] + dy * OUTWARD[edge][1];
    const start = drag.rect;
    const thicknessEdge = drag.edges.find(isThicknessEdge);

    if (thicknessEdge) {
      const itemHeight = actions.normalizeThumbnailHeight(Math.round(drag.startItemHeight + outward(thicknessEdge)));
      if (itemHeight !== state.itemHeight) actions.setThumbnailHeight(itemHeight, { save: false });
    }
    if (state.placement !== "free") return;

    const ws = workspaceRect();
    const vertical = isVerticalFreePanel();
    const lengthEdge = drag.edges.find((edge) => !isThicknessEdge(edge));
    let length;
    if (lengthEdge) {
      const limits = freeLengthLimits(ws);
      length = clamp((vertical ? start.height : start.width) + outward(lengthEdge), limits.min, limits.max);
    }
    // The thickness follows the content, so measure it after any size change.
    const rect = floatingRoot().getBoundingClientRect();
    const width = !vertical && length !== undefined ? length : rect.width;
    const height = vertical && length !== undefined ? length : rect.height;
    setFreePanelPixels({ ...anchoredPosition(drag.edges, start, width, height), length }, ws);
  }

  function resizeCursor(edges) {
    if (edges.length === 1) return edges[0] === "left" || edges[0] === "right" ? "ew-resize" : "ns-resize";
    return edges.includes("top") === edges.includes("left") ? "nwse-resize" : "nesw-resize";
  }

  function setDraggingState(kind, cursor) {
    const root = floatingRoot();
    if (root) root.dataset.dragging = kind;
    document.documentElement.dataset.cmfDragCursor = cursor;
  }

  function clearDraggingState() {
    const root = floatingRoot();
    if (root) delete root.dataset.dragging;
    delete document.documentElement.dataset.cmfDragCursor;
    if (runtime.panelDockPreview) runtime.panelDockPreview.hidden = true;
  }

  function handleDragKeydown(event) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    endDrag({ cancel: true });
  }

  function beginDrag(event, element, kind, edges = []) {
    const root = floatingRoot();
    if (drag || !root || event.button !== 0 || root.dataset.collapsed === "true") return;
    event.preventDefault();
    event.stopPropagation();
    const rect = root.getBoundingClientRect();
    drag = {
      kind,
      edges,
      element,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      rect,
      grabX: event.clientX - rect.left,
      grabY: event.clientY - rect.top,
      startVertical: actions.isVerticalPlacement(),
      startPlacement: state.placement,
      startFreePanel: { ...state.freePanel },
      startItemHeight: state.itemHeight,
      active: kind === "resize",
      dockTarget: null,
      disarmedZones: kind === "move" ? dockZonesAt(event.clientX, event.clientY, workspaceRect()) : new Map(),
    };
    element.setPointerCapture?.(event.pointerId);
    // Show the bounds as soon as the panel is grabbed, before it moves.
    showPanelFrame();
    if (kind === "resize") {
      element.dataset.active = "true";
      setDraggingState("resize", resizeCursor(edges));
    }
    window.addEventListener("keydown", handleDragKeydown, true);
  }

  function handleDragMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.kind === "resize") resizeTo(event);
    else moveTo(event);
  }

  function endDrag({ cancel = false } = {}) {
    if (!drag) return;
    const current = drag;
    drag = null;
    window.removeEventListener("keydown", handleDragKeydown, true);
    clearDraggingState();
    delete current.element.dataset.active;
    if (current.element.hasPointerCapture?.(current.pointerId)) {
      current.element.releasePointerCapture(current.pointerId);
    }
    hidePanelFrameLater();
    if (!current.active) return;

    if (cancel) {
      state.freePanel = current.startFreePanel;
      actions.applyThumbnailHeight(current.startItemHeight);
      previewPlacement(current.startPlacement);
      return;
    }

    if (current.kind === "move" && current.dockTarget) previewPlacement(current.dockTarget);
    if (state.itemHeight !== current.startItemHeight) actions.saveThumbnailHeight();
    savePanelState(current.startPlacement);
  }

  // Only the pointer that started the drag can end it, so a second touch
  // lifting from the same handle does not drop the panel mid-drag.
  function isDragPointer(event) {
    return Boolean(drag) && event.pointerId === drag.pointerId;
  }

  function bindDragElement(element, start) {
    element.addEventListener("pointerdown", start);
    element.addEventListener("pointermove", handleDragMove);
    element.addEventListener("pointerup", (event) => {
      if (isDragPointer(event)) endDrag();
    });
    element.addEventListener("pointercancel", (event) => {
      if (isDragPointer(event)) endDrag({ cancel: true });
    });
    element.addEventListener("lostpointercapture", (event) => {
      if (isDragPointer(event)) endDrag();
    });
  }

  function returnToDock() {
    if (state.placement !== "free") return;
    actions.setPlacement(state.freePanel.dock);
    actions.syncComfySettingValue(PLACEMENT_SETTING_ID, state.placement);
  }

  function moveWithKeyboard(event) {
    const step = event.shiftKey ? PANEL_KEYBOARD_LARGE_STEP : PANEL_KEYBOARD_STEP;
    const offsets = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const offset = offsets[event.key];
    if (!offset || state.placement !== "free") return;
    event.preventDefault();
    event.stopPropagation();
    const rect = floatingRoot().getBoundingClientRect();
    setFreePanelPixels({ left: rect.left + offset[0], top: rect.top + offset[1] });
    actions.saveFreePanel();
  }

  function resetThickness(edges) {
    if (!edges.some(isThicknessEdge)) return;
    const root = floatingRoot();
    const start = root.getBoundingClientRect();
    actions.setThumbnailHeight(DEFAULT_ITEM_HEIGHT);
    if (state.placement !== "free") return;
    const rect = root.getBoundingClientRect();
    setFreePanelPixels(anchoredPosition(edges, start, rect.width, rect.height));
    actions.saveFreePanel();
  }

  function bindFloatingPanelFrame(view) {
    const { root } = view;
    const toolbar = root.querySelector(".cmf-toolbar");

    const grip = document.createElement("button");
    grip.type = "button";
    grip.className = "cmf-button cmf-icon-button cmf-move-handle";
    grip.title = "Drag to move · Double-click to return to the last edge";
    grip.setAttribute("aria-label", "Move Media Feed");
    grip.innerHTML = ICONS.grip;
    toolbar.prepend(grip);
    bindDragElement(grip, (event) => beginDrag(event, grip, "move"));
    grip.addEventListener("dblclick", (event) => {
      event.stopPropagation();
      returnToDock();
    });
    grip.addEventListener("keydown", moveWithKeyboard);

    // The empty toolbar area also moves a framed panel. Frameless styles leave
    // that space to the canvas underneath.
    const spacer = toolbar.querySelector(".cmf-spacer");
    bindDragElement(spacer, (event) => {
      if (root.dataset.feedStyle !== "default") return;
      beginDrag(event, spacer, "move");
    });

    for (const edge of [...EDGES, ...CORNERS]) {
      const edges = edge.split("-");
      const handle = document.createElement("div");
      handle.className = edges.length > 1 ? "cmf-resize-handle cmf-resize-corner" : "cmf-resize-handle";
      handle.dataset.edge = edge;
      handle.setAttribute("aria-hidden", "true");
      handle.title = "Drag to resize";
      root.appendChild(handle);
      bindDragElement(handle, (event) => beginDrag(event, handle, "resize", edges));
      handle.addEventListener("dblclick", (event) => {
        event.stopPropagation();
        resetThickness(edges);
      });
    }
  }

  Object.assign(actions, {
    applyFreePanelGeometry,
    bindFloatingPanelFrame,
    dockTargetAt,
    resizeCursor,
  });
}
