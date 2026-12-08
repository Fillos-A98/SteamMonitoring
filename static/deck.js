(() => {
  "use strict";
  const find = id => document.getElementById(id);
  const main = document.querySelector("main");
  const bar = find("deckBar");
  const dialog = find("deckPicker");
  const ring = find("deckRing");
  const openLink = find("deckLink");
  const hint = find("deckHint");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const AUTO_DELAY = 10_000;
  const autoButton = find("deckAuto");
  const autoFill = find("deckAutoFill");
  const fullscreenToggle = find("deckFullscreen");
  const fullscreenStatus = find("deckFullscreenStatus");
  const root = document.documentElement;
  const icons = ["◈", "≋", "◷", "↗", "◴", "✦"];
  const descriptions = ["Профіль і години", "Рейтинг за часом", "Порівняння років", "XP і ціни наборів", "Час до цілі", "Фарм і збої"];
  const cards = [...main.querySelectorAll("section.card")].map((card, i) => {
    const id = card.getAttribute("aria-labelledby");
    card.dataset.deckCard = id;
    const item = document.createElement("button");
    item.type = "button";
    item.className = "deck-option";
    const symbol = document.createElement("span");
    symbol.className = "deck-icon";
    symbol.setAttribute("aria-hidden", "true");
    symbol.textContent = icons[i];
    const title = document.createElement("strong");
    title.textContent = find(id).textContent;
    item.append(symbol, title);
    item.addEventListener("click", () => {
      if (performance.now() < suppressClickUntil) return;
      closePicker(i);
    });
    ring.append(item);
    return { card, id, item, title: title.textContent };
  });

  let index = 0;
  let cursor = 0;
  let enabled = false;
  let gesture;
  let suppressClickUntil = 0;
  let wheelLockUntil = 0;
  let animation;
  let ringFocus = false;
  let autoPlay = true;
  let autoTimer;
  let autoProgress;
  let fullscreenPending = false;
  let statusTimer;
  const wrap = i => (i + cards.length) % cards.length;
  const editable = "a,button,input,select,textarea,label,summary,[contenteditable]";
  const route = /^#cards(?:\/([a-z]+))?$/;
  const number = i => String(i + 1).padStart(2, "0");

  const fullscreenElement = () => document.fullscreenElement || document.webkitFullscreenElement;

  function syncNative() {
    const active = fullscreenElement() === root;
    fullscreenToggle.setAttribute("aria-pressed", String(active));
    fullscreenToggle.textContent = active ? "↙" : "⛶";
    fullscreenToggle.title = active ? "Вийти з повного екрана" : "Повний екран браузера";
  }

  function showFullscreenFallback() {
    if (!enabled) return;
    clearTimeout(statusTimer);
    fullscreenStatus.textContent = "Постери відкрито. Цей браузер не дозволив приховати свої панелі.";
    fullscreenStatus.hidden = false;
    statusTimer = setTimeout(() => { fullscreenStatus.hidden = true; }, 4200);
  }

  async function enterNative() {
    if (!enabled || fullscreenElement() || fullscreenPending) return;
    const request = document.fullscreenEnabled !== false && typeof root.requestFullscreen === "function"
      ? root.requestFullscreen
      : document.webkitFullscreenEnabled !== false && typeof root.webkitRequestFullscreen === "function"
        ? root.webkitRequestFullscreen : null;
    if (!request) { showFullscreenFallback(); return; }
    fullscreenPending = true;
    try {
      await request.call(root);
    } catch {
      showFullscreenFallback();
    } finally {
      fullscreenPending = false;
      syncNative();
      if (!enabled) void exitNative();
    }
  }

  async function exitNative() {
    if (fullscreenPending || fullscreenElement() !== root) return;
    const exit = document.exitFullscreen || document.webkitExitFullscreen;
    if (!exit) return;
    try { await exit.call(document); } catch { /* Browser controls can also exit fullscreen. */ }
    syncNative();
  }

  function scheduleAuto() {
    clearTimeout(autoTimer);
    autoProgress?.cancel();
    autoButton.setAttribute("aria-pressed", String(autoPlay));
    const focused = document.activeElement;
    const editing = cards[index].card.contains(focused)
      && focused.matches("input,select,textarea,[contenteditable]");
    if (!enabled || !autoPlay || dialog.open || document.hidden || editing) return;
    if (!reduced.matches && autoFill.animate) {
      autoProgress = autoFill.animate(
        [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
        { duration: AUTO_DELAY, easing: "linear", fill: "forwards" }
      );
    }
    autoTimer = setTimeout(() => next(1), AUTO_DELAY);
  }

  function show(indexToShow, direction = 0) {
    animation?.cancel();
    index = wrap(indexToShow);
    cards.forEach(({ card }, i) => {
      card.toggleAttribute("data-deck-active", i === index);
      if (i === index) card.scrollTop = 0;
    });
    find("deckCount").textContent = number(index) + " / " + number(cards.length - 1);
    find("deckName").textContent = cards[index].title;
    if (!reduced.matches && direction && cards[index].card.animate) {
      animation = cards[index].card.animate([
        { transform: "translate3d(" + direction * 6 + "%, 0, 0) scale(1.01)", opacity: .18 },
        { transform: "none", opacity: 1 },
      ], { duration: 390, easing: "cubic-bezier(.18,.78,.23,1)" });
    }
    scheduleAuto();
  }

  function updateRoute() {
    history.replaceState(history.state, "", "#cards/" + cards[index].id);
  }

  function next(direction) {
    if (!enabled) return;
    if (dialog.open) return turnRing(direction);
    show(index + direction, direction);
    updateRoute();
  }

  function syncRoute() {
    const match = route.exec(location.hash);
    if (match) {
      enabled = true;
      document.documentElement.classList.add("deck-mode");
      bar.hidden = false;
      let selected = cards.findIndex(card => card.id === match[1]);
      show(selected < 0 ? 0 : selected);
      return;
    }
    if (dialog.open) closePicker();
    enabled = false;
    animation?.cancel();
    document.documentElement.classList.remove("deck-mode");
    bar.hidden = true;
    clearTimeout(statusTimer);
    fullscreenStatus.hidden = true;
    void exitNative();
    scheduleAuto();
  }

  function setRing(selected) {
    cursor = wrap(selected);
    cards.forEach(({ item }, i) => {
      const delta = wrap(i - cursor);
      const angle = 2 * Math.PI * delta / cards.length;
      const depth = (Math.cos(angle) + 1) / 2;
      item.style.setProperty("--x", (50 + 37 * Math.sin(angle)) + "%");
      item.style.setProperty("--y", (50 + 30 * Math.cos(angle)) + "%");
      item.style.setProperty("--depth", Math.round(1 + 10 * depth));
      item.style.setProperty("--zoom", (.65 + .38 * depth).toFixed(2));
      item.style.setProperty("--opacity", (.49 + .51 * depth).toFixed(2));
      item.setAttribute("aria-current", i === cursor ? "true" : "false");
    });
    find("deckPicked").textContent = cards[cursor].title;
    find("deckDescription").textContent = descriptions[cursor];
  }

  function turnRing(direction) {
    setRing(cursor + direction);
    if (ringFocus) cards[cursor].item.focus({ preventScroll: true });
  }

  function openPicker() {
    if (!enabled || dialog.open) return;
    ringFocus = false;
    setRing(index);
    animation?.cancel();
    document.documentElement.classList.add("deck-picking");
    dialog.showModal();
    scheduleAuto();
    find("deckClose").focus({ preventScroll: true });
  }

  function closePicker(selected) {
    if (!dialog.open) return;
    if (Number.isInteger(selected) && selected !== index) {
      show(selected);
      updateRoute();
    }
    dialog.close();
    document.documentElement.classList.remove("deck-picking");
    hint.focus({ preventScroll: true });
    scheduleAuto();
  }

  find("deckPrev").addEventListener("click", () => next(-1));
  find("deckNext").addEventListener("click", () => next(1));
  find("deckRingPrev").addEventListener("click", () => turnRing(-1));
  find("deckRingNext").addEventListener("click", () => turnRing(1));
  find("deckClose").addEventListener("click", () => closePicker());
  hint.addEventListener("click", openPicker);
  fullscreenToggle.addEventListener("click", () => {
    if (fullscreenElement() === root) void exitNative();
    else void enterNative();
  });
  document.addEventListener("fullscreenchange", syncNative);
  document.addEventListener("webkitfullscreenchange", () => {
    syncNative();
    if (!enabled) void exitNative();
  });
  document.addEventListener("webkitfullscreenerror", showFullscreenFallback);
  autoButton.addEventListener("click", () => {
    autoPlay = !autoPlay;
    scheduleAuto();
  });
  document.addEventListener("visibilitychange", scheduleAuto);
  main.addEventListener("focusin", scheduleAuto);
  main.addEventListener("focusout", () => queueMicrotask(scheduleAuto));
  main.addEventListener("scroll", () => { if (enabled) scheduleAuto(); }, { capture: true, passive: true });
  main.addEventListener("pointerdown", () => { if (enabled) scheduleAuto(); }, { passive: true });
  find("deckBack").addEventListener("click", e => {
    e.preventDefault();
    history.replaceState(history.state, "", location.pathname + location.search);
    syncRoute();
    openLink.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  });
  openLink.addEventListener("click", e => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.button > 0) return;
    e.preventDefault();
    history.pushState(history.state, "", "#cards/overview");
    syncRoute();
    find("deckBack").focus({ preventScroll: true });
    void enterNative();
  });
  main.addEventListener("click", e => {
    if (!enabled || performance.now() < suppressClickUntil
      || !e.target.closest("[data-deck-active]") || e.target.closest(editable)
      || String(window.getSelection()).length) return;
    openPicker();
  });
  dialog.addEventListener("cancel", e => { e.preventDefault(); closePicker(); });
  window.addEventListener("hashchange", syncRoute);
  window.addEventListener("popstate", syncRoute);
  document.addEventListener("keydown", e => {
    if (!enabled || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      if (!dialog.open && e.target.closest(editable) && !bar.contains(e.target)) return;
      e.preventDefault();
      ringFocus = dialog.open && ring.contains(document.activeElement);
      next(e.key === "ArrowLeft" ? -1 : 1);
    }
  });
  ring.addEventListener("wheel", e => {
    if (!dialog.open) return;
    e.preventDefault();
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (Math.abs(delta) < 12 || performance.now() < wheelLockUntil) return;
    wheelLockUntil = performance.now() + 320;
    turnRing(delta < 0 ? -1 : 1);
  }, { passive: false });

  for (const surface of [main, ring]) {
    surface.addEventListener("pointerdown", e => {
      if (!enabled || !e.isPrimary || e.button !== 0 || (surface === main && e.target.closest(editable))) return;
      gesture = { id: e.pointerId, x: e.clientX, y: e.clientY, surface };
    });
    surface.addEventListener("pointercancel", () => { gesture = null; });
    surface.addEventListener("pointerup", e => {
      if (gesture?.id !== e.pointerId || gesture.surface !== surface) return;
      const dx = e.clientX - gesture.x;
      const dy = e.clientY - gesture.y;
      gesture = null;
      if (Math.abs(dx) < 42 || Math.abs(dx) < Math.abs(dy) * 1.25) return;
      suppressClickUntil = performance.now() + 340;
      next(dx < 0 ? 1 : -1);
    });
  }
  syncRoute();
})();
