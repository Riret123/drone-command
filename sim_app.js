// Quest simulator app: a virtual drone in a virtual place, flown with the Quest controllers
// (or keyboard / gamepad on a desktop). Same HUD as the real command center, same gesture ->
// command mapping as flight_cmd_bridge. Nothing here talks to a real drone or the network.
import * as T from './vendor/three/three.module.min.js';
import {createSim} from './sim_core.mjs';
import {buildWorld, buildDroneModel} from './world.js';
import {buildModel} from './hud_model.mjs';
import {drawHud} from './hud_view.js';

// Where the viewer stands and which way they look, per world (world coordinates, metres).
const VIEW = {
  meadow: {user: [0, 4.5], yaw: 0},
  warehouse: {user: [-2.8, 0], yaw: Math.PI / 2}
};

export const CONTROLS_HELP = [
  'Left stick: up/down = throttle, left/right = yaw',
  'Right stick: forward/back = pitch, left/right = roll',
  'Right A = open palm (takeoff to 2 m)   Right B = fist (land)',
  'Left X = arm / disarm   Left Y = reset after a crash',
  'Right stick click = camera panel on/off   Left stick click = switch place'
];

export async function startSim({container, world: startWorld = 'meadow', xr = true, onExit = () => {}, onStatus = () => {}}) {
  const renderer = new T.WebGLRenderer({antialias: true});
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || innerWidth, container.clientHeight || innerHeight);
  renderer.xr.enabled = true;
  renderer.xr.setReferenceSpaceType('local-floor');
  renderer.domElement.style.cssText = 'display:block;width:100%;height:100%';
  container.append(renderer.domElement);

  const scene = new T.Scene();
  const rig = new T.Group(); scene.add(rig);
  const camera = new T.PerspectiveCamera(70, (container.clientWidth || innerWidth) / (container.clientHeight || innerHeight), 0.05, 600);
  camera.position.set(0, 1.6, 0);

  const sim = createSim({wind: 0.6});
  const droneModel = buildDroneModel(T);
  droneModel.group.scale.setScalar(1.6);   // cosmetic: easier to see from the viewer's position
  rig.add(droneModel.group);

  let current = null, worldKind = startWorld;
  function disposeGroup(g) {
    g.traverse(o => { o.geometry?.dispose(); const m = o.material; if (m) { (Array.isArray(m) ? m : [m]).forEach(x => { x.map?.dispose(); x.dispose(); }); } });
  }
  function loadWorld(kind) {
    if (current) { rig.remove(current.group); disposeGroup(current.group); }
    worldKind = kind; current = buildWorld(T, kind);
    rig.add(current.group);
    scene.background = current.background; scene.fog = current.fog;
    sim.state.bounds = current.bounds; sim.state.room = current.room;
    sim.state.speedScale = current.room ? 0.5 : 1;   // indoor places: half speed
    sim.reset();
    const v = VIEW[kind] || VIEW.meadow, c = Math.cos(v.yaw), s = Math.sin(v.yaw);
    rig.rotation.y = v.yaw;
    // Place the rig so the viewer's world position maps to the headset origin.
    rig.position.set(-(v.user[0] * c + v.user[1] * s), 0, -(-v.user[0] * s + v.user[1] * c));
    onStatus('world:' + kind);
  }
  loadWorld(worldKind);

  // HUD panel (same drawing code as the real command center) and the drone-camera panel.
  const hudCanvas = document.createElement('canvas'); hudCanvas.width = hudCanvas.height = 1024;
  const hudCtx = hudCanvas.getContext('2d'), hudTex = new T.CanvasTexture(hudCanvas);
  const hudPanel = new T.Mesh(new T.PlaneGeometry(1.0, 1.0), new T.MeshBasicMaterial({map: hudTex, transparent: true, fog: false}));
  hudPanel.position.set(-1.35, 1.5, -2.0); hudPanel.rotation.y = 0.45; scene.add(hudPanel);
  const rt = new T.WebGLRenderTarget(512, 288);
  const camPanel = new T.Mesh(new T.PlaneGeometry(1.2, 0.675), new T.MeshBasicMaterial({map: rt.texture, fog: false}));
  camPanel.position.set(1.35, 1.5, -2.0); camPanel.rotation.y = -0.45; scene.add(camPanel);
  const droneCam = new T.PerspectiveCamera(95, 16 / 9, 0.05, 400);
  let showCam = true;

  const hudExtra = {home: null, selected: '-', controlText: '', badge: 'SIMULATION', footer: 'Simulation only: nothing here moves a real drone.'};

  // ---- input ----
  const keys = new Set();
  const onKeyDown = e => { if (e.repeat) return; keys.add(e.code); keyEdge(e.code); };
  const onKeyUp = e => keys.delete(e.code);
  addEventListener('keydown', onKeyDown); addEventListener('keyup', onKeyUp);
  function keyEdge(code) {
    if (code === 'Space') sim.setGesture('open_palm');
    else if (code === 'KeyX') sim.setGesture('fist');
    else if (code === 'KeyR') sim.command('reset');
    else if (code === 'KeyV') showCam = !showCam;
    else if (code === 'KeyE') loadWorld(worldKind === 'meadow' ? 'warehouse' : 'meadow');
    else if (code === 'KeyZ') sim.command(sim.state.armed ? 'disarm' : 'arm');
  }
  const prevButtons = new Map();
  function edge(id, pressed) { const was = prevButtons.get(id) || false; prevButtons.set(id, pressed); return pressed && !was; }
  const axisPair = gp => (gp.axes.length >= 4 ? [gp.axes[2], gp.axes[3]] : [gp.axes[0] || 0, gp.axes[1] || 0]);

  function readInput(session) {
    const inp = {pitch: 0, roll: 0, throttle: 0, yaw: 0};
    if (session) {
      for (const src of session.inputSources) {
        const gp = src.gamepad; if (!gp) continue;
        const [ax, ay] = axisPair(gp), b = i => gp.buttons[i]?.pressed === true, h = src.handedness;
        if (h === 'left') {
          inp.yaw += ax; inp.throttle += -ay;
          if (edge('L4', b(4))) sim.command(sim.state.armed ? 'disarm' : 'arm');
          if (edge('L5', b(5))) sim.command('reset');
          if (edge('L3', b(3))) loadWorld(worldKind === 'meadow' ? 'warehouse' : 'meadow');
        } else if (h === 'right') {
          inp.roll += ax; inp.pitch += -ay;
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
        if (edge('G3', gp.buttons[3]?.pressed)) sim.command('reset');
      }
    }
    const k = c => (keys.has(c) ? 1 : 0);
    inp.pitch += k('KeyW') - k('KeyS'); inp.roll += k('KeyD') - k('KeyA');
    inp.throttle += k('ArrowUp') - k('ArrowDown'); inp.yaw += k('ArrowRight') - k('ArrowLeft');
    return inp;
  }

  // ---- session ----
  let session = null;
  if (xr) {
    session = await navigator.xr.requestSession('immersive-vr', {optionalFeatures: ['local-floor']});
    await renderer.xr.setSession(session);
  }
  const resize = () => {
    if (session) return;
    const w = container.clientWidth || innerWidth, h = container.clientHeight || innerHeight;
    renderer.setSize(w, h); camera.aspect = w / h; camera.updateProjectionMatrix();
  };
  addEventListener('resize', resize);

  let last = 0, lastHud = 0, frames = 0, stopped = false, crashPulse = false;
  const euler = new T.Euler(0, 0, 0, 'YXZ');
  function renderCamPanel() {
    const s = sim.state;
    const wasXr = renderer.xr.enabled; renderer.xr.enabled = false;
    droneCam.position.copy(droneModel.group.position);
    // World-space position of the drone model (it lives inside the rig).
    droneModel.group.getWorldPosition(droneCam.position);
    droneModel.group.getWorldQuaternion(droneCam.quaternion);
    droneCam.rotateX(-0.35);   // camera tilted slightly down
    renderer.setRenderTarget(rt); renderer.render(scene, droneCam); renderer.setRenderTarget(null);
    renderer.xr.enabled = wasXr;
  }

  function frame(time) {
    const now = time / 1000, dt = last ? Math.min(0.05, now - last) : 0.016; last = now; frames++;
    const input = readInput(renderer.xr.isPresenting ? renderer.xr.getSession() : null);
    const wasCrashed = sim.state.crashed;
    sim.step(dt, input);
    const s = sim.state;
    droneModel.group.position.set(s.x, s.y + 0.06, s.z);
    droneModel.group.rotation.set(s.pitch, s.yaw, -s.roll, 'YXZ');
    droneModel.update(s.armed, now, s.crashed);
    current.update(now);
    if (!wasCrashed && s.crashed && session) {
      for (const src of session.inputSources) try { src.gamepad?.hapticActuators?.[0]?.pulse(0.8, 200); } catch {}
    }

    if (time - lastHud > 66) {
      const model = buildModel(sim.topics(), true);
      hudExtra.selected = sim.state.lastCommand; hudExtra.controlText = sim.state.lastAck.slice(0, 44);
      drawHud(hudCtx, 1024, 1024, model, hudExtra, now);
      hudTex.needsUpdate = true; lastHud = time;
      onStatus(`mode=${s.mode} armed=${s.armed} alt=${s.y.toFixed(2)} bat=${s.battery.toFixed(1)}`);
    }
    hudPanel.visible = true; camPanel.visible = showCam;
    if (showCam && frames % 2 === 0) renderCamPanel();

    if (!renderer.xr.isPresenting) {
      // Desktop preview: viewer stands at the XR origin looking toward the pad.
      camera.position.set(0, 1.6, 0);
      const target = new T.Vector3(); droneModel.group.getWorldPosition(target);
      camera.lookAt(target.x, Math.max(0.5, target.y), target.z);
      // On a flat screen the panels sit in front of the camera.
      hudPanel.position.set(-0.75, 1.6, -1.4); camPanel.position.set(0.9, 1.6, -1.4);
      hudPanel.rotation.set(0, 0, 0); camPanel.rotation.set(0, 0, 0);
      hudPanel.scale.setScalar(0.5); camPanel.scale.setScalar(0.5);
      const cam = camera; cam.updateMatrixWorld();
      const place = (m, x) => { m.position.set(x, -0.3, -1.5).applyMatrix4(cam.matrixWorld); m.quaternion.copy(cam.quaternion); };
      place(hudPanel, -0.62); place(camPanel, 0.62);
    }
    renderer.render(scene, camera);
  }
  renderer.setAnimationLoop(frame);

  function stop() {
    if (stopped) return; stopped = true;
    renderer.setAnimationLoop(null);
    removeEventListener('keydown', onKeyDown); removeEventListener('keyup', onKeyUp); removeEventListener('resize', resize);
    if (current) disposeGroup(current.group);
    disposeGroup(droneModel.group); rt.dispose(); hudTex.dispose();
    renderer.dispose(); renderer.domElement.remove();
    onExit();
  }
  if (session) session.addEventListener('end', stop, {once: true});
  return {sim, stop, loadWorld, renderer, scene};
}
