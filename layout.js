// Launcher service order and visibility, shared by the new tab and the options page.
// The saved value is the single source of truth: { order: [ids], hidden: [ids] }.
// Services missing from a saved order (for example, newly added ones) are shown at the end.
(() => {
  'use strict';

  const storageKey = 'launcher:layout';
  const catalog = RelaySites.launcherServices;

  function parse(raw) {
    let saved = null;
    try { saved = JSON.parse(raw); } catch { /* Use the default layout. */ }
    const ids = catalog.map(({ id }) => id);
    const savedOrder = Array.isArray(saved?.order) ? saved.order.filter((id) => ids.includes(id)) : [];
    const order = [...new Set([...savedOrder, ...ids])];
    const hidden = Array.isArray(saved?.hidden) ? ids.filter((id) => saved.hidden.includes(id)) : [];
    // At least one service stays visible, even if storage was edited by hand.
    return { order, hidden: hidden.length < ids.length ? hidden : [] };
  }

  function serialize(layout) {
    return JSON.stringify({ order: layout.order, hidden: layout.hidden });
  }

  function entries(layout) {
    return layout.order.map((id) => ({
      service: catalog.find((candidate) => candidate.id === id),
      hidden: layout.hidden.includes(id),
    }));
  }

  function visibleServices(layout) {
    return entries(layout).filter(({ hidden }) => !hidden).map(({ service }) => service);
  }

  function move(layout, id, index) {
    const order = layout.order.filter((candidate) => candidate !== id);
    if (order.length === layout.order.length) return layout;
    order.splice(Math.max(0, Math.min(index, order.length)), 0, id);
    return { ...layout, order };
  }

  // Alt is labeled Option on a Mac. The shortcut itself is Alt+number everywhere.
  function shortcutLabel(position, platform = globalThis.navigator?.platform || '') {
    return `${/mac/i.test(platform) ? 'Option' : 'Alt'}+${position}`;
  }

  function setHidden(layout, id, hide) {
    const hidden = layout.hidden.filter((candidate) => candidate !== id);
    if (hide) hidden.push(id);
    if (hidden.length >= layout.order.length) return layout;
    return { ...layout, hidden };
  }

  globalThis.RelayLayout = Object.freeze({ storageKey, parse, serialize, entries, visibleServices, move, setHidden, shortcutLabel });
})();
