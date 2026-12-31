const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const core = require("../lattice_model_components.js");

const source = fs.readFileSync(
  path.join(__dirname, "../lattice_model_components.js"),
  "utf8",
);

test("legacy manual sync mode is fully removed from the plugin", () => {
  for (const token of [
    "旧手动同步模式",
    "旧版手动选择资源包目录",
    "lattice-live-legacy",
    "sync-config",
    "sync-now",
    "configureSync",
    "syncToGame",
    "restoreSync",
    "persistSync",
    "syncKey",
    "syncConfigs",
  ])
    assert.ok(!source.includes(token), token + " must be removed (legacy sync)");
});

test("tools menu no longer lists removed Lattice actions", () => {
  for (const token of [
    "Lattice：编辑 IK",
    "Lattice：新增粒子源",
    "Lattice：编辑粒子源",
    "Lattice：放置光源",
    "Lattice：编辑光源",
    "lattice_edit_emitter",
    "lattice_edit_light",
  ])
    assert.ok(!source.includes(token), token + " must be removed from Tools");
  assert.ok(source.includes("Lattice：编辑物理骨骼"), "physics entry stays");
  assert.ok(source.includes("Lattice：组件 JSON"), "JSON entry stays");
  assert.ok(source.includes("Lattice：开始 / 停止预览"), "preview entry stays");
});

test("outliner add-element dropdown registers the Lattice entries", () => {
  assert.ok(source.includes('"添加Lattice粒子源"'), "emitter entry present");
  assert.ok(source.includes('"添加Lattice光源"'), "light entry present");
  assert.ok(
    source.includes("BarItems.add_element?.side_menu"),
    "entries hook into the native add_element side menu",
  );
  assert.ok(
    source.includes("addElementMenu.addAction(action)"),
    "entries are added through the native menu API",
  );
});

test("light and emitter editing uses the native element panel, not dialogs", () => {
  for (const token of [
    "function editLight",
    "function editEmitter",
    "editLight()",
    "editEmitter()",
  ])
    assert.ok(!source.includes(token), token + " must be removed");
  assert.ok(
    source.includes('FormElement.registerType("lattice_fields"'),
    "nested native InputForm type is registered",
  );
  assert.ok(
    source.includes("element_panel:"),
    "properties expose native element_panel inputs",
  );
});

test("light form values round-trip and normalize per type", () => {
  const spot = {
    enabled: true,
    type: "spot",
    color: "#ff0000",
    intensity: 6,
    range: 200,
    inner_angle: 10,
    outer_angle: 40,
    shadows: false,
    density: 0.2,
    anisotropy: 0.1,
    vendor: { keep: true },
  };
  const form = core.latticeLightFormValues(spot);
  assert.equal(form.type, "spot");
  assert.equal(form.use_temperature, false);
  const applied = core.applyLatticeLightForm(structuredClone(spot), form);
  assert.deepEqual(applied.vendor, { keep: true }, "unknown keys survive");
  assert.equal(applied.inner_angle, 10);
  assert.equal(applied.shadows, false);
  assert.ok(applied.width === undefined, "area-only fields stay clean on spot");

  // Switching to point removes spot/medium fields and temperature.
  const asPoint = core.applyLatticeLightForm(applied, {
    ...form,
    type: "point",
    use_temperature: true,
    temperature: 2700,
  });
  assert.equal(asPoint.type, "point");
  assert.equal(asPoint.temperature, 2700);
  for (const key of [
    "inner_angle",
    "outer_angle",
    "shadows",
    "density",
    "anisotropy",
    "use_temperature",
  ])
    assert.ok(asPoint[key] === undefined, key + " removed on point lights");

  // Disabling temperature restores HEX color, mirroring the old dialog.
  const noTemperature = core.applyLatticeLightForm(asPoint, {
    ...form,
    type: "point",
    use_temperature: false,
  });
  assert.ok(noTemperature.temperature === undefined);
  assert.equal(noTemperature.color, "#ff0000");

  // Area lights keep width/height/two_sided.
  const asArea = core.applyLatticeLightForm({}, {
    ...form,
    type: "area",
    width: 32,
    height: 16,
    two_sided: true,
  });
  assert.equal(asArea.width, 32);
  assert.equal(asArea.height, 16);
  assert.equal(asArea.two_sided, true);
  assert.ok(asArea.inner_angle === undefined);
});

test("emitter form values map flat particle fields into the schema", () => {
  const emitter = {
    enabled: false,
    rate: 30,
    max_particles: 100,
    space: "local",
    particle: { lifetime: 2, speed: 4, spread: 30, size: 2, color: "#55dd88", gravity: [0, -2, 0], vendor: 7 },
  };
  const form = core.latticeEmitterFormValues(emitter);
  assert.equal(form.rate, 30);
  assert.equal(form.lifetime, 2);
  assert.equal(form.gravity[1], -2);
  const applied = core.applyLatticeEmitterForm(structuredClone(emitter), form);
  assert.equal(applied.enabled, false);
  assert.equal(applied.space, "local");
  assert.equal(applied.particle.color, "#55dd88");
  assert.deepEqual(applied.particle.gravity, [0, -2, 0]);
  assert.equal(applied.particle.vendor, 7, "unknown particle keys survive");
  // tinycolor-like values from the native color picker normalize to HEX.
  const colored = core.applyLatticeEmitterForm({}, { ...form, color: { toHexString: () => "#123456" } });
  assert.equal(colored.particle.color, "#123456");
});

test("light/emitter patches preserve untouched fields per element during multi-select", () => {
  const lightA = {
    type: "spot",
    color: "#112233",
    intensity: 11,
    range: 111,
    inner_angle: 10,
    outer_angle: 40,
    shadows: false,
    density: 0.2,
    anisotropy: 0.1,
    temperature: 2700,
    vendor: { keep: 1 },
  };
  const intensityOnly = core.applyLatticeLightPatch(lightA, { intensity: 77 });
  assert.equal(intensityOnly.intensity, 77);
  assert.equal(intensityOnly.range, 111);
  assert.equal(intensityOnly.color, "#112233");
  assert.equal(intensityOnly.outer_angle, 40);
  assert.deepEqual(intensityOnly.vendor, { keep: 1 });

  const typeOnly = core.applyLatticeLightPatch(
    { type: "point", color: "#445566", intensity: 22, range: 222 },
    { type: "spot" },
  );
  assert.equal(typeOnly.type, "spot");
  assert.equal(typeOnly.range, 222);
  assert.equal(typeOnly.color, "#445566");
  assert.equal(typeOnly.outer_angle, 25);
  assert.equal(typeOnly.inner_angle, 15);
  assert.equal(typeOnly.shadows, true);

  const colorOnly = core.applyLatticeLightPatch(lightA, { color: "#abcdef" });
  assert.equal(colorOnly.color, "#abcdef");
  assert.equal(colorOnly.intensity, 11);
  assert.equal(colorOnly.range, 111);
  assert.equal(colorOnly.temperature, 2700);

  const uncheckTemp = core.applyLatticeLightPatch(lightA, { use_temperature: false });
  assert.equal(uncheckTemp.temperature, undefined);
  assert.equal(uncheckTemp.color, "#112233");
  const checkTemp = core.applyLatticeLightPatch(
    { type: "point", color: "#112233", intensity: 11, range: 111 },
    { use_temperature: true, temperature: 4200 },
  );
  assert.equal(checkTemp.temperature, 4200);

  const emitterA = {
    enabled: true,
    rate: 30,
    max_particles: 300,
    space: "local",
    vendor: "e",
    particle: { lifetime: 2, speed: 9, spread: 20, size: 2, color: "#8899aa", gravity: [0, -1, 0], vendor: 7 },
  };
  const emitterB = {
    enabled: true,
    rate: 44,
    max_particles: 444,
    space: "world",
    particle: { lifetime: 5, speed: 3, spread: 10, size: 1, color: "#112233", gravity: [0, 2, 0] },
  };
  const ratePatch = core.applyLatticeEmitterPatch(emitterA, { rate: 77 });
  assert.equal(ratePatch.rate, 77);
  assert.equal(ratePatch.max_particles, 300);
  assert.equal(ratePatch.particle.lifetime, 2);
  assert.equal(ratePatch.particle.vendor, 7);
  assert.equal(ratePatch.vendor, "e");
  const speedPatch = core.applyLatticeEmitterPatch(emitterB, { speed: 12 });
  assert.equal(speedPatch.particle.speed, 12);
  assert.equal(speedPatch.particle.lifetime, 5);
  assert.equal(speedPatch.particle.color, "#112233");
  assert.equal(speedPatch.rate, 44);
});

test("form merges guard element kind and only apply the changed sub-fields", () => {
  const patch = (values) => {
    const result = { ...values };
    Object.defineProperty(result, core.LATTICE_FORM_PATCH, { value: true });
    return result;
  };
  const lightA = { lattice_light: { type: "point", color: "#112233", intensity: 11, range: 111 } };
  const lightB = { lattice_light: { type: "spot", color: "#445566", intensity: 22, range: 222, outer_angle: 30 } };
  core.mergeLatticeLightProperty(lightA, { lattice_light: patch({ intensity: 77 }) });
  core.mergeLatticeLightProperty(lightB, { lattice_light: patch({ intensity: 77 }) });
  assert.equal(lightA.lattice_light.intensity, 77);
  assert.equal(lightA.lattice_light.range, 111);
  assert.equal(lightA.lattice_light.color, "#112233");
  assert.equal(lightB.lattice_light.intensity, 77);
  assert.equal(lightB.lattice_light.range, 222);
  assert.equal(lightB.lattice_light.outer_angle, 30);

  const plainLocator = { lattice_light: {} };
  core.mergeLatticeLightProperty(plainLocator, { lattice_light: patch({ intensity: 88 }) });
  assert.deepEqual(plainLocator.lattice_light, {}, "plain Locator must not become a light");
  core.mergeLatticeLightProperty(plainLocator, {
    lattice_light: { type: "point", intensity: 5, use_temperature: true, temperature: 2700 },
  });
  assert.deepEqual(plainLocator.lattice_light, {}, "legacy form path must not convert plain Locator");
  // Direct stored copy (duplicate/paste/hydrate) still clones the full stored object.
  const targetLight = { lattice_light: { type: "point", color: "#000000", intensity: 1, range: 10 } };
  core.mergeLatticeLightProperty(targetLight, {
    lattice_light: { type: "spot", color: "#ffffff", intensity: 9, range: 99, outer_angle: 40 },
  });
  assert.deepEqual(targetLight.lattice_light, {
    type: "spot", color: "#ffffff", intensity: 9, range: 99, outer_angle: 40,
  });

  const emitterA = { lattice_emitter: { rate: 30, max_particles: 300, particle: { lifetime: 2, speed: 9 } } };
  const emitterB = { lattice_emitter: { rate: 40, max_particles: 400, particle: { lifetime: 5, speed: 3 } } };
  core.mergeLatticeEmitterProperty(emitterA, { lattice_emitter: patch({ rate: 77 }) });
  core.mergeLatticeEmitterProperty(emitterB, { lattice_emitter: patch({ rate: 77 }) });
  assert.equal(emitterA.lattice_emitter.rate, 77);
  assert.equal(emitterA.lattice_emitter.max_particles, 300);
  assert.equal(emitterA.lattice_emitter.particle.lifetime, 2);
  assert.equal(emitterB.lattice_emitter.particle.speed, 3);
  const plainEmitterTarget = { lattice_emitter: {} };
  core.mergeLatticeEmitterProperty(plainEmitterTarget, { lattice_emitter: patch({ rate: 50 }) });
  assert.deepEqual(plainEmitterTarget.lattice_emitter, {}, "plain Locator must not become an emitter");
  const lightTarget = { lattice_emitter: {} };
  core.mergeLatticeEmitterProperty(lightTarget, { lattice_emitter: patch({ rate: 50 }) });
  assert.deepEqual(lightTarget.lattice_emitter, {});
});

test("spot angles are clamped to schema-safe bounds and wireframes stay bounded", () => {
  const spotSeventy = core.applyLatticeLightForm(
    { type: "spot" },
    { ...core.latticeLightFormValues({ type: "spot" }), outer_angle: 89 },
  );
  assert.equal(spotSeventy.outer_angle, 89);

  const tooWide = core.applyLatticeLightPatch(
    { type: "spot", outer_angle: 40, inner_angle: 10 },
    { outer_angle: 90 },
  );
  assert.ok(tooWide.outer_angle < 90 && tooWide.outer_angle > 0);
  assert.ok(tooWide.inner_angle <= tooWide.outer_angle);
  assert.doesNotThrow(() => core.validate({
    version: 1, bones: [], bindings: [], emitters: [],
    lights: [{ id: "clamped", type: "spot", inner_angle: tooWide.inner_angle, outer_angle: tooWide.outer_angle }],
  }));

  const badInner = core.applyLatticeLightPatch(
    { type: "spot", outer_angle: 30, inner_angle: 10 },
    { inner_angle: 120 },
  );
  assert.ok(badInner.inner_angle <= badInner.outer_angle);
  assert.ok(badInner.inner_angle >= 0);

  const zeroOuter = core.applyLatticeLightForm(
    { type: "spot" },
    { ...core.latticeLightFormValues({ type: "spot" }), outer_angle: 0, inner_angle: -5 },
  );
  assert.ok(zeroOuter.outer_angle > 0 && zeroOuter.outer_angle < 90);
  assert.ok(zeroOuter.inner_angle >= 0 && zeroOuter.inner_angle <= zeroOuter.outer_angle);

  for (const angle of [90, 120, Infinity]) {
    const positions = core.lightWireframePositions({
      type: "spot", range: 100, inner_angle: 80, outer_angle: angle,
    });
    assert.ok(positions.length > 0);
    assert.ok(positions.every((value) => Number.isFinite(value)), "angle " + angle + " must be finite");
    assert.ok(Math.max(...positions.map(Math.abs)) < 100 * Math.tan((89 * Math.PI) / 180) + 1,
      "angle " + angle + " must not overflow to tan(90) scale");
  }
  const capped = core.lightPreviewShape({ type: "spot", outer_angle: 90, inner_angle: 80, range: 100 });
  assert.ok(capped.outerAngle < 90 && capped.innerAngle <= capped.outerAngle);
});

test("live resource namespaces reject dot-only or dot-dot variants", () => {
  for (const good of ["lattice_live:models/a.bbmodel", "my.pack:models/train.json"]) {
    assert.equal(core.parseLiveResource(good).full, good);
  }
  for (const bad of [
    ".:models/a.bbmodel",
    "..:models/a.bbmodel",
    "a..b:models/a.bbmodel",
    ".a:models/a.bbmodel",
    "a.:models/a.bbmodel",
    ":models/a.bbmodel",
  ]) {
    assert.throws(() => core.parseLiveResource(bad), /模型资源 ID/, bad);
  }
});

test("plugin metadata and package manifest stay in sync", () => {
  const pkg = JSON.parse(
    fs.readFileSync(path.join(__dirname, "../package.json"), "utf8"),
  );
  const license = fs.readFileSync(path.join(__dirname, "../LICENSE"), "utf8");
  const start = source.indexOf('Plugin.register("lattice_model_components",');
  const meta = source.slice(start, source.indexOf("    onload() {", start));
  assert.ok(start > 0 && meta.length > 0, "Plugin.register metadata block missing");
  assert.equal(pkg.name, "lattice-blockbench-plugin");
  assert.equal(pkg.version, "0.5.0");
  assert.ok(meta.includes('version: "0.5.0"'), "package.json version must match plugin version");
  assert.match(license, /Copyright \(c\) 2026 LatticeTeam/);
  assert.ok(meta.includes('icon: "account_tree"'), "built-in icon must be kept");
  assert.ok(meta.includes("about:"), "inline about metadata must be present");
  assert.ok(meta.includes('"https://github.com/LatticeTeam/Lattice-BlockBenchPlugin"'));
  assert.ok(
    meta.includes('"https://github.com/LatticeTeam/Lattice-BlockBenchPlugin/issues"'),
    "bug tracker must point at the current repository issues",
  );
  assert.ok(meta.includes("contributors:"), "contributors metadata missing");
  assert.match(
    meta,
    /tags:\s*\[\s*"Minecraft: Java Edition",\s*"Minecraft: Bedrock Edition",\s*"Animation",\s*\]/,
    "original three plugin tags must be preserved",
  );
});

test("light wireframe geometry is line-only for every light type", () => {
  for (const light of [
    { type: "spot", range: 128, inner_angle: 12, outer_angle: 40 },
    { type: "point", range: 256 },
    { type: "volumetric", range: 64, density: 0.1 },
    { type: "area", range: 128, width: 32, height: 16 },
    {},
  ]) {
    const positions = core.lightWireframePositions(light);
    assert.ok(positions.length > 0, light.type + " has geometry");
    assert.equal(positions.length % 6, 0, "positions are line segment pairs");
    assert.ok(
      positions.every((value) => Number.isFinite(value)),
      light.type + " geometry is finite",
    );
    assert.ok(
      positions.every((value) => Math.abs(value) <= 4096),
      light.type + " geometry stays inside the model viewport scale",
    );
  }
  // Spot cone: rays converge on the light origin and the ring sits at the range distance.
  const spot = core.lightWireframePositions({ type: "spot", range: 100, outer_angle: 30 });
  const hasOriginVertex = spot.some((value, index) => index % 3 === 0 && spot.slice(index, index + 3).every((v) => v === 0));
  assert.ok(hasOriginVertex, "spot rays start at the light origin");
  assert.ok(spot.some((value, index) => index % 3 === 2 && value === 100), "spot ring lies at the range plane");
});

test("wireframe signatures change with range and cone angles", () => {
  const base = { type: "spot", range: 100, outer_angle: 30 };
  assert.notEqual(core.lightWireframeSignature(base), core.lightWireframeSignature({ ...base, range: 120 }));
  assert.notEqual(core.lightWireframeSignature(base), core.lightWireframeSignature({ ...base, outer_angle: 45 }));
  assert.equal(core.lightWireframeSignature(base), core.lightWireframeSignature({ ...base, intensity: 9 }));
});

test("element panel height follows its container and splitter drags", () => {
  assert.match(
    source,
    /#panel_element\.attached \{flex:1 1 var\(--main-panel-height,260px\);min-height:0\}/,
    "attached element tab must fill its host container (no locked max-height)",
  );
  assert.match(
    source,
    /#panel_element \{overflow-y:auto;overflow-x:hidden\}/,
    "element panel must scroll internally",
  );
  assert.ok(
    !/#panel_element[^{]*max-height:var\(--main-panel-height/.test(source),
    "the scroll viewport must not be locked to the frozen host height",
  );
  assert.match(
    source,
    /transformPanel\.resizable = true;/,
    "the transform/element group must be user-resizable via the native splitter path",
  );
  assert.match(
    source,
    /outlinerPanel\.position_data\.fixed_height = false;/,
    "stale fixed outliner heights from old drags must be healed on load",
  );
});

test("folding the outliner expands the element panel and restores the dragged height", () => {
  assert.match(
    source,
    /\.sidebar:has\(> \.panel_container\[panel_id="outliner"\]\.folded\) > \.panel_container\[panel_id="transform"\] \{flex-grow:1;height:auto !important;min-height:0\}/,
    "folding the sole growable outliner must let the transform/element group absorb the remaining sidebar height",
  );
  assert.match(
    source,
    /\.sidebar:has\(> \.panel_container\[panel_id="outliner"\]\.folded\) \.panel_sidebar_resize_handle \{display:none !important\}/,
    "sidebar splitter handles must hide while the outliner is folded",
  );
  // Restoring must come from the CSS selector dropping off, so the dragged
  // inline height + fixed_height class survive fold/unfold without mutation.
  assert.ok(
    !/outlinerPanel\.onFold\s*=/.test(source) && !/outlinerPanel\.position_data\.folded\s*=/.test(source),
    "fold handling must not overwrite persisted outliner/transform layout state",
  );
});

test("LATTICE panel is placed after plugin load/reload and does not inherit UV collapse height", () => {
  assert.match(
    source,
    /const hostId = configPanel\.attached_to;\s*if \(hostId && !Interface\.Panels\[hostId\]\) \{[\s\S]*configPanel\.moveTo\(configPanel\.slot\);[\s\S]*if \(typeof updateInterfacePanels === "function"\) updateInterfacePanels\(\);/,
    "persisted attached_to panels must still re-run panel layout during onload",
  );
  assert.match(
    source,
    /attachedHost\.open_attached_panel === configPanel[\s\S]*attachedHost\.position_data\.open_tab = attachedPanelId;/,
    "unload preserves the selected attached tab across plugin reload",
  );
  assert.match(
    source,
    /function revealConfigPanelHost\(\) \{[\s\S]*host\.fold\(false\);/,
    "a folded host tablist is unfolded when it is showing the LATTICE panel",
  );
  assert.match(
    source,
    /#panel_lattice_model_components\.attached, #panel_lattice_model_components\.attached\.grow \{flex:1 1 auto;height:auto;min-height:0\}/,
    "LATTICE attached to UV/other hosts must size from its content, not the host --main-panel-height",
  );
  assert.ok(
    !/#panel_lattice_model_components\.attached[^{]*--main-panel-height/.test(source),
    "attached LATTICE panel must not lock its height to the host variable",
  );
});
