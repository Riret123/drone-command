// Mission logic for the Quest simulator: fly through gates in order, then land on the target deck.
// Pure logic (no DOM, no three.js, no network). Reads the simulator state, never commands anything.
// Gate crossing: the drone must pass through the gate plane (either direction) inside its radius.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Landing scoring constants: engineering defaults for a pleasant game, not flight standards.
export const SCORE = Object.freeze({gate: 100, accuracy: 300, softness: 200, time: 300, missPenalty: 50, hardSpeed: 2.5});

export function createMission(def) {
  const gates = def.gates || [];
  const m = {phase: 'idle', gate: 0, t0: 0, time: 0, misses: 0, message: '', result: null, lastTouchdown: 0, prev: null};

  function reset(s) {
    Object.assign(m, {phase: 'idle', gate: 0, t0: 0, time: 0, misses: 0, message: '', result: null, prev: null,
      lastTouchdown: s ? s.touchdowns : 0});
  }
  const target = s => (s.platforms || []).find(p => p.id === 'target') || null;

  function evaluateLanding(s) {
    const td = s.touchdown, p = target(s);
    if (!td || !p) return;
    const on = Math.abs(td.x - p.x) <= p.hx && Math.abs(td.z - p.z) <= p.hz;
    if (!on) {
      m.misses += 1;
      m.message = 'Missed the platform. Take off and land on the lit deck.';
      return;
    }
    const dist = Math.hypot(td.x - p.x, td.z - p.z), maxDist = Math.hypot(p.hx, p.hz);
    const accuracy = clamp(1 - dist / maxDist, 0, 1);
    const softness = clamp(1 - (td.speed - 0.3) / 2.2, 0, 1);
    const timeFrac = clamp((def.par * 2 - m.time) / def.par, 0, 1);
    const score = Math.max(0, gates.length * SCORE.gate + Math.round(accuracy * SCORE.accuracy) +
      Math.round(softness * SCORE.softness) + Math.round(timeFrac * SCORE.time) - m.misses * SCORE.missPenalty);
    const max = gates.length * SCORE.gate + SCORE.accuracy + SCORE.softness + SCORE.time;
    const stars = score >= 0.85 * max ? 3 : score >= 0.6 * max ? 2 : 1;
    m.phase = 'done';
    m.result = {score, max, stars, time: m.time, accuracy, speed: td.speed, hard: td.speed > SCORE.hardSpeed, misses: m.misses};
    m.message = td.speed > SCORE.hardSpeed ? 'Landed, but hard. Gentler next time.' : 'Landed on the platform.';
  }

  function crossGate(prev, cur) {
    const g = gates[m.gate];
    const d0 = (prev[0] - g.x) * g.nx + (prev[2] - g.z) * g.nz;
    const d1 = (cur[0] - g.x) * g.nx + (cur[2] - g.z) * g.nz;
    if (!((d0 < 0 && d1 >= 0) || (d0 > 0 && d1 <= 0))) return;   // either direction counts
    const k = d1 === d0 ? 0 : -d0 / (d1 - d0);
    const px = prev[0] + k * (cur[0] - prev[0]), py = prev[1] + k * (cur[1] - prev[1]), pz = prev[2] + k * (cur[2] - prev[2]);
    const lateral = (px - g.x) * -g.nz + (pz - g.z) * g.nx, vertical = py - g.y;
    if (Math.hypot(lateral, vertical) <= g.r) {
      m.gate += 1;
      if (m.gate >= gates.length) { m.phase = 'landing'; m.message = 'All gates done. Land on the lit platform.'; }
      else m.message = 'Gate ' + m.gate + ' of ' + gates.length + ' done.';
    } else {
      m.message = 'Missed gate ' + (m.gate + 1) + '. Go back through the ring.';
    }
  }

  function update(s) {
    const cur = [s.x, s.y, s.z], prev = m.prev;
    m.prev = cur;
    if (m.phase === 'done' || m.phase === 'failed') return m;
    if (s.crashed) { m.phase = 'failed'; m.message = 'Crashed. Press left Y to restart.'; return m; }
    if (m.phase === 'idle' && s.armed && s.y > 0.4) {
      m.phase = 'run'; m.t0 = s.t; m.message = 'Fly through the glowing rings.';
    }
    if (m.phase === 'run' || m.phase === 'landing') m.time = s.t - m.t0;
    if (m.phase === 'run' && prev) crossGate(prev, cur);
    if (s.touchdowns > m.lastTouchdown) {
      m.lastTouchdown = s.touchdowns;
      if (m.phase === 'landing') evaluateLanding(s);
      else if (m.phase === 'run') m.message = 'Touched down early. ' + (gates.length - m.gate) + ' gate(s) left.';
    }
    return m;
  }

  // Where the player should look/fly next (null when finished).
  function objective(s) {
    if (m.phase === 'run' && gates[m.gate]) return {kind: 'gate', x: gates[m.gate].x, y: gates[m.gate].y, z: gates[m.gate].z};
    if (m.phase === 'landing') { const p = target(s); return p ? {kind: 'platform', x: p.x, y: p.top, z: p.z} : null; }
    if (m.phase === 'idle' && gates[0]) return {kind: 'gate', x: gates[0].x, y: gates[0].y, z: gates[0].z};
    return null;
  }

  function describe(s) {
    const o = objective(s);
    const dist = o ? Math.hypot(o.x - s.x, o.z - s.z) : null;
    const t = m.time;
    const clock = Math.floor(t / 60) + ':' + String(Math.floor(t % 60)).padStart(2, '0');
    const base = {phase: m.phase, gate: m.gate, gates: gates.length, time: t, clock, distance: dist, message: m.message, result: m.result};
    switch (m.phase) {
      case 'idle': return {...base, tone: 'info', headline: 'READY', lines: ['Right A = take off (open palm)', gates.length + ' rings, then land on the platform']};
      case 'run': return {...base, tone: 'info', headline: 'RING ' + Math.min(m.gate + 1, gates.length) + ' / ' + gates.length,
        lines: ['Time ' + clock, dist === null ? '' : Math.round(dist) + ' m to the ring']};
      case 'landing': return {...base, tone: 'warn', headline: 'LAND ON THE PLATFORM', lines: ['Time ' + clock, dist === null ? '' : Math.round(dist) + ' m to the platform',
        'Fly over it, then descend gently (or right B = land)']};
      case 'done': return {...base, tone: 'good', headline: 'COMPLETE', lines: [m.result.score + ' / ' + m.result.max + ' points', 'Time ' + clock + '   Touchdown ' + m.result.speed.toFixed(1) + ' m/s',
        'Left Y = fly again']};
      default: return {...base, tone: 'crit', headline: 'CRASHED', lines: ['Left Y = restart']};
    }
  }

  return {state: m, update, reset, objective, describe};
}
