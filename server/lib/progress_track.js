"use strict";
/*
 * Cumulative progress counters used by taskConditionMet (activity bingo tasks
 * 8310001..8310015 and shared task_type mappings).
 *
 * All values live under state.counters so they persist with the save file.
 */

function counters(s) {
  if (!s || typeof s !== "object") return {};
  if (!s.counters || typeof s.counters !== "object") s.counters = {};
  return s.counters;
}

function bump(s, key, delta) {
  const n = Number(delta) || 0;
  if (!key || !(n > 0)) return 0;
  const c = counters(s);
  c[key] = Math.max(0, (Number(c[key]) || 0) + n);
  return c[key];
}

function value(s, key) {
  return Number(s && s.counters && s.counters[key]) || 0;
}

// Tracks how many units of a specific item id the player has spent/consumed.
function trackItemSpent(s, itemId, count) {
  const id = Number(itemId) || 0;
  const n = Number(count) || 0;
  if (!(id > 0) || !(n > 0)) return;
  const c = counters(s);
  if (!c.itemSpent || typeof c.itemSpent !== "object") c.itemSpent = {};
  const key = String(id);
  c.itemSpent[key] = (Number(c.itemSpent[key]) || 0) + n;
}

function itemSpent(s, itemId) {
  const id = Number(itemId) || 0;
  if (!(id > 0)) return 0;
  const map = s && s.counters && s.counters.itemSpent;
  return (map && Number(map[String(id)])) || 0;
}

function trackSpeedUpMs(s, ms) {
  const n = Math.round(Number(ms) || 0);
  if (n > 0) bump(s, "speedUpMs", n);
}

function trackStaminaSpent(s, cost) {
  const n = Number(cost) || 0;
  if (n > 0) bump(s, "staminaSpent", n);
}

module.exports = {
  counters: counters,
  bump: bump,
  value: value,
  trackItemSpent: trackItemSpent,
  itemSpent: itemSpent,
  trackSpeedUpMs: trackSpeedUpMs,
  trackStaminaSpent: trackStaminaSpent
};
