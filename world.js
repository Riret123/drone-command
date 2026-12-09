// Procedural worlds for the Quest simulator (no external assets, works offline, light for a mobile GPU).
// buildWorld(T, 'meadow' | 'warehouse') -> {group, bounds, room, background, fog, update(t), name}
// bounds are solid axis-aligned boxes for sim_core collisions; room is the indoor box (or null).

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

function padTexture(T) {
  const c = document.createElement('canvas'); c.width = c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#10202c'; x.fillRect(0, 0, 512, 512);
  x.strokeStyle = '#3adac5'; x.lineWidth = 14; x.beginPath(); x.arc(256, 256, 236, 0, Math.PI * 2); x.stroke();
  x.fillStyle = '#3adac5'; x.font = '700 280px system-ui, sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText('H', 256, 270);
  const tex = new T.CanvasTexture(c); tex.anisotropy = 4; return tex;
}

function gridTexture(T, base, line, repeat) {
  const c = document.createElement('canvas'); c.width = c.height = 256;
  const x = c.getContext('2d');
  x.fillStyle = base; x.fillRect(0, 0, 256, 256);
  x.strokeStyle = line; x.lineWidth = 3; x.strokeRect(0, 0, 256, 256);
  const tex = new T.CanvasTexture(c); tex.wrapS = tex.wrapT = T.RepeatWrapping; tex.repeat.set(repeat[0], repeat[1]); tex.anisotropy = 4; return tex;
}

function skyDome(T, top, horizon, sunDir) {
  const mat = new T.ShaderMaterial({
    side: T.BackSide, depthWrite: false, fog: false,
    uniforms: {top: {value: new T.Color(top)}, horizon: {value: new T.Color(horizon)}, sun: {value: sunDir.clone().normalize()}},
    vertexShader: 'varying vec3 d; void main(){ d = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: 'varying vec3 d; uniform vec3 top; uniform vec3 horizon; uniform vec3 sun;' +
      'void main(){ float h = clamp(d.y, 0.0, 1.0); vec3 c = mix(horizon, top, pow(h, 0.6));' +
      ' float s = max(dot(normalize(d), sun), 0.0); c += vec3(1.0,0.9,0.7) * (pow(s, 600.0) * 2.0 + pow(s, 12.0) * 0.18); gl_FragColor = vec4(c, 1.0); }'
  });
  const dome = new T.Mesh(new T.SphereGeometry(400, 24, 16), mat);
  dome.renderOrder = -1;
  return dome;
}

export function buildDroneModel(T) {
  const g = new T.Group();
  const dark = new T.MeshLambertMaterial({color: 0x20262c, flatShading: true});
  const accent = new T.MeshLambertMaterial({color: 0x3adac5, flatShading: true});
  const body = new T.Mesh(new T.BoxGeometry(0.2, 0.07, 0.3), dark); g.add(body);
  const top = new T.Mesh(new T.BoxGeometry(0.12, 0.03, 0.14), accent); top.position.y = 0.05; g.add(top);
  for (const a of [Math.PI / 4, -Math.PI / 4]) {
    const arm = new T.Mesh(new T.BoxGeometry(0.62, 0.025, 0.04), dark); arm.rotation.y = a; g.add(arm);
  }
  const rotors = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const hub = new T.Mesh(new T.CylinderGeometry(0.025, 0.025, 0.04, 8), dark); hub.position.set(sx * 0.22, 0.03, sz * 0.22); g.add(hub);
    const disc = new T.Mesh(new T.CylinderGeometry(0.17, 0.17, 0.004, 24),
      new T.MeshBasicMaterial({color: 0x9fb4c0, transparent: true, opacity: 0.35}));
    disc.position.set(sx * 0.22, 0.055, sz * 0.22); g.add(disc); rotors.push(disc);
  }
  const nose = new T.Mesh(new T.BoxGeometry(0.05, 0.03, 0.05), new T.MeshBasicMaterial({color: 0xff5d5d}));
  nose.position.set(0, 0, -0.17); g.add(nose);
  const led = new T.Mesh(new T.SphereGeometry(0.02, 8, 6), new T.MeshBasicMaterial({color: 0x3adac5}));
  led.position.set(0, -0.05, 0.12); g.add(led);
  return {
    group: g,
    update(armed, t, crashed) {
      for (const r of rotors) r.visible = armed;
      led.material.color.set(crashed ? 0xff5d5d : armed ? 0x3adac5 : 0x6f8fa3);
      led.visible = crashed ? Math.floor(t * 4) % 2 === 0 : true;
    }
  };
}

function buildMeadow(T) {
  const group = new T.Group();
  const rand = rng(7);
  const sunDir = new T.Vector3(0.5, 0.55, -0.45);
  group.add(skyDome(T, 0x4a8fd6, 0xcfe6f2, sunDir));

  group.add(new T.HemisphereLight(0xdcefff, 0x56703a, 0.85));
  const sun = new T.DirectionalLight(0xfff1d6, 1.0); sun.position.copy(sunDir).multiplyScalar(50); group.add(sun);

  // Terrain: flat disc (the flying area) blending into low hills.
  const SIZE = 360, SEG = 90;
  const geo = new T.PlaneGeometry(SIZE, SIZE, SEG, SEG); geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position, colors = new Float32Array(pos.count * 3);
  const height = (x, z) => {
    const r = Math.hypot(x, z), k = Math.min(1, Math.max(0, (r - 70) / 50)); const s = k * k * (3 - 2 * k);
    return s * (6 * Math.sin(x * 0.03) * Math.cos(z * 0.027) + 4 * Math.sin(x * 0.07 + z * 0.05) + 8);
  };
  const lo = new T.Color(0x4f8a3a), hi = new T.Color(0x9ab35a), tmp = new T.Color();
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i), h = height(x, z); pos.setY(i, h);
    tmp.copy(lo).lerp(hi, Math.min(1, Math.max(0, h / 14 + (rand() - 0.5) * 0.25)));
    colors.set([tmp.r, tmp.g, tmp.b], i * 3);
  }
  geo.setAttribute('color', new T.BufferAttribute(colors, 3)); geo.computeVertexNormals();
  group.add(new T.Mesh(geo, new T.MeshLambertMaterial({vertexColors: true, flatShading: true})));

  // Landing pad at the origin.
  const pad = new T.Mesh(new T.CircleGeometry(0.9, 48), new T.MeshBasicMaterial({map: padTexture(T)}));
  pad.rotation.x = -Math.PI / 2; pad.position.y = 0.01; group.add(pad);

  // Trees (instanced) and rocks. Trunks are solid obstacles for the simulator.
  const bounds = [];
  const N = 140, spots = [];
  while (spots.length < N) {
    const a = rand() * Math.PI * 2, r = 12 + rand() * 90;
    const x = Math.cos(a) * r, z = Math.sin(a) * r;
    spots.push({x, z, y: height(x, z), s: 0.8 + rand() * 1.1});
  }
  const trunk = new T.InstancedMesh(new T.CylinderGeometry(0.18, 0.28, 2.0, 6), new T.MeshLambertMaterial({color: 0x6b4a2f, flatShading: true}), N);
  const crown = new T.InstancedMesh(new T.ConeGeometry(1.5, 4.2, 7), new T.MeshLambertMaterial({color: 0x2f6d3c, flatShading: true}), N);
  const crown2 = new T.InstancedMesh(new T.ConeGeometry(1.1, 3.0, 7), new T.MeshLambertMaterial({color: 0x3d8a49, flatShading: true}), N);
  const m = new T.Matrix4(), q = new T.Quaternion(), sc = new T.Vector3();
  spots.forEach((p, i) => {
    sc.set(p.s, p.s, p.s);
    m.compose(new T.Vector3(p.x, p.y + p.s, p.z), q, sc); trunk.setMatrixAt(i, m);
    m.compose(new T.Vector3(p.x, p.y + 2.0 * p.s + 1.6 * p.s, p.z), q, sc); crown.setMatrixAt(i, m);
    m.compose(new T.Vector3(p.x, p.y + 4.2 * p.s + 0.6 * p.s, p.z), q, sc); crown2.setMatrixAt(i, m);
    // Collide with the whole tree as a slim box (foliage is wider; this is a simplification).
    if (p.y < 1) bounds.push({min: [p.x - 0.9 * p.s, 0, p.z - 0.9 * p.s], max: [p.x + 0.9 * p.s, 6.5 * p.s, p.z + 0.9 * p.s]});
  });
  group.add(trunk, crown, crown2);

  const rocks = new T.InstancedMesh(new T.IcosahedronGeometry(0.6, 0), new T.MeshLambertMaterial({color: 0x8a9096, flatShading: true}), 50);
  for (let i = 0; i < 50; i++) {
    const a = rand() * Math.PI * 2, r = 6 + rand() * 80, x = Math.cos(a) * r, z = Math.sin(a) * r, s = 0.4 + rand() * 1.2;
    m.compose(new T.Vector3(x, height(x, z) + 0.15 * s, z), q.setFromEuler(new T.Euler(rand(), rand() * 6, rand())), sc.set(s, s * 0.7, s)); rocks.setMatrixAt(i, m);
  }
  group.add(rocks);

  // Flowers near the pad: small colour specks, purely decorative.
  const flowers = new T.InstancedMesh(new T.SphereGeometry(0.05, 5, 4), new T.MeshBasicMaterial({color: 0xffffff}), 260);
  const palette = [0xffd84d, 0xff8fb1, 0xffffff, 0xb28dff];
  for (let i = 0; i < 260; i++) {
    const a = rand() * Math.PI * 2, r = 2 + rand() * 22;
    m.compose(new T.Vector3(Math.cos(a) * r, 0.08, Math.sin(a) * r), q.identity(), sc.set(1, 1, 1)); flowers.setMatrixAt(i, m);
    flowers.setColorAt(i, tmp.setHex(palette[i % palette.length]));
  }
  group.add(flowers);

  // Clouds drift slowly.
  const clouds = new T.Group();
  const cm = new T.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: 0.85, fog: false});
  for (let i = 0; i < 9; i++) {
    const c = new T.Group();
    for (let j = 0; j < 4; j++) { const b = new T.Mesh(new T.SphereGeometry(8 + rand() * 6, 8, 6), cm); b.position.set(j * 9 - 14, rand() * 3, rand() * 6); b.scale.y = 0.45; c.add(b); }
    c.position.set((rand() - 0.5) * 500, 60 + rand() * 30, (rand() - 0.5) * 500); clouds.add(c);
  }
  group.add(clouds);

  return {name: 'Meadow', group, bounds, room: null, background: new T.Color(0xcfe6f2), fog: new T.Fog(0xcfe6f2, 90, 300),
    update(t) { clouds.position.x = ((t * 0.5) % 300) - 150; } };
}

function buildWarehouse(T) {
  const group = new T.Group();
  const room = {min: [-4, -7], max: [20, 7], ceiling: 5};
  const W = room.max[0] - room.min[0], D = room.max[1] - room.min[1], cx = (room.max[0] + room.min[0]) / 2;
  group.add(new T.HemisphereLight(0xeaf2fa, 0x6a7078, 1.9));

  const floorTex = gridTexture(T, '#47505b', '#5a6470', [W / 2, D / 2]);
  const floor = new T.Mesh(new T.PlaneGeometry(W, D), new T.MeshLambertMaterial({map: floorTex}));
  floor.rotation.x = -Math.PI / 2; floor.position.set(cx, 0, 0); group.add(floor);
  const wallMat = new T.MeshLambertMaterial({color: 0x93a0ad, side: T.DoubleSide});
  const mk = (w, h, x, y, z, ry) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), wallMat); m.position.set(x, y, z); m.rotation.y = ry; group.add(m); };
  mk(W, room.ceiling, cx, room.ceiling / 2, room.min[1], 0); mk(W, room.ceiling, cx, room.ceiling / 2, room.max[1], 0);
  mk(D, room.ceiling, room.min[0], room.ceiling / 2, 0, Math.PI / 2); mk(D, room.ceiling, room.max[0], room.ceiling / 2, 0, Math.PI / 2);
  const ceil = new T.Mesh(new T.PlaneGeometry(W, D), new T.MeshLambertMaterial({color: 0x66707a, side: T.DoubleSide}));
  ceil.rotation.x = Math.PI / 2; ceil.position.set(cx, room.ceiling, 0); group.add(ceil);

  // Ceiling light strips (emissive look, no real lights: cheap).
  const lightMat = new T.MeshBasicMaterial({color: 0xf4faff});
  for (let i = 0; i < 5; i++) for (const z of [-3.5, 3.5]) { const l = new T.Mesh(new T.PlaneGeometry(3, 0.25), lightMat); l.rotation.x = Math.PI / 2; l.position.set(room.min[0] + 3 + i * 4.8, room.ceiling - 0.01, z); group.add(l); }

  const pad = new T.Mesh(new T.CircleGeometry(0.9, 48), new T.MeshBasicMaterial({map: padTexture(T)}));
  pad.rotation.x = -Math.PI / 2; pad.position.y = 0.01; group.add(pad);

  // Shelving racks and boxes: solid obstacles to practise avoiding.
  const bounds = [];
  const rackMat = new T.MeshLambertMaterial({color: 0x2f6fb0, flatShading: true});
  const boxMat = [0xc79a5a, 0xb9854a, 0xd8b27a].map(c => new T.MeshLambertMaterial({color: c, flatShading: true}));
  const rand = rng(11);
  const racks = [{x: 7, z: -4.2}, {x: 7, z: 4.2}, {x: 13, z: -4.2}, {x: 13, z: 4.2}];
  for (const r of racks) {
    const w = 6, d = 0.9, h = 3.4;
    const frame = new T.Mesh(new T.BoxGeometry(w, 0.05, d), rackMat);
    for (let level = 0; level < 4; level++) { const sh = frame.clone(); sh.position.set(r.x, 0.3 + level * 1.0, r.z); group.add(sh); }
    for (const dx of [-w / 2, w / 2]) { const post = new T.Mesh(new T.BoxGeometry(0.08, h, d), rackMat); post.position.set(r.x + dx, h / 2, r.z); group.add(post); }
    for (let level = 0; level < 3; level++) for (let i = 0; i < 6; i++) if (rand() > 0.25) {
      const b = new T.Mesh(new T.BoxGeometry(0.7, 0.55, 0.7), boxMat[(i + level) % 3]); b.position.set(r.x - 2.5 + i, 0.6 + level * 1.0 + 0.3, r.z); group.add(b);
    }
    bounds.push({min: [r.x - w / 2, 0, r.z - d / 2], max: [r.x + w / 2, h, r.z + d / 2]});
  }
  // Pallet stack near the pad.
  const pallet = new T.Mesh(new T.BoxGeometry(1.2, 1.1, 1.2), boxMat[0]); pallet.position.set(4, 0.55, 0); group.add(pallet);
  bounds.push({min: [3.4, 0, -0.6], max: [4.6, 1.1, 0.6]});

  return {name: 'Warehouse', group, bounds, room, background: new T.Color(0x0b0f14), fog: null, update() {}};
}

export function buildWorld(T, kind) {
  return kind === 'warehouse' ? buildWarehouse(T) : buildMeadow(T);
}
