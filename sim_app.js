// Quest simulator app: a virtual drone in a virtual place, flown with the Quest controllers
// (or keyboard / gamepad on a desktop). Mission mode: fly through rings, land on a platform.
// Same HUD as the real command center, same gesture -> command mapping as flight_cmd_bridge.
// Nothing here talks to a real drone or the network.
import * as T from './vendor/three/three.module.min.js';
import {createSim} from './sim_core.mjs';
import {buildWorld, buildDroneModel, buildCourse} from './world.js';
import {createMission} from './mission.mjs';
import {buildModel, PALETTE} from './hud_model.mjs';
import {drawHud} from './hud_view.js';

// Where the viewer stands and which way they look at the start, per world (world coordinates, metres).
const VIEW = {
  meadow: {user: [0, 4.5], face: [0, -1]},
  warehouse: {user: [-2.8, 0], face: [1, 0]}
};

// Render quality. Standard is sharper; Smooth trades resolution for a steadier frame rate.
const QUALITY = {standard: {scale: 1.0, foveation: 0.5}, smooth: {scale: 0.8, foveation: 1.0}};

export const CONTROLS_HELP = [
  'Left stick: up/down = climb/descend, left/right = turn',
  'Right stick: forward/back and left/right (sideways)',
  'Right A = take off (open palm)   Right B = land (fist)',
  'Left X = arm / disarm   Left Y = restart the mission',
  'Right stick click = camera panel   Left stick click = move the viewer next to the drone',
  'Hold BOTH grip buttons for 1 second = back to the menu'
];

const EXIT_HOLD_SECONDS = 1.0;

export async function startSim({container, world: startWorld = 'meadow', mode = 'mission', platform = 'static', quality = 'standard',
                                xr = true, onExit = () => {}, onStatus = () => {}}) {
  const q = QUALITY[quality] || QUALITY.standard;
  const renderer = new T.WebGLRenderer({antialias: true});
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || innerWidth, container.clientHeight || innerHeight);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  renderer.xr.setFramebufferScaleFactor(q.scale);
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';
  container.append(renderer.domElement);

  const scene = new T.Scene();
  const rig = new T.Group(); scene.add(rig);
  const camera = new T.PerspectiveCamera(70, (container.clientWidth || innerWidth) / (container.clientHeight || innerHeight), 0.05, 600);
  camera.position.set(0, 1.6, 0);
  scene.add(camera);

  // Comfort fade used when the viewer is moved: dip to black, move, come back (no sliding motion).
  const fade = new T.Mesh(new T.SphereGeometry(0.4, 12, 8),
    new T.MeshBasicMaterial({color: 0x000000, side: T.BackSide, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false}));
  fade.renderOrder = 999; fade.frustumCulled = false; camera.add(fade);
  let fadeState = null;

  const sim = createSim({wind: 0.6});
  const droneModel = buildDroneModel(T);
  droneModel.group.scale.setScalar(2.2);   // cosmetic: easier to see from where the viewer stands
  rig.add(droneModel.group);

  // Soft shadow and a height line: the two cheapest depth cues for a small thing in a big space.
  const shadowCanvas = document.createElement('canvas'); shadowCanvas.width = shadowCanvas.height = 64;
  { const x = shadowCanvas.getContext('2d'), g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
    g.addColorStop(0, 'rgba(0,0,0,0.65)'); g.addColorStop(1, 'rgba(0,0,0,0)'); x.fillStyle = g; x.fillRect(0, 0, 64, 64); }
  const shadowTex = new T.CanvasTexture(shadowCanvas); shadowTex.generateMipmaps = false; shadowTex.minFilter = T.LinearFilter;
  const shadow = new T.Mesh(new T.CircleGeometry(0.5, 20), new T.MeshBasicMaterial({map: shadowTex, transparent: true, depthWrite: false, fog: false}));
  shadow.rotation.x = -Math.PI / 2; rig.add(shadow);
  const stalkGeo = new T.BufferGeometry().setAttribute('position', new T.BufferAttribute(new Float32Array(6), 3));
  const stalk = new T.Line(stalkGeo, new T.LineBasicMaterial({color: 0x3adac5, transparent: true, opacity: 0.55, fog: false}));
  stalk.frustumCulled = false; rig.add(stalk);

  let current = null, course = null, mission = null, worldKind = startWorld;
  const missionOn = mode === 'mission';
  let viewer = {x: 0, z: 0};
  let lastRespot = -10;

  function disposeGroup(g) {
    g.traverse(o => { o.geometry?.dispose(); const m = o.material; if (m) { (Array.isArray(m) ? m : [m]).forEach(x => { x.map?.dispose(); x.dispose(); }); } });
  }
  function placeViewer(ux, uz, fx, fz) {
    // Put the world so that point (ux,uz) sits at the headset origin and (fx,fz) is straight ahead.
    const yaw = Math.atan2(fx, -fz), c = Math.cos(yaw), s = Math.sin(yaw);
    rig.rotation.y = yaw;
    rig.position.set(-(ux * c + uz * s), 0, -(-ux * s + uz * c));
    viewer = {x: ux, z: uz};
  }
  function defaultView() { const v = VIEW[worldKind] || VIEW.meadow; placeViewer(v.user[0], v.user[1], v.face[0], v.face[1]); }

  function loadWorld(kind) {
    if (current) { rig.remove(current.group); disposeGroup(current.group); }
    if (course) { rig.remove(course.group); disposeGroup(course.group); }
    worldKind = kind; current = buildWorld(T, kind, {platform});
    rig.add(current.group);
    scene.background = current.background; scene.fog = current.fog;
    sim.state.bounds = current.bounds; sim.state.room = current.room;
    sim.state.speedScale = current.room ? 0.5 : 1;   // indoor places: half speed
    sim.setPlatforms(current.platforms);
    course = buildCourse(T, current.course, current.platforms);
    course.setGatesVisible(missionOn);
    rig.add(course.group);
    mission = createMission(current.course);
    sim.reset(); mission.reset(sim.state);
    defaultView();
    onStatus('world:' + kind);
  }
  loadWorld(startWorld);

  function restart() {
    sim.reset(); mission.reset(sim.state); defaultView();
    fadeState = null; fade.material.opacity = 0; lastRespot = -10;
  }

  // ---- panels ----
  function makeCanvasPanel(w, h, size) {
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    const tex = new T.CanvasTexture(canvas); tex.generateMipmaps = false; tex.minFilter = T.LinearFilter;   // cheap re-uploads
    const mesh = new T.Mesh(new T.PlaneGeometry(size[0], size[1]), new T.MeshBasicMaterial({map: tex, transparent: true, fog: false}));
    return {canvas, ctx: canvas.getContext('2d'), tex, mesh};
  }
  const hud = makeCanvasPanel(1024, 1024, [1.3, 1.3]);
  hud.mesh.position.set(-1.55, 1.2, -1.7); hud.mesh.rotation.y = 0.7; scene.add(hud.mesh);
  const info = makeCanvasPanel(1024, 512, [1.6, 0.8]);
  info.mesh.position.set(0, 0.85, -1.5); info.mesh.rotation.x = -0.5; scene.add(info.mesh);
  const rt = new T.WebGLRenderTarget(448, 252);
  const camPanel = new T.Mesh(new T.PlaneGeometry(1.7, 0.956), new T.MeshBasicMaterial({map: rt.texture, fog: false}));
  camPanel.position.set(1.55, 1.2, -1.7); camPanel.rotation.y = -0.7; scene.add(camPanel);
  const droneCam = new T.PerspectiveCamera(95, 16 / 9, 0.05, 400);
  let showCam = false;   // off by default: every extra render of the scene costs frame rate

  const hudExtra = {home: null, selected: '-', controlText: '', badge: missionOn ? 'MISSION' : 'FREE FLIGHT', footer: 'Simulation only: nothing here moves a real drone.'};

  function drawInfo(ctx, W, H, desc, fpsNow, exitFrac) {
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(5,11,18,0.85)'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = PALETTE.line; ctx.lineWidth = 3; ctx.strokeRect(6, 6, W - 12, H - 12);
    const tone = {info: PALETTE.accent, warn: PALETTE.warn, good: '#58e08a', crit: '#ff5d5d'}[desc.tone] || PALETTE.accent;
    const t = (s, x, y, size, color, align = 'left', weight = '600') => { ctx.font = `${weight} ${size}px system-ui, sans-serif`; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(s, x, y); };
    if (!missionOn) {
      t('FREE FLIGHT', 40, 100, 80, PALETTE.accent, 'left', '700');
      t('Right A takes off, right B lands. Fly anywhere.', 40, 170, 38, PALETTE.text);
      t('The deck is a landing practice spot.', 40, 220, 38, PALETTE.dim);
    } else {
      t(desc.headline, 40, 100, desc.headline.length > 14 ? 62 : 80, tone, 'left', '700');
      desc.lines.forEach((l, i) => t(l, 40, 170 + i * 52, 40, i === 0 ? PALETTE.text : PALETTE.dim));
      if (desc.phase === 'done') {
        const r = desc.result;
        t('★'.repeat(r.stars) + '☆'.repeat(3 - r.stars), W - 40, 100, 80, '#ffd84d', 'right', '700');
      }
      if (desc.message) t(desc.message, 40, H - 110, 34, PALETTE.warn);
    }
    t(exitFrac > 0 ? 'Keep holding both grips… ' + Math.round(exitFrac * 100) + '%' : 'Hold both grips 1 s = menu', 40, H - 40, 28, exitFrac > 0 ? PALETTE.warn : PALETTE.dim);
    t('FPS ' + Math.round(fpsNow), W - 40, H - 40, 28, fpsNow < 55 ? PALETTE.warn : PALETTE.dim, 'right');
  }

  // ---- sound and haptics (tiny feedback; failures are ignored) ----
  let audio = null;
  function beep(freq, dur = 0.12, gain = 0.07) {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const o = audio.createOscillator(), g = audio.createGain();
      o.frequency.value = freq; o.type = 'sine'; g.gain.value = gain;
      o.connect(g); g.connect(audio.destination); o.start(); g.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + dur); o.stop(audio.currentTime + dur);
    } catch {}
  }
  let session = null;
  function pulse(strength, ms) {
    if (!session) return;
    for (const src of session.inputSources) try { src.gamepad?.hapticActuators?.[0]?.pulse(strength, ms); } catch {}
  }

  // ---- input ----
  let last = 0;
  const keys = new Set();
  const onKeyDown = e => { if (e.repeat) return; keys.add(e.code); keyEdge(e.code); };
  const onKeyUp = e => keys.delete(e.code);
  addEventListener('keydown', onKeyDown); addEventListener('keyup', onKeyUp);
  function keyEdge(code) {
    if (code === 'Space') sim.setGesture('open_palm');
    else if (code === 'KeyX') sim.setGesture('fist');
    else if (code === 'KeyR') restart();
    else if (code === 'KeyV') showCam = !showCam;
    else if (code === 'KeyG') spotNow(last);
    else if (code === 'KeyZ') sim.command(sim.state.armed ? 'disarm' : 'arm');
  }
  const prevButtons = new Map();
  function edge(id, pressed) { const was = prevButtons.get(id) || false; prevButtons.set(id, pressed); return pressed && !was; }
  const axisPair = gp => (gp.axes.length >= 4 ? [gp.axes[2], gp.axes[3]] : [gp.axes[0] || 0, gp.axes[1] || 0]);
  let exitHeld = 0;

  function readInput(sess) {
    const inp = {pitch: 0, roll: 0, throttle: 0, yaw: 0};
    let leftGrip = false, rightGrip = false;
    if (sess) {
      for (const src of sess.inputSources) {
        const gp = src.gamepad; if (!gp) continue;
        const [ax, ay] = axisPair(gp), b = i => gp.buttons[i]?.pressed === true, h = src.handedness;
        if (h === 'left') {
          inp.yaw += ax; inp.throttle += -ay; leftGrip = b(1);
          if (edge('L4', b(4))) sim.command(sim.state.armed ? 'disarm' : 'arm');
          if (edge('L5', b(5))) restart();
          if (edge('L3', b(3))) spotNow(last);
        } else if (h === 'right') {
          inp.roll += ax; inp.pitch += -ay; rightGrip = b(1);
          if (edge('R4', b(4))) sim.setGesture('open_palm');
          if (edge('R5', b(5))) sim.setGesture('fist');
          if (edge('R3', b(3))) showCam = !showCam;
        }
      }
    } else {
      const pads = navigator.getGamepads ? navigator.getGamepads() : [];
      const gp = [...pads].find(p => p && p.axes.length >= 4);
      if (gp) {
        inp.yaw += gp.axes[0]; inp.throttle += -gp.axes[1]; inp.roll += gp.axes[2]; inp.pitch += -gp.axes[3];
        if (edge('G0', gp.buttons[0]?.pressed)) sim.setGesture('open_palm');
        if (edge('G1', gp.buttons[1]?.pressed)) sim.setGesture('fist');
        if (edge('G3', gp.buttons[3]?.pressed)) restart();
      }
    }
    const k = c => (keys.has(c) ? 1 : 0);
    inp.pitch += k('KeyW') - k('KeyS'); inp.roll += k('KeyD') - k('KeyA');
    inp.throttle += k('ArrowUp') - k('ArrowDown'); inp.yaw += k('ArrowRight') - k('ArrowLeft');
    inp.bothGrips = leftGrip && rightGrip;
    return inp;
  }

  // ---- session ----
  if (xr) {
    session = await navigator.xr.requestSession('immersive-vr', {optionalFeatures: ['local-floor']});
    await renderer.xr.setSession(session);
    renderer.xr.setFoveation(q.foveation);
  }
  const resize = () => {
    if (session) return;
    const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);

  // Viewer follows the action in discrete jumps (with a fade), never by sliding.
  function spotNow(now) {
    if (current.room || fadeState) return;
    const s = sim.state, o = mission.objective(s) || {x: s.x, z: s.z - 1};
    let dx = o.x - s.x, dz = o.z - s.z; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const ux = s.x - dx * 9 - dz * 2.5, uz = s.z - dz * 9 + dx * 2.5;
    fadeState = {phase: 'out', t: 0, args: [ux, uz, s.x - ux, s.z - uz]};
    lastRespot = now;
  }
  function stepFade(dt) {
    if (!fadeState) return;
    fadeState.t += dt;
    if (fadeState.phase === 'out') {
      fade.material.opacity = Math.min(1, fadeState.t / 0.2);
      if (fadeState.t >= 0.2) { placeViewer(...fadeState.args); fadeState = {phase: 'in', t: 0}; }
    } else {
      fade.material.opacity = Math.max(0, 1 - fadeState.t / 0.3);
      if (fadeState.t >= 0.3) { fadeState = null; fade.material.opacity = 0; }
    }
  }

  let lastHud = 0, hudTurn = 0, frames = 0, stopped = false, fps = 72, prevPhase = 'idle', prevGate = 0;
  const camTarget = new T.Vector3();
  function renderCamPanel() {
    const prevTarget = renderer.getRenderTarget(), wasXr = renderer.xr.enabled;
    renderer.xr.enabled = false;
    droneModel.group.getWorldPosition(droneCam.position);
    droneModel.group.getWorldQuaternion(droneCam.quaternion);
    droneCam.rotateX(-0.35);   // camera tilted slightly down
    renderer.setRenderTarget(rt); renderer.render(scene, droneCam);
    renderer.setRenderTarget(prevTarget);   // restore exactly what was bound (the headset framebuffer in VR)
    renderer.xr.enabled = wasXr;
  }

  function frame(time) {
    const now = time / 1000, raw = last ? now - last : 0.016;
    const dt = last ? Math.min(0.05, raw) : 0.016; last = now; frames++;
    if (raw > 0) fps += (Math.min(120, 1 / raw) - fps) * 0.05;
    const input = readInput(renderer.xr.isPresenting ? renderer.xr.getSession() : null);

    // Exit to the menu: hold both grips.
    if (input.bothGrips && session) exitHeld += dt; else exitHeld = 0;
    if (exitHeld >= EXIT_HOLD_SECONDS) { exitHeld = 0; exit(); return; }

    const wasCrashed = sim.state.crashed;
    sim.step(dt, input);
    const s = sim.state;
    mission.update(s);
    droneModel.group.position.set(s.x, s.y + 0.06, s.z);
    droneModel.group.rotation.set(s.pitch, s.yaw, -s.roll, 'YXZ');
    droneModel.update(s.armed, now, s.crashed);
    current.update(now);

    const desc = mission.describe(s), obj = missionOn ? mission.objective(s) : null;
    course.update(missionOn ? desc : {phase: 'free', gate: 0}, obj, s.platforms, now);

    // Shadow and height line follow the drone down to the ground or deck below it.
    const gy = sim.groundAt(s.x, s.z), alt = Math.max(0, s.y - gy);
    shadow.position.set(s.x, gy + 0.03, s.z);
    shadow.scale.setScalar((1 + alt * 0.12) * 1.1);
    shadow.material.opacity = Math.max(0.15, 1 / (1 + alt * 0.25));
    const sp = stalkGeo.attributes.position; sp.setXYZ(0, s.x, s.y + 0.06, s.z); sp.setXYZ(1, s.x, gy + 0.03, s.z); sp.needsUpdate = true;

    // Feedback on events.
    if (missionOn) {
      if (mission.state.gate > prevGate) { beep(660 + 110 * mission.state.gate); pulse(0.5, 80); }
      if (mission.state.phase === 'done' && prevPhase !== 'done') { beep(880, 0.25); setTimeout(() => beep(1175, 0.35), 200); pulse(0.8, 250); }
      prevGate = mission.state.gate; prevPhase = mission.state.phase;
    }
    if (!wasCrashed && s.crashed) { beep(110, 0.4, 0.12); pulse(0.9, 250); }

    if (!current.room && now - lastRespot > 4 && Math.hypot(s.x - viewer.x, s.z - viewer.z) > 26) spotNow(now);
    stepFade(dt);

    // One panel texture per ~125 ms, alternating (a 1024 px canvas upload every frame is what we avoid).
    if (time - lastHud > 125) {
      lastHud = time; hudTurn ^= 1;
      if (hudTurn) {
        const model = buildModel(sim.topics(), true);
        hudExtra.selected = s.lastCommand; hudExtra.controlText = s.lastAck.slice(0, 44);
        drawHud(hud.ctx, 1024, 1024, model, hudExtra, now); hud.tex.needsUpdate = true;
      } else { drawInfo(info.ctx, 1024, 512, desc, fps, exitHeld / EXIT_HOLD_SECONDS); info.tex.needsUpdate = true; }
      onStatus(`mode=${s.mode} armed=${s.armed} alt=${s.y.toFixed(2)} bat=${s.battery.toFixed(1)} fps=${fps.toFixed(0)}`);
    }
    camPanel.visible = showCam;
    if (showCam && frames % 6 === 0) renderCamPanel();

    if (!renderer.xr.isPresenting) {
      // Desktop preview: viewer stands at the XR origin looking toward the drone; panels ride in front of the camera.
      camera.position.set(0, 1.6, 0);
      droneModel.group.getWorldPosition(camTarget);
      camera.lookAt(camTarget.x, Math.max(0.5, camTarget.y), camTarget.z);
      camera.updateMatrixWorld();
      hud.mesh.scale.setScalar(0.4); camPanel.scale.setScalar(0.4); info.mesh.scale.setScalar(0.4);
      const place = (m, x, y) => { m.position.set(x, y, -1.5).applyMatrix4(camera.matrixWorld); m.quaternion.copy(camera.quaternion); };
      place(hud.mesh, -0.7, -0.3); place(info.mesh, 0.0, -0.52); place(camPanel, 0.75, -0.3);
    }
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  function stop() {
    if (stopped) return; stopped = true;
    renderer.setAnimationLoop(null);
    removeEventListener('keydown', onKeyDown); removeEventListener('keyup', onKeyUp); removeEventListener('resize', resize);
    if (current) disposeGroup(current.group);
    if (course) disposeGroup(course.group);
    disposeGroup(droneModel.group); shadow.geometry.dispose(); shadow.material.dispose(); shadowTex.dispose(); stalkGeo.dispose();
    rt.dispose(); hud.tex.dispose(); info.tex.dispose();
    try { audio?.close(); } catch {}
    renderer.dispose(); renderer.domElement.remove();
    onExit();
  }
  function exit() {
    const sess = renderer.xr.getSession && renderer.xr.getSession();
    if (sess) sess.end().catch(stop); else stop();   // the session 'end' event also calls stop()
  }
  if (session) session.addEventListener('end', stop, {once: true});
  return {sim, mission, stop, exit, restart, renderer, scene};
}
