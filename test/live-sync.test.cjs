const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const crypto = require("node:crypto");
const core = require("../lattice_model_components.js");

function liveRequest(port, method, route, options = {}) {
  const { headers = {}, body, omitProtocol = false, timeout = 10000 } = options;
  const payload =
    body === undefined
      ? undefined
      : Buffer.from(typeof body === "string" ? body : JSON.stringify(body));
  const merged = new Map();
  const setHeader = (key, value) => merged.set(key.toLowerCase(), [key, value]);
  setHeader("Host", `127.0.0.1:${port}`);
  if (payload !== undefined) {
    setHeader("Content-Type", "application/json");
    setHeader("Content-Length", String(payload.length));
  }
  if (!omitProtocol) setHeader("X-Lattice-Protocol", "1");
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) merged.delete(key.toLowerCase());
    else setHeader(key, value);
  }
  const finalHeaders = Object.fromEntries([...merged.values()]);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: route, headers: finalHeaders },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, text });
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(new Error("request timeout")));
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function makePack(rootName = "pack") {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-live-test-"));
  const gameDir = path.join(root, "game");
  const packDir = path.join(gameDir, "resourcepacks", "lattice_live");
  fs.mkdirSync(packDir, { recursive: true });
  return { root, gameDir, packDir };
}

function connectBody(pack, overrides = {}) {
  return {
    protocol: 1,
    sessionId: `session-${Math.random().toString(36).slice(2, 10)}`,
    pid: process.pid,
    gameDir: pack.gameDir,
    packDir: pack.packDir,
    label: "测试客户端",
    latticeVersion: "0.1.0",
    ...overrides,
  };
}

async function startServer(options = {}) {
  const server = core.createLiveSyncServer({ port: 0, ...options });
  const result = await server.start();
  assert.equal(result.ok, true, JSON.stringify(result));
  return { server, port: result.port };
}

async function connectClient(port, pack, overrides = {}) {
  const response = await liveRequest(port, "POST", "/api/v1/connect", {
    body: connectBody(pack, overrides),
  });
  assert.equal(response.status, 200, response.text);
  return response.body;
}

function projectFile(root, name, extra = {}) {
  const file = path.join(root, `${name}.bbmodel`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      meta: { format_version: "5.0" },
      name,
      elements: [],
      outliner: [],
      textures: [],
      resolution: { width: 16, height: 16 },
      lattice: { version: 1, bones: [], emitters: [], bindings: [] },
      ...extra,
    }),
  );
  return file;
}

function makeProject(uuid, savePath, saved = true) {
  return {
    uuid,
    name: savePath ? path.basename(savePath).replace(/\.bbmodel$/i, "") : "未保存",
    save_path: savePath,
    export_path: "",
    saved,
    getDisplayName() {
      return this.name;
    },
  };
}

test("project resource mapping normalizes names, reserved names, non-ASCII fallback and conflicts", () => {
  const normal = core.resolveProjectResource("/projects/dfh2_cab.bbmodel");
  assert.equal(normal.ok, true);
  assert.equal(normal.slug, "dfh2_cab");
  assert.equal(normal.resource, "lattice_live:models/dfh2_cab.bbmodel");
  assert.equal(normal.command, "/lattice_preview place dfh2_cab");
  assert.equal(normal.fallback, false);

  assert.equal(core.resolveProjectResource("/p/PREVIEW.BBMODEL").slug, "preview_project");
  assert.equal(core.resolveProjectResource("/p/model_proxy.bbmodel").slug, "model_proxy_project");
  assert.equal(core.resolveProjectResource("/p/Model_Proxy.bbmodel").slug, "model_proxy_project");

  const chinesePath = "/projects/列车.bbmodel";
  const chinese = core.resolveProjectResource(chinesePath);
  const expected =
    "model_" +
    crypto.createHash("sha1").update(path.resolve(chinesePath), "utf8").digest("hex").slice(0, 6);
  assert.equal(chinese.ok, true);
  assert.equal(chinese.fallback, true);
  assert.equal(chinese.slug, expected);
  assert.equal(chinese.resource, `lattice_live:models/${expected}.bbmodel`);
  assert.match(chinese.warning, /英文\/数字/);

  const spaced = core.resolveProjectResource("/projects/My Train.bbmodel");
  assert.equal(spaced.fallback, true);
  assert.match(spaced.slug, /^model_[0-9a-f]{6}$/);
  assert.equal(core.resolveProjectResource("/p/foo..bar.bbmodel").fallback, true);
  assert.equal(core.resolveProjectResource("/p/none.java").ok, false);
  assert.equal(core.resolveProjectResource("").ok, false);

  assert.equal(core.sha1Hex("abc"), crypto.createHash("sha1").update("abc").digest("hex"));
  assert.equal(core.sha1Hex("列车"), crypto.createHash("sha1").update("列车").digest("hex"));

  const sameA = core.resolveProjectResource("/a/dfh2_cab.bbmodel");
  const sameB = core.resolveProjectResource("/b/dfh2_cab.bbmodel");
  assert.equal(sameA.slug, sameB.slug);

  const projects = [
    { uuid: "u1", name: "dfh2_cab", save_path: "/a/dfh2_cab.bbmodel" },
    { uuid: "u2", name: "dfh2_cab", save_path: "/b/dfh2_cab.bbmodel" },
    { uuid: "u3", name: "other", save_path: "/c/other.bbmodel" },
    { uuid: "u4", name: "new", save_path: "" },
  ];
  const resolved = core.resolveProjectResources(projects);
  assert.equal(resolved[0].conflict, true);
  assert.equal(resolved[1].conflict, true);
  assert.equal(resolved[0].syncable, false);
  assert.match(resolved[0].error, /冲突/);
  assert.match(resolved[0].error, /\/a\/dfh2_cab\.bbmodel/);
  assert.match(resolved[0].error, /\/b\/dfh2_cab\.bbmodel/);
  assert.equal(resolved[2].conflict, false);
  assert.equal(resolved[2].syncable, true);
  assert.equal(resolved[3].ok, false);
  assert.equal(resolved[3].syncable, false);

  const resolvedOne = core.resolveProjectResources([projects[0], projects[2]]);
  assert.equal(resolvedOne[0].conflict, false);
  assert.equal(resolvedOne[0].syncable, true);

  const reservedCollision = core.resolveProjectResources([
    { uuid: "a", save_path: "/a/preview.bbmodel" },
    { uuid: "b", save_path: "/b/preview_project.bbmodel" },
  ]);
  assert.equal(reservedCollision[0].conflict, true);
  assert.equal(reservedCollision[1].conflict, true);
});

test("in-game id input normalizes explicit overrides and conflicts on effective ids", () => {
  assert.deepEqual(core.normalizeLiveGameId("  DFH2_Cab "), {
    ok: true, id: "dfh2_cab", empty: false, error: null,
  });
  assert.equal(core.normalizeLiveGameId("").empty, true);
  for (const bad of ["bad name", "-lead", "a..b", "preview", "model_proxy", "x".repeat(81)])
    assert.equal(core.normalizeLiveGameId(bad).ok, false, bad);

  const projectA = makeProject("u-a", "/a/arm.bbmodel");
  const projectB = makeProject("u-b", "/b/leg.bbmodel");
  projectA.override = "";
  projectB.override = "";
  const projects = [projectA, projectB];
  const session = core.createLiveSyncSession({
    getProjects: () => projects,
    getGameIdOverride: (project) => project.override || "",
    isDesktop: () => true,
  });
  let view = session.getView();
  assert.equal(view.projects[0].mapping.slug, "arm");
  assert.equal(view.projects[1].mapping.slug, "leg");

  projectA.override = "My Arm";
  view = session.getView();
  // Invalid explicit ids never replace the derived mapping.
  assert.equal(view.projects[0].mapping.slug, "arm");

  projectA.override = "Custom_Arm";
  view = session.getView();
  assert.equal(view.projects[0].mapping.slug, "custom_arm");
  assert.equal(view.projects[0].mapping.resource, "lattice_live:models/custom_arm.bbmodel");
  assert.equal(view.projects[0].mapping.command, "/lattice_preview place custom_arm");
  assert.equal(view.projects[0].mapping.conflict, false);

  projectB.override = "custom_arm";
  view = session.getView();
  assert.equal(view.projects[0].mapping.conflict, true);
  assert.equal(view.projects[1].mapping.conflict, true);
  assert.equal(view.projects[0].mapping.syncable, false);
  assert.match(view.projects[0].mapping.error, /冲突/);

  projectB.override = "";
  view = session.getView();
  assert.equal(view.projects[0].mapping.conflict, false);
  assert.equal(view.projects[1].mapping.slug, "leg");
  session.dispose();
});

test("sync runtime state machine follows the five fixed statuses", () => {
  const S = core.LIVE_STATUS;
  let runtime = core.createSyncRuntime();
  assert.equal(runtime.status, "未同步");
  assert.equal(runtime.auto, false);
  assert.equal(runtime.enabled, false);

  runtime = core.applySyncEvent(runtime, { type: "auto", value: true });
  assert.equal(runtime.status, "自动同步中");
  assert.equal(runtime.enabled, true);
  // Checking auto does not write immediately: it only arms.
  runtime = core.applySyncEvent(runtime, { type: "manual-start" });
  assert.equal(runtime.status, "同步中");
  runtime = core.applySyncEvent(runtime, { type: "manual-success" });
  assert.equal(runtime.status, "已同步");
  assert.equal(runtime.auto, true);
  runtime = core.applySyncEvent(runtime, { type: "auto", value: false });
  assert.equal(runtime.status, "已同步");
  runtime = core.applySyncEvent(runtime, { type: "auto", value: true });
  assert.equal(runtime.status, "自动同步中");
  runtime = core.applySyncEvent(runtime, { type: "auto-start" });
  assert.equal(runtime.status, "自动同步中");
  runtime = core.applySyncEvent(runtime, { type: "auto-success" });
  assert.equal(runtime.status, "已自动同步");
  runtime = core.applySyncEvent(runtime, { type: "auto", value: false });
  assert.equal(runtime.status, "已同步");
  runtime = core.applySyncEvent(runtime, { type: "auto", value: true });
  runtime = core.applySyncEvent(runtime, { type: "auto-start" });
  runtime = core.applySyncEvent(runtime, { type: "auto-failure", error: "无活动客户端" });
  assert.equal(runtime.status, "自动同步中");
  assert.equal(runtime.error, "无活动客户端");
  runtime = core.applySyncEvent(runtime, { type: "target-changed" });
  assert.equal(runtime.status, "自动同步中");
  assert.equal(runtime.error, null);
  runtime = core.applySyncEvent(runtime, { type: "resource-changed" });
  assert.equal(runtime.status, "自动同步中");
  runtime = core.applySyncEvent(runtime, { type: "auto", value: false });
  assert.equal(runtime.status, "未同步");

  let manual = core.createSyncRuntime();
  manual = core.applySyncEvent(manual, { type: "manual-start" });
  manual = core.applySyncEvent(manual, { type: "manual-failure", error: "读盘失败" });
  assert.equal(manual.status, "未同步");
  assert.equal(manual.error, "读盘失败");
  assert.equal(manual.enabled, true);

  const busy = core.applySyncEvent(manual, { type: "manual-start" });
  const stillBusy = core.applySyncEvent(busy, { type: "manual-start" });
  assert.equal(stillBusy, busy);
  const autoIgnored = core.applySyncEvent(busy, { type: "auto-start" });
  assert.equal(autoIgnored, busy);

  let armed = core.applySyncEvent(core.createSyncRuntime(), { type: "auto-on" });
  assert.equal(armed.status, "自动同步中");
  armed = core.applySyncEvent(armed, { type: "auto-off" });
  assert.equal(armed.status, "未同步");
  assert.equal(armed.auto, false);
  assert.equal(S.SYNCING, "同步中");
  assert.equal(S.AUTO_SYNCED, "已自动同步");
});

test("local service validates headers, paths, body limits and protocol errors", async () => {
  const pack = makePack();
  const { server, port } = await startServer();
  try {
    const connectResponse = await liveRequest(port, "POST", "/api/v1/connect", {
      body: connectBody(pack, { label: "A · world" }),
    });
    assert.equal(connectResponse.status, 200);
    assert.equal(connectResponse.body.ok, true);
    assert.equal(connectResponse.body.protocol, 1);
    assert.match(connectResponse.body.pluginId, /^bb-/);
    assert.match(connectResponse.body.connectionId, /^conn-/);
    assert.equal(connectResponse.body.active, true);
    assert.equal(connectResponse.body.pollTimeoutMs, 10000);
    const connectionId = connectResponse.body.connectionId;

    const snapshot = server.getSnapshot();
    assert.equal(snapshot.listening, true);
    assert.equal(snapshot.port, port);
    assert.equal(snapshot.connections.length, 1);
    assert.equal(snapshot.connections[0].label, "A · world");
    assert.equal(snapshot.connections[0].pid, process.pid);
    assert.equal(snapshot.connections[0].active, true);
    assert.equal(snapshot.connections[0].protocol, 1);

    // Host localhost is accepted.
    const localhost = await liveRequest(port, "POST", "/api/v1/status", {
      headers: { Host: `localhost:${port}` },
      body: {
        connectionId,
        playerInWorld: true,
        mounted: true,
        lastMarkerGeneration: "g1",
        completedReloads: 3,
        lastError: null,
      },
    });
    assert.equal(localhost.status, 200);
    assert.deepEqual(localhost.body, { ok: true, active: true });
    assert.equal(server.getSnapshot().connections[0].report.completedReloads, 3);
    assert.equal(server.getSnapshot().connections[0].report.mounted, true);

    const securityCases = [
      [{ headers: { Origin: "http://evil.example" } }, 403, "forbidden-origin"],
      [{ headers: { Referer: "http://evil.example/page" } }, 403, "forbidden-origin"],
      [{ headers: { Host: `evil.example:${port}` } }, 403, "forbidden-host"],
      [{ omitProtocol: true }, 400, "invalid-request"],
      [{ headers: { "X-Lattice-Protocol": "2" } }, 426, "protocol-mismatch"],
      [{ headers: { "Content-Type": "text/plain" } }, 400, "invalid-request"],
      [{ body: "x".repeat(17000) }, 400, "invalid-request"],
    ];
    for (const [options, status, reason] of securityCases) {
      const response = await liveRequest(port, "POST", "/api/v1/status", {
        ...options,
        body:
          options.body !== undefined
            ? options.body
            : { connectionId, playerInWorld: false, mounted: false },
      });
      assert.equal(response.status, status, JSON.stringify(options));
      assert.equal(response.body.reason, reason);
      assert.equal(response.headers["access-control-allow-origin"], undefined);
    }

    const protocolConnect = await liveRequest(port, "POST", "/api/v1/connect", {
      body: connectBody(pack, { protocol: 2 }),
    });
    assert.equal(protocolConnect.status, 426);
    assert.equal(protocolConnect.body.reason, "protocol-mismatch");

    const invalidPacks = [
      { packDir: path.join(pack.gameDir, "other") },
      { packDir: "resourcepacks/lattice_live" },
      { gameDir: `${pack.gameDir}/../game`, packDir: path.join(pack.gameDir, "resourcepacks", "lattice_live") },
      { packDir: path.join(pack.root, "missing", "resourcepacks", "lattice_live") },
    ];
    for (const override of invalidPacks) {
      const response = await liveRequest(port, "POST", "/api/v1/connect", {
        body: connectBody(pack, override),
      });
      assert.equal(response.status, 400, JSON.stringify(override));
      assert.equal(response.body.reason, "invalid-pack-dir");
    }

    // Symlinked packDir escaping the game directory must be rejected.
    const symlinkPack = makePack("symlink");
    fs.rmSync(symlinkPack.packDir, { recursive: true, force: true });
    const outside = path.join(symlinkPack.root, "outside");
    fs.mkdirSync(outside, { recursive: true });
    fs.symlinkSync(outside, symlinkPack.packDir);
    const symlinkResponse = await liveRequest(port, "POST", "/api/v1/connect", {
      body: connectBody(symlinkPack),
    });
    assert.equal(symlinkResponse.status, 400);
    assert.equal(symlinkResponse.body.reason, "invalid-pack-dir");
    assert.match(symlinkResponse.body.message, /符号链接|packDir/);

    const unknownConnection = await liveRequest(
      port,
      "GET",
      "/api/v1/events?connectionId=conn-missing&since=0&wait=0",
    );
    assert.equal(unknownConnection.status, 404);

    const unknownRoute = await liveRequest(port, "POST", "/api/v1/nope", { body: {} });
    assert.equal(unknownRoute.status, 404);
    const missingRoute = await liveRequest(port, "GET", "/api/v1/nope");
    assert.equal(missingRoute.status, 404);

    // An empty long poll times out with an empty events array.
    const timed = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${connectionId}&since=0&wait=30`,
    );
    assert.equal(timed.status, 200);
    assert.equal(timed.body.ok, true);
    assert.deepEqual(timed.body.events, []);
    assert.equal(typeof timed.body.serverTime, "number");
  } finally {
    await server.stop();
    fs.rmSync(pack.root, { recursive: true, force: true });
  }
});

test("multi-connection switching sends detach/active, promotes on disconnect and cleans up", async () => {
  const packA = makePack("a"),
    packB = makePack("b");
  const { server, port } = await startServer();
  try {
    const a = await connectClient(port, packA, { label: "A" });
    assert.equal(a.active, true);
    const b = await connectClient(port, packB, { label: "B" });
    assert.equal(b.active, false);
    assert.equal(server.getSnapshot().connections.length, 2);
    assert.equal(server.activeConnectionId, a.connectionId);

    const aPoll = liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${a.connectionId}&since=0&wait=10000`,
    );
    const switched = server.setActive(b.connectionId);
    assert.equal(switched.ok, true);
    assert.equal(server.activeConnectionId, b.connectionId);
    const aEvents = await aPoll;
    assert.equal(aEvents.status, 200);
    const detach = aEvents.body.events.find((event) => event.type === "detach");
    assert.ok(detach, JSON.stringify(aEvents.body));
    assert.equal(detach.reason, "switched");
    assert.equal(detach.message, "与 Blockbench 的自动同步已断开（已切换到另一个游戏客户端）");
    assert.equal(detach.label, "B");

    const bEvents = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${b.connectionId}&since=0&wait=0`,
    );
    assert.ok(bEvents.body.events.some((event) => event.type === "active" && event.active === true));
    const aStatus = await liveRequest(port, "POST", "/api/v1/status", {
      body: { connectionId: a.connectionId, mounted: true },
    });
    assert.equal(aStatus.body.active, false);

    // Disconnect active B -> sole remaining A is promoted and receives active(true).
    const disconnect = await liveRequest(port, "POST", "/api/v1/disconnect", {
      body: { connectionId: b.connectionId, reason: "stop" },
    });
    assert.equal(disconnect.status, 200);
    assert.equal(server.activeConnectionId, a.connectionId);
    const aSince = Math.max(...aEvents.body.events.map((event) => event.seq));
    const promoted = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${a.connectionId}&since=${aSince}&wait=0`,
    );
    assert.ok(promoted.body.events.some((event) => event.type === "active" && event.active === true));

    // Plugin stop flushes detach(plugin-closed) to hung long polls.
    const aStopPoll = liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${a.connectionId}&since=0&wait=10000`,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    const stopPromise = server.stop();
    const stopEvents = await aStopPoll;
    assert.equal(stopEvents.status, 200);
    const closed = stopEvents.body.events.find((event) => event.type === "detach");
    assert.ok(closed);
    assert.equal(closed.reason, "plugin-closed");
    assert.equal(closed.message, "与 Blockbench 的自动同步已断开（Blockbench 已关闭）");
    await stopPromise;
    assert.equal(server.listening, false);
    assert.equal(server.getConnections().length, 0);

    // Restarting the same instance listens again on the same port and accepts a new session.
    const restarted = await server.start();
    assert.equal(restarted.ok, true);
    assert.equal(restarted.port, port);
    const again = await connectClient(port, packA, { label: "A2" });
    assert.equal(again.active, true);

    // Same gameDir reconnect replaces the old connection and inherits the active role.
    const replaced = await connectClient(port, packA, { label: "A3" });
    assert.equal(replaced.active, true);
    assert.notEqual(replaced.connectionId, again.connectionId);
    assert.equal(server.getConnections().length, 1);
    const stale = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${again.connectionId}&since=0&wait=0`,
    );
    assert.equal(stale.status, 404);
  } finally {
    await server.stop();
    fs.rmSync(packA.root, { recursive: true, force: true });
    fs.rmSync(packB.root, { recursive: true, force: true });
  }
});

test("port conflicts are readable and never auto-increment; pid sweep and limits work", async () => {
  const pack = makePack();
  const { server: first, port } = await startServer();
  try {
    const second = core.createLiveSyncServer({ port });
    const result = await second.start();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "EADDRINUSE");
    assert.match(result.error.message, new RegExp(`端口 ${port} 被占用`));
    assert.match(result.error.message, /\/lattice_models live start <新端口>/);
    assert.equal(result.error.command, "/lattice_models live start <新端口>");
    assert.equal(second.listening, false);
    assert.equal(second.error.code, "EADDRINUSE");
    await second.stop();

    // The first server is unaffected by the failed second bind.
    const connect = await connectClient(port, pack);
    assert.equal(connect.active, true);

    assert.equal(core.validateLivePort(48721).ok, true);
    assert.equal(core.validateLivePort("1023").ok, false);
    assert.equal(core.validateLivePort(65536).ok, false);
    assert.equal(core.validateLivePort("abc").ok, false);
    assert.equal(core.formatLiveStartCommand(48721), "/lattice_models live start");
    assert.equal(core.formatLiveStartCommand(48800), "/lattice_models live start 48800");
  } finally {
    await first.stop();
  }

  // Dead pid cleanup via sweep.
  const packDead = makePack("dead");
  const { server: sweepServer, port: sweepPort } = await startServer({
    pidAlive: (pid) => pid === process.pid,
  });
  try {
    const liveConn = await connectClient(sweepPort, pack, { label: "alive" });
    const dead = await connectClient(sweepPort, packDead, {
      label: "dead",
      pid: process.pid + 99999,
    });
    assert.equal(dead.active, false);
    assert.equal(sweepServer.getConnections().length, 2);
    sweepServer.sweep();
    assert.equal(sweepServer.getConnections().length, 1);
    assert.equal(sweepServer.getConnections()[0].connectionId, liveConn.connectionId);
    assert.equal(sweepServer.activeConnectionId, liveConn.connectionId);
  } finally {
    await sweepServer.stop();
  }

  // Connection limit returns 503 server-busy.
  const pack2 = makePack("limit2");
  const { server: limited, port: limitedPort } = await startServer({ maxConnections: 1 });
  try {
    await connectClient(limitedPort, pack);
    const response = await liveRequest(limitedPort, "POST", "/api/v1/connect", {
      body: connectBody(pack2),
    });
    assert.equal(response.status, 503);
    assert.equal(response.body.reason, "server-busy");
  } finally {
    await limited.stop();
    fs.rmSync(pack.root, { recursive: true, force: true });
    fs.rmSync(packDead.root, { recursive: true, force: true });
    fs.rmSync(pack2.root, { recursive: true, force: true });
  }
});

test("net fallback server serves full live protocol when plugin require lacks http", async () => {
  const net = require("node:net");
  const pack = makePack("net-fallback");
  const { server, port } = await startServer({ http: false, net });
  try {
    const missingProtocol = await liveRequest(port, "GET", "/api/v1/events?connectionId=x&since=0&wait=0", {
      omitProtocol: true,
    });
    assert.equal(missingProtocol.status, 400);
    const badHost = await liveRequest(port, "POST", "/api/v1/connect", {
      headers: { Host: "evil.example:48721" },
      body: connectBody(pack),
    });
    assert.equal(badHost.status, 403);
    const origin = await liveRequest(port, "POST", "/api/v1/connect", {
      headers: { Origin: "http://evil.example" },
      body: connectBody(pack),
    });
    assert.equal(origin.status, 403);
    const badContentType = await liveRequest(port, "POST", "/api/v1/connect", {
      headers: { "Content-Type": "text/plain" },
      body: connectBody(pack),
    });
    assert.equal(badContentType.status, 400);
    const badJson = await liveRequest(port, "POST", "/api/v1/connect", { body: "{bad" });
    assert.equal(badJson.status, 400);

    const connect = await liveRequest(port, "POST", "/api/v1/connect", { body: connectBody(pack) });
    assert.equal(connect.status, 200, connect.text);
    assert.equal(connect.body.ok, true);
    const connectionId = connect.body.connectionId;

    const emptyEvents = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${connectionId}&since=0&wait=0`,
    );
    assert.equal(emptyEvents.status, 200);
    assert.deepEqual(emptyEvents.body.events, []);

    const poll = liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${connectionId}&since=0&wait=5000`,
      { timeout: 3000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(server.pushPublish(connectionId, "lattice_live:models/net.bbmodel", "gen-1"), true);
    const polled = await poll;
    assert.equal(polled.status, 200);
    const publishEvent = polled.body.events.find((event) => event.type === "publish");
    assert.equal(publishEvent.resource, "lattice_live:models/net.bbmodel");
    assert.equal(publishEvent.generation, "gen-1");

    const timed = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${connectionId}&since=${publishEvent.seq}&wait=30`,
    );
    assert.equal(timed.status, 200);
    assert.deepEqual(timed.body.events, []);

    const status = await liveRequest(port, "POST", "/api/v1/status", {
      body: { connectionId, mounted: true, playerInWorld: true, completedReloads: 2 },
    });
    assert.equal(status.status, 200);
    assert.equal(status.body.active, true);
    assert.equal(server.getConnections()[0].report.mounted, true);

    const oversized = await liveRequest(port, "POST", "/api/v1/status", {
      body: JSON.stringify({ connectionId, pad: "x".repeat(20000) }),
    });
    assert.equal(oversized.status, 400);

    const pending = liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${connectionId}&since=${publishEvent.seq}&wait=5000`,
      { timeout: 3000 },
    );
    await new Promise((resolve) => setTimeout(resolve, 30));
    const stopping = server.stop();
    const flushed = await pending;
    assert.equal(flushed.status, 200);
    const detach = flushed.body.events.find((event) => event.type === "detach");
    assert.ok(detach, JSON.stringify(flushed.body));
    assert.equal(detach.reason, "plugin-closed");
    await stopping;
    assert.equal(server.listening, false);
  } finally {
    await server.stop();
    fs.rmSync(pack.root, { recursive: true, force: true });
  }

  const holder = net.createServer();
  await new Promise((resolve) => holder.listen(0, "127.0.0.1", resolve));
  const heldPort = holder.address().port;
  try {
    const busy = core.createLiveSyncServer({ http: false, net, port: heldPort });
    const result = await busy.start();
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "EADDRINUSE");
    assert.match(result.error.message, new RegExp(`端口 ${heldPort} 被占用`));
    assert.equal(busy.listening, false);
    await busy.stop();
  } finally {
    await new Promise((resolve) => holder.close(resolve));
  }
});

test("blockbench scoped fs shape without realpathSync/lstatSync still validates and writes safely", () => {
  const scopedFs = { ...fs };
  delete scopedFs.realpathSync;
  delete scopedFs.lstatSync;
  const pack = makePack("scoped");
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-outside-"));
  try {
    const validated = core.validateLivePackPaths(pack.gameDir, pack.packDir, scopedFs, path);
    assert.equal(validated.ok, true, JSON.stringify(validated));
    assert.equal(validated.realPackDir, path.resolve(pack.packDir));
    const written = core.writeLivePackEx(
      scopedFs,
      path,
      { directory: pack.packDir, resource: "lattice_live:models/scoped.bbmodel" },
      { meta: { format_version: "5.0" }, name: "scoped" },
    );
    assert.equal(
      JSON.parse(fs.readFileSync(written.path, "utf8")).name,
      "scoped",
    );
    const modelsDir = path.join(pack.packDir, "assets", "lattice_live", "models");
    fs.mkdirSync(modelsDir, { recursive: true });
    fs.symlinkSync(outside, path.join(modelsDir, "escape"));
    assert.throws(
      () =>
        core.writeLivePackEx(
          scopedFs,
          path,
          {
            directory: pack.packDir,
            resource: "lattice_live:models/escape/x.bbmodel",
          },
          { name: "x" },
        ),
      /符号链接/,
    );
    fs.mkdirSync(path.join(outside, "resourcepacks", "lattice_live"), {
      recursive: true,
    });
    const escapeGame = path.join(pack.root, "escape_game");
    fs.mkdirSync(path.join(escapeGame, "resourcepacks"), { recursive: true });
    fs.symlinkSync(
      path.join(outside, "resourcepacks", "lattice_live"),
      path.join(escapeGame, "resourcepacks", "lattice_live"),
    );
    const rejected = core.validateLivePackPaths(
      escapeGame,
      path.join(escapeGame, "resourcepacks", "lattice_live"),
      scopedFs,
      path,
    );
    assert.equal(rejected.ok, false);
    assert.match(rejected.message, /真实路径|符号链接/);
  } finally {
    fs.rmSync(outside, { recursive: true, force: true });
    fs.rmSync(pack.root, { recursive: true, force: true });
  }
});

test("batch pack writes share one marker and report marker resources", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-live-batch-"));
  try {
    const modelA = { meta: { format_version: "5.0" }, name: "a" };
    const modelB = { meta: { format_version: "5.0" }, name: "b" };
    let markerRenames = 0;
    const countingFs = {
      ...fs,
      renameSync(from, to) {
        if (String(to).endsWith(".lattice-sync.json")) markerRenames += 1;
        return fs.renameSync(from, to);
      },
    };
    const batch = core.writeLivePackBatchEx(countingFs, path, directory, [
      { resource: "lattice_live:models/a.bbmodel", model: modelA },
      { resource: "lattice_live:models/b.bbmodel", model: modelB },
    ]);
    assert.equal(batch.ok, true);
    assert.equal(batch.results.length, 2);
    assert.equal(batch.results[0].ok, true);
    assert.equal(batch.results[1].ok, true);
    assert.equal(markerRenames, 1);
    const proxy = JSON.parse(
      fs.readFileSync(path.join(directory, "assets/lattice_live/models/model_proxy.json"), "utf8"),
    );
    assert.deepEqual(proxy.lattice_live, ["models/a.bbmodel", "models/b.bbmodel"]);
    const marker = JSON.parse(fs.readFileSync(path.join(directory, ".lattice-sync.json"), "utf8"));
    assert.equal(marker.version, 1);
    assert.equal(marker.resource, "lattice_live:models/b.bbmodel");
    assert.deepEqual(marker.resources, [
      "lattice_live:models/a.bbmodel",
      "lattice_live:models/b.bbmodel",
    ]);
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "assets/lattice_live/models/a.bbmodel"), "utf8")).name, "a");

    const partial = core.writeLivePackBatchEx(countingFs, path, directory, [
      { resource: "BAD RESOURCE", model: modelA },
      { resource: "lattice_live:models/c.bbmodel", model: modelB },
    ]);
    assert.equal(partial.ok, false);
    assert.equal(partial.results[0].ok, false);
    assert.equal(partial.results[1].ok, true);
    const single = core.writeLivePackEx(fs, path, {
      directory,
      resource: "lattice_live:models/d.bbmodel",
    }, modelA);
    assert.ok(single.resources.includes("lattice_live:models/c.bbmodel"));
    assert.ok(single.resources.includes("lattice_live:models/d.bbmodel"));
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test("session syncs saved projects from disk, auto only after save, batch only enabled and invalidates on switch", async () => {
  const pack = makePack("main");
  const pack2 = makePack("second");
  const projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-live-projects-"));
  const { server, port } = await startServer();
  let markerRenames = 0;
  const countingFs = {
    ...fs,
    renameSync(from, to) {
      if (String(to).endsWith(".lattice-sync.json")) markerRenames += 1;
      return fs.renameSync(from, to);
    },
  };
  try {
    const gameA = await connectClient(port, pack, { label: "游戏 A" });
    const projects = [];
    const session = core.createLiveSyncSession({
      server,
      getProjects: () => projects,
      getFs: () => countingFs,
      getPath: () => path,
      isDesktop: () => true,
    });
    const fileA = projectFile(projectRoot, "a");
    const fileB = projectFile(projectRoot, "b");
    const fileF = projectFile(projectRoot, "f");
    const projectA = makeProject("u-a", fileA);
    const projectB = makeProject("u-b", fileB);
    const projectF = makeProject("u-f", fileF);
    projects.push(projectA, projectB, projectF);

    let view = session.getView();
    assert.equal(view.projects.length, 3);
    for (const item of view.projects) {
      assert.equal(item.runtime.status, "未同步");
      assert.equal(item.runtime.auto, false);
      assert.equal(item.runtime.enabled, false);
    }
    assert.equal(view.projects.find((item) => item.project === projectA).mapping.resource, "lattice_live:models/a.bbmodel");

    // Manual sync refuses unsaved changes and writes nothing.
    projectA.saved = false;
    const unsavedResult = session.manualSync(projectA);
    assert.equal(unsavedResult.ok, false);
    assert.match(unsavedResult.error, /未保存修改/);
    view = session.getView();
    assert.equal(view.projects.find((item) => item.project === projectA).runtime.status, "未同步");
    assert.equal(fs.existsSync(path.join(pack.packDir, "assets/lattice_live/models/a.bbmodel")), false);
    assert.equal(fs.existsSync(path.join(pack.packDir, ".lattice-sync.json")), false);
    projectA.saved = true;

    // Manual sync reads saved disk content and publishes.
    const manualResult = session.manualSync(projectA);
    assert.equal(manualResult.ok, true, manualResult.error);
    assert.equal(manualResult.resource, "lattice_live:models/a.bbmodel");
    assert.equal(manualResult.status, "已同步");
    const writtenA = JSON.parse(fs.readFileSync(path.join(pack.packDir, "assets/lattice_live/models/a.bbmodel"), "utf8"));
    assert.equal(writtenA.lattice.version, 1);
    const marker1 = JSON.parse(fs.readFileSync(path.join(pack.packDir, ".lattice-sync.json"), "utf8"));
    assert.equal(marker1.resource, "lattice_live:models/a.bbmodel");
    assert.ok(marker1.resources.includes("lattice_live:models/a.bbmodel"));
    const publishEvents = await liveRequest(
      port,
      "GET",
      `/api/v1/events?connectionId=${gameA.connectionId}&since=0&wait=0`,
    );
    assert.ok(
      publishEvents.body.events.some(
        (event) =>
          event.type === "publish" &&
          event.resource === "lattice_live:models/a.bbmodel" &&
          event.generation === manualResult.generation,
      ),
      JSON.stringify(publishEvents.body.events),
    );

    // Auto sync is off by default even after a manual sync of another project.
    markerRenames = 0;
    const offSave = session.onSaved({ project: projectB, path: fileB });
    assert.equal(offSave.ok, false);
    assert.equal(offSave.skipped, "auto-off");
    assert.equal(fs.existsSync(path.join(pack.packDir, "assets/lattice_live/models/b.bbmodel")), false);
    assert.equal(markerRenames, 0);

    // Checking auto arms without writing; the following successful save triggers exactly once.
    session.setAuto(projectB, true);
    view = session.getView();
    let bItem = view.projects.find((item) => item.project === projectB);
    assert.equal(bItem.runtime.status, "自动同步中");
    assert.equal(bItem.runtime.auto, true);
    assert.equal(fs.existsSync(path.join(pack.packDir, "assets/lattice_live/models/b.bbmodel")), false);
    markerRenames = 0;
    const autoResult = session.onSaved({ project: projectB, path: fileB });
    assert.equal(autoResult.ok, true, autoResult.error);
    assert.equal(autoResult.status, "已自动同步");
    assert.equal(markerRenames, 1);
    const marker2 = JSON.parse(fs.readFileSync(path.join(pack.packDir, ".lattice-sync.json"), "utf8"));
    assert.equal(marker2.resource, "lattice_live:models/b.bbmodel");
    assert.notEqual(marker2.generation, marker1.generation);
    assert.deepEqual(marker2.resources, [
      "lattice_live:models/a.bbmodel",
      "lattice_live:models/b.bbmodel",
    ]);
    bItem = session.getView().projects.find((item) => item.project === projectB);
    assert.equal(bItem.runtime.status, "已自动同步");

    // Saving again triggers a new auto sync with the fresh disk content.
    fs.writeFileSync(fileB, JSON.stringify({ meta: { format_version: "5.0" }, revision: 2 }));
    markerRenames = 0;
    const autoResult2 = session.onSaved({ project: projectB, path: fileB });
    assert.equal(autoResult2.ok, true);
    assert.equal(markerRenames, 1);
    assert.equal(
      JSON.parse(fs.readFileSync(path.join(pack.packDir, "assets/lattice_live/models/b.bbmodel"), "utf8")).revision,
      2,
    );

    // Batch only includes manually enabled projects (A manual, B auto), never untouched F.
    markerRenames = 0;
    const batchResult = session.batchSync();
    assert.equal(batchResult.results.length, 2);
    assert.equal(batchResult.ok, true);
    assert.equal(markerRenames, 1);
    assert.equal(
      batchResult.results.some((result) => result.uuid === "u-f"),
      false,
    );
    assert.equal(fs.existsSync(path.join(pack.packDir, "assets/lattice_live/models/f.bbmodel")), false);
    view = session.getView();
    assert.equal(view.projects.find((item) => item.project === projectF).runtime.status, "未同步");
    const bAfterBatch = view.projects.find((item) => item.project === projectB);
    assert.equal(bAfterBatch.runtime.status, "已同步");
    assert.equal(bAfterBatch.runtime.auto, true);

    // An enabled but unsaved project is skipped with a readable error while others still publish.
    const projectE = makeProject("u-e", "", false);
    projectE.save_path = path.join(projectRoot, "e.bbmodel");
    projectE.saved = false;
    projects.push(projectE);
    const failedManual = session.manualSync(projectE);
    assert.equal(failedManual.ok, false);
    assert.match(failedManual.error, /未保存修改/);
    markerRenames = 0;
    const batchWithUnsaved = session.batchSync();
    const eResult = batchWithUnsaved.results.find((result) => result.uuid === "u-e");
    assert.ok(eResult);
    assert.equal(eResult.ok, false);
    assert.match(eResult.error, /未保存修改/);
    assert.equal(batchWithUnsaved.ok, false);
    assert.equal(markerRenames, 1);
    view = session.getView();
    const eItem = view.projects.find((item) => item.project === projectE);
    assert.equal(eItem.runtime.status, "未同步");
    assert.match(eItem.runtime.error, /未保存修改/);
    assert.equal(fs.existsSync(path.join(projectRoot, "e.bbmodel")), false);

    // Same-name conflict blocks auto sync for all conflicting projects until resolved.
    const sameDir1 = path.join(projectRoot, "dir1"),
      sameDir2 = path.join(projectRoot, "dir2");
    fs.mkdirSync(sameDir1, { recursive: true });
    fs.mkdirSync(sameDir2, { recursive: true });
    const sameFile1 = projectFile(sameDir1, "same");
    const sameFile2 = projectFile(sameDir2, "same");
    const projectC = makeProject("u-c", sameFile1);
    const projectD = makeProject("u-d", sameFile2);
    projects.push(projectC, projectD);
    session.setAuto(projectC, true);
    markerRenames = 0;
    const conflictSave = session.onSaved({ project: projectC, path: sameFile1 });
    assert.equal(conflictSave.ok, false);
    assert.match(conflictSave.error, /冲突/);
    assert.equal(markerRenames, 0);
    view = session.getView();
    assert.equal(view.projects.find((item) => item.project === projectC).mapping.conflict, true);
    assert.equal(view.projects.find((item) => item.project === projectD).mapping.conflict, true);
    const cConflict = view.projects.find((item) => item.project === projectC);
    assert.equal(cConflict.runtime.status, "自动同步中");
    assert.match(cConflict.runtime.error, /冲突/);
    // Closing/removing one project clears the conflict and allows sync.
    const dIndex = projects.indexOf(projectD);
    projects.splice(dIndex, 1);
    session.closeProject(projectD);
    view = session.getView();
    assert.equal(view.projects.find((item) => item.project === projectC).mapping.conflict, false);
    markerRenames = 0;
    const resolvedSave = session.onSaved({ project: projectC, path: sameFile1 });
    assert.equal(resolvedSave.ok, true, resolvedSave.error);
    assert.equal(markerRenames, 1);
    assert.ok(fs.existsSync(path.join(pack.packDir, "assets/lattice_live/models/same.bbmodel")));

    // Runtime state is not persisted: closing and reopening a project resets it.
    session.closeProject(projectB);
    projects.splice(projects.indexOf(projectB), 1);
    session.getView();
    const reopenedB = makeProject("u-b", fileB, true);
    projects.push(reopenedB);
    view = session.getView();
    const reopenedItem = view.projects.find((item) => item.project === reopenedB);
    assert.equal(reopenedItem.runtime.status, "未同步");
    assert.equal(reopenedItem.runtime.auto, false);
    assert.equal(reopenedItem.runtime.enabled, false);

    // Switching active client invalidates completed statuses without republishing.
    const gameB = await connectClient(port, pack2, { label: "游戏 B" });
    assert.equal(gameB.active, false);
    const markerBeforeSwitch = fs.readFileSync(path.join(pack.packDir, ".lattice-sync.json"), "utf8");
    assert.equal(server.setActive(gameB.connectionId).ok, true);
    view = session.getView();
    const aAfterSwitch = view.projects.find((item) => item.project === projectA);
    const cAfterSwitch = view.projects.find((item) => item.project === projectC);
    assert.equal(aAfterSwitch.runtime.status, "未同步");
    assert.equal(cAfterSwitch.runtime.status, "自动同步中");
    assert.equal(fs.readFileSync(path.join(pack.packDir, ".lattice-sync.json"), "utf8"), markerBeforeSwitch);

    // Writes go to the newly active pack directory only.
    const manualOnB = session.manualSync(projectA);
    assert.equal(manualOnB.ok, true, manualOnB.error);
    assert.ok(fs.existsSync(path.join(pack2.packDir, "assets/lattice_live/models/a.bbmodel")));
    assert.equal(fs.readFileSync(path.join(pack.packDir, ".lattice-sync.json"), "utf8"), markerBeforeSwitch);

    // No active connection at all: batch reports readable errors and writes nothing.
    await liveRequest(port, "POST", "/api/v1/disconnect", {
      body: { connectionId: gameB.connectionId, reason: "stop" },
    });
    // gameA is promoted as sole remaining connection; disconnect it too.
    await liveRequest(port, "POST", "/api/v1/disconnect", {
      body: { connectionId: gameA.connectionId, reason: "stop" },
    });
    assert.equal(server.getConnections().length, 0);
    const markerBeforeNoActive = fs.readFileSync(path.join(pack2.packDir, ".lattice-sync.json"), "utf8");
    markerRenames = 0;
    const offlineBatch = session.batchSync();
    assert.equal(offlineBatch.ok, false);
    assert.match(offlineBatch.error, /未连接游戏客户端/);
    assert.ok(offlineBatch.results.every((result) => result.ok === false));
    assert.equal(markerRenames, 0);
    assert.equal(
      fs.readFileSync(path.join(pack2.packDir, ".lattice-sync.json"), "utf8"),
      markerBeforeNoActive,
    );
    view = session.getView();
    assert.equal(view.projects.find((item) => item.project === projectA).runtime.status, "未同步");
    assert.equal(view.projects.find((item) => item.project === projectC).runtime.status, "自动同步中");

    session.dispose();
  } finally {
    await server.stop();
    fs.rmSync(pack.root, { recursive: true, force: true });
    fs.rmSync(pack2.root, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("session binds a service created after startup and rebinds on server replacement", async () => {
  const packA = makePack("recover-a"),
    packB = makePack("recover-b"),
    projectRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lattice-live-recover-"));
  const file = projectFile(projectRoot, "recover");
  const project = makeProject("u-recover", file);
  let activeServer = null, serverA = null, serverB = null, listenerCalls = 0;
  const session = core.createLiveSyncSession({
    getServer: () => activeServer,
    getProjects: () => [project],
    getFs: () => fs,
    getPath: () => path,
    isDesktop: () => true,
  });
  try {
    // Service failed to start initially (permission dialog denied): session exists but has no server.
    const before = session.getView();
    assert.equal(before.server, null);
    assert.equal(before.connections.length, 0);
    const failed = session.manualSync(project);
    assert.equal(failed.ok, false);
    assert.match(failed.error, /本机同步服务未启动/);
    session.subscribe(() => listenerCalls++);

    // Retrying later creates the real server; the existing session must pick it up.
    serverA = core.createLiveSyncServer({ port: 0 });
    const startA = await serverA.start();
    assert.equal(startA.ok, true);
    activeServer = serverA;
    session.refresh();
    const connectedA = await connectClient(startA.port, packA, { label: "Recovered A" });
    assert.ok(listenerCalls > 0, "session listener must observe connect events on the late server");
    const viewA = session.getView();
    assert.equal(viewA.server.listening, true);
    assert.equal(viewA.server.port, startA.port);
    assert.equal(viewA.connections.length, 1);
    assert.equal(viewA.activeConnection.connectionId, connectedA.connectionId);
    const manualA = session.manualSync(project);
    assert.equal(manualA.ok, true, manualA.error);
    assert.ok(fs.existsSync(path.join(packA.packDir, "assets/lattice_live/models/recover.bbmodel")));
    const eventsA = await liveRequest(
      startA.port,
      "GET",
      `/api/v1/events?connectionId=${connectedA.connectionId}&since=0&wait=0`,
    );
    assert.ok(eventsA.body.events.some((event) =>
      event.type === "publish" && event.resource === "lattice_live:models/recover.bbmodel"));

    // Replacing the server object must unsubscribe the old one and subscribe the new one.
    const callsBeforeB = listenerCalls;
    serverB = core.createLiveSyncServer({ port: 0 });
    const startB = await serverB.start();
    assert.equal(startB.ok, true);
    activeServer = serverB;
    session.refresh();
    const connectedB = await connectClient(startB.port, packB, { label: "Recovered B" });
    assert.ok(listenerCalls > callsBeforeB, "session listener must observe the replacement server");
    const viewB = session.getView();
    assert.equal(viewB.server.port, startB.port);
    assert.equal(viewB.activeConnection.connectionId, connectedB.connectionId);
    const manualB = session.manualSync(project);
    assert.equal(manualB.ok, true, manualB.error);
    assert.ok(fs.existsSync(path.join(packB.packDir, "assets/lattice_live/models/recover.bbmodel")));
    assert.equal(session.server, serverB);
  } finally {
    session.dispose();
    if (serverA) await serverA.stop();
    if (serverB) await serverB.stop();
    fs.rmSync(packA.root, { recursive: true, force: true });
    fs.rmSync(packB.root, { recursive: true, force: true });
    fs.rmSync(projectRoot, { recursive: true, force: true });
  }
});

test("session never reads or writes localStorage and rejects web mode", () => {
  const previousDescriptor = Object.getOwnPropertyDescriptor(global, "localStorage");
  const touched = [];
  Object.defineProperty(global, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem(key) {
        touched.push(`get:${key}`);
        return null;
      },
      setItem(key) {
        touched.push(`set:${key}`);
      },
      removeItem(key) {
        touched.push(`remove:${key}`);
      },
    },
  });
  try {
    const session = core.createLiveSyncSession({
      getProjects: () => [],
      isDesktop: () => true,
    });
    session.getView();
    session.batchSync();
    session.dispose();
    const project = makeProject("web", "/tmp/web.bbmodel");
    const webProjects = [project];
    const webSession = core.createLiveSyncSession({
      getProjects: () => webProjects,
      isDesktop: () => false,
    });
    const result = webSession.manualSync(project);
    assert.equal(result.ok, false);
    assert.match(result.error, /桌面版/);
    webSession.dispose();
    assert.deepEqual(touched, []);
  } finally {
    if (previousDescriptor) Object.defineProperty(global, "localStorage", previousDescriptor);
    else delete global.localStorage;
  }
});
