const {chromium} = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true, args: ["--use-angle=metal", "--no-sandbox"]});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    const output = path.join(__dirname, "../build/reports/skin");
    fs.mkdirSync(output, {recursive: true});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", msg => { if (msg.text().includes("[Lattice")) console.log(msg.text()); });
    page.on("dialog", dialog => dialog.accept());
    await page.goto(process.env.BLOCKBENCH_URL || "http://127.0.0.1:8794/");
    await page.waitForFunction(() => typeof Codecs !== "undefined" && typeof Plugin !== "undefined");
    if (await page.locator("#loading_error_message").isVisible()) throw Error("Blockbench host did not load");
    await page.evaluate(async () => { if (Plugins.loading_promise) await Plugins.loading_promise; });
    await page.evaluate(async content => new Plugin().loadFromFile({path: "lattice_model_components.js",
      name: "lattice_model_components.js", content}, true), fs.readFileSync(path.join(__dirname, "../lattice_model_components.js"), "utf8"));
    const result = await page.evaluate(() => {
      const check = (condition, message) => { if (!condition) throw Error(message); };
      const plugin = LatticeModelComponents;
      check(Mesh.prototype.menu.structure.includes(BarItems.lattice_skin), "Mesh context menu action");
      function strip(parent) {
        const vertices = {}, faces = {};
        for (let i = 0; i < 5; i++) {
          vertices["a" + i] = [-3, 6 * i, 0];
          vertices["b" + i] = [3, 6 * i, 0];
          if (!i) continue;
          const keys = ["a" + (i-1), "b" + (i-1), "b" + i, "a" + i];
          faces["f" + i] = {vertices: keys, uv: Object.fromEntries(keys.map(k => [k, [k[0] === "a" ? 0 : 8, 16 - 4 * Number(k[1])]]))};
        }
        const mesh = new Mesh({name: "ribbon", vertices, faces}).addTo(parent).init();
        mesh.select();
        BarItems.selection_mode.set("vertex");
        return mesh;
      }
      function edit(mesh, keys, values) {
        mesh.getSelectedVertices(true).replace(keys);
        BarItems.lattice_skin.click();
        check(Dialog.open?.id === "lattice_skin", "open skin editor");
        Dialog.open.setFormValues(values);
        Dialog.open.confirm();
        check(!Dialog.open, "apply skin weights");
      }
      newProject(Formats.free);
      const mount = new Group({name: "mount", origin: [3, 0, 0], rotation: [0, 0, 30]}).init();
      let mesh = strip(mount);
      const base = new Group({name: "base", origin: [3, 0, 0]}).addTo(mount).init();
      const tip = new Group({name: "tip", origin: [3, 12, 0]}).addTo(base).init();
      const weights = {bone0: base.uuid, weight0: 1, bone1: tip.uuid, weight1: 3};
      edit(mesh, ["a2", "b2"], weights);
      check(mesh.lattice_weights.a2[tip.uuid] === .75 && !mesh.lattice_weights.a1, "weights on selection only");
      Undo.undo();
      check(!mesh.lattice_weights.a2, "Group Undo");
      Undo.redo();
      check(mesh.lattice_weights.b2[base.uuid] === .25, "Group Redo");
      const original = mesh.mesh.geometry.attributes.position.array.slice();
      plugin.startPreview();
      plugin.preview.manual = true;
      const close = (a, b) => Math.abs(a-b) < 1e-4;
      check(original.every((v, i) => close(v, mesh.mesh.geometry.attributes.position.array[i])), "rotated bind pose");
      tip.mesh.position.x += 8;
      plugin.preview.tick(0);
      const deformed = mesh.mesh.geometry.attributes.position.array;
      check(deformed.some((v, i) => close(v - original[i], 6)), "weighted position in parent space");
      check(mesh.vertices.a2[0] === -3, "preview preserves authored mesh");
      const group = Codecs.project.compile({raw: true});
      check(!plugin.preview && original.every((v, i) => v === mesh.mesh.geometry.attributes.position.array[i]), "restore on save");
      check(group.lattice.skins[mesh.uuid].a2[tip.uuid] === .75 && !("lattice_weights" in group.elements[0]), "namespaced export");
      newProject(Formats.free);
      Codecs.project.parse(structuredClone(group), "group.bbmodel");
      mesh = Mesh.all[0];
      mesh.select();
      BarItems.selection_mode.set("vertex");
      check(mesh.lattice_weights.a2[tip.uuid] === .75, "Group roundtrip");
      const copy = mesh.duplicate();
      check(plugin.capture().skins[copy.uuid].a2[tip.uuid] === .75, "duplicate weights");
      copy.remove();
      mesh.select();
      edit(mesh, ["a2", "b2"], {operation: "clear"});
      check(!plugin.capture().skins, "clear weights");
      const cleared = Codecs.project.compile({raw: true});
      check(!cleared.lattice?.skins && !cleared.unhandled_root_fields?.lattice?.skins, "cleared backup");

      newProject(Formats.free);
      Project.name = "ribbon";
      const rig = new Armature({name: "rig"}).init();
      const root = new ArmatureBone({name: "lower", length: 12}).addTo(rig).init();
      const bend = new ArmatureBone({name: "upper", origin: [0, 12, 0], length: 12}).addTo(root).init();
      mesh = strip(rig);
      for (let i = 0; i < 5; i++) {
        edit(mesh, ["a" + i, "b" + i], {operation: "set", bone0: root.uuid, weight0: 4-i, bone1: bend.uuid, weight1: i});
      }
      check(bend.getVertexWeight(mesh, "a4") === 1 && root.getVertexWeight(mesh, "b2") === .5, "native editing");
      Undo.undo();
      check(bend.getVertexWeight(mesh, "a4") === 0, "Armature Undo");
      Undo.redo();
      check(bend.getVertexWeight(mesh, "a4") === 1, "Armature Redo");
      const clip = new Animation({name: "bend", length: 2, loop: "loop"}).add(false);
      const animator = clip.getBoneAnimator(bend);
      for (const [time, z] of [[0, 0], [1, 60], [2, 0]]) {
        animator.addKeyframe({channel: "rotation", time, data_points: [{x: 0, y: 0, z}]});
      }
      const native = Codecs.project.compile({raw: true});
      check(!native.lattice, "native-only armature needs no extension");
      newProject(Formats.free);
      Codecs.project.parse(structuredClone(native), "ribbon.bbmodel");
      mesh = Mesh.all[0];
      const joint = ArmatureBone.all.find(b => b.name === "upper");
      check(joint.getVertexWeight(mesh, "a3") === .75, "Armature roundtrip");
      Modes.options.animate.select();
      Animation.all[0].select();
      Timeline.setTime(1);
      Animator.preview();
      const offsets = mesh.getArmature().calculateVertexDeformation(mesh);
      check(close(offsets.a3[0], .75 * (1.5 - 6 * Math.sin(Math.PI / 3))), "native animated bend");
      Modes.options.edit.select();
      mesh.select();
      BarItems.selection_mode.set("vertex");
      mesh.getSelectedVertices(true).replace(["a3", "b3"]);
      BarItems.lattice_skin.click();
      return {native, group};
    });
    for (const [name, model] of Object.entries(result)) fs.writeFileSync(path.join(output, name + ".bbmodel"), JSON.stringify(model, null, 2));
    await page.locator("#lattice_skin").waitFor({state: "visible"});
    await page.screenshot({path: path.join(output, "editor.png")});
    await page.evaluate(() => {
      Plugins.all.find(plugin => plugin.id === "lattice_model_components").unload();
      if (BarItems.lattice_skin || Dialog.open?.id === "lattice_skin" ||
          Mesh.prototype.menu.structure.some(entry => entry?.id === "lattice_skin")) throw Error("skin UI leaked");
    });
    if (errors.length) throw Error(errors.join("\n"));
    console.log("PASS Blockbench Group and Armature skin editing, Undo/Redo, preview, round trip and cleanup");
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
