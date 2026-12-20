const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn, spawnSync } = require("node:child_process");

const repoRoot = path.resolve(__dirname, "..");
const cli = path.join(repoRoot, "tools/agent-browser.cjs");
const toolFiles = [
  "tools/agent-browser.cjs",
  "tools/agent-browser/paths.cjs",
  "tools/agent-browser/server.cjs",
  "tools/agent-browser/web.cjs",
  "tools/agent-browser/harness.cjs",
  "tools/examples/lattice-panel-smoke.cjs",
];

test("agent-browser tool scripts pass node --check", () => {
  for (const file of toolFiles) {
    const result = spawnSync(process.execPath, ["--check", path.join(repoRoot, file)], {
      encoding: "utf8",
    });
    assert.equal(result.status, 0, `${file}: ${result.stderr}`);
  }
});

test("CLI --help lists commands and options without local srcRef paths", () => {
  const result = spawnSync(process.execPath, [cli, "--help"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  for (const word of [
    "run <script",
    "open",
    "serve",
    "stop",
    "build",
    "status",
    "BLOCKBENCH_URL",
    "BLOCKBENCH_REPO_URL",
    "BLOCKBENCH_REF",
    "BLOCKBENCH_SRC",
    "--repo <url>",
    "--ref <ref>",
    "https://github.com/JannisX11/blockbench.git",
    "v5.2.4",
    "PLAYWRIGHT_PATH",
  ])
    assert.ok(result.stdout.includes(word), `help missing ${word}`);
  assert.equal(/srcRef/.test(result.stdout), false, "help must not mention srcRef");
});

test("parseArgs accepts positional script and mixed flag forms", () => {
  const { parseArgs } = require("../tools/agent-browser.cjs");
  const opts = parseArgs([
    "run",
    "test/foo.cjs",
    "--headed",
    "--port=9100",
    "--out",
    "build/x",
    "--ref",
    "v5.2.4",
    "--repo=https://example.test/blockbench.git",
  ]);
  assert.equal(opts.command, "run");
  assert.deepEqual(opts.positional, ["test/foo.cjs"]);
  assert.equal(opts.headed, true);
  assert.equal(opts.port, "9100");
  assert.equal(opts.out, "build/x");
  assert.equal(opts.ref, "v5.2.4");
  assert.equal(opts.repo, "https://example.test/blockbench.git");
  assert.equal(parseArgs(["run", "x.cjs", "--no-plugin"]).noPlugin, true);
  assert.equal(parseArgs(["run", "x.cjs", "--keep-server"]).keepServer, true);
  assert.equal(parseArgs(["run", "x.cjs", "--no-plugin=false"]).noPlugin, false);
  assert.throws(() => parseArgs(["run", "x.cjs", "--unknown"]), /Unknown option/);
  assert.throws(() => parseArgs(["run", "x.cjs", "--port"]), /Missing value/);
});

test("Blockbench source defaults come from the official GitHub repo and tag", () => {
  const paths = require("../tools/agent-browser/paths.cjs");
  assert.equal(paths.DEFAULT_BLOCKBENCH_REPO_URL, "https://github.com/JannisX11/blockbench.git");
  assert.equal(paths.DEFAULT_BLOCKBENCH_REF, "v5.2.4");
  assert.equal(paths.sourceCacheDir, path.join(paths.buildRoot, "blockbench-src"));
  assert.equal(paths.webCacheDir, path.join(paths.buildRoot, "blockbench-web"));
  assert.equal(/srcRef/i.test(paths.sourceCacheDir), false);
  const savedSrc = process.env.BLOCKBENCH_SRC;
  delete process.env.BLOCKBENCH_SRC;
  try {
    assert.equal(paths.resolveExplicitSourceDir(), null, "no implicit local source fallback");
  } finally {
    if (savedSrc !== undefined) process.env.BLOCKBENCH_SRC = savedSrc;
  }
  for (const file of toolFiles.filter((name) => name.startsWith("tools/"))) {
    const text = fs.readFileSync(path.join(repoRoot, file), "utf8");
    assert.equal(/srcRef/i.test(text), false, `${file} must not reference srcRef`);
  }
});

test("ref and repo resolution honour explicit values and environment variables", () => {
  const { resolveBlockbenchRef, resolveBlockbenchRepoUrl } = require("../tools/agent-browser/paths.cjs");
  const saved = {
    ref: process.env.BLOCKBENCH_REF,
    version: process.env.BLOCKBENCH_VERSION,
    repo: process.env.BLOCKBENCH_REPO_URL,
  };
  try {
    delete process.env.BLOCKBENCH_REF;
    delete process.env.BLOCKBENCH_VERSION;
    delete process.env.BLOCKBENCH_REPO_URL;
    assert.equal(resolveBlockbenchRef(), "v5.2.4");
    assert.equal(resolveBlockbenchRepoUrl(), "https://github.com/JannisX11/blockbench.git");
    process.env.BLOCKBENCH_VERSION = "v5.2.3";
    assert.equal(resolveBlockbenchRef(), "v5.2.3");
    process.env.BLOCKBENCH_REF = "v5.2.4";
    assert.equal(resolveBlockbenchRef(), "v5.2.4", "BLOCKBENCH_REF beats BLOCKBENCH_VERSION");
    assert.equal(resolveBlockbenchRef("v9.9.9"), "v9.9.9", "explicit --ref beats env");
    process.env.BLOCKBENCH_REPO_URL = "https://mirror.example/blockbench.git";
    assert.equal(resolveBlockbenchRepoUrl(), "https://mirror.example/blockbench.git");
    assert.equal(resolveBlockbenchRepoUrl("https://other.example/bb.git"), "https://other.example/bb.git");
  } finally {
    for (const [key, envName] of [
      ["ref", "BLOCKBENCH_REF"],
      ["version", "BLOCKBENCH_VERSION"],
      ["repo", "BLOCKBENCH_REPO_URL"],
    ]) {
      if (saved[key] === undefined) delete process.env[envName];
      else process.env[envName] = saved[key];
    }
  }
});

test("build marker records clone URL/ref/commit and rejects old-format cache markers", () => {
  const { createBuildMarker, markerMatches } = require("../tools/agent-browser/web.cjs");
  const info = {
    kind: "clone",
    dir: "/cache/blockbench-src",
    repoUrl: "https://github.com/JannisX11/blockbench.git",
    ref: "v5.2.4",
    requestedRef: "v5.2.4",
    revision: "a9603c8f144de07ef2fad03102fe0ef648ff014e",
  };
  const marker = createBuildMarker(info, "2026-01-01T00:00:00.000Z");
  assert.equal(marker.version, 2);
  assert.equal(marker.sourceUrl, info.repoUrl);
  assert.equal(marker.ref, "v5.2.4");
  assert.equal(marker.revision, info.revision);
  assert.equal(markerMatches(marker, info), true);
  assert.equal(markerMatches({ source: info.dir, revision: info.revision }, info), false, "legacy marker invalid");
  assert.equal(markerMatches(marker, { ...info, revision: "other" }), false);
  assert.equal(markerMatches(marker, { ...info, ref: "v5.2.5" }), false);
  assert.equal(markerMatches(marker, { ...info, repoUrl: "https://mirror/bb.git" }), false);
  const local = { kind: "local", dir: "/local/bb", repoUrl: null, ref: null, revision: "abc" };
  assert.equal(markerMatches(createBuildMarker(local), local), true);
});

test(".gitignore explicitly ignores agent-browser and build caches", () => {
  const ignore = fs.readFileSync(path.join(repoRoot, ".gitignore"), "utf8");
  for (const line of ["build/", "build/agent-browser/"])
    assert.ok(
      ignore.split(/\r?\n/).includes(line),
      `.gitignore must contain an explicit "${line}" entry`,
    );
});

test("ready web dir detection requires index.html and dist/bundle.js", () => {
  const { isReadyWebDir } = require("../tools/agent-browser/paths.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-web-"));
  try {
    assert.equal(isReadyWebDir(dir), false);
    fs.writeFileSync(path.join(dir, "index.html"), "<html></html>");
    fs.mkdirSync(path.join(dir, "dist"));
    fs.writeFileSync(path.join(dir, "dist/bundle.js"), "");
    assert.equal(isReadyWebDir(dir), true);
    assert.equal(isReadyWebDir(path.join(dir, "missing")), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolvePlaywrightPackage honours PLAYWRIGHT_PATH", () => {
  const { resolvePlaywrightPackage } = require("../tools/agent-browser/paths.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-pw-"));
  try {
    const pkg = path.join(dir, "playwright");
    fs.mkdirSync(pkg);
    fs.writeFileSync(path.join(pkg, "package.json"), JSON.stringify({ name: "playwright", version: "0.0.0-test" }));
    assert.equal(resolvePlaywrightPackage(dir), pkg);
    assert.equal(resolvePlaywrightPackage(pkg), pkg);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

test("static server serves files with MIME, rejects traversal and stops cleanly", async () => {
  const { createStaticServer } = require("../tools/agent-browser/server.cjs");
  const { startHttpServer, waitForHttp, stopChild } = require("../tools/agent-browser/web.cjs");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-static-"));
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-log-"));
  try {
    fs.writeFileSync(path.join(root, "index.html"), "<html>Blockbench test host</html>");
    fs.mkdirSync(path.join(root, "dist"));
    fs.writeFileSync(path.join(root, "dist/bundle.js"), "console.log('ok');");
    const port = await freePort();
    const url = `http://127.0.0.1:${port}/`;
    const { child, logFile } = startHttpServer({
      webDir: root,
      port,
      logFile: path.join(logDir, "server.log"),
    });
    try {
      await waitForHttp(url, 5000);
      const index = await fetch(url);
      assert.equal(index.status, 200);
      assert.match(index.headers.get("content-type"), /text\/html/);
      assert.match(await index.text(), /Blockbench test host/);
      const bundle = await fetch(url + "dist/bundle.js");
      assert.equal(bundle.status, 200);
      assert.match(bundle.headers.get("content-type"), /javascript/);
      assert.equal(bundle.headers.get("cache-control"), "no-store");
      const missing = await fetch(url + "missing.js");
      assert.equal(missing.status, 404);
      const traversal = await fetch(url + "..%2f..%2fetc%2fpasswd");
      assert.equal(traversal.status, 403);
      assert.equal(fs.existsSync(logFile), true);
    } finally {
      const stopped = await stopChild(child, 3000);
      assert.equal(stopped.stopped, true);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(logDir, { recursive: true, force: true });
  }
});

test("static server module can be created directly", () => {
  const { createStaticServer } = require("../tools/agent-browser/server.cjs");
  const server = createStaticServer(os.tmpdir());
  assert.equal(typeof server.listen, "function");
  server.close();
});

function writeFakeBlockbench(dir, marker) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "index.html"), `<html>Blockbench ${marker}</html>`);
  fs.writeFileSync(path.join(dir, "build.js"), "// fake build\n");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name: "Blockbench", version: marker }));
}

function gitAvailable() {
  const result = spawnSync("git", ["--version"], { encoding: "utf8" });
  return result.status === 0;
}

test("ensureBlockbenchSource clones a repo to the cache, reuses it offline, and updates refs", { skip: !gitAvailable() }, () => {
  const { ensureBlockbenchSource, runGit, sourceRevision } = require("../tools/agent-browser/web.cjs");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-git-"));
  const work = path.join(base, "upstream");
  const cacheDir = path.join(base, "cache/blockbench-src");
  const savedSrc = process.env.BLOCKBENCH_SRC;
  delete process.env.BLOCKBENCH_SRC;
  try {
    writeFakeBlockbench(work, "v1");
    runGit(["init", "-q"], { cwd: work });
    runGit(["config", "user.email", "test@example.invalid"], { cwd: work });
    runGit(["config", "user.name", "Agent Browser Test"], { cwd: work });
    runGit(["add", "."], { cwd: work });
    runGit(["commit", "-q", "-m", "v1"], { cwd: work });
    runGit(["tag", "v5.2.4"], { cwd: work });
    const commit1 = sourceRevision(work);
    const repoUrl = pathToFileURL(work).href;

    const first = ensureBlockbenchSource({ repo: repoUrl, ref: "v5.2.4", sourceDir: cacheDir, log: () => {} });
    assert.equal(first.kind, "clone");
    assert.equal(first.dir, cacheDir);
    assert.equal(first.ref, "v5.2.4");
    assert.equal(first.revision, commit1);
    assert.equal(first.reused, false);
    assert.equal(first.fetched, true);
    assert.equal(fs.existsSync(path.join(cacheDir, ".git")), true);
    assert.match(fs.readFileSync(path.join(cacheDir, "index.html"), "utf8"), /Blockbench v1/);

    // Same ref at cached HEAD reuses the checkout without any network/repo access.
    const reused = ensureBlockbenchSource({
      repo: "file:///definitely-missing-blockbench.git",
      ref: "v5.2.4",
      sourceDir: cacheDir,
      log: () => {},
    });
    assert.equal(reused.reused, true);
    assert.equal(reused.fetched, false);
    assert.equal(reused.revision, commit1);

    // A new upstream tag triggers a shallow fetch/checkout in the cached clone.
    fs.writeFileSync(path.join(work, "index.html"), "<html>Blockbench v2</html>");
    runGit(["add", "."], { cwd: work });
    runGit(["commit", "-q", "-m", "v2"], { cwd: work });
    runGit(["tag", "v5.2.5"], { cwd: work });
    const commit2 = sourceRevision(work);
    const updated = ensureBlockbenchSource({ repo: repoUrl, ref: "v5.2.5", sourceDir: cacheDir, log: () => {} });
    assert.equal(updated.revision, commit2);
    assert.equal(updated.ref, "v5.2.5");
    assert.equal(updated.fetched, true);
    assert.match(fs.readFileSync(path.join(cacheDir, "index.html"), "utf8"), /Blockbench v2/);

    const nonGit = path.join(base, "not-git");
    writeFakeBlockbench(nonGit, "plain");
    assert.throws(
      () => ensureBlockbenchSource({ repo: repoUrl, ref: "v5.2.4", sourceDir: nonGit, log: () => {} }),
      /not a git checkout/,
    );
  } finally {
    if (savedSrc !== undefined) process.env.BLOCKBENCH_SRC = savedSrc;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("ensureBlockbenchSource gives a readable error when clone fails", { skip: !gitAvailable() }, () => {
  const { ensureBlockbenchSource } = require("../tools/agent-browser/web.cjs");
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-badclone-"));
  const savedSrc = process.env.BLOCKBENCH_SRC;
  delete process.env.BLOCKBENCH_SRC;
  try {
    const missing = pathToFileURL(path.join(base, "missing.git")).href;
    assert.throws(
      () =>
        ensureBlockbenchSource({
          repo: missing,
          ref: "v5.2.4",
          sourceDir: path.join(base, "cache/blockbench-src"),
          log: () => {},
        }),
      (error) =>
        /Failed to obtain Blockbench source v5\.2\.4/.test(error.message) &&
        /BLOCKBENCH_SRC/.test(error.message) &&
        /Git output/.test(error.message),
    );
  } finally {
    if (savedSrc !== undefined) process.env.BLOCKBENCH_SRC = savedSrc;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("explicit local source override skips cloning", () => {
  const { ensureBlockbenchSource } = require("../tools/agent-browser/web.cjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-browser-local-src-"));
  try {
    writeFakeBlockbench(dir, "local");
    const info = ensureBlockbenchSource({ source: dir, log: () => {} });
    assert.equal(info.kind, "local");
    assert.equal(info.dir, dir);
    assert.equal(info.repoUrl, null);
    assert.equal(info.ref, null);
    assert.equal(info.revision, null);
    const missing = path.join(dir, "missing");
    assert.throws(() => ensureBlockbenchSource({ source: missing, log: () => {} }), /Configured local Blockbench source is invalid/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("example script exports a function", () => {
  const example = require("../tools/examples/lattice-panel-smoke.cjs");
  assert.equal(typeof example, "function");
});
