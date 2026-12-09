// Visual layer for the Quest command center (display only; never sends commands).
// Style: dark, one accent, thin lines, lots of empty space.
// All geometry is procedural (no external models). Text is large for reading at ~2 m in VR.
import {PALETTE, TONE_COLOR, fmt} from './hud_model.mjs';

const TAU = Math.PI * 2;

/** Hologram of the drone: wireframe quad, rotor discs, scan ring, base and beam. */
export function buildHologram(T) {
  const group = new T.Group();
  const lineMat = new T.LineBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.9});
  const dimMat = new T.LineBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.35});
  const body = new T.Group();
  group.add(body);

  // Frame: two crossed arms and a small body box, as edges only.
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const arm = new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(0.78, 0.03, 0.05)), lineMat);
    arm.rotation.y = a;
    body.add(arm);
  }
  body.add(new T.LineSegments(new T.EdgesGeometry(new T.BoxGeometry(0.22, 0.07, 0.3)), lineMat));
  // Direction marker: a nose triangle so heading is readable.
  const nose = new T.Mesh(new T.ConeGeometry(0.035, 0.1, 3), new T.MeshBasicMaterial({color: 0xffffff}));
  nose.rotation.x = -Math.PI / 2;
  nose.position.set(0, 0.0, -0.22);
  body.add(nose);

  const rotors = [];
  for (const x of [-0.27, 0.27]) for (const z of [-0.27, 0.27]) {
    const r = new T.Mesh(new T.RingGeometry(0.1, 0.13, 32),
      new T.MeshBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.45, side: T.DoubleSide}));
    r.rotation.x = -Math.PI / 2;
    r.position.set(x, 0.03, z);
    body.add(r);
    rotors.push(r);
  }

  // Ground reference: base ring, fixed in the room (does not tilt with the drone).
  const base = new T.Mesh(new T.RingGeometry(0.52, 0.54, 64),
    new T.MeshBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.5, side: T.DoubleSide}));
  base.rotation.x = -Math.PI / 2;
  base.position.y = -0.55;
  group.add(base);
  const scan = new T.Mesh(new T.RingGeometry(0.3, 0.32, 64),
    new T.MeshBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.5, side: T.DoubleSide}));
  scan.rotation.x = -Math.PI / 2;
  group.add(scan);
  const beam = new T.Line(new T.BufferGeometry().setFromPoints([new T.Vector3(0, -0.55, 0), new T.Vector3(0, 0, 0)]), dimMat);
  group.add(beam);

  const materials = [lineMat, dimMat, ...rotors.map(r => r.material), base.material, scan.material];
  let phase = 0;
  return {
    group,
    // att: {roll,pitch,yaw} in degrees or null; tone: ok|warn|crit|unknown; seconds: animation clock.
    update(att, tone, seconds, altitudeM) {
      const color = new T.Color(TONE_COLOR[tone] || TONE_COLOR.unknown);
      for (const m of materials) m.color.copy(color);
      if (att) {
        body.visible = true;
        // MAVLink-style angles: pitch + = nose up, roll + = right side down, yaw = clockwise from north.
        // (Convention of the REAL attitude topic is not verified on hardware.)
        body.rotation.set(att.pitch * Math.PI / 180, -att.yaw * Math.PI / 180, -att.roll * Math.PI / 180, 'YXZ');
        const h = Math.max(0, Math.min(5, Number.isFinite(altitudeM) ? altitudeM : 0));
        body.position.y = -0.55 + 0.12 + Math.min(0.55, h * 0.18);
        beam.geometry.setFromPoints([new T.Vector3(0, -0.55, 0), new T.Vector3(0, body.position.y, 0)]);
      } else {
        // No attitude: do not pretend. Hide the body, keep only the dim base so the panel does not look alive.
        body.visible = false;
        beam.geometry.setFromPoints([new T.Vector3(0, -0.55, 0), new T.Vector3(0, -0.55, 0)]);
      }
      phase = seconds;
      for (const r of rotors) r.rotation.z = phase * (tone === 'unknown' ? 0 : 8);
      // Scan ring sweeps up and fades; slows and stops when there is no live data.
      const live = tone === 'ok' || tone === 'warn';
      const k = live ? (phase * 0.5) % 1 : 0;
      scan.position.y = -0.55 + k * 0.7;
      scan.material.opacity = live ? 0.5 * (1 - k) : 0.1;
      // Critical state pulses the whole hologram (slow, low amplitude: comfort over drama).
      const pulse = tone === 'crit' ? 0.65 + 0.25 * Math.sin(phase * 3) : 0.9;
      lineMat.opacity = pulse;
    }
  };
}

// ---- 2D HUD panel (1024 x 1024 canvas texture) ----

function text(c, s, x, y, size, color, align = 'left', weight = '500') {
  c.font = `${weight} ${size}px system-ui, sans-serif`;
  c.fillStyle = color;
  c.textAlign = align;
  c.fillText(s, x, y);
}

function arcGauge(c, cx, cy, r, frac, color, bg) {
  const start = Math.PI * 0.75, span = Math.PI * 1.5;
  c.lineWidth = 14; c.lineCap = 'round';
  c.strokeStyle = bg; c.beginPath(); c.arc(cx, cy, r, start, start + span); c.stroke();
  if (frac > 0) {
    c.strokeStyle = color; c.beginPath(); c.arc(cx, cy, r, start, start + span * Math.min(1, frac)); c.stroke();
  }
}

/** Draw the HUD from the model of hud_model.buildModel. seconds is an animation clock. */
export function drawHud(c, W, H, m, extra, seconds) {
  c.clearRect(0, 0, W, H);
  c.fillStyle = 'rgba(5,11,18,0.82)';
  c.fillRect(0, 0, W, H);
  c.strokeStyle = PALETTE.line; c.lineWidth = 2;
  c.strokeRect(8, 8, W - 16, H - 16);

  const tone = m.status.tone;
  const statusColor = TONE_COLOR[tone];
  // Headline: always visible, large; it decides whether the numbers below can be trusted.
  text(c, m.status.text, 40, 96, 72, statusColor, 'left', '700');
  text(c, m.ageSeconds === null ? 'age —' : 'age ' + fmt(m.ageSeconds, 1, ' s'), W - 40, 96, 34, PALETTE.dim, 'right');
  if (extra.badge) text(c, extra.badge, W - 40, 56, 26, PALETTE.warn, 'right', '700');
  c.strokeStyle = statusColor; c.lineWidth = 3;
  c.beginPath(); c.moveTo(40, 120); c.lineTo(W - 40, 120); c.stroke();

  const dead = m.status.level !== 'live';
  const valueColor = dead ? PALETTE.none : PALETTE.text;

  // Mode and armed
  text(c, 'MODE', 40, 190, 28, PALETTE.dim);
  text(c, m.mode, 40, 250, 64, valueColor, 'left', '700');
  text(c, dead || m.armed === null ? 'ARMED ?' : m.armed ? 'ARMED' : 'DISARMED', 40, 300, 34, !dead && m.armed ? PALETTE.warn : PALETTE.dim, 'left', '700');

  // Altitude
  text(c, 'ALT', 380, 190, 28, PALETTE.dim);
  text(c, m.altitude === null ? '—' : fmt(m.altitude, 1), 380, 270, 88, valueColor, 'left', '700');
  if (m.altitude !== null) text(c, 'm', 380 + 190, 270, 34, PALETTE.dim);

  // Battery gauge
  const bc = TONE_COLOR[m.batteryTone];
  arcGauge(c, 830, 260, 100, (m.batteryPercent ?? 0) / 100, bc, PALETTE.line);
  text(c, m.batteryPercent === null ? '—' : String(Math.round(m.batteryPercent)), 830, 275, 64, valueColor, 'center', '700');
  text(c, m.batteryVoltage === null ? '— V' : fmt(m.batteryVoltage, 1, ' V'), 830, 385, 32, PALETTE.dim, 'center');

  // Heading tape (compass)
  const tapeY = 470;
  c.strokeStyle = PALETTE.line; c.lineWidth = 2;
  c.beginPath(); c.moveTo(40, tapeY + 40); c.lineTo(W - 40, tapeY + 40); c.stroke();
  if (m.heading !== null && !dead) {
    for (let d = -60; d <= 60; d += 15) {
      const x = W / 2 + d * 6;
      const deg = (Math.round(m.heading / 15) * 15 + d + 360) % 360;
      const off = (Math.round(m.heading / 15) * 15 - m.heading) * 6;
      c.strokeStyle = PALETTE.dim; c.beginPath(); c.moveTo(x + off, tapeY + 40); c.lineTo(x + off, tapeY + 24); c.stroke();
      if (deg % 45 === 0) text(c, String(deg), x + off, tapeY + 10, 26, PALETTE.dim, 'center');
    }
    c.fillStyle = PALETTE.accent;
    c.beginPath(); c.moveTo(W / 2, tapeY + 48); c.lineTo(W / 2 - 10, tapeY + 66); c.lineTo(W / 2 + 10, tapeY + 66); c.fill();
    text(c, 'HDG ' + Math.round(m.heading) + '°', W / 2, tapeY + 100, 30, PALETTE.text, 'center');
  } else {
    text(c, 'HDG —', W / 2, tapeY + 100, 30, PALETTE.none, 'center');
  }

  // Gesture and command (what the system saw / was asked; ACK = accepted, not completed)
  text(c, 'GESTURE', 40, 650, 28, PALETTE.dim);
  text(c, dead ? '—' : m.gesture, 40, 720, 60, valueColor, 'left', '700');
  text(c, 'COMMAND', 380, 650, 28, PALETTE.dim);
  text(c, extra.selected || '—', 380, 720, 60, PALETTE.text, 'left', '700');
  text(c, extra.controlText || '', 380, 770, 26, PALETTE.dim);

  // Mini radar: relative position from the first fix of this session (display only).
  const rx = 760, ry = 760, rr = 120;
  c.strokeStyle = PALETTE.line; c.lineWidth = 2;
  c.beginPath(); c.arc(rx, ry, rr, 0, TAU); c.stroke();
  c.beginPath(); c.arc(rx, ry, rr / 2, 0, TAU); c.stroke();
  c.beginPath(); c.moveTo(rx - rr, ry); c.lineTo(rx + rr, ry); c.moveTo(rx, ry - rr); c.lineTo(rx, ry + rr); c.stroke();
  if (m.position && !dead) {
    if (!extra.home) extra.home = [m.position.x, m.position.y];
    const scale = 10; // px per metre
    const px = Math.max(-rr + 8, Math.min(rr - 8, (m.position.x - extra.home[0]) * scale));
    const py = Math.max(-rr + 8, Math.min(rr - 8, (m.position.y - extra.home[1]) * scale));
    c.fillStyle = PALETTE.accent; c.beginPath(); c.arc(rx + px, ry - py, 9, 0, TAU); c.fill();
    text(c, '10 px/m', rx, ry + rr + 34, 24, PALETTE.dim, 'center');
  } else {
    text(c, 'POS —', rx, ry + 8, 28, PALETTE.none, 'center');
  }

  // Footer: independent-pilot reminder (always on, small).
  text(c, extra.footer || 'ACK = accepted, not completed. Independent pilot required.', 40, H - 36, 24, PALETTE.dim);

  // Lost/stale overlay: diagonal hatching so old numbers cannot be read as fresh.
  if (dead) {
    c.save();
    c.strokeStyle = tone === 'crit' ? 'rgba(255,93,93,0.18)' : 'rgba(255,195,77,0.14)';
    c.lineWidth = 6;
    for (let i = -H; i < W; i += 48) { c.beginPath(); c.moveTo(i, H); c.lineTo(i + H, 0); c.stroke(); }
    c.restore();
  }
}
