(() => {
  "use strict";
  const find = id => document.getElementById(id);
  const main = document.querySelector("main");
  const stage = find("deckStage");
  const bar = find("deckBar");
  const dialog = find("deckPicker");
  const ring = find("deckRing");
  const openLink = find("deckLink");
  const hint = find("deckHint");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const effects = find("deckEffects");
  const preferenceKey = "steam-deck-effects";
  let richEffects = false;
  try { richEffects = localStorage.getItem(preferenceKey) === "full"; } catch {}
  const motionOn = () => richEffects && !reduced.matches;
  const AUTO_DELAY = 10_000;
  const autoButton = find("deckAuto");
  const autoFill = find("deckAutoFill");
  const posters = new Map([
    ["overview", { icon: "◈", description: "Профіль і години" }],
    ["leaderboard", { icon: "≋", description: "Рейтинг за часом" }],
    ["history", { icon: "◷", description: "Порівняння років" }],
    ["asf", { icon: "✦", description: "Фарм і збої" }],
  ]);
  const cards = [...main.querySelectorAll("section.card")]
    .filter(card => posters.has(card.getAttribute("aria-labelledby")))
    .map((card, i) => {
      const id = card.getAttribute("aria-labelledby");
      const { icon, description } = posters.get(id);
      card.dataset.deckCard = id;
      const item = document.createElement("button");
      item.type = "button";
      item.className = "deck-option";
      const symbol = document.createElement("span");
      symbol.className = "deck-icon";
      symbol.setAttribute("aria-hidden", "true");
      symbol.textContent = icon;
      const title = document.createElement("strong");
      title.textContent = find(id).textContent;
      item.append(symbol, title);
      item.addEventListener("click", () => {
        if (performance.now() < suppressClickUntil) return;
        closePicker(i);
      });
      ring.append(item);
      return { card, id, item, title: title.textContent, description };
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
  const wrap = i => (i + cards.length) % cards.length;
  const editable = "a,button,input,select,textarea,label,summary,[contenteditable]";
  const route = /^#cards(?:\/([a-z]+))?$/;
  const number = i => String(i + 1).padStart(2, "0");

  let honeycombSize = "";
  function updateHoneycomb() {
    if (stage.dataset.scene !== "overview") return;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    const size = w + "x" + h;
    if (!w || !h || size === honeycombSize) return;
    honeycombSize = size;

    // Apply the falloff to each cell's center, never across its outlines.
    const scale = 58 / 64;
    const cells = [];
    for (let row = 0, y = 18 * scale; y < h + 32; row++, y += 54 * scale) {
      const origin = w / 2 + (row % 2) * 29;
      for (let col = Math.ceil((-28 - origin) / 58); ; col++) {
        const x = origin + col * 58;
        if (x > w + 28) break;
        const radius = Math.hypot((x - w / 2) / (w * .53), (y - h * .47) / (h * .54));
        const fade = Math.max(0, Math.min(1, (radius - .56) / .49));
        const depth = 1 - .48 * Math.max(0, Math.min(1, (y / h - .52) / .48));
        const opacity = (fade * fade * (3 - 2 * fade) * depth).toFixed(3);
        if (Number(opacity)) {
          cells.push(`<use href="#cell" x="${x.toFixed(2)}" y="${y.toFixed(2)}" opacity="${opacity}"/>`);
        }
      }
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs>
      <g id="cell" transform="scale(${scale})" fill="none" stroke="#c5a6f7" stroke-linejoin="round">
        <path d="M0-34.5 30-17.25V17.25L0 34.5-30 17.25v-34.5Z" fill="#a984cb" fill-opacity=".045" stroke-opacity=".22" stroke-width="1.05"/>
        <path d="M0-29.8 25.8-14.9V14.9L0 29.8-25.8 14.9v-29.8Z" stroke-opacity=".13" stroke-width=".85"/>
      </g></defs>${cells.join("")}</svg>`;
    stage.style.setProperty("--overview-honeycomb", `url("data:image/svg+xml,${encodeURIComponent(svg)}")`);
  }

  // The texture is static. Refresh it only when the viewport size changes.
  new ResizeObserver(updateHoneycomb).observe(stage);

  function updateScene() {
    const scene = enabled ? cards[index].id : "";
    const suspended = document.hidden || dialog.open;
    stage.dataset.scene = scene;
    updateHoneycomb();
    stage.toggleAttribute("data-paused", suspended);
  }

  function applyEffects() {
    document.documentElement.classList.toggle("deck-fx", motionOn());
    effects.setAttribute("aria-pressed", String(motionOn()));
    effects.textContent = reduced.matches ? "Ефекти: вимкнені" : motionOn() ? "Ефекти: повні" : "Ефекти: легкі";
    if (!motionOn()) animation?.cancel();
    scheduleAuto();
  }

  function scheduleAuto() {
    updateScene();
    clearTimeout(autoTimer);
    autoProgress?.cancel();
    autoButton.setAttribute("aria-pressed", String(autoPlay));
    const focused = document.activeElement;
    const editing = cards[index].card.contains(focused)
      && focused.matches("input,select,textarea,[contenteditable]");
    if (!enabled || !autoPlay || dialog.open || document.hidden || editing) return;
    if (motionOn() && autoFill.animate) {
      autoProgress = autoFill.animate(
        [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
        { duration: AUTO_DELAY, easing: "linear", fill: "forwards" }
      );
    }
    autoTimer = setTimeout(() => next(1), AUTO_DELAY);
  }

  function show(indexToShow, direction = 0) {
    animation?.cancel();
    const previous = index;
    index = wrap(indexToShow);
    cards.forEach(({ card }, i) => {
      card.toggleAttribute("data-deck-active", i === index);
      if (i === index) card.scrollTop = 0;
    });
    find("deckCount").textContent = number(index) + " / " + number(cards.length - 1);
    find("deckName").textContent = cards[index].title;
    const active = cards[index].card;
    if (active.animate && !reduced.matches && !document.hidden) {
      if (motionOn() && direction) {
        animation = active.animate([
          { transform: "translate3d(" + direction * 6 + "%, 0, 0) scale(1.01)", opacity: .18 },
          { transform: "none", opacity: 1 },
        ], { duration: 390, easing: "cubic-bezier(.18,.78,.23,1)" });
      } else if (!motionOn() && previous !== index) {
        // A single opacity change, with no full-screen sliding layers.
        animation = active.animate(
          [{ opacity: .68 }, { opacity: 1 }],
          { duration: 180, easing: "ease-out" }
        );
      }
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
      const selected = cards.findIndex(card => card.id === match[1]);
      show(selected < 0 ? 0 : selected);
      if (match[1] && selected < 0) updateRoute();
      return;
    }
    if (dialog.open) closePicker();
    enabled = false;
    animation?.cancel();
    document.documentElement.classList.remove("deck-mode");
    bar.hidden = true;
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
    find("deckDescription").textContent = cards[cursor].description;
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
  autoButton.addEventListener("click", () => {
    autoPlay = !autoPlay;
    scheduleAuto();
  });
  effects.addEventListener("click", () => {
    richEffects = !richEffects;
    try { localStorage.setItem(preferenceKey, richEffects ? "full" : "lite"); } catch {}
    applyEffects();
  });
  reduced.addEventListener("change", () => {
    effects.disabled = reduced.matches;
    applyEffects();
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
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    e.preventDefault();
    history.pushState(history.state, "", "#cards/overview");
    syncRoute();
    find("deckBack").focus({ preventScroll: true });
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
  effects.disabled = reduced.matches;
  applyEffects();
  syncRoute();
})();
