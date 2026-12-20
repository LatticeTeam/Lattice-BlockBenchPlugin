/* Path and environment resolution shared by the agent-browser tooling. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const repoRoot = path.resolve(__dirname, "../..");
const buildRoot = path.resolve(
  process.env.AGENT_BROWSER_BUILD || path.join(repoRoot, "build/agent-browser"),
);
const runtimeDir = path.join(buildRoot, "runtime");
const serverStateFile = path.join(runtimeDir, "server.json");
const serverLogFile = path.join(runtimeDir, "server.log");
const defaultPluginPath = path.join(repoRoot, "lattice_model_components.js");

const DEFAULT_BLOCKBENCH_REPO_URL = "https://github.com/JannisX11/blockbench.git";
const DEFAULT_BLOCKBENCH_REF = "v5.2.4";
const sourceCacheDir = path.join(buildRoot, "blockbench-src");
const webCacheDir = path.join(buildRoot, "blockbench-web");

function resolveBlockbenchRepoUrl(explicit) {
  return String(explicit || process.env.BLOCKBENCH_REPO_URL || DEFAULT_BLOCKBENCH_REPO_URL).trim();
}

function resolveBlockbenchRef(explicit) {
  return String(
    explicit ||
      process.env.BLOCKBENCH_REF ||
      process.env.BLOCKBENCH_VERSION ||
      DEFAULT_BLOCKBENCH_REF,
  ).trim();
}

function isBlockbenchSourceDir(dir) {
  return (
    !!dir &&
    fs.existsSync(path.join(dir, "index.html")) &&
    fs.existsSync(path.join(dir, "build.js")) &&
    fs.existsSync(path.join(dir, "package.json"))
  );
}

// Only an explicit override (`--source` or BLOCKBENCH_SRC) is accepted here.
// The default path always clones the official repository into buildRoot/blockbench-src.
function resolveExplicitSourceDir(explicit) {
  const configured = explicit || process.env.BLOCKBENCH_SRC;
  if (!configured) return null;
  const dir = path.resolve(configured);
  if (!isBlockbenchSourceDir(dir)) {
    throw Error(
      `Configured local Blockbench source is invalid: ${dir}. ` +
        "BLOCKBENCH_SRC/--source must point to a Blockbench checkout containing index.html, build.js and package.json.",
    );
  }
  return dir;
}

function isReadyWebDir(dir) {
  return (
    !!dir &&
    fs.existsSync(path.join(dir, "index.html")) &&
    fs.existsSync(path.join(dir, "dist/bundle.js"))
  );
}

function resolveWebDir(explicit) {
  const configured = explicit || process.env.BLOCKBENCH_WEB_DIR;
  if (configured) {
    const dir = path.resolve(configured);
    if (!isReadyWebDir(dir))
      throw Error(
        `BLOCKBENCH_WEB_DIR is not a ready Blockbench web build: ${dir} ` +
          "(expected index.html and dist/bundle.js).",
      );
    return { dir, managed: false };
  }
  return { dir: webCacheDir, managed: true };
}

function resolvePlaywrightPackage(explicit) {
  const candidates = [];
  const pushDir = (dir) => {
    if (!dir) return;
    const resolved = path.resolve(dir);
    if (path.basename(resolved) === "playwright") {
      candidates.push(resolved);
      candidates.push(path.join(resolved, ".."));
    } else {
      candidates.push(path.join(resolved, "playwright"));
      candidates.push(resolved);
    }
  };
  pushDir(explicit);
  pushDir(process.env.PLAYWRIGHT_PATH);
  pushDir(process.env.PLAYWRIGHT_NODE_PATH);
  try {
    candidates.push(
      path.dirname(
        require.resolve("playwright/package.json", {
          paths: [repoRoot, process.cwd()],
        }),
      ),
    );
  } catch {}
  for (const root of [
    path.join(os.homedir(), ".npm-global/lib/node_modules/playwright"),
    "/opt/homebrew/lib/node_modules/playwright",
    "/usr/local/lib/node_modules/playwright",
  ])
    candidates.push(root);
  try {
    const npxRoot = path.join(os.homedir(), ".npm/_npx");
    for (const entry of fs.readdirSync(npxRoot)) {
      candidates.push(path.join(npxRoot, entry, "node_modules/playwright"));
    }
  } catch {}
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    } catch {}
  }
  throw Error(
    "Cannot find the playwright module. Set PLAYWRIGHT_PATH=/path/to/node_modules " +
      "or install it with `npm i -D playwright`.",
  );
}

function resolveChromeExecutable() {
  const candidates = [
    process.env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ].filter(Boolean);
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {}
  }
  return null;
}

module.exports = {
  repoRoot,
  buildRoot,
  runtimeDir,
  serverStateFile,
  serverLogFile,
  defaultPluginPath,
  DEFAULT_BLOCKBENCH_REPO_URL,
  DEFAULT_BLOCKBENCH_REF,
  sourceCacheDir,
  webCacheDir,
  resolveBlockbenchRepoUrl,
  resolveBlockbenchRef,
  isBlockbenchSourceDir,
  resolveExplicitSourceDir,
  resolveWebDir,
  isReadyWebDir,
  resolvePlaywrightPackage,
  resolveChromeExecutable,
};
