// Pure HUD logic for the Quest command center: no DOM, no canvas, no three.js.
// Everything here only decides what to SHOW. It never sends commands.
// Rule: a number from a stale or missing topic is never shown as a live value.

export const PALETTE = Object.freeze({
  bg: '#050b12',
  panel: '#0a1722',
  line: '#1d3a4d',
  text: '#d9eef7',
  dim: '#6f8fa3',
  accent: '#3adac5',   // live / normal
  warn: '#ffc34d',     // degraded / low
  crit: '#ff5d5d',     // lost / critical
  none: '#566b78'      // unknown (no data)
});

export const TONE_COLOR = Object.freeze({
  ok: PALETTE.accent, warn: PALETTE.warn, crit: PALETTE.crit, unknown: PALETTE.none
});

// Engineering defaults for display only, not measured or safety limits.
export const BATTERY_WARN_PERCENT = 40;
export const BATTERY_CRIT_PERCENT = 20;

export function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

export function fmt(v, digits = 1, unit = '') {
  return finite(v) ? v.toFixed(digits) + unit : '—';
}

/** Value of a topic only if it exists and is not stale; otherwise null. */
export function liveValue(topics, key) {
  const t = topics && topics[key];
  if (!t || t.stale || t.value === undefined || t.value === null) return null;
  return t.value;
}

export function batteryTone(percent) {
  if (!finite(percent)) return 'unknown';
  if (percent < BATTERY_CRIT_PERCENT) return 'crit';
  if (percent < BATTERY_WARN_PERCENT) return 'warn';
  return 'ok';
}

/** Short human text for the gesture topic (string or object), never throws. */
export function gestureLabel(g) {
  if (g === null || g === undefined) return '—';
  const raw = typeof g === 'object' ? (g.gesture ?? g.name ?? g.label ?? '') : g;
  const s = String(raw).toLowerCase();
  if (s === 'fist') return 'FIST';
  if (s === 'open_palm') return 'PALM';
  if (s === 'other' || s === '') return 'OTHER';
  return s.slice(0, 12).toUpperCase();
}

/**
 * Overall link status shown as the big headline.
 * lost  = no state at all or FC not connected
 * stale = some topic expired
 * live  = every received topic fresh
 * videoFresh=false degrades at most to 'stale'.
 */
export function linkStatus(topics, videoFresh = true) {
  const state = topics && topics.state;
  if (!state || state.value === undefined || state.value === null) {
    return { level: 'lost', tone: 'crit', text: 'NO DATA' };
  }
  if (state.stale) return { level: 'stale', tone: 'crit', text: 'DATA STALE' };
  if (!state.value.connected) return { level: 'lost', tone: 'crit', text: 'FC LINK LOST' };
  const anyStale = Object.values(topics).some(t => t && t.stale);
  if (anyStale) return { level: 'stale', tone: 'warn', text: 'PARTIAL DATA' };
  if (!videoFresh) return { level: 'stale', tone: 'warn', text: 'VIDEO LOST' };
  return { level: 'live', tone: 'ok', text: 'LIVE' };
}

/** Everything the view needs, derived from the raw topics. */
export function buildModel(topics, videoFresh = true) {
  const status = linkStatus(topics, videoFresh);
  const state = liveValue(topics, 'state');
  const battery = liveValue(topics, 'battery');
  const pose = liveValue(topics, 'pose');
  const att = pose && pose.attitude ? pose.attitude : null;
  const percent = battery && finite(battery.percent) ? battery.percent : null;
  const ageRaw = topics && topics.state ? topics.state.age : null;
  return {
    status,
    mode: state && state.mode ? String(state.mode) : '—',
    armed: state ? state.armed === true : null,
    altitude: liveValue(topics, 'altitude'),
    batteryPercent: percent,
    batteryVoltage: battery && finite(battery.voltage) ? battery.voltage : null,
    batteryTone: batteryTone(percent),
    gesture: gestureLabel(liveValue(topics, 'gesture')),
    attitude: att && [att.roll, att.pitch, att.yaw].every(finite) ? att : null,
    heading: att && finite(att.heading) ? att.heading : null,
    position: pose && finite(pose.x) && finite(pose.y) ? { x: pose.x, y: pose.y } : null,
    ageSeconds: finite(ageRaw) ? ageRaw : null
  };
}
