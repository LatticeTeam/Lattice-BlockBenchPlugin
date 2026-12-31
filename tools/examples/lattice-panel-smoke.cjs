/* Example agent-browser script: load the local plugin in web Blockbench, drive the
 * real Lattice config panel/tabs via UI clicks, assert state, and save screenshots.
 *
 * Run:
 *   node tools/agent-browser.cjs run tools/examples/lattice-panel-smoke.cjs
 */
const assert = require("node:assert/strict");

module.exports = async function latticePanelSmoke(ctx) {
  const { page, shot, writeJson, log } = ctx;
  log("creating a Bedrock project with two bones");
  await page.evaluate(() => {
    newProject(Formats.bedrock);
    Project.name = "agent_browser_demo";
    Project.geometry_name = "agent_browser_demo";
    const base = new Group({ name: "base", origin: [0, 0, 0] }).init();
    const tip = new Group({ name: "tip", origin: [0, 12, 0] }).addTo(base).init();
    new Cube({
      name: "segment",
      from: [-1, 0, -1],
      to: [1, 6, 1],
      origin: [0, 0, 0],
    })
      .addTo(base)
      .init();
    new Cube({
      name: "tip_cube",
      from: [-1, 6, -1],
      to: [1, 12, 1],
      origin: [0, 6, 0],
    })
      .addTo(tip)
      .init();
    base.lattice_components = {
      physics: {
        shape: "box",
        mode: "kinematic",
        size: [1, 4, 1],
        position: [0, 4, 0],
        mass: 0,
      },
    };
    tip.select();
    Canvas.updateAll();
  });

  log("switching to IK config mode through the mode selector UI");
  await page.locator("#mode_selector li").filter({ hasText: "IK 配置模式" }).click();
  const panel = page.locator("#panel_lattice_model_components");
  await panel.waitFor({ state: "visible", timeout: 10000 });
  await page.waitForFunction(() =>
    document.querySelector("#panel_lattice_model_components")?.textContent.includes("IK 预览"),
  );
  const ikText = await panel.innerText();
  assert.match(ikText, /IK 配置/);
  assert.match(ikText, /物理配置/);
  assert.match(ikText, /IK 预览/);
  const ikScreenshot = await shot("panel-ik");

  log("switching to the physics tab through the panel button");
  await panel.locator('[data-action="physics-mode"]').click();
  const enablePhysics = panel.locator('[data-action="enable-physics"]');
  await enablePhysics.waitFor({ state: "visible", timeout: 10000 });
  const physicsText = await panel.innerText();
  assert.match(physicsText, /一键启用物理/);
  assert.match(physicsText, /已选择 1 根骨骼/);
  const physicsEnabled = await enablePhysics.isEnabled();
  assert.equal(physicsEnabled, true, "enable-physics must be enabled for the selected bone");
  const physicsScreenshot = await shot("panel-physics");

  log("switching back to the IK tab");
  await panel.locator('[data-action="ik-mode"]').click();
  await page.waitForFunction(() =>
    document.querySelector("#panel_lattice_model_components")?.textContent.includes("IK 预览"),
  );

  const actions = await page.evaluate(() =>
    Object.fromEntries(
      ["lattice_preview", "lattice_add_light", "lattice_add_emitter", "lattice_component_json"].map((id) => [
        id,
        !!BarItems[id],
      ]),
    ),
  );
  assert.ok(actions.lattice_preview, "lattice_preview action missing");
  assert.ok(actions.lattice_add_light, "lattice_add_light action missing");
  assert.ok(actions.lattice_add_emitter, "lattice_add_emitter action missing");
  const toolsActions = await page.evaluate(() =>
    MenuBar.menus.tools.structure
      .filter((item) => typeof item === "object" && item?.id?.startsWith("lattice"))
      .map((item) => item.id)
      .sort(),
  );
  assert.deepEqual(
    toolsActions,
    ["lattice_component_json", "lattice_physics", "lattice_preview"],
    "Tools menu must only keep physics, JSON and preview entries",
  );

  const model = await page.evaluate(() => Codecs.project.compile({ raw: true }));
  assert.ok(model.lattice, "compiled project must contain the lattice section");
  assert.equal(model.lattice.bones.find((bone) => bone.name === "base").components.physics.mode, "kinematic");

  const result = {
    format: "bedrock",
    panelVisible: true,
    tabs: ["IK 配置", "物理配置"],
    enablePhysics: physicsEnabled,
    actions,
    screenshots: { ik: ikScreenshot, physics: physicsScreenshot },
  };
  writeJson("result.json", result);
  return result;
};
