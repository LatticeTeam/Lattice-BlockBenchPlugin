/* Run with a real locally served official Blockbench source build. */
const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
(async () => {
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROME_PATH ||
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true,
    args: ["--use-angle=metal", "--no-sandbox"],
  });
  try {
    const page = await browser.newPage({
        viewport: { width: 1440, height: 1000 },
      }),
      errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) =>
      console.log("BROWSER", message.type(), message.text()),
    );
    page.on("dialog", (dialog) => {
      console.log("DIALOG", dialog.message());
      dialog.accept();
    });
    await page.goto(process.env.BLOCKBENCH_URL || "http://127.0.0.1:8794/");
    await page.waitForFunction(
      () => typeof Codecs !== "undefined" && typeof Plugin !== "undefined",
    );
    await page.evaluate(async () => {
      if (Plugins.loading_promise) await Plugins.loading_promise;
    });
    await page.evaluate(() => {
      window.__latticeBaseCompiles = new WeakMap();
      for (const id of ["project", "java_block", "bedrock"])
        Codecs[id].on("compile", (event) =>
          window.__latticeBaseCompiles.set(
            event.model,
            JSON.stringify(event.model),
          ),
        );
    });
    await page.evaluate(
      async (content) =>
        new Plugin().loadFromFile(
          {
            path: "lattice_model_components.js",
            name: "lattice_model_components.js",
            // The official web loader supplies no Node require; inject only the test filesystem adapter.
            content:
              "var require = (...args) => window.require(...args);\n" + content,
          },
          true,
        ),
      fs.readFileSync(
        path.join(__dirname, "../lattice_model_components.js"),
        "utf8",
      ),
    );
    const result = await page.evaluate(async () => {
      const check = (yes, message) => {
        if (!yes) throw Error(message);
      };
      const checkBase = (model, kind) => {
        const stored = window.__latticeBaseCompiles.get(model);
        if (!stored) throw Error(`checkBase(${kind}): compile snapshot missing (model keys seen: ${window.__latticeBaseCompiles instanceof WeakMap ? "WeakMap" : typeof window.__latticeBaseCompiles})`);
        const original = JSON.parse(stored),
          actual = JSON.parse(JSON.stringify(model));
        const a = kind === "bedrock" ? actual["minecraft:geometry"][0] : actual,
          b = kind === "bedrock" ? original["minecraft:geometry"][0] : original;
        delete a.lattice;
        delete b.lattice;
        check(
          JSON.stringify(actual) === JSON.stringify(original),
          `${kind}: plugin changed native structure`,
        );
      };
      newProject(Formats.bedrock);
      Project.name = "lattice_components_demo";
      Project.geometry_name = "lattice_components_demo";
      const base = new Group({ name: "base", origin: [0, 0, 0] }).init(),
        mid = new Group({ name: "mid", origin: [0, 8, 0] }).addTo(base).init(),
        tip = new Group({ name: "tip", origin: [0, 16, 0] }).addTo(mid).init(),
        target = new Group({ name: "target", origin: [8, 8, 0] }).init();
      for (const [bone, y] of [
        [base, 0],
        [mid, 8],
      ])
        new Cube({
          name: "segment",
          from: [-1, y, -1],
          to: [1, y + 8, 1],
          origin: [0, y, 0],
        })
          .addTo(bone)
          .init();
      const textureCanvas = document.createElement("canvas");
      textureCanvas.width = textureCanvas.height = 16;
      const context = textureCanvas.getContext("2d");
      context.fillStyle = "#79a7c8";
      context.fillRect(0, 0, 16, 16);
      context.fillStyle = "#adcbe2";
      context.fillRect(0, 0, 8, 8);
      context.fillRect(8, 8, 8, 8);
      const texture = new Texture({ name: "rig.png" })
        .fromDataURL(textureCanvas.toDataURL())
        .add(false);
      tip.lattice_components = {
        ik: {
          target: target.uuid,
          links: [{ bone: base.uuid }, { bone: mid.uuid }],
          iterations: 64,
          tolerance: 0.01,
          max_step: 45,
        },
      };
      base.lattice_components = {
        physics: {
          shape: "box",
          mode: "kinematic",
          size: [1, 4, 1],
          position: [0, 4, 0],
          mass: 0,
        },
      };
      const tail = new Group({ name: "tail", origin: [0, 8, 0] })
        .addTo(base)
        .init();
      new Cube({
        name: "tail_cube",
        from: [-1, 8, -1],
        to: [1, 14, 1],
        origin: [0, 8, 0],
      })
        .addTo(tail)
        .init();
      tail.lattice_components = {
        physics: {
          shape: "capsule",
          mode: "rotation",
          size: [1, 4, 1],
          position: [0, 4, 0],
          mass: 1,
          linear_damping: 0.3,
          gravity: [20, -30, 0],
          parent_body: base.uuid,
        },
      };
      const emitter = new Locator({
        name: "exhaust",
        position: [0, 16, 0],
        rotation: [0, 0, 90],
        lattice_emitter: {
          rate: 60,
          max_particles: 128,
          space: "world",
          particle: {
            lifetime: 2,
            speed: 12,
            spread: 10,
            size: 2,
            color: "#ff8844",
            gravity: [0, -2, 0],
          },
        },
      })
        .addTo(tip)
        .init();
      for (const cube of Cube.all)
        for (const face of Object.values(cube.faces))
          face.texture = texture.uuid;
      await new Promise((resolve) => setTimeout(resolve, 50));
      Canvas.updateAll();
      const authored = Group.all.map((g) => g.rotation.slice());
      LatticeModelComponents.startPreview();
      check(!!LatticeModelComponents.preview, "preview failed to start");
      const previewStarted = LatticeModelComponents.preview;
      await new Promise((resolve) => setTimeout(resolve, 600));
      // Also drive a frame explicitly: background rendering policies vary by host.
      for (let i = 0; i < 20; i++) {
        await new Promise((resolve) => setTimeout(resolve, 16));
        LatticeModelComponents.preview?.tick();
      }
      const end = tip.mesh.getWorldPosition(new THREE.Vector3()),
        goal = target.mesh.getWorldPosition(new THREE.Vector3());
      check(
        end.distanceTo(goal) < 0.05,
        `real THREE IK convergence: ${end.distanceTo(goal)}`,
      );
      const particlePreview = previewStarted.overlay.children.some(
        (o) => o.isPoints && o.geometry.drawRange.count > 0,
      );
      check(particlePreview, "no particle preview");
      const physicsMoved = Math.abs(tail.mesh.quaternion.z) > 0.001;
      check(physicsMoved, "physics preview did not move");
      Preview.selected.render();
      const previewImage = Preview.selected.canvas.toDataURL("image/png");
      const originalNodes = Outliner.elements.length,
        baseModel = Codecs.project.compile({ raw: true });
      check(
        LatticeModelComponents.preview === null,
        "export did not stop preview",
      );
      check(
        JSON.stringify(authored) ===
          JSON.stringify(Group.all.map((g) => g.rotation)),
        "preview changed authored rotations",
      );
      check(baseModel.lattice.emitters.length === 1, "emitter not saved");
      check(
        Outliner.elements.length === originalNodes,
        "point became geometry",
      );
      checkBase(baseModel, "bbmodel");
      const captures = { bbmodel: baseModel };
      // Format switching is part of host operation; the attachment itself must not touch base JSON.
      Formats.java_block.select();
      Canvas.updateAll();
      LatticeModelComponents.startPreview();
      check(
        tip.mesh
          .getWorldPosition(new THREE.Vector3())
          .distanceTo(target.mesh.getWorldPosition(new THREE.Vector3())) < 0.05,
        "Java hierarchy preview IK",
      );
      LatticeModelComponents.stopPreview();
      const java = Codecs.java_block.compile({ raw: true });
      check(
        java.lattice.bindings.length === Cube.all.length,
        "Java element bindings",
      );
      checkBase(java, "java");
      captures.java = java;
      Formats.bedrock.select();
      Canvas.updateAll();
      settings.export_empty_groups.value = false;
      const bedrock = Codecs.bedrock.compile({ raw: true });
      check(
        bedrock["minecraft:geometry"][0].lattice.emitters.length === 1,
        "Bedrock extension placement",
      );
      checkBase(bedrock, "bedrock");
      captures.bedrock = bedrock;
      for (const [kind, codec, document] of [
        ["bedrock", Codecs.bedrock, bedrock],
        ["java", Codecs.java_block, java],
        ["bbmodel", Codecs.project, baseModel],
      ]) {
        newProject(kind === "java" ? Formats.java_block : Formats.bedrock);
        codec.parse(JSON.parse(JSON.stringify(document)), "smoke/model.json");
        const restored = LatticeModelComponents.capture();
        check(restored.emitters.length === 1, `${kind}: emitter round trip`);
        check(
          restored.bones.some((b) => b.components.ik),
          `${kind}: IK round trip`,
        );
        LatticeModelComponents.validate(restored);
      }
      const saved = Codecs.project.compile({ raw: true });
      const bone = Group.all.find((g) => g.name === "tail");
      bone.select();
      BarItems.lattice_physics.click();
      check(Modes.id === "lattice_physics_mode", "physics mode failed");
      const panel = LatticeModelComponents.configPanel;
      check(panel.node.isConnected, "persistent panel missing");
      const mass = panel.node.querySelector(
        '[data-field="mass"] input[type="number"]',
      );
      mass.value = "2";
      mass.dispatchEvent(new Event("input"));
      panel.node.querySelector('[data-action="apply"]').click();
      check(bone.lattice_components.physics.mass === 2, "physics panel save");
      const endBone = Group.all.find((g) => g.name === "tip");
      endBone.select();
      LatticeModelComponents.enterConfigMode("ik");
      check(Modes.id === "lattice_ik_mode", "IK mode failed");
      check(
        !panel.node.querySelector('[data-field="iterations"]') &&
          !panel.node.querySelector('[data-field="target"]') &&
          !panel.node.querySelector('[data-action="create-ik"]') &&
          !panel.node.querySelector('[data-action="move-target"]'),
        "legacy IK fields and buttons must not render",
      );
      check(
        /IK 配置/.test(panel.node.textContent) &&
          !/legacy IK|目标骨骼|链根骨骼|一键创建 IK 目标/.test(panel.node.textContent),
        "IK mode must render only the lib IK panel",
      );
      check(
        LatticeModelComponents.editor.bones.length === Group.all.length,
        "bone handles missing",
      );
      // The legacy manual sync save callback (localStorage lattice_live:<path>)
      // was removed; only the per-project live session publishes on save now.
      check(
        !localStorage.getItem("lattice_live:/preview-author.bbmodel") &&
          !BarItems.lattice_ik,
        "legacy manual sync must be fully removed",
      );
      // New default per-project panel: every ModelProject.all row, conflict UI,
      // runtime-only auto toggle and close/reopen reset.
      Project.save_path = "/preview-author.bbmodel";
      Project.saved = true;
      const duplicate = new ModelProject({ format: Formats.bedrock });
      duplicate.name = "preview-author";
      duplicate.save_path = "/other/preview-author.bbmodel";
      duplicate.saved = true;
      window.isApp = true;
      LatticeModelComponents.refreshConfig(true);
      check(panel.name === "LATTICE", "panel title must be LATTICE");
      const tabBar = panel.node.children[0];
      check(tabBar && tabBar.className.includes("lattice-tabs"), "tab bar must be the first panel child");
      check(
        JSON.stringify([...tabBar.children].map((node) => node.textContent)) ===
          JSON.stringify(["IK 配置", "物理配置", "同步设置"]),
        "panel tabs missing or out of order",
      );
      const settle = async () => {
        if (typeof Vue !== "undefined" && Vue.nextTick) await Vue.nextTick();
      };
      const syncTabButton = panel.node.querySelector('[data-action="sync-mode"]');
      const physicsTabButton = panel.node.querySelector('[data-action="physics-mode"]');
      syncTabButton.click();
      await settle();
      check(
        syncTabButton.className.includes("is-active") &&
          !physicsTabButton.className.includes("is-active") &&
          !panel.node.querySelector('[data-action="apply"]'),
        "sync tab must show only sync content with an active state",
      );
      const liveDetails = panel.node.querySelector('.lattice-live-sync[data-section="live-sync"]');
      check(liveDetails, "live sync panel missing in sync tab");
      check(
        panel.node.querySelector('[data-action="live-service-status"]')?.textContent === "同步服务未启动" &&
          panel.node.querySelector('[data-action="live-client-status"]')?.textContent === "未连接客户端",
        "sync panel must show client/service status lines",
      );
      check(
        panel.node.querySelector('[data-action="live-port-input"]') &&
          panel.node.querySelector(
            ".lattice-live-port-field .lattice-label",
          )?.textContent === "端口号" &&
          panel.node.querySelector(
            ".lattice-live-port-field .numeric_input input.dark_bordered.focusable_input",
          ) &&
          panel.node.querySelector(
            ".lattice-live-gameid-field .lattice-label",
          )?.textContent === "游戏内id" &&
          panel.node.querySelector(
            ".lattice-live-gameid-field input.dark_bordered.focusable_input.lattice-live-gameid-input",
          ) &&
          panel.node.querySelector(
            ".lattice-live-preview-field .lattice-label",
          )?.textContent === "预览命令" &&
          panel.node.querySelector(
            ".lattice-live-preview-field input.dark_bordered.focusable_input.lattice-live-command-input",
          ) &&
          panel.node.querySelector('[data-action="restart-live-service"]')?.textContent === "重启同步服务" &&
          panel.node.querySelector('[data-action="choose-client"]')?.textContent === "选择客户端" &&
          !panel.node.querySelector('[data-action="batch-sync"]') &&
          !panel.node.querySelector('[data-action="live-command"]') &&
          !/游戏内执行|同步全部已启用工程|（弹窗）/.test(panel.node.textContent),
        "sync panel fields must reuse IK lattice-field/lattice-label and native input controls",
      );
      let liveRows = [...panel.node.querySelectorAll(".lattice-live-project")];
      check(
        liveRows.length === 1 &&
          liveRows[0].dataset.savePath === "/preview-author.bbmodel" &&
          liveRows[0].dataset.projectUuid === Project.uuid,
        "sync panel must show only the current project",
      );
      check(
        /冲突/.test(liveRows[0].textContent) &&
          !/保存路径|映射资源/.test(liveRows[0].textContent) &&
          !liveRows[0].querySelector(".lattice-live-project-path") &&
          !liveRows[0].querySelector(".lattice-live-resource"),
        "duplicate mapped resource names must mark the current project conflicted without paths/resources",
      );
      const currentRow = () => panel.node.querySelector(".lattice-live-project");
      const autoBox = currentRow().querySelector('[data-action="toggle-auto-sync"]');
      check(autoBox && !autoBox.checked, "auto sync must default to off");
      check(
        currentRow().querySelector('[data-action="game-id"]')?.placeholder === "(默认为项目名称)" &&
          currentRow().querySelector('[data-action="preview-command"]')?.value.includes("/lattice_preview place "),
        "project sync settings must show game id placeholder and preview command",
      );
      const keysBefore = Object.keys(localStorage).sort();
      autoBox.checked = true;
      autoBox.dispatchEvent(new Event("change"));
      await settle();
      check(
        JSON.stringify(Object.keys(localStorage).sort()) === JSON.stringify(keysBefore),
        "per-project auto sync state must not be persisted",
      );
      check(
        currentRow().querySelector('[data-action="project-status"]').textContent === "自动同步中",
        "checking auto sync must transition to armed status",
      );
      ModelProject.all.splice(ModelProject.all.indexOf(duplicate), 1);
      Blockbench.dispatchEvent("close_project", { project: duplicate });
      LatticeModelComponents.refreshConfig(true);
      await settle();
      check(
        !/冲突/.test(currentRow().textContent),
        "closing the conflicting project must clear the conflict",
      );

      // Permission denied on the first service start must not poison the
      // existing session: retrying after permissions are granted must bind
      // that same session to the newly created server.
      const liveSession = LatticeModelComponents.liveSession;
      check(liveSession, "sync panel must have created a live session");
      check(!LatticeModelComponents.liveServer, "service must not start without Node permissions");
      check(liveSession.getView().server === null, "session must not bind a null server snapshot");
      panel.node.querySelector('[data-action="restart-live-service"]').click();
      await new Promise((resolve) => setTimeout(resolve, 40));
      await settle();
      check(
        !LatticeModelComponents.liveServer &&
          liveSession.getView().server === null &&
          /权限/.test(panel.node.querySelector('[data-action="live-service-message"]')?.textContent || panel.node.textContent),
        "denied permission retry must report the permission error without creating a server",
      );
      const fakeServers = [];
      window.__fakeLive = {
        http: {
          createServer(handler) {
            const listeners = new Map();
            const server = {
              _handler: handler,
              _port: null,
              listening: false,
              on(type, fn) {
                const list = listeners.get(type) || [];
                list.push(fn);
                listeners.set(type, list);
                return server;
              },
              once(type, fn) {
                const wrapped = (...args) => {
                  server.removeListener(type, wrapped);
                  fn(...args);
                };
                return server.on(type, wrapped);
              },
              removeListener(type, fn) {
                const list = listeners.get(type);
                if (list) {
                  const index = list.indexOf(fn);
                  if (index >= 0) list.splice(index, 1);
                }
                return server;
              },
              listen(port, host, callback) {
                setTimeout(() => {
                  if (window.__fakeLiveListenError) {
                    const error = window.__fakeLiveListenError;
                    window.__fakeLiveListenError = null;
                    for (const fn of (listeners.get("error") || []).slice())
                      fn(error);
                    return;
                  }
                  server.listening = true;
                  server._port = port;
                  for (const fn of (listeners.get("listening") || []).slice())
                    fn();
                  if (typeof callback === "function") callback();
                }, 0);
                return server;
              },
              close(callback) {
                server.listening = false;
                setTimeout(() => {
                  if (typeof callback === "function") callback();
                }, 0);
                return server;
              },
              closeIdleConnections() {},
              closeAllConnections() {},
              address() {
                return { port: server._port || 0, address: "127.0.0.1", family: "IPv4" };
              },
            };
            fakeServers.push(server);
            return server;
          },
        },
        fs: {},
        path: {},
        crypto: {},
      };
      window.require = (name) =>
        name === "http"
          ? window.__fakeLive.http
          : name === "fs"
            ? window.__fakeLive.fs
            : name === "path"
              ? window.__fakeLive.path
              : name === "crypto"
                ? window.__fakeLive.crypto
                : null;
      panel.node.querySelector('[data-action="restart-live-service"]').click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      await settle();
      check(
        fakeServers.length === 1 && LatticeModelComponents.liveServer?.listening === true &&
          liveSession.server === LatticeModelComponents.liveServer,
        "restart after permission grant must start the service on the existing session",
      );
      const recoveredView = liveSession.getView();
      check(
        recoveredView.server?.listening === true &&
          panel.node.querySelector('[data-action="live-service-status"]')?.textContent === "同步服务已启动",
        "sync panel must reflect the late-started service",
      );
      check(
        localStorage.getItem("lattice_live:port") === "48721",
        "successful restart must persist the applied port",
      );
      const recoveredBatch = liveSession.batchSync();
      check(
        recoveredBatch.ok === false && /未连接游戏客户端/.test(recoveredBatch.error || ""),
        "manual/batch sync path must see the late-started service instead of reporting it stopped: " +
          JSON.stringify(recoveredBatch),
      );
      // A failed port apply must not persist the rejected port.
      const portInput = panel.node.querySelector(
        ".lattice-live-port-field .numeric_input input",
      );
      check(portInput, "port numeric input missing");
      portInput.value = "48999";
      portInput.dispatchEvent(new Event("input", { bubbles: true }));
      await settle();
      window.__fakeLiveListenError = Object.assign(new Error("fake busy"), { code: "EADDRINUSE" });
      panel.node.querySelector('[data-action="restart-live-service"]').click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      await settle();
      check(
        localStorage.getItem("lattice_live:port") === "48721" &&
          panel.node.querySelector('[data-action="live-service-status"]')?.textContent === "同步服务未启动",
        "failed port apply must restore the previously stored port: " +
          localStorage.getItem("lattice_live:port"),
      );
      Blockbench.dispatchEvent("close_project", { project: Project });
      LatticeModelComponents.refreshConfig(true);
      await settle();
      check(
        !currentRow().querySelector('[data-action="toggle-auto-sync"]').checked &&
          currentRow().querySelector('[data-action="project-status"]').textContent === "未同步",
        "closing and reopening a project must reset runtime sync state",
      );
      Group.all.find((g) => g.name === "base")?.select();
      const restoredPhysicsButton = panel.node.querySelector('[data-action="physics-mode"]');
      restoredPhysicsButton.click();
      const activePhysicsButton = panel.node.querySelector('[data-action="physics-mode"]');
      check(
        activePhysicsButton.className.includes("is-active") &&
          panel.node.querySelector('[data-action="apply"]') &&
          !panel.node.querySelector('.lattice-live-sync[data-section="live-sync"]'),
        "switching back to physics tab must restore physics content",
      );
      Locator.all.find((l) => l.lattice_emitter?.particle).select();
      // Emitters are edited through the native element panel; drive its nested
      // form inputs through the native FormElement API.
      const emitterFields =
        Interface.Panels.element.form.form_data["locator__lattice_emitter"]
          .nested;
      check(emitterFields, "element panel must show the emitter fields");
      check(
        emitterFields.form_data.rate && emitterFields.form_data.color,
        "emitter fields missing in element panel",
      );
      emitterFields.form_data.color.colorpicker.set("#22aaff");
      emitterFields.form_data.speed.setValue(9);
      emitterFields.form_data.speed.change();
      check(
        Locator.all.find((l) => l.lattice_emitter?.particle).lattice_emitter
          .particle.color === "#22aaff",
        "element panel emitter save",
      );
      check(
        emitterFields.form_data.space.getValue() === "world",
        "emitter space field must render in the element panel",
      );
      const before = bone.lattice_components.physics.mass;
      Undo.initEdit({ groups: [bone] });
      bone.lattice_components.physics.mass = 5;
      Undo.finishEdit("component undo smoke");
      Undo.undo();
      check(
        bone.lattice_components.physics.mass === before,
        "Undo lost Property",
      );
      Undo.redo();
      check(bone.lattice_components.physics.mass === 5, "Redo lost Property");
      LatticeModelComponents.startPreview();
      newProject(Formats.java_block);
      check(
        LatticeModelComponents.preview === null,
        "project switch leaked preview",
      );
      check(
        !LatticeModelComponents.capture().emitters.length,
        "project data leaked",
      );
      Codecs.project.parse(saved);
      // The IK panel must render the lib IK empty state and create an asset from it.
      newProject(Formats.bedrock);
      const quickRoot = new Group({ name: "quick_root", origin: [3, 2, 1], rotation: [0, 0, 35] }).init(),
        quickMid = new Group({ name: "quick_mid", origin: [3, 10, 1] }).addTo(quickRoot).init(),
        quickEnd = new Group({ name: "quick_end", origin: [3, 18, 1] }).addTo(quickMid).init();
      quickEnd.lattice_components = { custom: { keep: true } };
      Canvas.updateAll();
      quickEnd.select();
      LatticeModelComponents.enterConfigMode("ik");
      check(
        !/legacy IK|目标骨骼|链根骨骼|一键创建 IK 目标|菱形闭环/.test(panel.node.textContent),
        "empty IK mode must not show legacy IK UI",
      );
      check(
        !panel.node.querySelector('[data-action="create-ik"]') &&
          !panel.node.querySelector('[data-action="move-target"]') &&
          !panel.node.querySelector('[data-action="rod-controls"]') &&
          !panel.node.querySelector('[data-action="diamonds"]') &&
          !panel.node.querySelector('[data-field="iterations"]'),
        "legacy IK controls must be removed from IK mode",
      );
      check(BarItems.lattice_ik_add, "lib IK add toolbar must be mounted");
      BarItems.lattice_ik_add.click();
      check(
        Dialog.open?.title?.includes("新建 lib IK"),
        "lib IK add dialog must open from the empty panel",
      );
      Dialog.open.setFormValues({
        id: "quick_arm",
        base: quickRoot.uuid,
        tip: quickEnd.uuid,
        goal: "",
      });
      Dialog.open.confirm();
      check(
        Project.lattice_metadata.ik?.asset.chains.length === 1,
        "empty lib IK panel could not create a chain",
      );
      check(
        !quickEnd.lattice_components.ik &&
          quickEnd.lattice_components.custom.keep,
        "lib IK creation must not write or drop legacy components",
      );
      LatticeModelComponents.validate(LatticeModelComponents.capture());
      quickRoot.select();
      quickMid.multiSelect();
      updateSelection();
      LatticeModelComponents.enterConfigMode("physics");
      panel.node.querySelector('[data-action="enable-physics"]').click();
      check(quickRoot.lattice_components.physics && quickMid.lattice_components.physics, "quick physics batch failed");
      quickMid.lattice_components.physics.size = [2, 7, 2];
      LatticeModelComponents.refreshConfig(true);
      const quickMass = panel.node.querySelector('[data-field="mass"] input[type="number"]');
      quickMass.value = "3";
      quickMass.dispatchEvent(new Event("input"));
      panel.node.querySelector('[data-action="preview"]').click();
      check(quickRoot.lattice_components.physics.mass === 3 && quickMid.lattice_components.physics.mass === 3, "batch preview did not apply mass");
      check(quickMid.lattice_components.physics.size.join() === "2,7,2", "quick batch overwrote untouched mixed values");
      Undo.undo();
      check(quickRoot.lattice_components.physics.mass === 1 && quickMid.lattice_components.physics.mass === 1, "quick batch undo was not atomic");
      LatticeModelComponents.validate(LatticeModelComponents.capture());
      newProject(Formats.bedrock);
      const diamondTarget = new Group({name:"diamond_target",origin:[0,16,0]}).init(), ends = [];
      for (const [label,sign] of [["a",1],["b",-1]]) {
        const base = new Group({name:`${label}_base`,origin:[0,0,0]}).init(),
          mid = new Group({name:`${label}_mid`,origin:[sign*8,8,0]}).addTo(base).init(),
          end = new Group({name:`${label}_end`,origin:[sign*16,0,0]}).addTo(mid).init();
        end.lattice_components={ik:{target:diamondTarget.uuid,links:[{bone:base.uuid},{bone:mid.uuid}],iterations:64,tolerance:0.001,max_step:180}};
        ends.push(end);
      }
      ends[0].select();ends[1].multiSelect();updateSelection();LatticeModelComponents.enterConfigMode("ik");
      check(
        !panel.node.querySelector('[data-action="diamonds"]') &&
          !panel.node.textContent.includes("菱形闭环"),
        "legacy diamond editor must be removed from IK mode",
      );
      // Existing diamond metadata still drives preview, export and hydration.
      Project.lattice_metadata = {
        ...Project.lattice_metadata,
        diamonds: [{ id: "closed", first: ends[0].uuid, second: ends[1].uuid, iterations: 64, tolerance: 0.01 }],
      };
      LatticeModelComponents.startPreview();LatticeModelComponents.preview.tick(1/30);
      check(ends[0].mesh.getWorldPosition(new THREE.Vector3()).distanceTo(ends[1].mesh.getWorldPosition(new THREE.Vector3())) < 0.02, "Blockbench diamond did not close");
      const diamondSaved=Codecs.project.compile({raw:true}).lattice;
      check(diamondSaved.diamonds.length===1,"codec lost diamond definition");
      newProject(Formats.bedrock);
      const imported=new Map();
      for(const definition of diamondSaved.bones)imported.set(definition.id,
        new Group({name:definition.name,origin:definition.pivot}).addTo(imported.get(definition.parent)||"root").init());
      LatticeModelComponents.hydrate(diamondSaved,"bedrock");
      LatticeModelComponents.validate(LatticeModelComponents.capture());
      check(Project.lattice_metadata.diamonds[0].first===Group.all.find((g)=>g.name==="a_end").uuid,"diamond references were not remapped to native bones");
      LatticeModelComponents.startPreview();
      Plugins.registered.lattice_model_components.onunload();
      check(
        !Canvas.scene.children.some(
          (o) => o.name === "Lattice component preview",
        ),
        "unload leaked scene objects",
      );
      check(!BarItems.lattice_ik, "unload leaked action");
      check(
        !Modes.options.lattice_ik_mode && !Interface.Panels.lattice_model_components,
        "unload leaked configuration UI",
      );
      return {
        version: Blockbench.version,
        captures,
        previewImage,
        physicsMoved,
        quickWorkflow: true,
        ikError: end.distanceTo(goal),
        elementCount: originalNodes,
      };
    });
    const out =
      process.env.LATTICE_SMOKE_OUTPUT || "/private/tmp/lattice-blockbench-smoke";
    fs.mkdirSync(out, { recursive: true });
    for (const [format, document] of Object.entries(result.captures))
      fs.writeFileSync(
        path.join(
          out,
          `demo.${format === "bbmodel" ? "bbmodel" : format === "java" ? "java.json" : "geo.json"}`,
        ),
        JSON.stringify(document, null, 2),
      );
    fs.writeFileSync(
      path.join(out, "preview.png"),
      Buffer.from(result.previewImage.split(",")[1], "base64"),
    );
    await page.screenshot({ path: path.join(out, "final.png") });
    delete result.captures;
    delete result.previewImage;
    console.log(JSON.stringify({ ...result, errors, output: out }, null, 2));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
