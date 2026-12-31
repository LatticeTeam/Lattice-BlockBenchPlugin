/* Owner feedback round 2 verification: outliner add-element entries, native
 * element panel editing, and always-on orange light wireframes.
 *
 * Run:
 *   node tools/agent-browser.cjs run tools/examples/lattice-feedback-round2.cjs \
 *     --out /tmp/lattice-feedback2
 */
const assert = require("node:assert/strict");

module.exports = async function feedbackRound2(ctx) {
  const { page, shot, writeJson, log } = ctx;

  log("creating a Bedrock project with a mount group");
  await page.evaluate(() => {
    newProject(Formats.bedrock);
    Project.name = "feedback_round2";
    Project.geometry_name = "feedback_round2";
    const mount = new Group({ name: "mount", origin: [0, 8, 0] }).init();
    mount.select();
    Canvas.updateAll();
  });

  log("checking the Tools menu keeps only physics / JSON / preview");
  const toolsActions = await page.evaluate(() =>
    MenuBar.menus.tools.structure
      .filter((item) => typeof item === "object" && item?.id?.startsWith("lattice"))
      .map((item) => item.id)
      .sort(),
  );
  assert.deepEqual(
    toolsActions,
    ["lattice_component_json", "lattice_physics", "lattice_preview"],
    "Tools menu must not list the removed Lattice actions",
  );

  log("opening the outliner add-element dropdown");
  await page.evaluate(() => {
    const action = BarItems.add_element;
    action.side_menu.open(action.node);
  });
  const menuText = await page.evaluate(() => window.open_menu?.node?.textContent ?? "");
  assert.match(menuText, /添加Lattice粒子源/, "dropdown must list the emitter entry");
  assert.match(menuText, /添加Lattice光源/, "dropdown must list the light entry");
  assert.match(menuText, /定位器/, "native locator entry must remain");
  await shot("outliner-add-dropdown");

  log("adding a Lattice light from the dropdown");
  await page.evaluate(() => {
    const item = [...window.open_menu.node.querySelectorAll("li")]
      .find((li) => li.textContent.includes("添加Lattice光源"));
    item.click();
  });
  const lightInfo = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    return node && { uuid: node.uuid, type: node.lattice_light.type, parent: node.parent?.name ?? null };
  });
  assert.ok(lightInfo, "light locator must be created");
  assert.equal(lightInfo.type, "point");
  assert.equal(lightInfo.parent, "mount");

  log("editing the light in the native element panel");
  await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    node.select();
    // The native element panel is a tab attached to the transform panel.
    Panels.transform.selectTab(Panels.element);
  });
  const lightBar = page.locator("#panel_element .form_bar_locator__lattice_light");
  await lightBar.waitFor({ state: "visible", timeout: 10000 });
  const lightText = await lightBar.innerText();
  assert.match(lightText, /光源类型/, "native fields must render in the element panel");
  await page.evaluate(() => {
    const form = Interface.Panels.element.form.form_data["locator__lattice_light"].nested;
    form.form_data.type.setValue("spot");
    form.form_data.type.change();
    form.form_data.outer_angle.setValue(40);
    form.form_data.outer_angle.change();
    form.form_data.color.colorpicker.set("#ffb347");
    form.form_data.color.change();
  });
  const spotState = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    return { type: node.lattice_light.type, outer: node.lattice_light.outer_angle, color: node.lattice_light.color };
  });
  assert.equal(spotState.type, "spot");
  assert.equal(spotState.outer, 40);
  assert.equal(spotState.color, "#ffb347");
  await shot("element-panel-light");

  log("checking the orange line wireframe for the spot light");
  const spotWireframe = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    const mesh = Project.nodes_3d[node.uuid];
    const wire = mesh?.children?.find((child) => child.name === "Lattice light wireframe: " + node.uuid);
    if (!wire) return null;
    return {
      isLineSegments: !!wire.isLineSegments,
      isMesh: !!wire.isMesh,
      color: wire.material?.color?.getHexString(),
      vertices: wire.geometry?.attributes?.position?.count ?? 0,
      visible: wire.visible,
      selected: node.selected,
    };
  });
  assert.ok(spotWireframe, "wireframe must exist");
  assert.ok(spotWireframe.isLineSegments, "wireframe must be line segments");
  assert.ok(!spotWireframe.isMesh, "wireframe must not be a face mesh");
  assert.equal(spotWireframe.color, "ff9d2e", "wireframe must be orange");
  assert.ok(spotWireframe.vertices > 8, "spot wireframe = circle + rays");
  assert.ok(spotWireframe.visible, "wireframe renders without selection");

  log("changing the cone angle and checking the wireframe follows");
  const before = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    const wire = Project.nodes_3d[node.uuid].children.find((c) => c.name.startsWith("Lattice light wireframe"));
    const array = wire.geometry.attributes.position.array;
    let max = 0;
    for (const value of array) max = Math.max(max, Math.abs(value));
    return max;
  });
  await page.evaluate(() => {
    const form = Interface.Panels.element.form.form_data["locator__lattice_light"].nested;
    form.form_data.outer_angle.setValue(60);
    form.form_data.outer_angle.change();
  });
  const after = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    const wire = Project.nodes_3d[node.uuid].children.find((c) => c.name.startsWith("Lattice light wireframe"));
    const array = wire.geometry.attributes.position.array;
    let max = 0;
    for (const value of array) max = Math.max(max, Math.abs(value));
    return max;
  });
  assert.ok(after > before * 1.2, `cone must widen with the angle (${before} → ${after})`);
  await shot("wireframe-spot");

  log("adding a Lattice emitter from the dropdown and editing it");
  await page.evaluate(() => {
    BarItems.add_element.side_menu.open(BarItems.add_element.node);
    const item = [...window.open_menu.node.querySelectorAll("li")]
      .find((li) => li.textContent.includes("添加Lattice粒子源"));
    item.click();
  });
  const emitterInfo = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_emitter?.particle);
    node.select();
    Panels.transform.selectTab(Panels.element);
    return { uuid: node.uuid, rate: node.lattice_emitter.rate };
  });
  assert.ok(emitterInfo, "emitter locator must be created");
  const emitterBar = page.locator("#panel_element .form_bar_locator__lattice_emitter");
  await emitterBar.waitFor({ state: "visible", timeout: 10000 });
  await page.evaluate(() => {
    const form = Interface.Panels.element.form.form_data["locator__lattice_emitter"].nested;
    form.form_data.rate.setValue(55);
    form.form_data.rate.change();
    form.form_data.space.setValue("local");
    form.form_data.space.change();
  });
  const emitterState = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_emitter?.particle);
    return { rate: node.lattice_emitter.rate, space: node.lattice_emitter.space };
  });
  assert.equal(emitterState.rate, 55);
  assert.equal(emitterState.space, "local");
  await shot("element-panel-emitter");

  log("checking wireframe cleanup on delete");
  const cleanup = await page.evaluate(() => {
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    const wire = () => Project.nodes_3d[node.uuid]?.children?.find((c) => c.name.startsWith("Lattice light wireframe"));
    LatticeModelComponents.updateLightWireframes();
    const before = !!wire();
    node.remove();
    LatticeModelComponents.updateLightWireframes();
    return { before, after: !!wire() };
  });
  assert.ok(cleanup.before, "wireframe exists before delete");
  assert.ok(!cleanup.after, "wireframe is cleaned up when the element is removed");

  const panelInfo = () => page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { h: Math.round(r.height), w: Math.round(r.width), top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left) };
    };
    const info = (x) => {
      if (!x) return null;
      const body = x.node.querySelector(".lattice-tab-body");
      return {
        attachedTo: x.attached_to,
        openTab: x.open_attached_panel?.id,
        folded: x.folded,
        containerHidden: x.container.classList.contains("hidden"),
        containerRect: rect(x.container),
        nodeRect: rect(x.node),
        nodeConnected: x.node.isConnected,
        nodeParent: x.node.parentElement
          ? (x.node.parentElement.id || x.node.parentElement.getAttribute("panel_id") || x.node.parentElement.className)
          : null,
        nodeDisplay: x.node.isConnected ? getComputedStyle(x.node).display : "detached",
        bodyChildren: body ? body.childElementCount : 0,
        text: (x.node.textContent || "").slice(0, 240),
      };
    };
    const panel = Interface.Panels.lattice_model_components;
    return {
      mode: Modes.id,
      condition: panel ? Condition(panel.condition) : false,
      project: !!Project,
      selectedTabs: [...document.querySelectorAll('#left_bar .panel_container:not(.hidden) .panel_tab_list > .panel_handle.selected')]
        .map((h) => (h.textContent || "").trim().replace(/more_vert$/, "").trim()),
      visibleTabLists: [...document.querySelectorAll("#left_bar .panel_container:not(.hidden) .panel_tab_list")]
        .map((list) => [...list.querySelectorAll(":scope > .panel_handle")].map((h) => (h.textContent || "").trim().replace(/more_vert$/, "").trim())),
      lattice: info(panel),
      uv: info(Interface.Panels.uv),
      textures: info(Interface.Panels.textures),
    };
  });
  const assertLatticeVisible = (state, label, expectedMode = "edit") => {
    assert.equal(state.mode, expectedMode, `${label}: stays in the expected mode`);
    assert.equal(state.condition, true, `${label}: LATTICE condition is true in ${expectedMode}`);
    assert.equal(state.lattice.folded, false, `${label}: LATTICE is not folded`);
    assert.ok(state.lattice.nodeConnected, `${label}: LATTICE node is connected to the DOM`);
    assert.ok(state.lattice.nodeRect, `${label}: LATTICE node has a rect`);
    assert.notEqual(state.lattice.nodeDisplay, "none", `${label}: LATTICE display is not none`);
    assert.ok(state.lattice.nodeRect.h > 100,
      `${label}: LATTICE content must not collapse (${state.lattice.nodeRect.h}px)`);
    assert.ok(state.lattice.nodeRect.w > 100,
      `${label}: LATTICE content must keep width (${state.lattice.nodeRect.w}px)`);
    assert.equal(state.lattice.bodyChildren, 1, `${label}: LATTICE tab body has content`);
    assert.match(state.lattice.text, /IK 配置/, `${label}: IK tab label present`);
    assert.match(state.lattice.text, /物理配置/, `${label}: physics tab label present`);
    assert.match(state.lattice.text, /同步设置/, `${label}: sync tab label present`);
    assert.ok(
      state.visibleTabLists.some((tabs) => tabs.includes("LATTICE")),
      `${label}: LATTICE tab handle is present in a visible tablist`,
    );
  };
  const reloadPlugin = async () => {
    await page.evaluate(() => {
      const plugin = Plugins.all.find((entry) => entry.id === "lattice_model_components");
      plugin.toggleDisabled();
      plugin.toggleDisabled();
    });
    await page.waitForFunction(
      () => !!window.LatticeModelComponents && !!Interface.Panels.lattice_model_components,
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(350);
  };
  const resetPanelLayout = async () => {
    await page.evaluate(() => {
      const panels = [Interface.Panels.lattice_model_components, Interface.Panels.uv, Interface.Panels.textures];
      for (const panel of panels) {
        if (!panel) continue;
        panel.position_data.attached_to = "";
        panel.position_data.attached_index = 0;
        panel.position_data.folded = false;
        panel.position_data.fixed_height = false;
        panel.customizePosition({ attached_to: "", attached_index: 0, folded: false, fixed_height: false });
      }
      for (const panel of panels) panel?.updateSlot?.();
      if (typeof updateInterfacePanels === "function") updateInterfacePanels();
      if (typeof updateSidebarOrder === "function") updateSidebarOrder();
    });
    await page.waitForTimeout(250);
  };
  const selectLattice = async () => {
    await page.evaluate(() => {
      const panel = Interface.Panels.lattice_model_components;
      const host = panel.getHostPanel();
      if (host) host.selectTab(panel);
      else panel.selectTab(panel);
    });
    await page.waitForTimeout(250);
  };
  const selectMode = async (id) => {
    await page.evaluate((modeId) => { Modes.options[modeId].select(); }, id);
    await page.waitForTimeout(300);
  };

  log("LATTICE panel is visible in edit mode on load and after plugin reload (standalone)");
  await resetPanelLayout();
  const standaloneInitial = await panelInfo();
  assertLatticeVisible(standaloneInitial, "standalone initial");
  await shot("panel-tabs-standalone");
  await reloadPlugin();
  await resetPanelLayout();
  const standaloneReloaded = await panelInfo();
  assertLatticeVisible(standaloneReloaded, "standalone reloaded");
  await reloadPlugin();
  const standaloneReloadedDirect = await panelInfo();
  assertLatticeVisible(standaloneReloadedDirect, "standalone reloaded without layout reset");
  await shot("panel-tabs-standalone-reloaded");

  log("LATTICE attached to UV stays visible after plugin reload and tab/mode switches");
  await resetPanelLayout();
  await page.evaluate(() => {
    Interface.Panels.uv.attachPanel(Interface.Panels.lattice_model_components);
    Interface.Panels.uv.selectTab(Interface.Panels.lattice_model_components);
  });
  await page.waitForTimeout(250);
  assertLatticeVisible(await panelInfo(), "attached to UV initial");
  await reloadPlugin();
  const onUvReloaded = await panelInfo();
  assertLatticeVisible(onUvReloaded, "attached to UV after reload");
  assert.equal(onUvReloaded.lattice.attachedTo, "uv", "reload keeps LATTICE attached to UV");
  assert.ok(onUvReloaded.selectedTabs.includes("LATTICE"), "reload keeps the LATTICE tab selected");
  await shot("panel-tabs-attached-uv-reloaded");
  // Reproduce the old collapse: visit the UV tab, then return to LATTICE.
  await page.evaluate(() => { Interface.Panels.uv.selectTab(Interface.Panels.uv); });
  await page.waitForTimeout(250);
  await page.evaluate(() => { Interface.Panels.uv.selectTab(Interface.Panels.lattice_model_components); });
  await page.waitForTimeout(250);
  assertLatticeVisible(await panelInfo(), "attached to UV after visiting UV tab");
  await shot("panel-tabs-attached-uv-switch-back");
  await selectMode("lattice_ik_mode");
  assertLatticeVisible(await panelInfo(), "attached to UV in IK mode", "lattice_ik_mode");
  await selectMode("edit");
  await selectLattice();
  const onUvAfterModes = await panelInfo();
  assertLatticeVisible(onUvAfterModes, "attached to UV after IK round trip");
  assert.equal(onUvAfterModes.lattice.attachedTo, "uv", "edit layout keeps UV attachment after mode round trip");
  await shot("panel-tabs-attached-uv-after-modes");

  log("LATTICE shares a tablist with textures in both directions");
  await resetPanelLayout();
  await page.evaluate(() => {
    Interface.Panels.lattice_model_components.attachPanel(Interface.Panels.textures);
    Interface.Panels.lattice_model_components.selectTab(Interface.Panels.lattice_model_components);
  });
  await page.waitForTimeout(250);
  assertLatticeVisible(await panelInfo(), "textures attached to LATTICE");
  await page.evaluate(() => { Interface.Panels.lattice_model_components.selectTab(Interface.Panels.textures); });
  await page.waitForTimeout(250);
  await page.evaluate(() => { Interface.Panels.lattice_model_components.selectTab(Interface.Panels.lattice_model_components); });
  await page.waitForTimeout(250);
  assertLatticeVisible(await panelInfo(), "textures tablist returned to LATTICE");
  await resetPanelLayout();
  await page.evaluate(() => {
    Interface.Panels.textures.attachPanel(Interface.Panels.lattice_model_components);
    Interface.Panels.textures.selectTab(Interface.Panels.lattice_model_components);
  });
  await page.waitForTimeout(250);
  const onTextures = await panelInfo();
  assertLatticeVisible(onTextures, "LATTICE attached to textures");
  assert.equal(onTextures.lattice.attachedTo, "textures", "LATTICE is hosted by textures");
  await reloadPlugin();
  const onTexturesReloaded = await panelInfo();
  assertLatticeVisible(onTexturesReloaded, "LATTICE attached to textures after reload");
  await reloadPlugin();
  assertLatticeVisible(await panelInfo(), "LATTICE attached to textures after second reload");
  await shot("panel-tabs-textures-shared");

  log("LATTICE hosting UV stays visible across tabs and modes");
  await resetPanelLayout();
  await page.evaluate(() => {
    Interface.Panels.lattice_model_components.attachPanel(Interface.Panels.uv);
    Interface.Panels.lattice_model_components.selectTab(Interface.Panels.uv);
  });
  await page.waitForTimeout(250);
  const uvSelected = await panelInfo();
  assert.equal(uvSelected.uv.attachedTo, "lattice_model_components", "UV is attached to LATTICE");
  assert.equal(uvSelected.uv.nodeConnected, true, "UV tab renders inside the LATTICE container");
  await selectLattice();
  assertLatticeVisible(await panelInfo(), "UV hosted by LATTICE, LATTICE tab selected");
  await shot("panel-tabs-uv-hosted-by-lattice");
  await selectMode("lattice_ik_mode");
  assertLatticeVisible(await panelInfo(), "UV hosted by LATTICE in IK mode", "lattice_ik_mode");
  await selectMode("edit");
  await selectLattice();
  const hostAfterModes = await panelInfo();
  assertLatticeVisible(hostAfterModes, "UV hosted by LATTICE after IK round trip");
  await page.evaluate(() => { Interface.Panels.lattice_model_components.selectTab(Interface.Panels.uv); });
  await page.waitForTimeout(250);
  await selectLattice();
  const hostAfterUv = await panelInfo();
  assertLatticeVisible(hostAfterUv, "UV hosted by LATTICE after visiting UV tab");
  await reloadPlugin();
  await selectLattice();
  const hostAfterReload = await panelInfo();
  assertLatticeVisible(hostAfterReload, "UV hosted by LATTICE after reload");
  await shot("panel-tabs-uv-host-after-reload");
  await resetPanelLayout();
  assertLatticeVisible(await panelInfo(), "standalone after resetting panel layout");

  writeJson("result.json", {
    toolsActions,
    light: lightInfo,
    spotState,
    emitter: emitterInfo,
    emitterState,
    spotWireframe,
    cleanup,
    panelTabs: {
      standaloneInitial,
      standaloneReloaded,
      standaloneReloadedDirect,
      onUvReloaded,
      onUvAfterModes,
      onTextures,
      onTexturesReloaded,
      hostAfterModes,
      hostAfterReload,
    },
  });
  return { ok: true, toolsActions, spotWireframe, cleanup };
};
