// Simulation core for the Quest simulator mode. Pure logic: no DOM, no three.js, no network.
// This is a toy model for practising the interface and the gesture flow. It is NOT a
// flight-dynamics model of the real drone and says nothing about how the real drone will fly.
//
// Frame: x east, y up, z south (three.js). Nose points to -z at yaw 0.
// yaw is counter-clockwise seen from above, in radians (three.js rotation.y). Stick right = clockwise = yaw decreases.
// Telemetry produced for the HUD uses MAVLink-style angles: roll positive = right side down,
// pitch positive = nose up, yaw/heading = degrees clockwise from north (-z).

export const CFG = Object.freeze({
  // All numbers below are engineering defaults for a pleasant simulation, not measured.
  maxSpeed: 6.0,        // m/s horizontal at full stick
  maxClimb: 2.5,        // m/s at full throttle stick
  yawRateDeg: 100,      // deg/s at full yaw stick
  velTau: 0.35,         // s, first-order velocity lag
  takeoffAlt: 2.0,      // m, same as flight_cmd_bridge TAKEOFF_ALTITUDE_M
  landSpeed: 0.5,       // m/s
  takeoverStick: 0.15,  // stick deflection that takes manual control from GUIDED
  crashSpeed: 4.5,      // m/s impact speed that counts as a crash
  droneRadius: 0.35,    // m, for obstacle collision
  batteryHoverPctPerMin: 0.6,
  batteryMovePctPerMin: 1.2
});

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const stick = v => clamp(num(v), -1, 1);
const dead = v => (Math.abs(v) < 0.08 ? 0 : v);

export function createSim(options = {}) {
  const s = {
    t: 0,
    x: 0, y: 0, z: 0,            // position, y = height above ground (m)
    vx: 0, vy: 0, vz: 0,
    yaw: 0, pitch: 0, roll: 0,   // radians, three.js-style (see header)
    armed: false,
    mode: 'STABILIZE',           // STABILIZE (disarmed idle), GUIDED, LOITER, LAND, CRASHED
    guided: 'idle',              // idle | takeoff | hold
    targetAlt: 0,
    battery: 100,
    crashed: false,
    impacts: 0,
    lastGesture: null,
    lastCommand: '-',
    lastAck: '-',
    wind: options.wind === undefined ? 0.6 : options.wind,   // m/s peak gust
    speedScale: 1,                    // 0..1 horizontal speed limit (indoor worlds use 0.5)
    bounds: options.bounds || [],     // solid axis-aligned boxes {min:[x,y,z], max:[x,y,z]}
    room: options.room || null,       // {min:[x,z], max:[x,z], ceiling}
    platforms: [],                    // landing decks, see setPlatforms
    touchdowns: 0,                    // counts ground/deck contacts after being airborne
    touchdown: null,                  // last one: {t, speed, x, z}
    air: false                        // true once the drone has been clearly above the ground/deck
  };

  // Landing decks: {id, x, z, hx, hz, top, ax, az, w}. A deck moves as x0 + ax*sin(w*t) (same for z), so a
  // moving deck is a slow back-and-forth rover. The drone can land on the deck and is carried by it.
  function placePlatforms() {
    for (const p of s.platforms) {
      const sn = Math.sin(p.w * s.t), cs = Math.cos(p.w * s.t);
      const nx = p.x0 + p.ax * sn, nz = p.z0 + p.az * sn;
      p.dx = nx - p.x; p.dz = nz - p.z; p.x = nx; p.z = nz;
      p.vx = p.ax * p.w * cs; p.vz = p.az * p.w * cs;
    }
  }
  function setPlatforms(list) {
    s.platforms = (list || []).map(p => ({id: p.id, x: p.x, z: p.z, x0: p.x, z0: p.z, hx: p.hx, hz: p.hz, top: p.top,
      ax: p.ax || 0, az: p.az || 0, w: p.w || 0, dx: 0, dz: 0, vx: 0, vz: 0}));
    placePlatforms();
    for (const p of s.platforms) { p.dx = 0; p.dz = 0; }
  }
  function groundAt(x, z) {
    let g = 0;
    for (const p of s.platforms) if (Math.abs(x - p.x) <= p.hx && Math.abs(z - p.z) <= p.hz) g = Math.max(g, p.top);
    return g;
  }

  function reset() {
    Object.assign(s, {t: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, roll: 0,
      armed: false, mode: 'STABILIZE', guided: 'idle', targetAlt: 0, battery: 100, crashed: false,
      impacts: 0, lastGesture: null, lastCommand: '-', lastAck: '-', touchdowns: 0, touchdown: null, air: false});
    placePlatforms();
    for (const p of s.platforms) { p.dx = 0; p.dz = 0; }
  }

  // Same mapping as flight_cmd_bridge: open_palm -> GUIDED + arm + takeoff 2 m; fist -> land; other -> nothing.
  function command(name) {
    s.lastCommand = String(name);
    if (s.crashed && name !== 'reset') { s.lastAck = name + ':FAIL:crashed (reset first)'; return s.lastAck; }
    switch (name) {
      case 'open_palm': {
        s.mode = 'GUIDED';
        const arm = s.armed ? 'SKIP(already armed)' : 'OK';
        s.armed = true;
        s.guided = 'takeoff';
        s.targetAlt = groundAt(s.x, s.z) + CFG.takeoffAlt;
        s.lastAck = `open_palm:OK:set_mode=OK; arm=${arm}; takeoff=OK`;
        break;
      }
      case 'fist':
        if (!s.armed) { s.lastAck = 'fist:OK:land=SKIP(already disarmed)'; break; }
        s.mode = 'LAND'; s.guided = 'idle';
        s.lastAck = 'fist:OK:land=OK';
        break;
      case 'other':
        s.lastAck = 'other:OK:no-op';
        break;
      case 'arm':
        if (s.crashed) { s.lastAck = 'arm:FAIL'; break; }
        s.armed = true; if (s.mode === 'STABILIZE' || s.mode === 'LAND') s.mode = 'LOITER';
        s.lastAck = 'arm:OK';
        break;
      case 'disarm':
        if (s.y - groundAt(s.x, s.z) > 0.15) { s.lastAck = 'disarm:FAIL:airborne'; break; }
        s.armed = false; s.mode = 'STABILIZE'; s.guided = 'idle';
        s.lastAck = 'disarm:OK';
        break;
      case 'reset':
        reset(); s.lastAck = 'reset:OK';
        break;
      default:
        s.lastAck = String(name) + ':FAIL:unknown';
    }
    return s.lastAck;
  }

  // Gesture input publishes only on change, like gesture_node.
  function setGesture(g) {
    const name = g === 'fist' || g === 'open_palm' ? g : 'other';
    if (name === s.lastGesture) return null;
    s.lastGesture = name;
    return command(name);
  }

  function windVec(t) {
    const w = s.wind;
    return [w * (Math.sin(t * 0.7) * 0.6 + Math.sin(t * 1.9 + 1) * 0.4),
            w * 0.3 * Math.sin(t * 0.5 + 2),
            w * (Math.sin(t * 0.55 + 3) * 0.6 + Math.sin(t * 1.4) * 0.4)];
  }

  function collide(prevX, prevY, prevZ) {
    let hit = false;
    const r = CFG.droneRadius;
    // Room walls and ceiling (inside box).
    if (s.room) {
      const {min, max, ceiling} = s.room;
      if (s.x < min[0] + r) { s.x = min[0] + r; hit = hit || Math.abs(s.vx) > 0; s.vx = Math.max(0, s.vx); }
      if (s.x > max[0] - r) { s.x = max[0] - r; hit = hit || Math.abs(s.vx) > 0; s.vx = Math.min(0, s.vx); }
      if (s.z < min[1] + r) { s.z = min[1] + r; hit = hit || Math.abs(s.vz) > 0; s.vz = Math.max(0, s.vz); }
      if (s.z > max[1] - r) { s.z = max[1] - r; hit = hit || Math.abs(s.vz) > 0; s.vz = Math.min(0, s.vz); }
      if (s.y > ceiling - r) { s.y = ceiling - r; hit = hit || Math.abs(s.vy) > 0; s.vy = Math.min(0, s.vy); }
    }
    for (const b of s.bounds) {
      const inX = s.x > b.min[0] - r && s.x < b.max[0] + r;
      const inY = s.y > b.min[1] - r && s.y < b.max[1] + r;
      const inZ = s.z > b.min[2] - r && s.z < b.max[2] + r;
      if (!(inX && inY && inZ)) continue;
      // Push out along the axis we entered through.
      const wasX = prevX > b.min[0] - r && prevX < b.max[0] + r;
      const wasY = prevY > b.min[1] - r && prevY < b.max[1] + r;
      const wasZ = prevZ > b.min[2] - r && prevZ < b.max[2] + r;
      if (!wasX) { s.x = prevX; s.vx = 0; }
      else if (!wasZ) { s.z = prevZ; s.vz = 0; }
      else if (!wasY) { s.y = prevY; s.vy = 0; }
      else { s.x = prevX; s.z = prevZ; s.y = prevY; s.vx = s.vz = s.vy = 0; }
      hit = true;
    }
    return hit;
  }

  // Decks are solid below their top surface (push out sideways); above the top they are ground.
  function collideDecks() {
    let hit = false;
    const r = CFG.droneRadius;
    for (const p of s.platforms) {
      if (s.y >= p.top - 0.03) continue;
      const ox = p.hx + r - Math.abs(s.x - p.x), oz = p.hz + r - Math.abs(s.z - p.z);
      if (ox <= 0 || oz <= 0) continue;
      if (ox < oz) { s.x += (s.x >= p.x ? 1 : -1) * ox; s.vx = 0; } else { s.z += (s.z >= p.z ? 1 : -1) * oz; s.vz = 0; }
      hit = true;
    }
    return hit;
  }

  // input: {pitch, roll, throttle, yaw} each -1..1; pitch +1 = forward, roll +1 = right,
  // throttle +1 = climb, yaw +1 = turn right (clockwise seen from above).
  function step(dt, input = {}) {
    dt = clamp(num(dt), 0, 0.1);
    if (dt === 0) return s;
    s.t += dt;
    const inp = {pitch: dead(stick(input.pitch)), roll: dead(stick(input.roll)),
                 throttle: dead(stick(input.throttle)), yaw: dead(stick(input.yaw))};
    const active = Math.max(Math.abs(inp.pitch), Math.abs(inp.roll), Math.abs(inp.throttle), Math.abs(inp.yaw)) > CFG.takeoverStick;

    if (s.crashed) { s.vx = s.vy = s.vz = 0; return s; }

    placePlatforms();
    // Carry a drone that sits on a moving deck.
    for (const p of s.platforms) {
      if (Math.abs(s.y - p.top) <= 0.02 && Math.abs(s.x - (p.x - p.dx)) <= p.hx && Math.abs(s.z - (p.z - p.dz)) <= p.hz) { s.x += p.dx; s.z += p.dz; }
    }
    const g0 = groundAt(s.x, s.z);

    let wantF = 0, wantR = 0, wantUp = 0, yawRate = 0;
    if (s.armed) {
      if (s.mode === 'GUIDED' && active) { s.mode = 'LOITER'; s.guided = 'idle'; }   // pilot takes over
      if (s.mode === 'LAND' && inp.throttle > CFG.takeoverStick) { s.mode = 'LOITER'; }
      if (s.mode === 'LOITER' || s.mode === 'STABILIZE') {
        wantF = inp.pitch * CFG.maxSpeed * s.speedScale; wantR = inp.roll * CFG.maxSpeed * s.speedScale;
        wantUp = inp.throttle * CFG.maxClimb; yawRate = inp.yaw * CFG.yawRateDeg * Math.PI / 180;
        if (s.mode === 'STABILIZE') s.mode = 'LOITER';
      } else if (s.mode === 'GUIDED') {
        if (s.guided === 'takeoff') {
          wantUp = clamp((s.targetAlt - s.y) * 1.5, -1, 1.5);
          if (Math.abs(s.targetAlt - s.y) < 0.1) s.guided = 'hold';
        }
      } else if (s.mode === 'LAND') {
        // Like ArduCopter's Land mode the pilot can still nudge position and yaw; throttle is automatic.
        wantF = inp.pitch * CFG.maxSpeed * s.speedScale; wantR = inp.roll * CFG.maxSpeed * s.speedScale;
        yawRate = inp.yaw * CFG.yawRateDeg * Math.PI / 180;
        wantUp = s.y - g0 > 0.02 ? -CFG.landSpeed : 0;
        if (s.y - g0 <= 0.02 && Math.hypot(s.vx, s.vz) < 0.3) { s.armed = false; s.mode = 'STABILIZE'; s.guided = 'idle'; }
      }
    }

    // Body-frame desired velocity -> world frame.
    const fx = -Math.sin(s.yaw), fz = -Math.cos(s.yaw);       // forward
    const rx = Math.cos(s.yaw), rz = -Math.sin(s.yaw);        // right
    const flying = s.armed && (s.y - g0 > 0.02 || wantUp > 0);
    const wind = flying ? windVec(s.t) : [0, 0, 0];
    const dvx = wantF * fx + wantR * rx + wind[0];
    const dvz = wantF * fz + wantR * rz + wind[2];
    const dvy = wantUp + wind[1] * (s.armed ? 1 : 0);
    const k = Math.min(1, dt / CFG.velTau);
    const ax0 = s.vx, az0 = s.vz;
    if (flying || s.y - g0 > 0) {
      s.vx += (dvx - s.vx) * k; s.vz += (dvz - s.vz) * k; s.vy += (dvy - s.vy) * k;
    } else { s.vx = s.vz = s.vy = 0; }
    if (s.armed) s.yaw -= yawRate * dt;   // stick right = clockwise = yaw decreases (yaw is counter-clockwise)

    const px = s.x, py = s.y, pz = s.z;
    s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
    const preVy = s.vy;   // vertical speed before any contact clamps it
    let hit = collide(px, py, pz);
    if (collideDecks()) hit = true;
    const g = groundAt(s.x, s.z);
    if (s.y <= g) {
      const impact = -s.vy;
      if (s.air) { s.touchdowns += 1; s.touchdown = {t: s.t, speed: Math.max(0, impact), x: s.x, z: s.z}; s.air = false; }
      s.y = g;
      if (s.vy < 0) s.vy = 0;
      if (impact > CFG.crashSpeed) hit = true;
      if (!s.armed) { s.vx = s.vz = 0; }
    }
    if (s.y - g > 0.05) s.air = true;
    if (hit) {
      s.impacts += 1;
      const speed = Math.hypot(ax0, preVy, az0);
      if (speed > CFG.crashSpeed) { s.crashed = true; s.armed = false; s.mode = 'CRASHED'; s.vx = s.vy = s.vz = 0; }
    }

    // Visual tilt from acceleration (smoothed).
    const accF = ((s.vx - ax0) * fx + (s.vz - az0) * fz) / dt;
    const accR = ((s.vx - ax0) * rx + (s.vz - az0) * rz) / dt;
    const tp = clamp(Math.atan2(-accF, 9.81) + (-0.05 * (s.vx * fx + s.vz * fz)), -0.5, 0.5);
    const tr = clamp(Math.atan2(accR, 9.81) + 0.04 * (s.vx * rx + s.vz * rz), -0.5, 0.5);
    s.pitch += (tp - s.pitch) * Math.min(1, dt * 6);
    s.roll += (tr - s.roll) * Math.min(1, dt * 6);   // positive = right side down (MAVLink)
    if (!s.armed && s.y - g <= 0.001) { s.pitch *= 0.9; s.roll *= 0.9; }

    // Synthetic battery model.
    if (s.armed && s.y - g > 0.02) {
      const moving = Math.hypot(s.vx, s.vz) > 0.5;
      s.battery = Math.max(0, s.battery - (moving ? CFG.batteryMovePctPerMin : CFG.batteryHoverPctPerMin) * dt / 60);
    }
    return s;
  }

  // Topics in the shape the real HUD consumes (see hud_model.buildModel).
  function topics() {
    const fresh = value => ({value, stale: false, age: 0.05});
    const headingDeg = ((-s.yaw * 180 / Math.PI) % 360 + 360) % 360;
    return {
      state: fresh({mode: s.mode === 'LOITER' ? 'LOITER' : s.mode, armed: s.armed, connected: true}),
      altitude: fresh(s.y),
      battery: fresh({percent: s.battery, voltage: 21 + 4.2 * s.battery / 100}),
      pose: fresh({x: s.x, y: -s.z,
        attitude: {roll: s.roll * 180 / Math.PI, pitch: s.pitch * 180 / Math.PI, yaw: headingDeg, heading: headingDeg}}),
      gesture: fresh(s.lastGesture || 'other')
    };
  }

  return {state: s, step, command, setGesture, reset, topics, setPlatforms, groundAt};
}
