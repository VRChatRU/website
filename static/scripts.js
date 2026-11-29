(() => {
  'use strict';

  const feed = document.getElementById('event-feed').href;
  const list = document.getElementById('event-list');
  const strip = document.querySelector('.event-strip');
  const agenda = document.querySelector('.agenda');
  const status = document.getElementById('event-status');
  const template = document.getElementById('event-template');
  const empty = document.querySelector('.agenda-empty');
  const message = document.querySelector('.agenda-empty-text');
  const controls = document.querySelector('.agenda-controls');
  const previous = document.querySelector('.events-previous');
  const next = document.querySelector('.events-next');

  const day = new Intl.DateTimeFormat('ru-RU', { day: 'numeric' });
  const weekday = new Intl.DateTimeFormat('ru-RU', { weekday: 'short' });
  const fullDate = new Intl.DateTimeFormat('ru-RU', { dateStyle: 'full' });
  const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
  const durationUnits = { day: 86400, hour: 3600, minute: 60, second: 1 };
  const durationFormats = new Map();

  let schedule = [];
  let visible = [];
  let firstIndex = -1, lastIndex = -1;
  let cardStep = 0;
  let cardGap = 0;
  let activeEvent = null;
  let shownPopover = null;
  let loaded = false;
  let boundaryTimer;
  let viewportFrame;
  const before = document.createElement('li');
  const after = document.createElement('li');
  for (const spacer of [before, after]) {
    spacer.className = 'event-spacer';
    spacer.setAttribute('aria-hidden', 'true');
  }

  // Observe the text itself as well as its box so font swaps are detected.
  const nameObserver = new ResizeObserver(entries => {
    const names = new Set(entries.map(({ target }) => target.closest('.event-name')));
    const measurements = Array.from(names, name => {
      const overflow = name.firstElementChild.offsetWidth - name.clientWidth;
      return { name, overflow, direction: name.matches(':dir(rtl)') ? 1 : -1 };
    });
    for (const { name, overflow, direction } of measurements) {
      const clipped = overflow > 1;
      name.toggleAttribute('data-overflow', clipped);
      name.closest('.event-card').querySelector('.event-full-name').hidden = !clipped;
      if (!clipped) continue;
      const distance = overflow + 16;
      name.style.setProperty('--name-distance', `${direction * distance}px`);
      name.style.setProperty('--name-duration', `${Math.max(4, Math.min(20, distance / 28 + 2))}s`);
    }
  });

  function report(text, showRecovery = false) {
    if (status.textContent !== text) status.textContent = text;
    empty.hidden = !showRecovery;
    if (showRecovery) message.textContent = text;
  }

  function formatDuration(remaining) {
    const parts = [];
    for (const [unit, seconds] of Object.entries(durationUnits)) {
      const count = Math.floor(remaining / seconds);
      remaining %= seconds;
      if (!count) continue;
      if (!durationFormats.has(unit)) {
        durationFormats.set(unit, new Intl.NumberFormat('ru-RU', { style: 'unit', unit, unitDisplay: 'long' }));
      }
      parts.push(durationFormats.get(unit).format(count));
    }
    return parts.join(' ');
  }

  function parseEvent(row) {
    if (!row || typeof row.name !== 'string' || !Number.isSafeInteger(row.time) || !Number.isSafeInteger(row.end)) return null;
    const name = row.name.trim();
    const start = new Date(row.time * 1000);
    const end = new Date(row.end * 1000);
    if (!name || !(start < end)) return null;
    return {
      start, end, name,
      description: typeof row.desc === 'string' ? row.desc.trim() : '',
    };
  }

  function makeRow(event) {
    const row = template.content.firstElementChild.cloneNode(true);
    const card = row.firstElementChild;
    const summary = card.querySelector('summary');
    const overlay = card.querySelector('.event-body');
    const name = card.querySelector('.event-name');
    const date = card.querySelector('.event-date');
    const start = card.querySelector('.event-start');
    const duration = card.querySelector('.event-duration');
    const description = card.querySelector('.event-description');

    name.firstElementChild.textContent = name.title = event.name;
    overlay.setAttribute('aria-label', `Описание события ${event.name}`);
    overlay.querySelector('.event-full-name').textContent = event.name;
    date.dateTime = start.dateTime = event.start.toISOString();
    date.setAttribute('aria-label', fullDate.format(event.start));
    date.querySelector('.event-day').textContent = day.format(event.start);
    date.querySelector('.event-weekday').textContent = weekday.format(event.start).replace('.', '');
    start.textContent = clock.format(event.start);
    const seconds = (event.end - event.start) / 1000;
    duration.setAttribute('datetime', `PT${seconds}S`);
    duration.textContent = formatDuration(seconds);
    description.hidden = !event.description;
    description.textContent = event.description;
    return { event, row, card, summary, overlay, name, live: card.querySelector('.event-live') };
  }

  function hidePopover() {
    const overlay = shownPopover;
    shownPopover = null;
    if (overlay?.matches(':popover-open')) overlay.hidePopover();
  }

  function positionPopover() {
    const item = activeEvent?.item;
    if (!item || typeof item.overlay.showPopover !== 'function') return;
    const { summary, overlay } = item;
    // Leave native light-dismiss intact until its toggle event arrives.
    const isOpen = overlay.matches(':popover-open');
    if (overlay === shownPopover && !isOpen) return;
    const anchor = summary.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    if (anchor.right <= viewport.left || anchor.left >= viewport.right) {
      hidePopover();
      return;
    }
    const width = Math.min(Math.max(anchor.width, 288), window.innerWidth - 24);
    const left = Math.max(12, Math.min(anchor.left, window.innerWidth - width - 12));
    overlay.style.width = `${width}px`;
    overlay.style.left = `${left}px`;
    overlay.style.bottom = `${window.innerHeight - anchor.top + 8}px`;
    overlay.style.maxHeight = `${Math.max(44, anchor.top - 20)}px`;
    if (!isOpen) overlay.showPopover({ source: summary });
    shownPopover = overlay;
  }

  function select(event) {
    if (event !== activeEvent) {
      hidePopover();
      if (activeEvent?.item) activeEvent.item.card.open = false;
      activeEvent = event;
      if (activeEvent?.item) activeEvent.item.card.open = true;
    }
    positionPopover();
  }

  list.addEventListener('toggle', event => {
    const target = event.target;
    if (!target.isConnected) return;
    if (target === shownPopover && event.newState === 'closed' && !target.matches(':popover-open')) {
      select(null);
      return;
    }
    if (!target.matches('.event-card')) return;
    if (target.open && target !== activeEvent?.item?.card) {
      const item = visible.find(({ card }) => card === target);
      if (item) select(item.event);
    } else if (!target.open && target === activeEvent?.item?.card) {
      select(null);
    }
  }, true);

  list.addEventListener('click', event => {
    const close = event.target.closest('.event-close');
    if (!close) return;
    const summary = close.closest('.event-card').querySelector('summary');
    select(null);
    summary.focus({ preventScroll: true });
  });

  function renderWindow(now = Date.now()) {
    const large = schedule.length > 50;
    const offset = large ? Math.max(0, Math.min(list.scrollLeft, (schedule.length - 1) * cardStep)) : 0;
    const first = large ? Math.max(0, Math.floor(offset / cardStep) - 4) : 0;
    const last = large ? Math.min(schedule.length, Math.ceil((offset + list.clientWidth) / cardStep) + 4) : schedule.length;
    if (first === firstIndex && last === lastIndex) return;
    firstIndex = first;
    lastIndex = last;

    const items = schedule.slice(first, last);
    const keep = new Set(items);
    const discarded = visible.filter(item => !keep.has(item.event));
    if (discarded.some(item => item.row.contains(document.activeElement))) agenda.focus({ preventScroll: true });
    if (discarded.some(item => item.overlay === shownPopover)) hidePopover();
    for (const item of discarded) {
      nameObserver.unobserve(item.name);
      nameObserver.unobserve(item.name.firstElementChild);
      item.row.remove();
      item.event.item = null;
    }

    const nodes = [];
    if (large && first) {
      before.style.flexBasis = `${first * cardStep}px`;
      nodes.push(before);
    } else before.remove();
    const added = [];
    visible = items.map(event => {
      if (event.item) return event.item;
      const item = event.item = makeRow(event);
      added.push(item);
      return item;
    });
    for (const [index, item] of visible.entries()) {
      item.row.classList.toggle('is-last', first + index === schedule.length - 1);
      if (large) {
        item.row.setAttribute('aria-posinset', first + index + 1);
        item.row.setAttribute('aria-setsize', schedule.length);
      } else if (item.row.hasAttribute('aria-posinset')) {
        item.row.removeAttribute('aria-posinset');
        item.row.removeAttribute('aria-setsize');
      }
      item.live.hidden = item.event.start > now;
      item.card.open = item.event === activeEvent;
      nodes.push(item.row);
    }
    if (large && last < schedule.length) {
      after.style.flexBasis = `${(schedule.length - last) * cardStep - cardGap}px`;
      nodes.push(after);
    } else after.remove();
    let anchor = null;
    for (let index = nodes.length - 1; index >= 0; index--) {
      const node = nodes[index];
      if (node.parentNode !== list || node.nextSibling !== anchor) list.insertBefore(node, anchor);
      anchor = node;
    }
    for (const item of added) {
      nameObserver.observe(item.name);
      nameObserver.observe(item.name.firstElementChild);
    }
  }

  function updateViewport() {
    if (!loaded) return;
    renderWindow();
    const left = list.scrollLeft;
    const right = list.scrollWidth - list.clientWidth - left;
    const canGoLeft = left > 1;
    const canGoRight = right > 1;
    if ((document.activeElement === previous && !canGoLeft) || (document.activeElement === next && !canGoRight)) {
      const other = canGoLeft ? previous : canGoRight ? next : null;
      if (other) other.disabled = false;
      (other || agenda).focus({ preventScroll: true });
    }
    controls.hidden = !canGoLeft && !canGoRight;
    previous.disabled = !canGoLeft;
    next.disabled = !canGoRight;
    strip.toggleAttribute('data-more-left', canGoLeft);
    strip.toggleAttribute('data-more-right', canGoRight);
    positionPopover();
  }

  function queueViewport() {
    if (viewportFrame) return;
    viewportFrame = requestAnimationFrame(() => {
      viewportFrame = 0;
      updateViewport();
    });
  }

  function resize() {
    const rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const style = getComputedStyle(list);
    const step = parseFloat(style.getPropertyValue('--event-step')) * rootFontSize;
    const gap = parseFloat(style.getPropertyValue('--event-gap')) * rootFontSize;
    if (step !== cardStep || gap !== cardGap) {
      cardStep = step;
      cardGap = gap;
      firstIndex = -1;
    }
    queueViewport();
  }

  list.addEventListener('scroll', queueViewport, { passive: true });
  // Native horizontal trackpad gestures and pinch zoom keep their defaults.
  list.addEventListener('wheel', event => {
    if (event.ctrlKey || event.target.closest('.event-body') || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? list.clientWidth : 1;
    const delta = event.deltaY * scale;
    if ((delta > 0 && !next.disabled) || (delta < 0 && !previous.disabled)) {
      event.preventDefault();
      list.scrollLeft += delta;
    }
  }, { passive: false });

  for (const [button, direction] of [[previous, -1], [next, 1]]) {
    button.addEventListener('click', () => {
      list.scrollBy({ left: direction * list.clientWidth * .8, behavior: 'auto' });
    });
  }
  window.addEventListener('resize', resize);
  window.addEventListener('scroll', queueViewport, { passive: true });
  agenda.addEventListener('scroll', queueViewport, { passive: true });
  new ResizeObserver(resize).observe(list);

  function render() {
    const now = Date.now();
    let nextChange = Infinity;
    schedule = schedule.filter(event => event.end > now);
    if (activeEvent?.end <= now) select(null);
    for (const event of schedule) {
      const boundary = event.start > now ? event.start : event.end;
      nextChange = Math.min(nextChange, boundary.getTime());
    }
    firstIndex = -1;
    updateViewport();
    report(schedule.length
      ? `Время в твоём часовом поясе (${clock.resolvedOptions().timeZone})`
      : 'Новых встреч пока не объявлено.', !schedule.length);
    clearTimeout(boundaryTimer);
    if (Number.isFinite(nextChange)) boundaryTimer = setTimeout(render, Math.min(nextChange - now + 1, 2147483647));
  }

  async function load() {
    list.setAttribute('aria-busy', 'true');
    report('Загружаем расписание…');
    try {
      const response = await fetch(feed, { signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Schedule unavailable');
      const data = await response.json();
      if (!Array.isArray(data)) throw new Error('Invalid schedule');
      schedule = data.map(parseEvent).filter(Boolean).sort((a, b) => a.start - b.start);
      if (data.length && !schedule.length) throw new Error('No valid events');
      list.removeAttribute('aria-busy');
      loaded = true;
      resize();
      render();
    } catch {
      list.removeAttribute('aria-busy');
      report('Расписание не загрузилось.', true);
    }
  }

  window.addEventListener('pageshow', event => {
    if (event.persisted && loaded) render();
  });
  load();
})();

(() => {
  const background = document.querySelector('.agenda-world');
  const wheel = document.querySelector('.wheel-mount');
  const dial = wheel.querySelector('.wheel');
  const reticle = wheel.querySelector('.reticle');
  const frame = dial.viewBox.baseVal;
  const travel = dial.querySelector('.well').r.baseVal.value * .75;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const finePointer = matchMedia('(any-hover: hover) and (any-pointer: fine)');
  const parallaxRange = 12;
  const dragThreshold = 8;
  let latestPointer;
  let pendingFrame = 0;
  let touch;
  let activeSector;
  let suppressTouchClick = false;

  function paintMotion() {
    pendingFrame = 0;
    const { clientX, clientY, pointerType, target } = latestPointer;
    latestPointer = null;

    paintReticle(clientX, clientY, target);
    if (pointerType !== 'mouse') return;
    const backgroundX = (clientX / innerWidth - .5) * parallaxRange;
    const backgroundY = (clientY / innerHeight - .5) * parallaxRange;
    background.style.transform = `translate3d(${backgroundX}px, ${backgroundY}px, 0)`;
  }

  function paintReticle(clientX, clientY, target) {
    const bounds = wheel.contains(target) ? dial.getBoundingClientRect() : null;
    if (!bounds?.width) {
      resetReticle();
      return;
    }

    const units = frame.width / bounds.width;
    const x = (clientX - bounds.left) * units + frame.x;
    const y = (clientY - bounds.top) * units + frame.y;
    const distance = Math.hypot(x, y);
    if (distance > frame.width / 2) {
      resetReticle();
      return;
    }

    const scale = travel / Math.max(travel, distance);
    reticle.style.transform = `translate(${x * scale}px, ${y * scale}px)`;
    reticle.toggleAttribute('data-tracking', true);
  }

  function resetReticle() {
    if (!reticle.hasAttribute('data-tracking')) return;
    reticle.removeAttribute('data-tracking');
    reticle.style.removeProperty('transform');
  }

  function trackPointer(event) {
    if (event.pointerType === 'touch') {
      trackWheelTouch(event);
      return;
    }
    if (touch || !finePointer.matches || event.pointerType !== 'mouse') return;
    queueMotion(event);
  }

  function queueMotion(event) {
    if (reducedMotion.matches) return;
    latestPointer = event;
    if (!pendingFrame) pendingFrame = requestAnimationFrame(paintMotion);
  }

  function resetMotion() {
    cancelAnimationFrame(pendingFrame);
    pendingFrame = 0;
    latestPointer = null;
    resetReticle();
    background.style.removeProperty('transform');
  }

  function highlightSector(sector) {
    if (sector === activeSector) return;
    activeSector?.removeAttribute('data-touch-active');
    activeSector = sector;
    activeSector?.setAttribute('data-touch-active', '');
  }

  function endWheelTouch(suppressClick) {
    if (touch) resetMotion();
    touch = undefined;
    suppressTouchClick = suppressClick;
    highlightSector(null);
  }

  function startWheelTouch(event) {
    if (event.pointerType !== 'mouse') resetMotion();
    if (event.pointerType === 'touch' && !event.isPrimary) {
      if (touch) endWheelTouch(true);
      return;
    }
    endWheelTouch(false);
    if (event.pointerType === 'touch' && wheel.contains(event.target)) {
      touch = { id: event.pointerId, x: event.clientX, y: event.clientY, dragging: false };
      highlightSector(event.target.closest('.sector'));
      queueMotion(event);
    }
  }

  function trackWheelTouch(event) {
    if (touch?.id !== event.pointerId) return;
    queueMotion(event);
    if (!touch.dragging) {
      const distance = Math.hypot(event.clientX - touch.x, event.clientY - touch.y);
      if (distance < dragThreshold) return;
      touch.dragging = true;
    }
    // Touch captures the pointer on the initial link. Hit-test the finger's actual position.
    const sector = document.elementFromPoint(event.clientX, event.clientY)?.closest('.sector');
    highlightSector(sector && wheel.contains(sector) ? sector : null);
  }

  function finishWheelTouch(event) {
    if (touch?.id !== event.pointerId) return;
    const distance = Math.hypot(event.clientX - touch.x, event.clientY - touch.y);
    endWheelTouch(touch.dragging || event.type === 'pointercancel' || distance >= dragThreshold);
  }

  wheel.addEventListener('click', event => {
    if (!suppressTouchClick || event.detail === 0) return;
    // A swipe may synthesize a click on the first link. Keep genuine taps and keyboard activation native.
    event.preventDefault();
    suppressTouchClick = false;
  }, true);
  window.addEventListener('pointermove', trackPointer, { passive: true });
  window.addEventListener('pointerdown', startWheelTouch, { passive: true });
  window.addEventListener('pointerup', finishWheelTouch, { passive: true });
  window.addEventListener('pointercancel', finishWheelTouch, { passive: true });
  window.addEventListener('pointercancel', resetMotion);
  window.addEventListener('blur', () => {
    resetMotion();
    if (touch) endWheelTouch(true);
  });
  document.documentElement.addEventListener('pointerleave', resetMotion);
  reducedMotion.addEventListener('change', resetMotion);
  finePointer.addEventListener('change', resetMotion);
})();
