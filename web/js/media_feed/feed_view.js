import {
  THUMBNAIL_CARD_CACHE_SIZE,
  WORKFLOW_SCROLL_POSITION_CACHE_SIZE,
  MIN_ITEM_HEIGHT,
  MAX_ITEM_HEIGHT,
  ITEM_GAP,
  STORAGE_KEYS,
} from "./constants.js";
import { visibleItemRange } from "./virtualization.js";
import { displayEntries, entrySignature } from "./batch_entries.js";
import { clearThumbnailImages, trimThumbnailImageCache } from "./thumbnail_images.js";

export function installFeedView(context) {
  const { app, api, ICONS, state, runtime, actions } = context;
  const { clearPromptMetadataCache } = context.services;

  const itemMatchesMediaScope = (...args) => actions.itemMatchesMediaScope(...args);
  const filteredItems = (...args) => actions.filteredItems(...args);
  const viewPitch = (...args) => actions.viewPitch(...args);
  const feedRailPadding = (...args) => actions.feedRailPadding(...args);
  const feedCardTopOffset = (...args) => actions.feedCardTopOffset(...args);
  const viewportHeight = (...args) => actions.viewportHeight(...args);
  const railHeight = (...args) => actions.railHeight(...args);
  const fallbackPanelHeight = (...args) => actions.fallbackPanelHeight(...args);
  const horizontalContentWidth = (...args) => actions.horizontalContentWidth(...args);
  const isVerticalPlacement = (...args) => actions.isVerticalPlacement(...args);
  const isVerticalView = (...args) => actions.isVerticalView(...args);
  const setThumbnailHeight = (...args) => actions.setThumbnailHeight(...args);
  const ensureStyles = (...args) => actions.ensureStyles(...args);
  const discardStagedMedia = (...args) => actions.discardStagedMedia(...args);
  const syncFavoriteButton = (...args) => actions.syncFavoriteButton(...args);
  const createCard = (...args) => actions.createCard(...args);
  const createBatchCard = (...args) => actions.createBatchCard(...args);
  const updateBatchCard = (...args) => actions.updateBatchCard(...args);
  const clearSessionItems = (...args) => actions.clearSessionItems(...args);
  function isBatchBoundary(item, nextItem) {
    const batchId = String(item?.promptId || "");
    const nextBatchId = String(nextItem?.promptId || "");
    return Boolean(batchId && nextBatchId && batchId !== nextBatchId);
  }

  function syncBatchModeButton(button) {
    const label = state.batchMode ? "Switch to individual view" : "Switch to batch view";
    button.title = label;
    button.setAttribute("aria-label", label);
    button.innerHTML = state.batchMode ? ICONS.galleryHorizontal : ICONS.grid;
  }

  function bindCompactControls(view) {
    const { root, sizeSlider } = view;
    let hideTimer = 0;
    let hovered = false;
    let dragging = false;
    let pointerDown = false;
    let keyboardFocus = false;
    let crossingFeed = false;
    let trackingPointer = false;

    function isHorizontalCompact() {
      return root.dataset.feedStyle === "compact"
        && root.dataset.orientation === "horizontal";
    }

    function stopTrackingPointer() {
      if (trackingPointer) {
        window.removeEventListener("pointermove", trackPointer, true);
        window.removeEventListener("pointerout", handleWindowPointerOut, true);
        window.removeEventListener("blur", leaveWindow);
      }
      trackingPointer = false;
      crossingFeed = false;
    }

    function trackPointer(event) {
      // Collapsing/reopening changes the hit area under a stationary pointer;
      // reconcile native hover as well as the enter/leave events.
      hovered = root.matches(":hover");
      if (!isHorizontalCompact()) {
        stopTrackingPointer();
      } else {
        const rect = root.getBoundingClientRect();
        crossingFeed = root.dataset.collapsed !== "true" && root.dataset.hasMedia !== "false"
          && event.clientX >= rect.left && event.clientX < rect.right
          && event.clientY >= rect.top && event.clientY < rect.bottom;
      }
      hideLater();
    }

    function leaveWindow() {
      hovered = false;
      crossingFeed = false;
      hideLater();
    }

    function handleWindowPointerOut(event) {
      if (!event.relatedTarget) leaveWindow();
    }

    function show() {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
      root.dataset.controlsVisible = "true";
      // Once revealed, follow the pointer across horizontal gaps without
      // making those transparent areas intercept canvas input or reveal UI.
      if (isHorizontalCompact() && !trackingPointer) {
        trackingPointer = true;
        window.addEventListener("pointermove", trackPointer, { capture: true, passive: true });
        window.addEventListener("pointerout", handleWindowPointerOut, { capture: true, passive: true });
        window.addEventListener("blur", leaveWindow);
      }
    }

    function hideLater() {
      if (hovered || dragging || keyboardFocus || crossingFeed) {
        window.clearTimeout(hideTimer);
        hideTimer = 0;
        return;
      }
      if (hideTimer) return;
      hideTimer = window.setTimeout(() => {
        hideTimer = 0;
        root.dataset.controlsVisible = "false";
        stopTrackingPointer();
      }, 250);
    }

    root.addEventListener("pointerenter", () => {
      hovered = true;
      show();
    });
    root.addEventListener("pointerleave", (event) => {
      hovered = false;
      pointerDown = false;
      if (trackingPointer) trackPointer(event);
      hideLater();
    });
    root.addEventListener("pointerdown", () => {
      pointerDown = true;
      keyboardFocus = false;
    });
    root.addEventListener("pointerup", () => { pointerDown = false; });
    root.addEventListener("pointercancel", () => { pointerDown = false; });
    root.addEventListener("focusin", (event) => {
      keyboardFocus = !pointerDown && event.target.matches(":focus-visible");
      show();
      hideLater();
    });
    root.addEventListener("focusout", () => {
      keyboardFocus = false;
      hideLater();
    });
    root.addEventListener("keydown", () => {
      keyboardFocus = true;
      show();
    });
    sizeSlider.addEventListener("pointerdown", (event) => {
      if (root.dataset.feedStyle !== "compact") return;
      dragging = true;
      sizeSlider.setPointerCapture(event.pointerId);
      show();
    });
    sizeSlider.addEventListener("lostpointercapture", () => {
      dragging = false;
      pointerDown = false;
      hideLater();
    });
  }

  // Side feeds size the slider with the panel, so native dragging feeds each
  // resize back into the value. Map the drag against the starting geometry.
  function bindSizeSliderDrag(view) {
    const { root, sizeSlider } = view;
    const thumbInset = 8;
    let drag = null;

    function valueAt(clientX) {
      const fraction = (clientX - drag.trackLeft) / drag.trackWidth;
      const value = drag.startValue + (fraction - drag.startFraction) * (MAX_ITEM_HEIGHT - MIN_ITEM_HEIGHT);
      return Math.round(Math.min(MAX_ITEM_HEIGHT, Math.max(MIN_ITEM_HEIGHT, value)));
    }

    sizeSlider.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || event.pointerType === "touch" || root.dataset.orientation !== "vertical") return;
      const rect = sizeSlider.getBoundingClientRect();
      const trackWidth = rect.width - thumbInset * 2;
      if (trackWidth <= 0) return;
      const range = MAX_ITEM_HEIGHT - MIN_ITEM_HEIGHT;
      const trackLeft = rect.left + thumbInset;
      const currentValue = Number(sizeSlider.value);
      const thumbX = trackLeft + ((currentValue - MIN_ITEM_HEIGHT) / range) * trackWidth;
      // Grabbing the thumb keeps its value; clicking the track jumps there first.
      const startValue = Math.abs(event.clientX - thumbX) <= thumbInset
        ? currentValue
        : MIN_ITEM_HEIGHT + ((event.clientX - trackLeft) / trackWidth) * range;
      drag = {
        pointerId: event.pointerId,
        trackLeft,
        trackWidth,
        startValue,
        startFraction: (event.clientX - trackLeft) / trackWidth,
      };
      sizeSlider.setPointerCapture(event.pointerId);
      sizeSlider.focus?.({ preventScroll: true });
      setThumbnailHeight(valueAt(event.clientX));
    });
    // Suppress the browser's own slider drag while the custom drag is active.
    sizeSlider.addEventListener("mousedown", (event) => {
      if (drag) event.preventDefault();
    });
    sizeSlider.addEventListener("pointermove", (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const value = valueAt(event.clientX);
      if (value !== state.itemHeight) setThumbnailHeight(value);
    });
    const endDrag = () => { drag = null; };
    sizeSlider.addEventListener("pointerup", endDrag);
    sizeSlider.addEventListener("pointercancel", endDrag);
    sizeSlider.addEventListener("lostpointercapture", endDrag);
  }

  function createView(root, kind = "embedded") {
    ensureStyles();
  
    root.className = kind === "floating" ? "cmf-root cmf-fallback" : "cmf-root";
    root.innerHTML = `
      <div class="cmf-toolbar">
        <div class="cmf-toolbar-media-controls">
          <div class="cmf-filter" role="group" aria-label="Media filter">
            <button type="button" data-filter="all" data-filter-label="All media" aria-pressed="true" title="All media" aria-label="All media"><span class="cmf-filter-all-label">All</span><span class="cmf-filter-count">0</span></button>
            <button type="button" data-filter="image" data-filter-label="Images" aria-pressed="false" title="Images" aria-label="Images">${ICONS.image}<span class="cmf-filter-count">0</span></button>
            <button type="button" data-filter="video" data-filter-label="Videos" aria-pressed="false" title="Videos" aria-label="Videos">${ICONS.video}<span class="cmf-filter-count">0</span></button>
            <button type="button" data-filter="audio" data-filter-label="Audio" aria-pressed="false" title="Audio" aria-label="Audio">${ICONS.music}<span class="cmf-filter-count">0</span></button>
          </div>
          <button class="cmf-button cmf-icon-button cmf-batch-mode" type="button"></button>
        </div>
        <div class="cmf-spacer"></div>
        <label class="cmf-size-control" title="Thumbnail size">
          <span>Size</span>
          <input class="cmf-size-slider" type="range" min="${MIN_ITEM_HEIGHT}" max="${MAX_ITEM_HEIGHT}" value="${state.itemHeight}">
        </label>
        <button class="cmf-button cmf-icon-button cmf-clear" type="button" title="Clear" aria-label="Clear">${ICONS.trash}</button>
        <button class="cmf-button cmf-icon-button cmf-collapse" type="button" title="Hide Media Feed" aria-label="Hide Media Feed" hidden>${ICONS.eyeOff}</button>
      </div>
      <div class="cmf-feed-frame">
        <div class="cmf-viewport">
          <div class="cmf-rail"></div>
          <div class="cmf-empty">Generated media will appear here.</div>
        </div>
        <button class="cmf-jump cmf-jump-latest" type="button" data-jump="latest" title="Latest" aria-label="Jump to latest media">${ICONS.chevronLeft}</button>
        <button class="cmf-jump cmf-jump-oldest" type="button" data-jump="oldest" title="Oldest" aria-label="Jump to oldest media">${ICONS.chevronRight}</button>
      </div>
    `;
  
    const view = {
      root,
      viewport: root.querySelector(".cmf-viewport"),
      rail: root.querySelector(".cmf-rail"),
      empty: root.querySelector(".cmf-empty"),
      sizeSlider: root.querySelector(".cmf-size-slider"),
      jumpLatest: root.querySelector(".cmf-jump-latest"),
      jumpOldest: root.querySelector(".cmf-jump-oldest"),
      cards: new Map(),
      cardCache: new Map(),
      workflowScrollPositions: new Map(),
      gaps: new Map(),
      kind,
      lastRange: "",
      entries: [],
      entryIds: new Set(),
    };
    syncBatchModeButton(root.querySelector(".cmf-batch-mode"));
    bindCompactControls(view);
    bindSizeSliderDrag(view);
  
    view.viewport.addEventListener("scroll", () => {
      renderVisibleItems(view);
      updateJumpButtons(view);
    }, { passive: true });
    view.viewport.addEventListener("wheel", (event) => handleFeedWheel(event, view), { passive: false });
    root.querySelector(".cmf-toolbar").addEventListener("wheel", (event) => {
      if (root.dataset.feedStyle === "compact" && root.dataset.collapsed !== "true") {
        handleFeedWheel(event, view, true);
      }
    }, { passive: false });
    view.resizeObserver = new ResizeObserver(() => updateView(view, false));
    view.resizeObserver.observe(view.viewport);
  
    root.querySelectorAll(".cmf-jump").forEach((button) => {
      button.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        scrollFeedToEdge(view, button.dataset.jump);
      });
    });
  
    root.querySelector(".cmf-filter").addEventListener("click", (event) => {
      const button = event.target.closest("button[data-filter]");
      if (!button) return;
  
      state.filter = button.dataset.filter;
      for (const filterButton of root.querySelectorAll("button[data-filter]")) {
        filterButton.setAttribute("aria-pressed", String(filterButton === button));
      }
      updateViews(false);
    });

    root.querySelector(".cmf-batch-mode").addEventListener("click", () => {
      state.batchMode = !state.batchMode;
      try {
        window.localStorage?.setItem(STORAGE_KEYS.batchMode, String(state.batchMode));
      } catch {
        // Keep the in-memory choice when storage is unavailable.
      }
      runtime.transferringThumbnailImages = true;
      try {
        for (const currentView of state.views) {
          for (const card of currentView.cards.values()) destroyCard(card);
          currentView.cards.clear();
          clearCachedCards(currentView);
          for (const gap of currentView.gaps.values()) gap.remove();
          currentView.gaps.clear();
        }
        updateViews(false);
      } finally {
        runtime.transferringThumbnailImages = false;
        trimThumbnailImageCache(context);
      }
      actions.syncViewerItems();
    });
  
    root.querySelector(".cmf-clear").addEventListener("click", () => {
      for (const currentView of state.views) {
        clearCachedCards(currentView);
        currentView.workflowScrollPositions.clear();
      }
      state.items = [];
      state.itemKeys.clear();
      runtime.decodedImageCache.clear();
      runtime.mediaDimensionCache.clear();
      runtime.audioWaveformCache.clear();
      runtime.mediaPreviewCache.clear();
      clearPromptMetadataCache();
      clearSessionItems();
      updateViews(false);
      clearThumbnailImages(context);
    });
  
    view.sizeSlider.addEventListener("input", (event) => {
      setThumbnailHeight(event.target.value);
    });
  
    state.views.add(view);
    updateView(view, false);
    return view;
  }
  
  function applyFallbackPlacement(root) {
    if (!root) return;
    root.dataset.placement = state.placement;
    if (!root.classList?.contains("cmf-fallback")) return;
    root.dataset.orientation = isVerticalPlacement() ? "vertical" : "horizontal";
    // Docked panels resize only from the edge facing the canvas.
    root.dataset.resizeEdges = state.placement === "free"
      ? "top right bottom left"
      : { bottom: "top", top: "bottom", left: "right", right: "left" }[state.placement];
  }
  
  function updateViews(scrollToLatest, prependedCount = 0) {
    for (const view of state.views) updateView(view, scrollToLatest, prependedCount);
  }
  
  function saveWorkflowScrollPositions(tabId) {
    if (!tabId) return;
  
    for (const view of state.views) {
      view.workflowScrollPositions.delete(tabId);
      view.workflowScrollPositions.set(tabId, {
        left: view.viewport.scrollLeft,
        top: view.viewport.scrollTop,
      });
      while (view.workflowScrollPositions.size > WORKFLOW_SCROLL_POSITION_CACHE_SIZE) {
        view.workflowScrollPositions.delete(view.workflowScrollPositions.keys().next().value);
      }
    }
  }
  
  function updateViewsForWorkflowTab(tabId) {
    for (const view of state.views) {
      const savedPosition = tabId ? view.workflowScrollPositions.get(tabId) : null;
      if (savedPosition) {
        view.workflowScrollPositions.delete(tabId);
        view.workflowScrollPositions.set(tabId, savedPosition);
      }
      updateView(view, false, 0, savedPosition || { left: 0, top: 0 });
    }
  }
  
  function applyViewSizing(view) {
    applyFallbackPlacement(view.root);
    view.root.dataset.showFavoriteButton = String(state.showFavoriteButton);
    view.root.dataset.feedStyle = state.feedStyle;
    view.root.dataset.batchDividers = state.batchDividers;
    view.root.dataset.batchMode = String(state.batchMode);
    syncBatchModeButton(view.root.querySelector(".cmf-batch-mode"));
    for (const button of view.root.querySelectorAll("button[data-filter]")) {
      button.setAttribute("aria-pressed", String(button.dataset.filter === state.filter));
    }
    view.root.style.setProperty("--cmf-item-width", `${state.itemWidth}px`);
    view.root.style.setProperty("--cmf-item-height", `${state.itemHeight}px`);
    view.root.style.setProperty("--cmf-panel-height", `${fallbackPanelHeight()}px`);
    view.root.style.setProperty("--cmf-rail-height", `${railHeight()}px`);
    view.root.style.setProperty("--cmf-viewport-height", `${viewportHeight()}px`);
    view.root.style.setProperty("--cmf-card-top-offset", `${feedCardTopOffset()}px`);
    view.sizeSlider.value = String(state.itemHeight);
  }
  
  function handleFeedWheel(event, view, fromToolbar = false) {
    if (runtime.viewer?.root?.dataset.open === "true") return;
    if (["frameless", "compact"].includes(view.root.dataset.feedStyle)) event.stopPropagation();
    if (isVerticalView(view)) {
      // The toolbar is outside the scrolling element, so forward its
      // wheel movement instead of letting it reach the canvas behind the feed.
      if (fromToolbar) {
        event.preventDefault();
        view.viewport.scrollTop += event.deltaY;
      }
      return;
    }
  
    const canScroll = view.viewport.scrollWidth > view.viewport.clientWidth;
    if (!canScroll) return;
  
    const dominantDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    if (Math.abs(dominantDelta) < 1) return;
  
    event.preventDefault();
    view.viewport.scrollLeft += dominantDelta;
    renderVisibleItems(view);
    updateJumpButtons(view);
  }
  
  function feedMaxScroll(view) {
    const vertical = isVerticalView(view);
    return vertical
      ? Math.max(0, view.viewport.scrollHeight - view.viewport.clientHeight)
      : Math.max(0, view.viewport.scrollWidth - view.viewport.clientWidth);
  }
  
  function feedScrollOffset(view) {
    return isVerticalView(view) ? view.viewport.scrollTop : view.viewport.scrollLeft;
  }
  
  function updateJumpButtons(view) {
    const maxScroll = feedMaxScroll(view);
    const scrollOffset = feedScrollOffset(view);
    const atLatest = scrollOffset <= 1;
    const atOldest = scrollOffset >= maxScroll - 1;
  
    view.jumpLatest.hidden = maxScroll <= 1 || atLatest;
    view.jumpOldest.hidden = maxScroll <= 1 || atOldest;
  }
  
  function updateFilterCounts(view) {
    const counts = { all: 0, image: 0, video: 0, audio: 0 };
    for (const item of state.items) {
      if (!itemMatchesMediaScope(item)) continue;
      counts.all++;
      if (counts[item.kind] !== undefined) counts[item.kind]++;
    }
    // A type filter with no matches must remain recoverable via the toolbar.
    view.root.dataset.hasMedia = String(counts.all > 0);
    view.root.dataset.filterEmpty = String(counts.all > 0 && counts[state.filter] === 0);
  
    for (const button of view.root.querySelectorAll("button[data-filter]")) {
      const count = counts[button.dataset.filter] || 0;
      const label = button.dataset.filterLabel || "Media";
      button.querySelector(".cmf-filter-count").textContent = String(count);
      button.title = `${label}: ${count}`;
      button.setAttribute("aria-label", `${label}: ${count}`);
    }
  }
  
  function scrollFeedToEdge(view, edge) {
    const vertical = isVerticalView(view);
    const maxScroll = feedMaxScroll(view);
    const scrollOffset = edge === "oldest" ? maxScroll : 0;
  
    if (vertical) {
      view.viewport.scrollTop = scrollOffset;
    } else {
      view.viewport.scrollLeft = scrollOffset;
    }
    renderVisibleItems(view);
    updateJumpButtons(view);
  }
  
  function updateView(view, scrollToLatest, prependedCount = 0, scrollPosition = null) {
    applyViewSizing(view);
    const items = displayEntries(filteredItems(), state.batchMode);
    view.entries = items;
    view.entryIds = new Set(items.map((item) => item.id));
    const pitch = viewPitch(view);
    const vertical = isVerticalView(view);
  
    if (vertical) {
      // CSS min-height fills the viewport without rounding its height up to an
      // integer clientHeight, which can introduce overflow in a shorter side feed.
      const totalHeight = items.length
        ? feedRailPadding() * 2 + items.length * pitch - ITEM_GAP
        : 0;
      view.rail.style.width = "100%";
      view.rail.style.height = `${totalHeight}px`;
      view.root.dataset.scrollable = String(totalHeight > view.viewport.clientHeight + 1);
    } else {
      const totalWidth = Math.max(view.viewport.clientWidth, horizontalContentWidth(items.length));
      view.rail.style.width = `${totalWidth}px`;
      view.rail.style.height = "";
      view.root.dataset.scrollable = String(totalWidth > view.viewport.clientWidth + 1);
    }
  
    view.empty.style.display = items.length || state.feedStyle !== "default" ? "none" : "grid";
    updateFilterCounts(view);
  
    if (scrollToLatest) {
      view.viewport.scrollLeft = 0;
      view.viewport.scrollTop = 0;
    } else if (scrollPosition) {
      view.viewport.scrollLeft = Math.max(0, Number(scrollPosition.left) || 0);
      view.viewport.scrollTop = Math.max(0, Number(scrollPosition.top) || 0);
    } else if (prependedCount > 0) {
      const prependedDistance = prependedCount * pitch;
      if (vertical) {
        view.viewport.scrollTop += prependedDistance;
      } else {
        view.viewport.scrollLeft += prependedDistance;
      }
    }
    view.lastRange = "";
    renderVisibleItems(view);
    updateJumpButtons(view);
  }
  
  function destroyCard(card) {
    if (!card) return;
    if (card.batch) card.batchRenderRequestId++;
    card.deactivateAudioWaveform?.();
    if (card.disposeMediaPreview) card.disposeMediaPreview();
    else card.deactivateMediaPreview?.();
    card.disposeThumbnailLayout?.();
    card.thumbnailResizeObserver?.disconnect();
    for (const media of card.querySelectorAll("video, audio")) discardStagedMedia(media);
    card.remove();
  }
  
  function discardCachedCard(view, id) {
    const card = view?.cardCache?.get(id);
    if (!card) return;
    view.cardCache.delete(id);
    destroyCard(card);
  }
  
  function clearCachedCards(view) {
    if (!view?.cardCache) return;
    for (const card of view.cardCache.values()) destroyCard(card);
    view.cardCache.clear();
  }
  
  function cacheCard(view, id, card) {
    card.deactivateAudioWaveform?.();
    card.deactivateMediaPreview?.();
    card.thumbnailResizeObserver?.disconnect();
    for (const media of card.querySelectorAll("video, audio")) discardStagedMedia(media);
    card.remove();
    view.cards.delete(id);
  
    if (!view.entryIds.has(id)) {
      destroyCard(card);
      return;
    }
  
    view.cardCache.delete(id);
    view.cardCache.set(id, card);
    while (view.cardCache.size > THUMBNAIL_CARD_CACHE_SIZE) {
      discardCachedCard(view, view.cardCache.keys().next().value);
    }
  }
  
  function takeCachedCard(view, id, entry) {
    const card = view.cardCache.get(id);
    if (!card) return null;
    view.cardCache.delete(id);
    if (card.dataset.entrySignature !== entrySignature(entry)) {
      if (!card.batch || entry.kind !== "batch") {
        destroyCard(card);
        return null;
      }
      card.dataset.entrySignature = entrySignature(entry);
      void updateBatchCard(card, entry);
    }
    if (card.favoriteButton) syncFavoriteButton(card.favoriteButton, entry);
    if (card.thumbnailResizeObserver && card.thumbnailPreview) {
      card.thumbnailResizeObserver.observe(card.thumbnailPreview);
    }
    return card;
  }
  
  function renderVisibleItems(view) {
    const items = view.entries;
    const vertical = isVerticalView(view);
    const viewportSize = vertical ? view.viewport.clientHeight || 1 : view.viewport.clientWidth || 1;
    const scrollOffset = vertical ? view.viewport.scrollTop : view.viewport.scrollLeft;
    const pitch = viewPitch(view);
    const railPadding = feedRailPadding();
    const { start, end } = visibleItemRange({
      itemCount: items.length,
      viewportSize,
      scrollOffset,
      pitch,
      railPadding,
    });
    const rangeKey = `${state.filter}:${state.batchMode}:${vertical ? "vertical" : "horizontal"}:${items.length}:${start}:${end}`;
  
    if (view.lastRange === rangeKey) return;
    view.lastRange = rangeKey;
  
    const visibleIds = new Set();
    const visibleGapIds = new Set();
    for (let index = start; index < end; index++) {
      const item = items[index];
      visibleIds.add(item.id);
  
      let card = view.cards.get(item.id);
      if (card && card.dataset.entrySignature !== entrySignature(item)) {
        if (card.batch && item.kind === "batch") {
          card.dataset.entrySignature = entrySignature(item);
          void updateBatchCard(card, item);
        } else {
          destroyCard(card);
          view.cards.delete(item.id);
          card = null;
        }
      }
      if (!card) {
        card = takeCachedCard(view, item.id, item) || (item.kind === "batch" ? createBatchCard(item) : createCard(item));
        card.dataset.entrySignature = entrySignature(item);
        view.cards.set(item.id, card);
        view.rail.appendChild(card);
        card.activateAudioWaveform?.();
        card.activateMediaPreview?.();
      }
      card.style.transform = vertical
        ? `translateY(${railPadding + index * pitch}px)`
        : `translateX(${railPadding + index * pitch}px)`;
  
      if (index < items.length - 1) {
        visibleGapIds.add(item.id);
        let gap = view.gaps.get(item.id);
        if (!gap) {
          gap = document.createElement("div");
          gap.className = "cmf-feed-gap";
          gap.setAttribute("aria-hidden", "true");
          view.gaps.set(item.id, gap);
          view.rail.appendChild(gap);
        }
        gap.dataset.batchBoundary = String(!state.batchMode && isBatchBoundary(item, items[index + 1]));
        gap.style.width = `${vertical ? state.itemWidth : ITEM_GAP}px`;
        gap.style.height = `${vertical ? ITEM_GAP : state.itemHeight}px`;
        gap.style.transform = vertical
          ? `translateY(${railPadding + index * pitch + state.itemHeight}px)`
          : `translateX(${railPadding + index * pitch + state.itemWidth}px)`;
      }
    }
  
    for (const [id, card] of view.cards) {
      if (visibleIds.has(id)) continue;
      cacheCard(view, id, card);
    }
  
    for (const [id, gap] of view.gaps) {
      if (visibleGapIds.has(id)) continue;
      gap.remove();
      view.gaps.delete(id);
    }
  }
  
  Object.assign(actions, {
    bindCompactControls,
    bindSizeSliderDrag,
    createView,
    isBatchBoundary,
    applyFallbackPlacement,
    updateViews,
    saveWorkflowScrollPositions,
    updateViewsForWorkflowTab,
    applyViewSizing,
    handleFeedWheel,
    feedMaxScroll,
    feedScrollOffset,
    updateJumpButtons,
    updateFilterCounts,
    scrollFeedToEdge,
    updateView,
    destroyCard,
    discardCachedCard,
    clearCachedCards,
    cacheCard,
    takeCachedCard,
    renderVisibleItems,
  });
}
