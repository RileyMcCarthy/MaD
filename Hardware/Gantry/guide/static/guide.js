// The guide's own script, on every page: the 3D step views, the copy buttons, and the version picker.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const root = new URL("../", import.meta.url).href;
const HEIGHT = 440;
const DIM = 0.18;
const PICK_MM = 3; // a cable is a few mm thick: its click target is this much wider all round, and never drawn
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const narrow = window.matchMedia("(max-width: 700px)");
const backdrop = () => new THREE.Color(dark.matches ? 0x1e2126 : 0xf3f4f6);

let nodesPromise;
const nodes = () => (nodesPromise ??= fetch(root + "assets/nodes.json").then((r) => r.json()));
let glbPromise;
const machine = () => (glbPromise ??= new GLTFLoader().loadAsync(root + "assets/guide.glb").then((g) => g.scene));

function frame(camera, controls, objects) {
  const box = new THREE.Box3();
  objects.forEach((o) => box.expandByObject(o));
  if (box.isEmpty()) return;
  const centre = box.getCenter(new THREE.Vector3());
  const size = Math.max(box.getSize(new THREE.Vector3()).length(), 60);
  controls.target.copy(centre);
  camera.position.copy(centre).add(new THREE.Vector3(size * 1.2, -size * 1.5, size * 0.95));
  camera.up.set(0, 0, 1);
  controls.update();
}

// A cable's click target: its own tube pushed out along its normals by PICK_MM, a child of its mesh that the
// raycaster hits but the renderer never draws.
const unseen = new THREE.MeshBasicMaterial({ visible: false });
function addPickProxy(node) {
  const meshes = [];
  node.traverse((m) => m.isMesh && meshes.push(m));
  for (const m of meshes) {
    const g = m.geometry.clone();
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
    m.add(proxy);
  }
}

async function mount(el) {
  const views = JSON.parse(el.dataset.views);
  const info = await nodes();
  const scene = new THREE.Scene();
  scene.background = backdrop();
  dark.addEventListener("change", () => (scene.background = backdrop()));
  scene.add(new THREE.HemisphereLight(0xffffff, 0x7a7f87, 2.2));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(400, -600, 900);
  scene.add(sun);

  const bar = document.createElement("div");
  bar.className = "mad-views";
  const canvasBox = document.createElement("div");
  canvasBox.className = "mad-canvas";
  const pick = document.createElement("p");
  pick.className = "mad-pick";
  pick.textContent = "Loading the model...";
  el.append(bar, canvasBox, pick);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.setSize(canvasBox.clientWidth, HEIGHT);
  canvasBox.appendChild(renderer.domElement);
  const camera = new THREE.PerspectiveCamera(30, canvasBox.clientWidth / HEIGHT, 1, 20000);
  const controls = new OrbitControls(camera, renderer.domElement);

  const model = (await machine()).clone(true);
  const meshes = [];
  model.traverse((m) => m.isMesh && meshes.push(m));
  for (const m of meshes) {
    m.userData.solid = m.material;
    m.userData.faint = m.material.clone();
    Object.assign(m.userData.faint, { transparent: true, opacity: DIM, depthWrite: false });
  }
  scene.add(model);
  const parts = model.children.filter((n) => n.name in info);
  parts.filter((n) => info[n.name][2].startsWith("harness.html#")).forEach(addPickProxy);
  let lit = [];
  let faded = [];

  // A view shows the parts fitted by its step (upto, a rank) or only the parts it names (only), and lights those in
  // its focus: steps by rank, or parts by name (names); a view with neither lights everything it shows.
  function show(view) {
    const only = view.only ? new Set(view.only) : null;
    const focus = new Set(view.focus ?? []);
    const names = view.names ? new Set(view.names) : null;
    const inFocus = (n) =>
      names ? names.has(n.name) : only ? focus.has(n.name) : focus.size === 0 || focus.has(info[n.name][0]);
    lit = [];
    faded = [];
    for (const n of parts) {
      n.visible = only ? only.has(n.name) : info[n.name][0] < view.upto;
      if (!n.visible) continue;
      const on = inFocus(n);
      (on ? lit : faded).push(n);
      n.traverse((m) => m.isMesh && !m.userData.proxy && (m.material = on ? m.userData.solid : m.userData.faint));
    }
    frame(camera, controls, lit.length ? lit : faded);
    bar.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view.label)));
    pick.textContent = "Click a part to see what it is.";
    el.dataset.view = view.label;
    el.dataset.visible = String(parts.filter((n) => n.visible).length);
  }

  for (const v of views) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.view = v.label;
    b.textContent = v.label;
    b.addEventListener("click", () => show(v));
    bar.appendChild(b);
  }
  el.showView = (label) => {
    const v = views.find((x) => x.label === label);
    if (v) show(v);
  };

  const ray = new THREE.Raycaster();
  renderer.domElement.addEventListener("click", (ev) => {
    const r = renderer.domElement.getBoundingClientRect();
    const p = new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(p, camera);
    // A lit part is what the step is about: it wins over a faded part in front of it.
    const hit = ray.intersectObjects(lit, true)[0] ?? ray.intersectObjects(faded, true)[0];
    if (!hit) return;
    let n = hit.object;
    while (n.parent !== model) n = n.parent;
    const [, title, sheet] = info[n.name];
    pick.replaceChildren(document.createTextNode(title + ": "));
    const a = document.createElement("a");
    a.href = root + sheet;
    a.textContent = "open its page";
    pick.append(a);
    el.dataset.picked = n.name;
  });
  new ResizeObserver(() => {
    renderer.setSize(canvasBox.clientWidth, HEIGHT);
    camera.aspect = canvasBox.clientWidth / HEIGHT;
    camera.updateProjectionMatrix();
  }).observe(canvasBox);
  renderer.setAnimationLoop(() => renderer.render(scene, camera));
  show(views[0]);
  el.dataset.loaded = "true";
}

function showButtons() {
  const viewer = document.querySelector(".mad-step-view");
  document.querySelectorAll(".mad-show").forEach((s) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "mad-show-button";
    b.textContent = "Show";
    b.title = "Show this in the 3D view";
    b.addEventListener("click", () => {
      viewer?.showView?.(s.dataset.view);
      viewer?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    s.replaceWith(b);
  });
}

// On a narrow screen the 3D view comes before the step's parts list, which is long.
function placeViewer() {
  const viewer = document.querySelector(".mad-step-view");
  const bom = document.querySelector(".pagebom");
  if (!viewer || !bom) return;
  const place = () => (narrow.matches ? bom.before(viewer) : bom.after(viewer));
  narrow.addEventListener("change", place);
  place();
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

function link(text, href, title) {
  const a = document.createElement("a");
  a.href = href;
  a.textContent = text;
  if (title) a.title = title;
  return a;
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

document.querySelectorAll(".mad-step-view").forEach((el) => mount(el).catch((e) => (el.dataset.error = String(e))));
placeViewer();
showButtons();
copyButtons();
versions().catch(() => {});
