/* Owner feedback round 3/4 verification: the native element panel scrolls
 * internally by default, and its scroll viewport follows splitter drags.
 *
 * Run:
 *   node tools/agent-browser.cjs run tools/examples/lattice-panel-scroll.cjs \
 *     --out /tmp/lattice-feedback4
 */
const assert = require("node:assert/strict");

module.exports = async function panelScroll(ctx) {
  const { page, shot, writeJson, log } = ctx;

  const setup = async (add) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await page.waitForFunction(() => {
      const form = window.Interface?.Panels?.element?.form;
      return !!(form && form.form_data && form.form_data["locator__lattice_light"]);
    }, { timeout: 15000 });
    await page.evaluate(add);
    await page.evaluate(() => {
      const node = Locator.selected[0] || Locator.all[Locator.all.length - 1];
      node.select();
      Panels.transform.selectTab(Panels.element);
    });
    await page.waitForTimeout(300);
  };
  const layout = () => page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { h: Math.round(r.height), scrollH: el.scrollHeight, top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    return {
      viewport: { w: innerWidth, h: innerHeight },
      element: rect(Interface.Panels.element.node),
      transformContainer: rect(Interface.Panels.transform.container),
      outliner: rect(Interface.Panels.outliner.container),
      rightBarOverflow: Interface.right_bar.scrollHeight - Interface.right_bar.clientHeight,
      formBar: rect(document.querySelector(".form_bar_locator__lattice_light") || document.querySelector(".form_bar_locator__lattice_emitter")),
    };
  });
  const foldOutliner = async () => {
    await page.locator('#right_bar .panel_container[panel_id="outliner"] .panel_folding_button').click();
    await page.waitForTimeout(350);
  };
  const foldLayout = () => page.evaluate(() => {
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { h: Math.round(r.height), top: Math.round(r.top), bottom: Math.round(r.bottom) };
    };
    return {
      viewport: { w: innerWidth, h: innerHeight },
      folded: Interface.Panels.outliner.folded,
      transform: rect(Interface.Panels.transform.container),
      element: rect(Interface.Panels.element.node),
      outliner: rect(Interface.Panels.outliner.container),
      rightBarOverflow: Interface.right_bar.scrollHeight - Interface.right_bar.clientHeight,
      visibleHandles: [...document.querySelectorAll("#right_bar .panel_sidebar_resize_handle")]
        .filter((el) => getComputedStyle(el).display !== "none" && el.getBoundingClientRect().height > 0).length,
    };
  });
  const assertFoldedFill = (folded, beforeTransformH) => {
    assert.equal(folded.folded, true, "outliner must report folded");
    assert.ok(folded.outliner.h <= 44, `folded outliner stays a tab bar (${folded.outliner.h})`);
    assert.ok(Math.abs(folded.transform.bottom - folded.outliner.top) <= 2,
      `element panel group must fill down to the folded outliner (${folded.transform.bottom} vs ${folded.outliner.top})`);
    assert.ok(Math.abs(folded.element.bottom - folded.transform.bottom) <= 2,
      `element panel must fill its container to the bottom (${folded.element.bottom} vs ${folded.transform.bottom})`);
    assert.ok(Math.abs(folded.element.h - (folded.transform.h - 40)) <= 2,
      `element node must fill the container minus the tab bar (${folded.element.h} vs ${folded.transform.h - 40})`);
    assert.ok(folded.transform.h > beforeTransformH + 20,
      `folding the outliner must grow the element panel (${beforeTransformH} -> ${folded.transform.h})`);
    assert.equal(folded.rightBarOverflow, 0, "right sidebar must not overflow while folded");
    assert.equal(folded.visibleHandles, 0, "resize handles must hide while the outliner is folded");
  };

  log("spot light with every field, small window (600px high)");
  await setup(() => {
    newProject(Formats.bedrock);
    const mount = new Group({ name: "mount", origin: [0, 8, 0] }).init();
    mount.select();
    BarItems.lattice_add_light.click();
    const node = Locator.all.find((n) => n.lattice_light && n.lattice_light.type);
    node.select();
    Panels.transform.selectTab(Panels.element);
    const form = Interface.Panels.element.form.form_data["locator__lattice_light"].nested;
    form.form_data.type.setValue("spot");
    form.form_data.type.change();
    form.form_data.use_temperature.setValue(true);
    form.form_data.use_temperature.change();
  });
  // Document the pre-fix behavior for comparison: without the flex height
  // chain the long form grows the panel and pushes the outliner out of the window.
  await page.evaluate(() => {
    const style = document.createElement("style");
    style.id = "lattice-before-fix-simulation";
    style.textContent = "#panel_element {flex:0 0 auto !important;max-height:none !important;overflow:visible !important}";
    document.head.append(style);
  });
  await page.waitForTimeout(300);
  const beforeFix = await layout();
  assert.ok(beforeFix.outliner.bottom > beforeFix.viewport.h,
    `pre-fix simulation must reproduce the squeezed outliner (bottom ${beforeFix.outliner.bottom} > ${beforeFix.viewport.h})`);
  await shot("before-fix-outliner-squeezed");
  await page.evaluate(() => document.getElementById("lattice-before-fix-simulation")?.remove());
  await page.waitForTimeout(300);
  const spotLayout = await layout();
  log(JSON.stringify(spotLayout));
  assert.ok(spotLayout.element.scrollH > spotLayout.element.h,
    "spot form must exceed the fixed panel height and scroll instead of growing");
  assert.ok(spotLayout.element.bottom <= spotLayout.viewport.h,
    `element panel must stay inside the window (${spotLayout.element.bottom} <= ${spotLayout.viewport.h})`);
  assert.ok(spotLayout.outliner.bottom <= spotLayout.viewport.h + 1,
    `outliner must stay visible inside the window (${spotLayout.outliner.bottom})`);
  assert.ok(spotLayout.outliner.h > 150, "outliner must keep usable height");
  assert.equal(spotLayout.rightBarOverflow, 0, "right sidebar must not overflow");

  log("clicking the outliner fold button fills the right column without dragging");
  await foldOutliner();
  const foldedDefault = await foldLayout();
  assertFoldedFill(foldedDefault, spotLayout.transformContainer.h);
  await shot("element-panel-outliner-folded-default");
  await foldOutliner();
  const restoredDefault = await layout();
  assert.equal(await page.evaluate(() => Interface.Panels.outliner.folded), false, "outliner must unfold");
  assert.ok(Math.abs(restoredDefault.transformContainer.h - spotLayout.transformContainer.h) <= 2,
    `unfolding must restore the transform group height (${spotLayout.transformContainer.h} -> ${restoredDefault.transformContainer.h})`);
  assert.ok(Math.abs(restoredDefault.element.h - spotLayout.element.h) <= 2,
    `unfolding must restore the element viewport (${spotLayout.element.h} -> ${restoredDefault.element.h})`);
  assert.ok(Math.abs(restoredDefault.outliner.h - spotLayout.outliner.h) <= 2,
    `unfolding must restore the outliner height (${spotLayout.outliner.h} -> ${restoredDefault.outliner.h})`);
  assert.ok(restoredDefault.outliner.h > 150, "unfolded outliner must be usable again");
  assert.equal(restoredDefault.rightBarOverflow, 0, "no sidebar overflow after unfolding");

  log("element panel scrolls internally");
  const scrolled = await page.evaluate(() => {
    const node = Interface.Panels.element.node;
    node.scrollTop = node.scrollHeight;
    return {
      scrollTop: node.scrollTop,
      scrollH: node.scrollHeight,
      clientH: node.clientHeight,
      overflowY: getComputedStyle(node).overflowY,
    };
  });
  assert.ok(scrolled.scrollTop > 100, `element panel must actually scroll (scrollTop=${scrolled.scrollTop})`);
  assert.match(scrolled.overflowY, /auto|scroll/, "element panel must use native overflow scrolling");
  await shot("element-spot-scroll-end");

  log("splitter drag grows the scroll viewport, not dead blank space");
  await page.evaluate(() => { Interface.Panels.element.node.scrollTop = 0; });
  const beforeDrag = await page.evaluate(() => ({
    containerH: Math.round(Interface.Panels.transform.container.getBoundingClientRect().height),
    nodeH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
    nodeClientH: Interface.Panels.element.node.clientHeight,
    outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
    transformFixed: !!Interface.Panels.transform.position_data.fixed_height,
  }));
  const handleBox = await page.evaluate(() => {
    const handle = [...document.querySelectorAll("#right_bar .panel_sidebar_resize_handle")]
      .find((el) => el.getBoundingClientRect().height > 0);
    const r = handle.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(handleBox.x, handleBox.y);
  await page.mouse.down();
  await page.mouse.move(handleBox.x, handleBox.y + 260, { steps: 14 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const afterDrag = await page.evaluate(() => {
    const node = Interface.Panels.element.node;
    node.scrollTop = node.scrollHeight;
    return {
      containerH: Math.round(Interface.Panels.transform.container.getBoundingClientRect().height),
      nodeH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
      nodeClientH: node.clientHeight,
      scrollTop: node.scrollTop,
      outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
      transformFixed: !!Interface.Panels.transform.position_data.fixed_height,
      transformPosHeight: Interface.Panels.transform.position_data.height,
      lastField: (() => {
        const field = node.querySelector('[data-input-id], .form_bar_anisotropy') ||
          [...node.querySelectorAll(".dialog_bar")].pop();
        const fr = field.getBoundingClientRect();
        const nr = node.getBoundingClientRect();
        return { label: field.className, inside: fr.bottom <= nr.bottom + 2, top: Math.round(fr.top), panelBottom: Math.round(nr.bottom) };
      })(),
    };
  });
  log(JSON.stringify({ beforeDrag, afterDrag }));
  assert.ok(afterDrag.transformFixed, "dragging the splitter must fix the transform group height natively");
  assert.ok(afterDrag.containerH > beforeDrag.containerH + 80,
    `dragging down must grow the transform group (${beforeDrag.containerH} -> ${afterDrag.containerH})`);
  assert.ok(afterDrag.nodeH > beforeDrag.nodeH + 80,
    `the element scroll viewport must grow with the panel (${beforeDrag.nodeH} -> ${afterDrag.nodeH})`);
  assert.ok(Math.abs(afterDrag.nodeH - (afterDrag.containerH - 40)) <= 2,
    "node must fill the container minus the tab bar (no dead blank)");
  assert.ok(afterDrag.outlinerH < beforeDrag.outlinerH - 100,
    `the outliner must yield space to the dragged panel (${beforeDrag.outlinerH} -> ${afterDrag.outlinerH})`);
  assert.ok(afterDrag.lastField.inside,
    `scrolling to the bottom must reveal the last field inside the taller viewport (bottom ${afterDrag.lastField.top} <= ${afterDrag.lastField.panelBottom})`);
  assert.ok(afterDrag.scrollTop > 0, "the taller panel still scrolls to reach the end of the form");
  await shot("element-panel-drag-grown");

  log("dragging back up shrinks the viewport and restores scrolling");
  const handleBox2 = await page.evaluate(() => {
    const handle = [...document.querySelectorAll("#right_bar .panel_sidebar_resize_handle")]
      .find((el) => el.getBoundingClientRect().height > 0);
    const r = handle.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await page.mouse.move(handleBox2.x, handleBox2.y);
  await page.mouse.down();
  await page.mouse.move(handleBox2.x, handleBox2.y - 200, { steps: 10 });
  await page.mouse.up();
  await page.waitForTimeout(400);
  const afterShrink = await page.evaluate(() => ({
    nodeH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
    nodeClientH: Interface.Panels.element.node.clientHeight,
    scrollH: Interface.Panels.element.node.scrollHeight,
    outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
  }));
  assert.ok(afterShrink.nodeH < afterDrag.nodeH - 120,
    `dragging up must shrink the scroll viewport (${afterDrag.nodeH} -> ${afterShrink.nodeH})`);
  assert.ok(afterShrink.scrollH > afterShrink.nodeClientH, "small viewport still scrolls");
  assert.ok(afterShrink.outlinerH > afterDrag.outlinerH, "the outliner grows back");
  await shot("element-panel-drag-shrunk");

  log("folding after a splitter drag fills the column and unfolding restores the dragged height");
  const beforeFoldDrag = await page.evaluate(() => ({
    transformH: Math.round(Interface.Panels.transform.container.getBoundingClientRect().height),
    elementH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
    outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
    transformFixed: !!Interface.Panels.transform.position_data.fixed_height,
    transformPosHeight: Interface.Panels.transform.position_data.height,
  }));
  assert.equal(beforeFoldDrag.transformFixed, true, "drag state must be preserved before folding");
  await page.evaluate(() => { Interface.Panels.element.node.scrollTop = 0; });
  await foldOutliner();
  const foldedAfterDrag = await foldLayout();
  assertFoldedFill(foldedAfterDrag, beforeFoldDrag.transformH);
  const foldedScroll = await page.evaluate(() => {
    const node = Interface.Panels.element.node;
    node.scrollTop = node.scrollHeight;
    const field = [...node.querySelectorAll(".dialog_bar")].pop();
    const fr = field.getBoundingClientRect(), nr = node.getBoundingClientRect();
    return { scrollTop: node.scrollTop, inside: fr.bottom <= nr.bottom + 2 };
  });
  assert.ok(foldedScroll.scrollTop > 0, "folded element panel still scrolls its long form");
  assert.ok(foldedScroll.inside, "folded element panel reveals the last field when scrolled");
  await shot("element-panel-folded-after-drag-scroll-end");
  await foldOutliner();
  const restoredAfterDragFold = await page.evaluate(() => ({
    transformH: Math.round(Interface.Panels.transform.container.getBoundingClientRect().height),
    elementH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
    outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
    transformFixed: !!Interface.Panels.transform.position_data.fixed_height,
    transformPosHeight: Interface.Panels.transform.position_data.height,
    outlinerFolded: Interface.Panels.outliner.folded,
    outlinerBottom: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().bottom),
  }));
  assert.equal(restoredAfterDragFold.outlinerFolded, false, "outliner unfolds again");
  assert.equal(restoredAfterDragFold.transformFixed, true, "unfolding keeps the dragged fixed height");
  assert.equal(restoredAfterDragFold.transformPosHeight, beforeFoldDrag.transformPosHeight, "stored dragged height survives fold/unfold");
  assert.ok(Math.abs(restoredAfterDragFold.transformH - beforeFoldDrag.transformH) <= 2,
    `unfolding restores the dragged transform height (${beforeFoldDrag.transformH} -> ${restoredAfterDragFold.transformH})`);
  assert.ok(Math.abs(restoredAfterDragFold.elementH - beforeFoldDrag.elementH) <= 2,
    `unfolding restores the dragged element viewport (${beforeFoldDrag.elementH} -> ${restoredAfterDragFold.elementH})`);
  assert.ok(Math.abs(restoredAfterDragFold.outlinerH - beforeFoldDrag.outlinerH) <= 2,
    `unfolding restores the outliner height (${beforeFoldDrag.outlinerH} -> ${restoredAfterDragFold.outlinerH})`);
  await shot("element-panel-drag-restored-after-fold");

  log("repeated fold / unfold cycles stay stable after dragging");
  await foldOutliner();
  const foldedAgain = await foldLayout();
  assertFoldedFill(foldedAgain, beforeFoldDrag.transformH);
  assert.equal(foldedAgain.transform.h, foldedAfterDrag.transform.h, "repeated fold keeps the same filled height");
  await foldOutliner();
  const restoredAgain = await page.evaluate(() => ({
    transformH: Math.round(Interface.Panels.transform.container.getBoundingClientRect().height),
    elementH: Math.round(Interface.Panels.element.node.getBoundingClientRect().height),
    outlinerH: Math.round(Interface.Panels.outliner.container.getBoundingClientRect().height),
    outlinerFolded: Interface.Panels.outliner.folded,
  }));
  assert.equal(restoredAgain.outlinerFolded, false);
  assert.equal(restoredAgain.transformH, restoredAfterDragFold.transformH);
  assert.equal(restoredAgain.elementH, restoredAfterDragFold.elementH);
  assert.equal(restoredAgain.outlinerH, restoredAfterDragFold.outlinerH);

  log("emitter form gets the same treatment");
  await setup(() => {
    newProject(Formats.bedrock);
    const mount = new Group({ name: "mount", origin: [0, 8, 0] }).init();
    mount.select();
    BarItems.lattice_add_emitter.click();
  });
  const emitterLayout = await layout();
  assert.ok(emitterLayout.element.scrollH > emitterLayout.element.h,
    "emitter form must scroll inside the capped panel");
  assert.ok(emitterLayout.outliner.bottom <= emitterLayout.viewport.h + 1,
    "outliner must stay visible with the emitter form selected");
  assert.equal(emitterLayout.rightBarOverflow, 0, "right sidebar must not overflow with the emitter form");
  await shot("element-emitter-capped");

  log("tall window: panel stays attached-height and content scrolls");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  const tallLayout = await layout();
  assert.ok(tallLayout.element.h <= tallLayout.transformContainer.h,
    "element tab must keep the host attached height on tall windows too");
  assert.ok(tallLayout.outliner.bottom <= tallLayout.viewport.h + 1, "outliner visible on tall windows");

  log("stale user-fixed outliner (real desktop state) is healed on plugin load");
  // Real hosts keep position_data across plugin reloads; drags made under old
  // builds leave the growable outliner fixed_height, which parks a dead gap
  // under the element panel. Seed that state, then reload the plugin.
  await page.evaluate(() => {
    // Reset the drag-test leftovers so the state matches the stale real-host
    // scenario: unfixed transform group, user-fixed growable outliner.
    const transform = Interface.Panels.transform;
    transform.position_data.fixed_height = false;
    transform.position_data.height = 400;
    transform.update();
    const outliner = Interface.Panels.outliner;
    outliner.position_data.fixed_height = true;
    outliner.position_data.height = 350;
    outliner.container.classList.add("fixed_height");
    outliner.container.style.height = "350px";
    outliner.update();
  });
  await page.waitForTimeout(200);
  const staleLayout = await layout();
  assert.ok(
    staleLayout.outliner.top > staleLayout.transformContainer.bottom + 20,
    `seeded stale state must show the dead gap before the heal (outliner top ${staleLayout.outliner.top} vs group bottom ${staleLayout.transformContainer.bottom})`,
  );
  await page.evaluate(() => {
    const plugin = Plugins.all.find((entry) => entry.id === "lattice_model_components");
    plugin.toggleDisabled();
    plugin.toggleDisabled();
  });
  await page.waitForFunction(() => {
    const form = window.Interface?.Panels?.element?.form;
    return !!(form && form.form_data && form.form_data["locator__lattice_light"]);
  }, { timeout: 15000 });
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    const node = Locator.all[Locator.all.length - 1];
    node.select();
    Panels.transform.selectTab(Panels.element);
  });
  const healedLayout = await layout();
  assert.equal(
    await page.evaluate(() => !!Interface.Panels.outliner.position_data.fixed_height),
    false,
    "the heal must clear the stale fixed height on the growable outliner",
  );
  assert.ok(Math.abs(healedLayout.outliner.top - healedLayout.transformContainer.bottom) <= 2,
    `no dead gap between the element panel and the outliner after the heal (${healedLayout.transformContainer.bottom} vs ${healedLayout.outliner.top})`);
  assert.ok(healedLayout.outliner.h > 200, "the healed outliner fills the remaining space again");
  assert.ok(healedLayout.rightBarOverflow === 0, "no sidebar overflow after the heal");

  writeJson("result.json", { beforeFix, spotLayout, scrolled, beforeDrag, afterDrag, afterShrink, emitterLayout, staleLayout, healedLayout });
  return { ok: true, spotLayout, beforeDrag, afterDrag, afterShrink, emitterLayout, healedLayout };
};
