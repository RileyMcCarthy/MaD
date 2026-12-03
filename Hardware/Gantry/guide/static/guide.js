// The guide's own script, on every page: the 3D view (the whole machine beside the list of every part on the first
// page; a step's parts coming together on a step's page), the copy buttons, and the version picker.
//
// assets/model.json (guide/build.py) says what each page's view shows and when each node moves: this script only
// interpolates. A step's clock runs from 0 (apart) to 1 (fitted) over its stages; a node is offset by what is left of
// each of its moves, and fades in over its fade span.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const root = new URL("../", import.meta.url).href;
const GHOST = 0.18; // how solid a part is drawn when it is not what the view is about
const PICK_MM = 3; // a cable is a few mm thick: its click target is this much wider all round, and never drawn
const PICK_MIN = 220; // a part picked from a list is framed no closer than a view this many mm across
const DRAG_PX = 5; // a press that moves further than this turns the view; it does not pick a part
const SECONDS = { perWeight: 1.0, least: 1.5, most: 16 }; // how long a play takes: per unit of a stage's weight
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
  if (it.buy) li.append(" · ", outLink(it.buy.label, it.buy.url));
  if (it.budget) li.append(" · budget: ", it.budget.url ? outLink(it.budget.label, it.budget.url) : it.budget.text);
  if (it.files) li.append(" · ", outLink("STL", it.files.stl), " · ", outLink("STEP", it.files.step));
  it.steps.forEach(([label, href]) => li.append(" · ", link(label, root + href)));
  return li;
}

// A page's view: its controls, canvas and panel are in the page already (guide/build.py view_div), so nothing
// moves when the model arrives.
async function mount(el, data) {
  const page = data.pages[el.dataset.page];
  const stages = page.stages ?? [];
  const timed = stages.some((s) => s.weight > 0);
  const stageOf = new Map();
  stages.forEach((s, i) => s.nodes.forEach((n) => stageOf.has(n) || stageOf.set(n, i)));

  const part = (name) => el.querySelector(`.mad-${name}`);
  const [play, restart, earlier, later, whole, reset] = ["play", "restart", "earlier", "later", "whole", "reset"].map(part);
  const scrub = part("scrub").querySelector("input");
  const ghost = part("check").querySelector("input");
  const [scopeText, box, info] = ["scope", "canvas", "info"].map(part);
  const stageButtons = [...document.querySelectorAll(".mad-stage-button")];

  // --- the scene
  const scene = new THREE.Scene();
  scene.background = backdrop();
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
  dark.addEventListener("change", () => {
    scene.background = backdrop();
    draw();
  });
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
  const nodes = new Map(); // name -> {mesh, home: its box where it is fitted, away: how far apart it starts}
  const looks = new Map(); // a part kind's material -> the same, ghosted and picked
  for (const mesh of machine.children) {
    if (!(mesh.name in data.nodes)) continue;
    if (!looks.has(mesh.material)) {
      const faint = mesh.material.clone();
      Object.assign(faint, { transparent: true, opacity: GHOST, depthWrite: false });
      const picked = mesh.material.clone();
      picked.emissive = new THREE.Color(ACCENT);
      picked.emissiveIntensity = 0.55;
      looks.set(mesh.material, { faint, picked });
    }
    mesh.userData.solid = mesh.material;
    if (data.nodes[mesh.name].cut) addPickProxy(mesh);
    mesh.geometry.computeBoundingBox();
    const away = new THREE.Vector3();
    (page.moves?.[mesh.name] ?? []).forEach((m) => away.add(new THREE.Vector3(m[2], m[3], m[4])));
    nodes.set(mesh.name, { mesh, home: mesh.geometry.boundingBox.clone(), away });
  }

  // --- what is shown: the scope (the whole page, or one stage), the clock within it, and what is picked out
  const state = { scope: stages.length > 1 ? 0 : null, t: timed && !still.matches ? 0 : 1, playing: false, lit: new Set() };
  const inPage = (name) => (stages.length ? stageOf.has(name) : true);
  const clock = () => {
    const [a, b] = state.scope === null ? [0, 1] : stages[state.scope].span;
    return a + state.t * (b - a);
  };
  const current = (T) => {
    if (state.scope !== null) return state.scope;
    let k = 0;
    stages.forEach((s, i) => s.span[0] <= T && s.weight > 0 && (k = i));
    return T >= 1 ? stages.length - 1 : k;
  };

  function fade(mesh, opacity) {
    const m = (mesh.userData.fading ??= mesh.userData.solid.clone());
    Object.assign(m, { transparent: true, opacity, depthWrite: opacity > 0.5 });
    return m;
  }

  function apply() {
    const T = clock();
    const now = stages.length ? current(T) : -1;
    for (const [name, { mesh }] of nodes) {
      const k = stageOf.get(name);
      let shown;
      if (page.mode === "home") shown = true;
      else if (k === undefined) shown = page.mode === "step" && data.nodes[name].rank < page.first;
      else if (page.mode === "bench" && state.scope !== null) shown = stages[state.scope].nodes.includes(name);
      else shown = k <= now;
      let opacity = 1;
      mesh.position.set(0, 0, 0);
      if (shown && k !== undefined) {
        for (const [t0, t1, x, y, z] of page.moves[name] ?? []) {
          const left = 1 - ease(clamp01((T - t0) / (t1 - t0)));
          mesh.position.x += x * left;
          mesh.position.y += y * left;
          mesh.position.z += z * left;
        }
        const f = page.fades[name];
        if (f) opacity = clamp01((T - f[0]) / (f[1] - f[0]));
      }
      mesh.visible = shown && opacity > 0;
      if (!mesh.visible) continue;
      const { faint, picked } = looks.get(mesh.userData.solid);
      const context = stages.length > 0 && k === undefined;
      if (state.lit.has(name)) mesh.material = picked;
      else if (state.lit.size || (context && ghost.checked)) mesh.material = faint;
      else mesh.material = opacity < 1 ? fade(mesh, opacity) : mesh.userData.solid;
    }
    scrub.value = String(Math.round(state.t * 1000));
    scrub.setAttribute("aria-valuetext", `${Math.round(state.t * 100)} % fitted`);
    play.textContent = state.playing ? "Pause" : "Play";
    scopeText.textContent = state.scope === null ? "Whole step" : `${stages[state.scope].id} (${state.scope + 1} of ${stages.length})`;
    whole.hidden = state.scope === null;
    earlier.disabled = state.scope === null || state.scope === 0;
    later.disabled = state.scope === stages.length - 1;
    stageButtons.forEach((b) => b.setAttribute("aria-pressed", String(state.scope !== null && b.dataset.stage === stages[state.scope].id)));
    draw();
  }

  // The camera looks at these nodes, where they are fitted and where they start from: set once, never while a
  // stage plays.
  function frame(names, least = 60) {
    const all = new THREE.Box3();
    for (const name of names) {
      const n = nodes.get(name);
      if (!n) continue;
      all.union(n.home);
      all.union(n.home.clone().translate(n.away));
    }
    if (all.isEmpty()) return;
    const centre = all.getCenter(new THREE.Vector3());
    const size = Math.max(all.getSize(new THREE.Vector3()).length(), least);
    controls.target.copy(centre);
    camera.position.copy(centre).add(new THREE.Vector3(size * 1.2, -size * 1.5, size * 0.95));
    controls.update();
    draw();
  }
  const scopeNodes = () => (state.scope === null ? [...nodes.keys()].filter(inPage) : stages[state.scope].nodes);
  // What a list asks for is shown where the reader can see it.
  const reveal = () => el.scrollIntoView({ behavior: still.matches ? "auto" : "smooth", block: "nearest" });

  let started = 0;
  let ticking = 0;
  function tick(time) {
    const weight = state.scope === null ? stages.reduce((w, s) => w + s.weight, 0) : stages[state.scope].weight;
    const seconds = Math.min(SECONDS.most, Math.max(SECONDS.least, weight * SECONDS.perWeight));
    started ||= time - state.t * seconds * 1000;
    state.t = clamp01((time - started) / (seconds * 1000));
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
  function markRows(keys) {
    const rows = [...document.querySelectorAll(".mad-bom tr[data-item]")];
    rows.forEach((r) => r.classList.toggle("mad-on", keys.includes(r.dataset.item)));
    rows.find((r) => r.classList.contains("mad-on") && !r.hidden)?.scrollIntoView({ block: "nearest" });
  }
  // Nothing is picked out: the controls that move the parts start from here, so the motion is not ghosted.
  function unpick() {
    state.lit = new Set();
    info.textContent = "Click a part to see what it is and where to get it.";
    markRows([]);
  }
  function pickNode(name) {
    const n = data.nodes[name];
    state.lit = new Set([name]);
    describe(n.title, n.what, n.items, n.cut);
    markRows(n.items.map(([key]) => key));
    apply();
  }
  function pickItem(key) {
    const it = data.items[key];
    const here = it.nodes.filter((n) => nodes.has(n) && inPage(n));
    if (page.mode !== "home") {
      state.scope = null;
      state.t = 1;
    }
    state.lit = new Set(here);
    describe(`${it.qty} in the machine.`, here.length ? "" : "It is not drawn in this view.", [[key, 0]], null);
    markRows([key]);
    frame(here.length ? here : scopeNodes(), here.length ? PICK_MIN : undefined);
    setPlaying(false);
    reveal();
  }
  // A stage is shown apart, ready to play (or playing, when its own words were clicked); fitted where motion is
  // not wanted.
  function setScope(k, run) {
    state.scope = k;
    unpick();
    state.t = still.matches ? 1 : 0;
    frame(scopeNodes());
    setPlaying(run && !still.matches);
  }

  const ray = new THREE.Raycaster();
  let pressed = null;
  renderer.domElement.addEventListener("pointerdown", (ev) => (pressed = [ev.clientX, ev.clientY]));
  renderer.domElement.addEventListener("pointerup", (ev) => {
    if (!pressed || Math.hypot(ev.clientX - pressed[0], ev.clientY - pressed[1]) > DRAG_PX) return;
    const r = renderer.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
    // What the view is about wins over a ghosted part in front of it.
    const seen = [...nodes.values()].filter((n) => n.mesh.visible).map((n) => n.mesh);
    const first = (meshes) => ray.intersectObjects(meshes, true)[0];
    const hit = first(seen.filter((m) => m.material !== looks.get(m.userData.solid).faint)) ?? first(seen);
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
  whole.addEventListener("click", () => setScope(null, false));
  earlier.addEventListener("click", () => setScope(state.scope - 1, false));
  later.addEventListener("click", () => setScope(state.scope === null ? 0 : state.scope + 1, false));
  reset.addEventListener("click", () => frame(state.lit.size ? [...state.lit] : scopeNodes()));
  box.addEventListener("keydown", (ev) => {
    if (ev.key !== " " || !timed) return;
    ev.preventDefault();
    toggle();
  });

  frame(scopeNodes());
  unpick();
  apply();
  return {
    pickItem,
    stage: (id) => {
      setScope(stages.findIndex((s) => s.id === id), true);
      reveal();
    },
    has: (key) => data.items[key].nodes.some((n) => nodes.has(n) && inPage(n)),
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

// A step's page: a sub-step that fits something plays its stage (its Show button, or a click anywhere on it but a
// link), and each row of the step's parts list that the view draws picks its part out (GitBuilding writes that
// list: a row is its part's by the sheet it links).
function stepLists(view, data) {
  document.querySelectorAll(".mad-stage-button").forEach((b) => {
    b.closest("li").addEventListener("click", (ev) => ev.target.closest("a") || view.stage(b.dataset.stage));
  });
  const bySheet = new Map(Object.entries(data.items).map(([key, it]) => [it.sheet, key]));
  document.querySelectorAll(".pagebom li").forEach((li) => {
    const key = bySheet.get(li.querySelector("a.bom")?.getAttribute("href"));
    if (!key || !view.has(key)) return;
    const b = tag("button", { type: "button", className: "mad-show-button", textContent: "Show" });
    b.title = "Show this part in the 3D view";
    b.addEventListener("click", () => view.pickItem(key));
    li.append(" ", b);
  });
}

async function views() {
  const el = document.querySelector(".mad-view");
  if (!el) return;
  try {
    const data = await model();
    const view = await mount(el, data);
    partsList(view);
    stepLists(view, data);
  } catch {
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

views();
copyButtons();
versions().catch(() => {});
