const {chromium} = require("playwright");
const fs = require("node:fs");
const path = require("node:path");

(async () => {
  const browser = await chromium.launch({executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true, args: ["--use-angle=metal", "--no-sandbox"]});
  try {
    const page = await browser.newPage({viewport: {width: 1280, height: 900}});
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("dialog", dialog => dialog.accept());
    await page.goto(process.env.BLOCKBENCH_URL || "http://127.0.0.1:8794/");
    await page.waitForFunction(() => typeof Codecs !== "undefined" && typeof Plugin !== "undefined");
    await page.evaluate(async () => { if (Plugins.loading_promise) await Plugins.loading_promise; });
    await page.evaluate(async content => new Plugin().loadFromFile({path: "lattice_model_components.js",
      name: "lattice_model_components.js", content}, true), fs.readFileSync(path.join(__dirname, "../lattice_model_components.js"), "utf8"));
    // The native element panel form is rebuilt ~50ms after loaded_plugin.
    await page.waitForFunction(() => {
      const form = window.Interface?.Panels?.element?.form;
      return !!(form && form.form_data && form.form_data["locator__lattice_light"]);
    }, {timeout: 10000});
    const result = await page.evaluate(() => {
      const check = (condition, message) => { if (!condition) throw Error(message); };
      // Lights and emitters are edited through the native element panel via the
      // registered `lattice_fields` nested InputForm.
      const fields = (property) => {
        const form = Interface.Panels.element.form.form_data["locator__" + property];
        check(form && form.nested, "element panel must host the " + property + " fields");
        return form.nested;
      };
      const setField = (form, id, value) => {
        const input = form.form_data[id];
        check(input, "field " + id + " missing");
        input.setValue(value);
        input.change();
      };
      newProject(Formats.bedrock);
      Project.name = "light_locator_demo";
      Project.geometry_name = "light_locator_demo";
      const bone = new Group({name: "lamp_mount", origin: [0, 16, 0]}).init();
      bone.select();
      // The native element panel is a tab attached to the transform panel.
      Panels.transform.selectTab(Panels.element);
      // Lights are added from the native outliner "add element" dropdown.
      check(BarItems.add_element?.side_menu, "outliner add_element side menu missing");
      const structure = BarItems.add_element.side_menu.structure.map(item => typeof item === "string" ? item : item?.id);
      check(structure.includes("lattice_add_light"), "add_element dropdown must contain the Lattice light entry");
      check(structure.includes("lattice_add_emitter"), "add_element dropdown must contain the Lattice emitter entry");
      check(structure.includes("add_locator"), "native locator entry must remain");
      BarItems.lattice_add_light.click();
      let locator = Locator.all.find(node => node.lattice_light?.type);
      check(locator && locator.parent === bone, "Placed light must be an owned native locator");
      check(locator.lattice_light.type === "point", "new light defaults to point");
      const uuid = locator.uuid;
      const form = () => fields("lattice_light");
      setField(form(), "type", "area");
      setField(form(), "intensity", 12);
      setField(form(), "range", 192);
      setField(form(), "width", 32);
      setField(form(), "height", 16);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.type === "area" && locator.lattice_light.width === 32, "Element panel did not save light fields");
      const colorField = form().form_data.color;
      check(colorField && colorField.colorpicker, "native color picker missing");
      colorField.colorpicker.set("#22aaff");
      colorField.change();
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.color === "#22aaff", "Color picker value was not saved");
      Undo.initEdit({elements: [locator]});
      locator.position = [32, 24, 0];
      locator.rotation = [0, 0, 90];
      Undo.finishEdit("Move light");
      check(LatticeModelComponents.capture().lights[0].position[0] === 32, "Locator translation was not captured");
      Undo.undo();
      check(Locator.all.find(node => node.uuid === uuid).position[0] === 0, "Light movement Undo failed");
      Undo.redo();
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.position[0] === 32 && locator.lattice_light.color === "#22aaff", "Light movement Redo lost settings");
      const compiled = Codecs.project.compile({raw: true});
      check(compiled.lattice.lights[0].position[1] === 8, "Parent-local position conversion failed");
      check(compiled.lattice.lights[0].rotation[2] === 90, "Rotation was not exported");
      newProject(Formats.bedrock);
      Codecs.project.parse(compiled, "lights.bbmodel");
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator && locator.lattice_light.type === "area", "bbmodel round trip lost light");
      locator.select();
      setField(form(), "type", "volumetric");
      setField(form(), "temperature", 2700);
      setField(form(), "use_temperature", true);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.temperature === 2700, "Optional temperature was not saved");
      setField(form(), "use_temperature", false);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.temperature === undefined && locator.lattice_light.color === "#22aaff", "Disabling temperature lost HEX tint");
      const duplicate = locator.duplicate();
      const captured = LatticeModelComponents.capture();
      check(captured.lights.length === 2 && new Set(captured.lights.map(light => light.id)).size === 2, "Native duplication lost light identity");
      duplicate.remove();
      LatticeModelComponents.startPreview();
      check(LatticeModelComponents.preview.overlay.children.some(node => node.name === "Lattice light: " + uuid), "Preview did not contain a light marker");
      LatticeModelComponents.stopPreview();
      check(!Canvas.scene.children.some(node => node.name === "Lattice component preview"), "Preview cleanup leaked light objects");
      locator = Locator.all.find(node => node.uuid === uuid);
      locator.select();
      setField(form(), "type", "spot");
      setField(form(), "inner_angle", 12);
      setField(form(), "outer_angle", 36);
      setField(form(), "shadows", false);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.type === "spot" && locator.lattice_light.inner_angle === 12 && locator.lattice_light.outer_angle === 36 && locator.lattice_light.shadows === false, "Spot light fields were not saved");
      check(locator.lattice_light.width === undefined && locator.lattice_light.two_sided === undefined, "Area-only fields leaked into a spot light");
      const spotModel = Codecs.project.compile({raw: true});
      check(spotModel.lattice.lights[0].type === "spot" && spotModel.lattice.lights[0].inner_angle === 12 && spotModel.lattice.lights[0].outer_angle === 36 && spotModel.lattice.lights[0].shadows === false, "Spot fields were not exported");
      // Always-on orange line wireframes in the viewport.
      const wireframe = () => {
        const node = Locator.all.find(item => item.uuid === uuid);
        const mesh = node.mesh || Project.nodes_3d[node.uuid];
        const wf = mesh && mesh.children.find(child => child.name === "Lattice light wireframe: " + uuid);
        check(wf && wf.isLineSegments, "light wireframe must be pure lines");
        return wf;
      };
      const spotWire = wireframe();
      check(spotWire.material.color.getHexString() === "ff9d2e", "wireframe must be orange");
      const spotVertexCount = spotWire.geometry.attributes.position.count;
      check(spotVertexCount > 8, "spot wireframe needs circle + rays");
      setField(form(), "outer_angle", 60);
      const widerWire = wireframe();
      check(widerWire.geometry.attributes.position.count === spotVertexCount, "wireframe keeps vertex layout on angle change");
      const wideRange = Math.max(...widerWire.geometry.attributes.position.array);
      check(wideRange > 100, "spot cone radius must follow the angle");
      // Native number inputs and stored data clamp to schema-safe bounds.
      setField(form(), "outer_angle", 90);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.outer_angle < 90 && locator.lattice_light.outer_angle > 0,
        "outer angle 90 must clamp below 90: " + locator.lattice_light.outer_angle);
      const clampedWire = wireframe();
      check([...clampedWire.geometry.attributes.position.array].every(Number.isFinite),
        "clamped spot wireframe coordinates must be finite");
      check(Math.max(...clampedWire.geometry.attributes.position.array) < 1000000,
        "clamped spot wireframe must not reach tan(90) scale");
      setField(form(), "outer_angle", 30);
      setField(form(), "inner_angle", 80);
      locator = Locator.all.find(node => node.uuid === uuid);
      check(locator.lattice_light.inner_angle <= locator.lattice_light.outer_angle,
        "inner angle must not exceed outer angle: " + JSON.stringify(locator.lattice_light));
      Codecs.project.compile({ raw: true });
      LatticeModelComponents.startPreview();
      const spotPreview = LatticeModelComponents.preview.overlay.children.find(node => node.name === "Lattice light: " + uuid);
      check(spotPreview && spotPreview.children.some(node => node.isSpotLight), "Spot preview did not create a SpotLight");
      check(spotPreview.children.some(node => node.isMesh && node.geometry.type === "ConeGeometry"), "Spot preview did not create a cone marker");
      LatticeModelComponents.stopPreview();
      check(wireframe().visible, "wireframe stays visible while previewing");
      locator.visibility = false;
      LatticeModelComponents.updateLightWireframes();
      check(!wireframe().visible, "wireframe hides with the element");
      locator.visibility = true;
      LatticeModelComponents.updateLightWireframes();
      locator.select();
      setField(form(), "type", "point");
      setField(form(), "intensity", 90);
      setField(form(), "range", 240);
      const pointWire = wireframe();
      check(pointWire.geometry.attributes.position.count !== spotVertexCount, "point wireframe must switch shape");
      const model = Codecs.project.compile({raw: true});
      const emitterStructure = BarItems.add_element.side_menu.structure.map(item => typeof item === "string" ? item : item?.id);
      check(emitterStructure.includes("lattice_add_emitter"), "emitter entry must stay in the dropdown");

      // Multi-selection through the native element panel: only the edited
      // sub-field is patched onto each selected element, and mixed selections
      // never convert a plain Locator or cross-write another Lattice kind.
      const selectMany = (nodes) => {
        unselectAllElements();
        nodes[0].select();
        for (let i = 1; i < nodes.length; i++)
          nodes[i].select(new MouseEvent("click", { ctrlKey: true }), true);
        updateSelection();
      };
      const emitterForm = () => fields("lattice_emitter");
      const lightA = new Locator({
        name: "multi_light_a",
        position: [10, 0, 0],
        lattice_light: { type: "point", enabled: true, color: "#112233", intensity: 11, range: 111 },
      }).addTo(bone).init();
      const lightB = new Locator({
        name: "multi_light_b",
        position: [20, 0, 0],
        lattice_light: { type: "point", enabled: true, color: "#445566", intensity: 22, range: 222 },
      }).addTo(bone).init();
      const plain = new Locator({ name: "multi_plain", position: [30, 0, 0] }).addTo(bone).init();
      check(!plain.lattice_light || !plain.lattice_light.type, "plain locator must start without light data");
      const emitterA = new Locator({
        name: "multi_emitter_a",
        position: [40, 0, 0],
        lattice_emitter: {
          enabled: true, rate: 33, max_particles: 333, space: "local",
          particle: { lifetime: 2, speed: 9, spread: 20, size: 2, color: "#8899aa", gravity: [0, -1, 0], texture: "tex_a" },
        },
      }).addTo(bone).init();
      const emitterB = new Locator({
        name: "multi_emitter_b",
        position: [50, 0, 0],
        lattice_emitter: {
          enabled: true, rate: 44, max_particles: 444, space: "world",
          particle: { lifetime: 5, speed: 3, spread: 10, size: 1, color: "#112233", gravity: [0, 2, 0], texture: "tex_b" },
        },
      }).addTo(bone).init();

      // Two lights: editing intensity keeps each light's range/color.
      selectMany([lightA, lightB]);
      check(Outliner.selected.length === 2 && Outliner.selected.includes(lightA) && Outliner.selected.includes(lightB),
        "native multi-selection setup failed");
      setField(form(), "intensity", 77);
      check(lightA.lattice_light.intensity === 77 && lightA.lattice_light.range === 111 && lightA.lattice_light.color === "#112233",
        "multi light A was clobbered: " + JSON.stringify(lightA.lattice_light));
      check(lightB.lattice_light.intensity === 77 && lightB.lattice_light.range === 222 && lightB.lattice_light.color === "#445566",
        "multi light B was clobbered: " + JSON.stringify(lightB.lattice_light));
      Undo.undo();
      check(lightA.lattice_light.intensity === 11 && lightB.lattice_light.intensity === 22,
        "Undo did not restore both lights: " + JSON.stringify([lightA.lattice_light, lightB.lattice_light]));
      Undo.redo();
      check(lightA.lattice_light.intensity === 77 && lightB.lattice_light.intensity === 77,
        "Redo did not reapply both lights");

      // Light + plain Locator: the plain Locator must stay non-light and unexported.
      selectMany([lightA, plain]);
      setField(form(), "intensity", 88);
      check(lightA.lattice_light.intensity === 88 && lightA.lattice_light.range === 111 && lightA.lattice_light.color === "#112233",
        "light edits failed alongside a plain Locator: " + JSON.stringify(lightA.lattice_light));
      check(!plain.lattice_light || Object.keys(plain.lattice_light).length === 0,
        "plain Locator was converted into a light: " + JSON.stringify(plain.lattice_light));
      const mixedModel = Codecs.project.compile({ raw: true });
      check(mixedModel.lattice.lights.some(item => item.id === lightA.uuid),
        "selected light must remain exported");
      check(!mixedModel.lattice.lights.some(item => item.id === plain.uuid),
        "plain Locator must not be exported as a light");

      // Light + emitter: editing either kind only affects elements of that kind.
      selectMany([lightA, emitterA]);
      setField(form(), "intensity", 99);
      check(lightA.lattice_light.intensity === 99 && lightA.lattice_light.range === 111,
        "mixed light edit failed");
      check(emitterA.lattice_emitter.rate === 33 && emitterA.lattice_emitter.max_particles === 333 &&
        emitterA.lattice_emitter.particle.lifetime === 2,
        "light edit clobbered emitter: " + JSON.stringify(emitterA.lattice_emitter));
      check(!emitterA.lattice_light || !emitterA.lattice_light.type,
        "emitter gained light data: " + JSON.stringify(emitterA.lattice_light));
      setField(emitterForm(), "rate", 44);
      check(emitterA.lattice_emitter.rate === 44 && emitterA.lattice_emitter.max_particles === 333 &&
        emitterA.lattice_emitter.particle.lifetime === 2 &&
        emitterA.lattice_emitter.particle.color === "#8899aa",
        "mixed emitter edit clobbered emitter fields: " + JSON.stringify(emitterA.lattice_emitter));
      check(lightA.lattice_light.intensity === 99 && lightA.lattice_light.range === 111 &&
        lightA.lattice_light.color === "#112233",
        "emitter edit clobbered light: " + JSON.stringify(lightA.lattice_light));
      check(!lightA.lattice_emitter || !lightA.lattice_emitter.particle,
        "light gained emitter data: " + JSON.stringify(lightA.lattice_emitter));

      // Two emitters: editing rate/speed preserves each emitter's other fields.
      selectMany([emitterA, emitterB]);
      setField(emitterForm(), "rate", 55);
      setField(emitterForm(), "speed", 12);
      check(emitterA.lattice_emitter.rate === 55 && emitterA.lattice_emitter.max_particles === 333 &&
        emitterA.lattice_emitter.space === "local" && emitterA.lattice_emitter.particle.lifetime === 2 &&
        emitterA.lattice_emitter.particle.speed === 12 && emitterA.lattice_emitter.particle.color === "#8899aa" &&
        emitterA.lattice_emitter.particle.texture === "tex_a",
        "multi emitter A clobbered: " + JSON.stringify(emitterA.lattice_emitter));
      check(emitterB.lattice_emitter.rate === 55 && emitterB.lattice_emitter.max_particles === 444 &&
        emitterB.lattice_emitter.space === "world" && emitterB.lattice_emitter.particle.lifetime === 5 &&
        emitterB.lattice_emitter.particle.speed === 12 && emitterB.lattice_emitter.particle.color === "#112233" &&
        emitterB.lattice_emitter.particle.texture === "tex_b",
        "multi emitter B clobbered: " + JSON.stringify(emitterB.lattice_emitter));

      // Emitter + plain Locator: plain Locator stays untouched.
      selectMany([emitterA, plain]);
      setField(emitterForm(), "rate", 66);
      check(emitterA.lattice_emitter.rate === 66 && emitterA.lattice_emitter.particle.lifetime === 2,
        "emitter edit failed alongside plain Locator");
      check(!plain.lattice_emitter || Object.keys(plain.lattice_emitter).length === 0,
        "plain Locator was converted into an emitter: " + JSON.stringify(plain.lattice_emitter));
      const finalModel = Codecs.project.compile({ raw: true });
      check(!finalModel.lattice.emitters.some(item => item.id === plain.uuid),
        "plain Locator must not be exported as an emitter");
      check(finalModel.lattice.emitters.filter(item => item.id === emitterA.uuid || item.id === emitterB.uuid).length === 2,
        "both real emitters must remain exported");
      return {passed: true, model, captured: captured.lights};
    });
    const output = process.env.LATTICE_LIGHT_OUTPUT || path.join(__dirname, "../build/reports/lights");
    fs.mkdirSync(output, {recursive: true});
    fs.writeFileSync(path.join(output, "light_locator.bbmodel"), JSON.stringify(result.model, null, 2));
    await page.screenshot({path: path.join(output, "element-panel-light.png")});
    const unloadCleanup = await page.evaluate(async () => {
      const formFields = () => Object.keys(Interface.Panels.element.form.form_data);
      const before = {
        typeRegistered: typeof FormElement.types.lattice_fields === "function",
        hasLightField: formFields().includes("locator__lattice_light"),
        hasEmitterField: formFields().includes("locator__lattice_emitter"),
      };
      Plugins.all.find(plugin => plugin.id === "lattice_model_components").unload();
      await new Promise(resolve => setTimeout(resolve, 120));
      return {
        before,
        after: {
          typeRegistered: typeof FormElement.types.lattice_fields === "function",
          hasLightField: formFields().includes("locator__lattice_light"),
          hasEmitterField: formFields().includes("locator__lattice_emitter"),
        },
      };
    });
    if (!unloadCleanup.before.typeRegistered || !unloadCleanup.before.hasLightField || !unloadCleanup.before.hasEmitterField)
      throw Error("unload cleanup precondition failed: " + JSON.stringify(unloadCleanup.before));
    if (unloadCleanup.after.typeRegistered || unloadCleanup.after.hasLightField || unloadCleanup.after.hasEmitterField)
      throw Error("plugin unload left lattice_fields registration or element panel fields behind: " + JSON.stringify(unloadCleanup.after));
    if (errors.length) throw Error("Blockbench page errors: " + errors.join("; "));
    fs.writeFileSync(path.join(output, "report.json"), JSON.stringify({...result, model: undefined, unloadCleanup, errors}, null, 2));
    console.log("PASS Blockbench light placement via outliner dropdown, native element panel editing, movement, Undo/Redo, round trip, duplication and orange line wireframes", output);
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
