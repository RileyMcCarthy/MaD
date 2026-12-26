// The guide's own script, on every page: the 3D view (the whole machine beside the list of every part on the first
// page; one step's parts coming together on a chapter's page), the step cards and their ticks, the copy buttons, and
// the version picker.
//
// assets/model.json (guide/build.py) says what each step's view shows, from which side, and when each node moves:
// this script only interpolates. A chapter's view has one stage per step, each on its own clock from 0 (apart) to 1
// (fitted); a node lies where the stage lays it (loose bodies side by side on a bench), is offset by what is left of
// each of its moves, and fades in over its fade span. The stage shown is the active card's.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const root = new URL("../", import.meta.url).href;
// A part that is not what the view is about is a ghost: one faint grey for every kind of part, and only the surface
// nearest the eye, so the step's own parts, in their own colours and lit a little, stand out in front of or through it.
// What those parts go into or onto keeps its own colour.
const GHOST = { light: { color: 0x6f7885, opacity: 0.3 }, dark: { color: 0xb4bcc8, opacity: 0.26 } };
const OWN_GLOW = 0.16; // how much of the accent a step's own parts give off
const LIT_GLOW = 0.55; // ... and a part picked out, or one a step works on
const VIEW_AWAY = 2.15; // the camera stands this many times what it frames away: all of it shows, with a margin
const PICK_MM = 3; // a cable is a few mm thick: its click target is this much wider all round, and never drawn
const PICK_MIN = 220; // a part picked from a list is framed no closer than a view this many mm across
const STAGE_MIN = 160; // a step is framed no closer than this, so a nut is seen with what it goes into
const DRAG_PX = 5; // a press that moves further than this turns the view; it does not pick a part
const SECONDS = { perAct: 1.2, least: 1.5, most: 8 }; // how long a step plays: per act (nuts, the part, screws)
const SETTLE_MS = 120; // a scroll has stopped when no scroll event came for this long
const TICKS = "mad.ticks"; // localStorage: {step or checklist key: true}
const ACCENT = 0xf08a3e;
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const still = window.matchMedia("(prefers-reduced-motion: reduce)");
const backdrop = () => new THREE.Color(dark.matches ? 0x1e2126 : 0xf3f4f6);
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => x * x * (3 - 2 * x);

let modelPromise;
const model = () =>
  (modelPromise ??= fetch(root + "assets/model.json").then((r) => {
    if (!r.ok) throw new Error(`model.json: ${r.status}`);
    return r.json();
  }));

function tag(name, props = {}, ...children) {
  const el = Object.assign(document.createElement(name), props);
  el.append(...children);
  return el;
}

function link(text, href, title) {
  const a = tag("a", { href, textContent: text });
  if (title) a.title = title;
  return a;
}

const outLink = (text, href) => Object.assign(link(text, href), { target: "_blank", rel: "noopener" });

// --- ticks: what the builder has done, kept in this browser
function readTicks() {
  try {
    return JSON.parse(localStorage.getItem(TICKS)) ?? {};
  } catch {
    return {};
  }
}

function saveTick(key, on) {
  const done = readTicks();
  if (on) done[key] = true;
  else delete done[key];
  try {
    localStorage.setItem(TICKS, JSON.stringify(done));
  } catch {
    // A browser that keeps nothing still ticks the box for as long as the page is open.
  }
}

function tickBoxes() {
  const done = readTicks();
  document.querySelectorAll("input.mad-tick").forEach((box) => {
    box.checked = Boolean(done[box.dataset.tick]);
    box.addEventListener("change", () => saveTick(box.dataset.tick, box.checked));
  });
}

// The first page: where to carry on, and how far each chapter has got. A step's number is its place: chapter, then
// step within it.
function progress(data) {
  const done = readTicks();
  const chapters = Object.entries(data.pages).filter(([, page]) => page.stages);
  document.querySelectorAll(".mad-progress").forEach((mark) => {
    const steps = data.pages[`ch-${mark.dataset.chapter}`].stages;
    const n = steps.filter((s) => done[s.id]).length;
    mark.textContent = n === steps.length ? "· all done" : n ? `· ${n} done` : "";
  });
  const go = document.querySelector(".mad-continue");
  if (!go || !data.steps.some((key) => done[key])) return;
  for (const [c, [page, { stages }]] of chapters.entries()) {
    const i = stages.findIndex((s) => !done[s.id]);
    if (i < 0) continue;
    go.href = `${root}${page}.html#${stages[i].id}`;
    go.textContent = `Continue at step ${c + 1}.${i + 1}`;
    go.hidden = false;
    return;
  }
}

// --- a chapter's cards: one is the active one, and the view shows its step. It is the card clicked, the one reached
// with the view's two arrows or the arrow keys, the one location.hash names, or after a scroll the card nearest
// the top of the window. Ticking a card moves on to the next.
function cardList() {
  const cards = [...document.querySelectorAll(".mad-card")];
  if (!cards.length) return null;
  const view = document.querySelector(".mad-view");
  const [earlier, later, scope] = ["earlier", "later", "scope"].map((n) => view.querySelector(`.mad-${n}`));
  const followers = [];
  let at = -1;
  let put = -1; // where this script last scrolled the page to: a scroll that ends there chooses no card
  let held = false; // the open card was chosen by hand (a click, an arrow, a link): scrolling keeps it while it shows
  let settle = 0;

  // `show` brings the card into the window: "nearest" for one a control moved to, "start" for one a link names.
  function open(k, show) {
    clearTimeout(settle);
    if (show) {
      cards[k].scrollIntoView({ block: show });
      put = window.scrollY;
    }
    held = show !== null;
    if (k === at) return;
    at = k;
    cards.forEach((c, i) => (i === k ? c.setAttribute("aria-current", "step") : c.removeAttribute("aria-current")));
    scope.textContent = `Step ${k + 1} of ${cards.length}`;
    earlier.disabled = k === 0;
    later.disabled = k === cards.length - 1;
    followers.forEach((f) => f(k));
  }
  const step = (by) => cards[at + by] && open(at + by, "nearest");

  // Where the cards start to show: under the view when it is pinned above them, the top of the window when it is
  // beside them.
  function top() {
    const v = view.getBoundingClientRect();
    const c = cards[0].getBoundingClientRect();
    return v.left < c.right && v.right > c.left ? Math.max(0, v.bottom) : 0;
  }
  // The card a scroll leaves open. One chosen by hand stays while any of it shows. Else: the last card at the
  // page's end, else the first card that is whole in the window, else the one across a third of the way down it,
  // else the first card while the cards are still below that.
  function reading() {
    const line = top();
    const floor = window.innerHeight;
    const boxes = cards.map((c) => c.getBoundingClientRect());
    if (held && boxes[at].bottom > line && boxes[at].top < floor) return at;
    if (floor + window.scrollY >= document.documentElement.scrollHeight - 1) return cards.length - 1;
    const whole = boxes.findIndex((b) => b.top >= line && b.bottom <= floor);
    if (whole >= 0) return whole;
    const third = line + (floor - line) / 3;
    const across = boxes.findIndex((b) => b.top <= third && b.bottom > third);
    if (across >= 0) return across;
    return boxes[0].top > third ? 0 : at;
  }
  const named = () => cards.findIndex((c) => c.id === decodeURIComponent(location.hash.slice(1)));

  window.addEventListener(
    "scroll",
    () => {
      clearTimeout(settle);
      settle = setTimeout(() => {
        const k = reading(); // the held card itself while it shows: it stays held
        if (Math.abs(window.scrollY - put) >= 1 && k !== at) open(k, null);
      }, SETTLE_MS);
    },
    { passive: true },
  );
  window.addEventListener("hashchange", () => {
    const k = named();
    if (k >= 0) open(k, "start");
  });
  earlier.addEventListener("click", () => step(-1));
  later.addEventListener("click", () => step(1));
  document.addEventListener("keydown", (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    if (ev.target.matches?.("input:not([type=checkbox]), select, textarea")) return;
    const by = { ArrowLeft: -1, ArrowRight: 1 }[ev.key];
    if (!by) return;
    ev.preventDefault();
    step(by);
  });

  const list = cards[0].parentElement;
  let pick = null; // set once the view is there: shows a chip's part in it
  list.addEventListener("click", (ev) => {
    const card = ev.target.closest(".mad-card");
    if (!card || ev.target.closest(".mad-tick")) return;
    open(cards.indexOf(card), false);
    const chip = ev.target.closest(".mad-chip");
    if (!chip || !pick || ev.button || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    ev.preventDefault();
    pick(chip.dataset.item);
  });
  list.addEventListener("change", (ev) => {
    const k = cards.indexOf(ev.target.closest(".mad-card"));
    const next = ev.target.checked && cards[k + 1] ? k + 1 : k;
    open(next, "nearest");
    if (next !== k) cards[next].querySelector(".mad-tick").focus({ preventScroll: true });
  });

  const start = named();
  if (start >= 0) open(start, "start");
  else open(reading(), null);
  return {
    open,
    follow(f) {
      followers.push(f);
      f(at);
    },
    chips(f) {
      pick = f;
    },
  };
}

// On a wide window a chapter's view stands beside its cards, as tall as the window leaves under what is above the
// chapter (the site's header, a version bar): --mad-above says how much that is, so all of the view shows before any
// scroll.
function fitView() {
  const page = document.querySelector(".wrapper:has(> .mad-cards)");
  if (!page) return;
  const measure = () => {
    const above = page.getBoundingClientRect().top + window.scrollY + parseFloat(getComputedStyle(page).paddingTop);
    document.documentElement.style.setProperty("--mad-above", `${Math.round(above)}px`);
  };
  new ResizeObserver(measure).observe(document.body);
  measure();
}

// A cable's click target: its own tube pushed out along its normals by PICK_MM, a child of its mesh that the
// raycaster hits but the renderer never draws.
const unseen = new THREE.MeshBasicMaterial({ visible: false });
function addPickProxy(mesh) {
  const g = mesh.geometry.clone();
  g.computeVertexNormals();
  const p = g.attributes.position;
  const n = g.attributes.normal;
  for (let i = 0; i < p.count; i++) {
    p.setXYZ(i, p.getX(i) + n.getX(i) * PICK_MM, p.getY(i) + n.getY(i) * PICK_MM, p.getZ(i) + n.getZ(i) * PICK_MM);
  }
  g.computeBoundingSphere();
  g.computeBoundingBox();
  const proxy = new THREE.Mesh(g, unseen);
  proxy.userData.proxy = true;
  mesh.add(proxy);
}

// One line of the info panel per part: how many, its sheet, where to get it, the steps that fit it.
function itemLine(data, key, count) {
  const it = data.items[key];
  const li = tag("li", {}, count > 1 ? `${count} × ` : "", link(it.title, root + it.sheet));
  if (it.buy) li.append(" · ", it.buy.url ? outLink(it.buy.label, it.buy.url) : it.buy.label);
  if (it.files) li.append(" · ", outLink("STL", it.files.stl), " · ", outLink("STEP", it.files.step));
  it.steps.forEach(([label, href]) => li.append(" · ", link(label, root + href)));
  return li;
}

// A page's view: its controls, canvas and panel are in the page already (guide/build.py view_div), so nothing
// moves when the model arrives.
async function mount(el, data) {
  const stages = data.pages[el.dataset.page].stages ?? [];
  // What a stage is about: the nodes its step fits, and whatever arrives with them.
  const own = stages.map((s) => new Set([...s.nodes, ...Object.keys(s.moves), ...Object.keys(s.fades)]));
  // What they go into or onto: drawn in its own colour, so a screw is seen against the part that takes it.
  const into = stages.map((s) => new Set(s.into));
  // What a stage shows: on the bench the body being worked on, on the machine everything that has reached it.
  const seen = stages.map((s, k) => {
    const there = s.bench ?? Object.keys(data.nodes).filter((n) => data.nodes[n].on <= s.rank);
    return new Set([...there, ...own[k], ...s.lit]);
  });
  const timed = (s) => Object.keys(s.moves).length + Object.keys(s.fades).length > 0;
  function seconds(s) {
    const acts = new Set([...Object.values(s.moves).flat(), ...Object.values(s.fades)].map(([t0, t1]) => `${t0} ${t1}`));
    return Math.min(SECONDS.most, Math.max(SECONDS.least, acts.size * SECONDS.perAct));
  }

  const part = (name) => el.querySelector(`.mad-${name}`);
  const [play, restart, reset] = ["play", "restart", "reset"].map(part);
  const scrub = part("scrub").querySelector("input");
  const ghost = part("check").querySelector("input");
  const [box, info] = ["canvas", "info"].map(part);

  // --- the scene
  const scene = new THREE.Scene();
  scene.add(new THREE.HemisphereLight(0xffffff, 0x7a7f87, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(400, -600, 900);
  scene.add(sun);
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  box.appendChild(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 20000);
  camera.up.set(0, 0, 1);
  const controls = new OrbitControls(camera, renderer.domElement);

  let queued = false;
  const draw = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      renderer.render(scene, camera);
    });
  };
  controls.addEventListener("change", draw);
  // Every ghost is drawn twice: first its shell, which only marks how near it is, then its faint colour where it is
  // the nearest ghost. Both come after the parts drawn in their own colours, so a ghost in front of one tints it
  // and never hides it.
  const faint = new THREE.MeshStandardMaterial({ transparent: true, depthWrite: false, flatShading: true, roughness: 1, metalness: 0 });
  const nearest = new THREE.MeshBasicMaterial({ transparent: true, colorWrite: false });
  const scheme = () => {
    scene.background = backdrop();
    const { color, opacity } = dark.matches ? GHOST.dark : GHOST.light;
    faint.color.set(color);
    faint.opacity = opacity;
    draw();
  };
  dark.addEventListener("change", scheme);
  scheme();
  new ResizeObserver(() => {
    const [w, h] = [box.clientWidth, box.clientHeight];
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    draw();
  }).observe(box);

  const gltf = await new GLTFLoader().loadAsync(root + "assets/guide.glb");
  const machine = gltf.scene;
  scene.add(machine);
  const nodes = new Map(); // name -> {mesh, home: its box where it is fitted, shell}
  const looks = new Map(); // a part kind's material -> the same lit a little (a step's own part) and lit (picked)
  const glowing = (material, glow) => Object.assign(material.clone(), { emissive: new THREE.Color(ACCENT), emissiveIntensity: glow });
  for (const mesh of machine.children) {
    if (!(mesh.name in data.nodes)) continue;
    if (!looks.has(mesh.material)) {
      looks.set(mesh.material, { own: glowing(mesh.material, OWN_GLOW), picked: glowing(mesh.material, LIT_GLOW) });
    }
    mesh.userData.solid = mesh.material;
    if (data.nodes[mesh.name].cut) addPickProxy(mesh);
    mesh.geometry.computeBoundingBox();
    const shell = new THREE.Mesh(mesh.geometry, nearest);
    shell.raycast = () => {};
    shell.renderOrder = 1;
    mesh.add(shell);
    nodes.set(mesh.name, { mesh, home: mesh.geometry.boundingBox.clone(), shell });
  }

  // --- what is shown: the stage (none on the first page, which shows the whole machine), its clock, and what the
  // reader picked out
  const state = { k: stages.length ? 0 : null, t: 1, playing: false, picked: new Set() };
  const stage = () => stages[state.k];
  const shows = (name) => !stage() || seen[state.k].has(name);

  function fade(mesh, opacity) {
    const look = looks.get(mesh.userData.solid);
    const m = (mesh.userData.fading ??= (data.nodes[mesh.name].cut ? look.picked : look.own).clone());
    Object.assign(m, { transparent: true, opacity, depthWrite: opacity > 0.5 });
    return m;
  }

  // Where a node lies in the stage shown: its place in the machine, or where the stage lays it on the bench.
  const lies = (name) => new THREE.Vector3(...(stage()?.laid[name] ?? [0, 0, 0]));

  function apply() {
    const s = stage();
    for (const [name, { mesh, shell }] of nodes) {
      let opacity = 1;
      mesh.position.copy(lies(name));
      for (const [t0, t1, x, y, z] of s?.moves[name] ?? []) {
        const left = 1 - ease(clamp01((state.t - t0) / (t1 - t0)));
        mesh.position.x += x * left;
        mesh.position.y += y * left;
        mesh.position.z += z * left;
      }
      const f = s?.fades[name];
      if (f) opacity = clamp01((state.t - f[0]) / (f[1] - f[0]));
      mesh.visible = shows(name) && opacity > 0;
      if (!mesh.visible) continue;
      const { own: mine, picked } = looks.get(mesh.userData.solid);
      if (state.picked.has(name)) mesh.material = picked;
      else if (state.picked.size) mesh.material = faint;
      else if (s?.lit.includes(name)) mesh.material = picked;
      else if (s && into[state.k].has(name)) mesh.material = mesh.userData.solid;
      else if (s && !own[state.k].has(name)) mesh.material = ghost.checked ? faint : mesh.userData.solid;
      else if (opacity < 1) mesh.material = fade(mesh, opacity);
      // A cable is thin and a screw is small: each is lit like a part picked out.
      else if (s) mesh.material = data.nodes[name].cut || data.nodes[name].small ? picked : mine;
      else mesh.material = mesh.userData.solid;
      shell.visible = mesh.material === faint;
      mesh.renderOrder = shell.visible ? 2 : 0;
    }
    scrub.value = String(Math.round(state.t * 1000));
    scrub.setAttribute("aria-valuetext", `${Math.round(state.t * 100)} % fitted`);
    play.textContent = state.playing ? "Pause" : "Play";
    draw();
  }

  // The camera looks at these nodes, where they are fitted and where they start from, from the side the stage is
  // seen from (the first page's, where there is no stage): set once, never while a stage plays.
  function frame(names, least) {
    const all = new THREE.Box3();
    for (const name of names) {
      const n = nodes.get(name);
      if (!n) continue;
      const fitted = n.home.clone().translate(lies(name));
      const away = new THREE.Vector3();
      (stage()?.moves[name] ?? []).forEach((m) => away.add(new THREE.Vector3(m[2], m[3], m[4])));
      all.union(fitted);
      all.union(fitted.clone().translate(away));
    }
    if (all.isEmpty()) return;
    const centre = all.getCenter(new THREE.Vector3());
    const size = Math.max(all.getSize(new THREE.Vector3()).length(), least);
    const side = new THREE.Vector3(...(stage()?.view ?? data.pages.index.view));
    controls.target.copy(centre);
    camera.position.copy(centre).addScaledVector(side, size * VIEW_AWAY);
    controls.update();
    draw();
  }
  // What the view is about: the stage's own nodes and the ones it lights; the whole machine on the first page.
  const about = () => (stage() ? [...own[state.k], ...stage().lit] : [...nodes.keys()]);
  const frameAbout = () => frame(about(), stage() ? STAGE_MIN : 0);
  // What a list asks for is shown where the reader can see it.
  const reveal = () => el.scrollIntoView({ behavior: still.matches ? "auto" : "smooth", block: "nearest" });

  let started = 0;
  let ticking = 0;
  function tick(time) {
    const ms = seconds(stage()) * 1000;
    started ||= time - state.t * ms;
    state.t = clamp01((time - started) / ms);
    if (state.t >= 1) state.playing = false;
    apply();
    if (state.playing) ticking = requestAnimationFrame(tick);
  }
  // One clock at most runs: starting or stopping drops the frame that was waiting.
  function setPlaying(on) {
    cancelAnimationFrame(ticking);
    if (on && state.t >= 1) state.t = 0;
    state.playing = on;
    started = 0;
    apply();
    if (on) ticking = requestAnimationFrame(tick);
  }

  // --- what a click says
  function describe(title, what, items, cut) {
    const head = tag("p", {}, tag("strong", { textContent: title }), what ? ` ${what}` : "");
    if (cut) head.append(" ", link("Its row of the cut list", root + cut));
    info.replaceChildren(head, tag("ul", {}, ...items.map(([key, count]) => itemLine(data, key, count))));
  }
  // The picked part's own lines are marked: its rows of the first page's list, its chips on the active card.
  function markLines(keys) {
    const lines = [...document.querySelectorAll('.mad-bom tr[data-item], .mad-card[aria-current] .mad-chip')];
    document.querySelectorAll(".mad-chip.mad-on").forEach((c) => c.classList.remove("mad-on"));
    lines.forEach((r) => r.classList.toggle("mad-on", keys.includes(r.dataset.item)));
    lines.find((r) => r.matches("tr.mad-on") && !r.hidden)?.scrollIntoView({ block: "nearest" });
  }
  // Nothing is picked out: the controls that move the parts start from here, so the motion is not ghosted.
  function unpick() {
    state.picked = new Set();
    const seen = stage()?.seen;
    info.textContent = `${seen ? `The view opens from ${seen}. ` : ""}Click a part to see what it is and where to get it.`;
    markLines([]);
  }
  function pickNode(name) {
    const n = data.nodes[name];
    state.picked = new Set([name]);
    describe(n.title, n.what, n.items, n.cut);
    markLines(n.items.map(([key]) => key));
    apply();
  }
  function pickItem(key) {
    const it = data.items[key];
    // In a step, the ones that step fits; where it fits none of them, the ones already there.
    const shown = it.nodes.filter((n) => nodes.has(n) && shows(n));
    const fitted = shown.filter((n) => own[state.k]?.has(n));
    const here = fitted.length ? fitted : shown;
    state.t = 1;
    state.picked = new Set(here);
    describe(`${it.qty} in the machine.`, here.length ? "" : "It is not drawn in this view.", [[key, 0]], null);
    markLines([key]);
    if (here.length) frame(here, PICK_MIN);
    else frameAbout();
    setPlaying(false);
    reveal();
  }
  // A step is shown apart and played; fitted where motion is not wanted or the step moves nothing.
  function setStage(k) {
    state.k = k;
    unpick();
    const moving = timed(stages[k]);
    [play, restart, scrub].forEach((c) => (c.disabled = !moving));
    state.t = moving && !still.matches ? 0 : 1;
    frameAbout();
    setPlaying(moving && !still.matches);
  }

  const ray = new THREE.Raycaster();
  let pressed = null;
  renderer.domElement.addEventListener("pointerdown", (ev) => (pressed = [ev.clientX, ev.clientY]));
  renderer.domElement.addEventListener("pointerup", (ev) => {
    if (!pressed || Math.hypot(ev.clientX - pressed[0], ev.clientY - pressed[1]) > DRAG_PX) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
    // What the view is about wins over a ghosted part in front of it.
    const shown = [...nodes.values()].filter((n) => n.mesh.visible).map((n) => n.mesh);
    const first = (meshes) => ray.intersectObjects(meshes, true)[0];
    const hit = first(shown.filter((m) => m.material !== faint)) ?? first(shown);
    if (!hit) {
      unpick();
      return apply();
    }
    let mesh = hit.object;
    while (mesh.parent !== machine) mesh = mesh.parent;
    pickNode(mesh.name);
  });

  // --- the controls
  const toggle = () => {
    unpick();
    setPlaying(!state.playing);
  };
  play.addEventListener("click", toggle);
  restart.addEventListener("click", () => {
    unpick();
    state.t = 0;
    setPlaying(false);
  });
  scrub.addEventListener("input", () => {
    unpick();
    state.t = Number(scrub.value) / 1000;
    setPlaying(false);
  });
  ghost.addEventListener("change", apply);
  reset.addEventListener("click", () => (state.picked.size ? frame([...state.picked], PICK_MIN) : frameAbout()));
  box.addEventListener("keydown", (ev) => {
    if (ev.key !== " " || !stage() || !timed(stage())) return;
    ev.preventDefault();
    toggle();
  });

  frameAbout();
  unpick();
  apply();
  return {
    pickItem,
    setStage,
    // The first stage of this page that fits the part, or -1.
    stageOf: (key) => own.findIndex((names) => data.items[key].nodes.some((n) => names.has(n))),
    draws: (key) => data.items[key].nodes.some((n) => nodes.has(n)),
  };
}

// The first page's list: a row picks its part out in the view (a part the view does not draw says so there); the
// filter hides the rows that do not name what is typed.
function partsList(view) {
  const list = document.querySelector(".mad-bom");
  if (!list) return;
  list.addEventListener("click", (ev) => {
    const row = ev.target.closest("tr[data-item]");
    if (row && !ev.target.closest("a")) view.pickItem(row.dataset.item);
  });
  const filter = list.querySelector(".mad-filter");
  filter.addEventListener("input", () => {
    const words = filter.value.toLowerCase().split(/\s+/).filter(Boolean);
    list.querySelectorAll("tbody").forEach((body) => {
      const rows = [...body.querySelectorAll("tr[data-item]")];
      rows.forEach((r) => (r.hidden = !words.every((w) => r.textContent.toLowerCase().includes(w))));
      body.hidden = rows.every((r) => r.hidden);
    });
  });
  const fromHash = () => {
    const row = document.getElementById(location.hash.slice(1));
    if (row?.matches(".mad-bom tr[data-item]")) view.pickItem(row.dataset.item);
  };
  window.addEventListener("hashchange", fromHash);
  fromHash();
}

// A chapter's page: the view follows the active card, a chip shows its part in that card's step, and each row of
// the chapter's parts list that a step of the chapter fits gets a button that opens that step and shows the part
// there (GitBuilding writes that list: a row is its part's by the sheet it links).
function chapter(view, data, cards) {
  cards.follow(view.setStage);
  cards.chips(view.pickItem);
  const bySheet = new Map(Object.entries(data.items).map(([key, it]) => [it.sheet, key]));
  document.querySelectorAll(".pagebom li").forEach((li) => {
    const key = bySheet.get(li.querySelector("a.bom")?.getAttribute("href"));
    const k = key ? view.stageOf(key) : -1;
    if (k < 0 || !view.draws(key)) return;
    const b = tag("button", { type: "button", className: "mad-show-button", textContent: "Show" });
    b.title = "Show this part in the 3D view, at the step that fits it";
    b.addEventListener("click", () => {
      cards.open(k, "nearest");
      view.pickItem(key);
    });
    li.append(" ", b);
  });
}

async function views(cards) {
  const el = document.querySelector(".mad-view");
  if (!el) return;
  try {
    const data = await model();
    const view = await mount(el, data);
    partsList(view);
    if (cards) chapter(view, data, cards);
  } catch (error) {
    console.error(error);
    el.querySelector(".mad-info").textContent = "The 3D view could not be shown here. The parts list and the steps do not need it.";
  }
}

function copyButtons() {
  document.querySelectorAll(".mad-paste button").forEach((b) =>
    b.addEventListener("click", async () => {
      await navigator.clipboard.writeText(b.previousElementSibling.textContent);
      b.textContent = "Copied";
    }),
  );
}

// The Pages site writes versions.json into each copy of the guide: {"latest": "v1.1", "versions": [{"id", "path"}]},
// each path relative to that copy. A copy that is not the latest says so, and links the release notes of every
// machine release after it. The picker and "Read the latest" open the same page in the other copy, or that copy's
// first page where it has no such page.
const versionKey = (id) => id.replace(/^v/, "").split(".").map(Number);
const newer = (a, b) => {
  const [x, y] = [versionKey(a), versionKey(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
};

async function samePageIn(path) {
  const copy = new URL(path, root).href;
  const here = location.href.slice(root.length);
  const target = copy + here;
  const res = await fetch(target.split("#")[0], { method: "HEAD" }).catch(() => null);
  return res && res.ok ? target : copy;
}

async function versions() {
  const me = await fetch(root + "assets/guide.json").then((r) => r.json());
  const bar = document.createElement("div");
  bar.className = "mad-version";
  if (me.preview) {
    bar.textContent = me.commit ? `Preview from commit ${me.commit.slice(0, 10)}, not a release.` : "Preview, not a release.";
    document.body.prepend(bar);
    return;
  }
  const res = await fetch(root + "versions.json").catch(() => null);
  if (!res || !res.ok) return;
  const all = await res.json();
  const mine = me.machine.replace(/^machine-/, "");
  const select = document.createElement("select");
  select.setAttribute("aria-label", "Machine version");
  for (const v of all.versions) select.add(new Option(`Machine ${v.id}`, v.path, false, v.id === mine));
  select.addEventListener("change", async () => (location.href = await samePageIn(select.value)));
  if (mine !== all.latest) {
    const latest = all.versions.find((v) => v.id === all.latest);
    bar.append(`You are reading the guide for machine ${mine}; the latest is ${all.latest}. `);
    if (latest) {
      const a = link("Read the latest", await samePageIn(latest.path));
      bar.append(a, " · ");
    }
    const since = all.versions.filter((v) => newer(v.id, mine)).sort((a, b) => (newer(a.id, b.id) ? 1 : -1));
    bar.append("What changed: ");
    since.forEach((v, i) => {
      bar.append(link(v.id, `${me.notes}machine-${v.id}`, `The release notes of machine ${v.id}`));
      bar.append(i < since.length - 1 ? ", " : " ");
    });
    bar.classList.add("old");
  }
  bar.append(select);
  document.body.prepend(bar);
}

tickBoxes();
fitView();
views(cardList());
if (document.querySelector(".mad-progress")) model().then(progress);
copyButtons();
versions().catch(() => {});
