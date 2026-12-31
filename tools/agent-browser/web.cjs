/* Blockbench web build preparation, static server lifecycle and HTTP checks. */
const fs = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { spawn, spawnSync } = require("node:child_process");
const {
  buildRoot,
  sourceCacheDir,
  isBlockbenchSourceDir,
  resolveExplicitSourceDir,
  resolveBlockbenchRepoUrl,
  resolveBlockbenchRef,
  resolveWebDir,
  isReadyWebDir,
} = require("./paths.cjs");

const EXCLUDED_COPY = new Set([".git", "node_modules", "dist"]);
const NETWORK_ERROR_PATTERN =
  /could not resolve|failed to connect|unable to access|connection timed out|could not read from remote|network is unreachable|no route to host|proxy|operation timed out/i;

function copySource(sourceDir, webDir) {
  fs.mkdirSync(webDir, { recursive: true });
  fs.cpSync(sourceDir, webDir, {
    recursive: true,
    force: true,
    errorOnExist: false,
    filter(src) {
      const rel = path.relative(sourceDir, src);
      if (!rel) return true;
      const top = rel.split(path.sep)[0];
      return !EXCLUDED_COPY.has(top);
    },
  });
}

function runGit(args, { cwd, allowFail = false } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const errorMessage = result.error ? String(result.error.message || result.error) : "";
  const info = {
    ok: result.status === 0 && !result.error,
    status: typeof result.status === "number" ? result.status : -1,
    stdout: result.stdout || "",
    stderr: result.stderr || errorMessage,
    error: result.error || null,
  };
  if (!info.ok && !allowFail) {
    const error = Error(`git ${args.join(" ")} failed: ${(info.stderr || errorMessage).trim()}`);
    Object.assign(error, info);
    throw error;
  }
  return info;
}

function trimGitOutput(result) {
  if (!result) return "";
  return `${result.stdout || ""}\n${result.stderr || ""}`.trim();
}

function sourceRevision(sourceDir) {
  const result = runGit(["rev-parse", "HEAD"], { cwd: sourceDir, allowFail: true });
  return result.ok ? result.stdout.trim() : null;
}

function readMarker(webDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(webDir, ".agent-build.json"), "utf8"));
  } catch {
    return null;
  }
}

function createBuildMarker(sourceInfo, builtAt = new Date().toISOString()) {
  return {
    version: 2,
    source: sourceInfo.dir,
    sourceKind: sourceInfo.kind,
    sourceUrl: sourceInfo.repoUrl || null,
    ref: sourceInfo.ref || null,
    requestedRef: sourceInfo.requestedRef || null,
    revision: sourceInfo.revision || null,
    builtAt,
  };
}

function markerMatches(marker, sourceInfo) {
  if (!marker || marker.version !== 2) return false;
  return (
    marker.source === sourceInfo.dir &&
    marker.sourceKind === sourceInfo.kind &&
    (marker.sourceUrl || null) === (sourceInfo.repoUrl || null) &&
    (marker.ref || null) === (sourceInfo.ref || null) &&
    (marker.revision || null) === (sourceInfo.revision || null)
  );
}

function cloneFailure(sourceInfo, output) {
  const details = output ? `\nGit output:\n${output}` : "";
  return Error(
    `Failed to obtain Blockbench source ${sourceInfo.requestedRef} from ${sourceInfo.repoUrl} ` +
      `(cache: ${sourceInfo.dir}).\n` +
      "The first build clones the official Blockbench repository and needs git plus network access to GitHub. " +
      "Check your network/proxy and retry, or point BLOCKBENCH_SRC=/path/to/Blockbench (or --source) " +
      "at an existing checkout, or set BLOCKBENCH_WEB_DIR=/path/to/already-built-web." +
      details,
  );
}

function fetchBlockbenchRef(dir, repoUrl, ref, sourceInfo) {
  const refspecs = [ref];
  if (!ref.startsWith("refs/")) refspecs.push(`refs/tags/${ref}`, `refs/heads/${ref}`);
  let last = null;
  for (const refspec of [...new Set(refspecs)]) {
    const fetch = runGit(["fetch", "--depth", "1", "--force", repoUrl, refspec], {
      cwd: dir,
      allowFail: true,
    });
    last = fetch;
    if (fetch.ok) {
      const checkout = runGit(["checkout", "--detach", "--force", "FETCH_HEAD"], {
        cwd: dir,
        allowFail: true,
      });
      if (!checkout.ok)
        throw Error(`Fetched ${ref} but could not check it out in ${dir}.\n${trimGitOutput(checkout)}`);
      if (!isBlockbenchSourceDir(dir))
        throw Error(
          `Checked out ${repoUrl}@${ref} in ${dir}, but it does not look like Blockbench source ` +
            "(expected index.html, build.js and package.json).",
        );
      return { ok: true };
    }
    const output = trimGitOutput(fetch);
    if (NETWORK_ERROR_PATTERN.test(output + (fetch.error?.message || ""))) break;
  }
  return { ok: false, output: trimGitOutput(last) };
}

function ensureBlockbenchSource({
  source,
  ref,
  repo,
  sourceDir: explicitCacheDir,
  log = console.error,
} = {}) {
  const localDir = resolveExplicitSourceDir(source);
  if (localDir) {
    return {
      kind: "local",
      dir: localDir,
      revision: sourceRevision(localDir),
      ref: null,
      requestedRef: null,
      repoUrl: null,
      reused: true,
      fetched: false,
    };
  }

  const repoUrl = resolveBlockbenchRepoUrl(repo);
  const requestedRef = resolveBlockbenchRef(ref);
  const dir = explicitCacheDir ? path.resolve(explicitCacheDir) : sourceCacheDir;
  const baseInfo = { kind: "clone", dir, requestedRef, repoUrl };

  if (fs.existsSync(dir)) {
    if (!fs.existsSync(path.join(dir, ".git")))
      throw Error(
        `Cached Blockbench source directory exists but is not a git checkout: ${dir}. ` +
          "Remove it and retry, or set BLOCKBENCH_SRC/--source or BLOCKBENCH_WEB_DIR.",
      );
    if (!isBlockbenchSourceDir(dir))
      throw Error(
        `Cached Blockbench checkout is incomplete: ${dir}. Remove it and retry, ` +
          "or set BLOCKBENCH_SRC/--source or BLOCKBENCH_WEB_DIR.",
      );
    const head = sourceRevision(dir);
    const localRef = runGit(["rev-parse", "--verify", `${requestedRef}^{commit}`], {
      cwd: dir,
      allowFail: true,
    });
    if (head && localRef.ok && localRef.stdout.trim() === head) {
      return { ...baseInfo, ref: requestedRef, revision: head, reused: true, fetched: false };
    }
    log(`[agent-browser] updating cached Blockbench source ${dir} to ${requestedRef} from ${repoUrl}`);
    const fetched = fetchBlockbenchRef(dir, repoUrl, requestedRef, { ...baseInfo, ref: requestedRef });
    if (!fetched.ok) throw cloneFailure(baseInfo, fetched.output);
    return {
      ...baseInfo,
      ref: requestedRef,
      revision: sourceRevision(dir),
      reused: true,
      fetched: true,
    };
  }

  log(
    `[agent-browser] cloning Blockbench ${requestedRef} from ${repoUrl} into ${dir} ` +
      "(first run needs git and network)",
  );
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const clone = runGit(
    ["clone", "--depth", "1", "--branch", requestedRef, "--single-branch", repoUrl, dir],
    { allowFail: true },
  );
  if (clone.ok) {
    if (!isBlockbenchSourceDir(dir))
      throw Error(
        `Cloned ${repoUrl}@${requestedRef} into ${dir}, but it does not look like Blockbench source ` +
          "(expected index.html, build.js and package.json).",
      );
    return {
      ...baseInfo,
      ref: requestedRef,
      revision: sourceRevision(dir),
      reused: false,
      fetched: true,
    };
  }
  const cloneOutput = trimGitOutput(clone);
  // `git clone --branch` only accepts branch/tag names; fall back to shallow init+fetch for SHAs
  // or other refs. Network failures skip the fallback so users get one clear error.
  if (!NETWORK_ERROR_PATTERN.test(cloneOutput + (clone.error?.message || ""))) {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const init = runGit(["init", "-q"], { cwd: dir, allowFail: true });
    if (init.ok) {
      const fetched = fetchBlockbenchRef(dir, repoUrl, requestedRef, { ...baseInfo, ref: requestedRef });
      if (fetched.ok)
        return {
          ...baseInfo,
          ref: requestedRef,
          revision: sourceRevision(dir),
          reused: false,
          fetched: true,
        };
      fs.rmSync(dir, { recursive: true, force: true });
      throw cloneFailure(baseInfo, `${cloneOutput}\n${fetched.output}`.trim());
    }
  }
  if (fs.existsSync(dir) && !fs.existsSync(path.join(dir, ".git")))
    fs.rmSync(dir, { recursive: true, force: true });
  throw cloneFailure(baseInfo, cloneOutput);
}

function ensureWebBuild({
  source,
  ref,
  repo,
  webDir: explicitWebDir,
  force = false,
  log = console.error,
} = {}) {
  const configured = explicitWebDir || process.env.BLOCKBENCH_WEB_DIR;
  if (configured && !force) {
    const { dir } = resolveWebDir(configured);
    const marker = readMarker(dir);
    return {
      webDir: dir,
      built: false,
      reused: true,
      external: true,
      revision: marker?.revision || null,
      sourceKind: marker?.sourceKind || "external",
      sourceUrl: marker?.sourceUrl || null,
      ref: marker?.ref || null,
    };
  }
  const sourceInfo = ensureBlockbenchSource({ source, ref, repo, log });
  const { dir: webDir } = resolveWebDir(force ? undefined : explicitWebDir);
  const marker = readMarker(webDir);
  const ready = isReadyWebDir(webDir);
  if (!force && ready && markerMatches(marker, sourceInfo)) {
    return {
      webDir,
      built: false,
      reused: true,
      revision: sourceInfo.revision,
      source: sourceInfo.dir,
      sourceKind: sourceInfo.kind,
      sourceUrl: sourceInfo.repoUrl || null,
      ref: sourceInfo.ref || null,
    };
  }

  log(`[agent-browser] preparing Blockbench web build in ${webDir}`);
  if (force) {
    // Keep node_modules so rebuilds stay cheap; only source and dist are refreshed.
    const deps = path.join(webDir, "node_modules");
    if (fs.existsSync(deps)) {
      for (const entry of fs.readdirSync(webDir)) {
        if (entry === "node_modules" || entry === ".agent-build.json") continue;
        fs.rmSync(path.join(webDir, entry), { recursive: true, force: true });
      }
    }
  }
  copySource(sourceInfo.dir, webDir);

  const esbuildMarker = path.join(webDir, "node_modules", "esbuild", "package.json");
  if (!fs.existsSync(esbuildMarker)) {
    log("[agent-browser] installing Blockbench web build dependencies (npm ci --ignore-scripts)");
    const install = spawnSync(
      process.platform === "win32" ? "npm.cmd" : "npm",
      ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--prefer-offline"],
      { cwd: webDir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
    );
    if (install.status !== 0) {
      throw Error(
        "npm ci failed while preparing Blockbench web build.\n" +
          `cwd: ${webDir}\n${install.stdout || ""}\n${install.stderr || ""}`.trim(),
      );
    }
  }

  log("[agent-browser] bundling Blockbench web (node build.js --target=web)");
  const build = spawnSync(process.execPath, ["build.js", "--target=web"], {
    cwd: webDir,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, NODE_ENV: "production" },
  });
  if (build.status !== 0 || !isReadyWebDir(webDir)) {
    throw Error(
      "Blockbench web bundle build failed.\n" +
        `cwd: ${webDir}\n${build.stdout || ""}\n${build.stderr || ""}`.trim(),
    );
  }
  fs.writeFileSync(
    path.join(webDir, ".agent-build.json"),
    JSON.stringify(createBuildMarker(sourceInfo), null, 2) + "\n",
  );
  return {
    webDir,
    built: true,
    reused: false,
    revision: sourceInfo.revision,
    source: sourceInfo.dir,
    sourceKind: sourceInfo.kind,
    sourceUrl: sourceInfo.repoUrl || null,
    ref: sourceInfo.ref || null,
  };
}

async function fetchText(url, timeoutMs = 1500) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: "follow" });
  const text = await response.text();
  return { status: response.status, text };
}

async function ping(url, timeoutMs = 1500) {
  try {
    const { status, text } = await fetchText(url, timeoutMs);
    return status >= 200 && status < 400 ? { ok: true, status, text } : { ok: false, status, text };
  } catch (error) {
    return { ok: false, error: error.message };
  }
}

async function isBlockbenchService(url) {
  const result = await ping(url, 1200);
  return !!(result.ok && /Blockbench/i.test(result.text || ""));
}

function isPortFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const tester = net.createServer();
    tester.once("error", () => resolve(false));
    tester.once("listening", () => tester.close(() => resolve(true)));
    tester.listen(port, host);
  });
}

async function choosePort(preferred, host = "127.0.0.1", attempts = 20) {
  for (let port = preferred; port < preferred + attempts; port++) {
    if (await isPortFree(port, host)) return port;
  }
  throw Error(`No free port in range ${preferred}-${preferred + attempts - 1} on ${host}`);
}

function startHttpServer({ webDir, host = "127.0.0.1", port = 8794, detached = false, logFile } = {}) {
  if (!isReadyWebDir(webDir)) throw Error(`Not a ready Blockbench web directory: ${webDir}`);
  fs.mkdirSync(path.dirname(logFile || path.join(buildRoot, "logs/server.log")), { recursive: true });
  const logPath = logFile || path.join(buildRoot, "logs/server.log");
  const logFd = fs.openSync(logPath, "a");
  const child = spawn(
    process.execPath,
    [path.join(__dirname, "server.cjs"), "--root", webDir, "--host", host, "--port", String(port)],
    { stdio: ["ignore", logFd, logFd], detached },
  );
  fs.closeSync(logFd);
  if (detached) child.unref();
  return { child, pid: child.pid, logFile: logPath };
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "no response";
  while (Date.now() < deadline) {
    const result = await ping(url, 1000);
    if (result.ok) return result;
    lastError = result.error || `HTTP ${result.status}`;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error(`Timed out waiting for ${url}: ${lastError}`);
}

function isAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

function stopPid(pid, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!isAlive(pid)) return resolve({ stopped: true, alreadyGone: true });
    let done = false;
    const finish = (signal) => {
      if (done) return;
      done = true;
      resolve({ stopped: true, signal });
    };
    const timer = setTimeout(() => {
      try {
        process.kill(pid, "SIGKILL");
      } catch {}
      finish("SIGKILL");
    }, timeoutMs);
    const poll = setInterval(() => {
      if (!isAlive(pid)) {
        clearInterval(poll);
        clearTimeout(timer);
        finish("SIGTERM");
      }
    }, 50);
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      clearInterval(poll);
      clearTimeout(timer);
      return finish("gone");
    }
  });
}

function stopChild(child, timeoutMs = 5000) {
  return new Promise((resolve) => {
    if (!child || !isAlive(child.pid)) return resolve({ stopped: true, alreadyGone: true });
    let done = false;
    const finish = (signal) => {
      if (done) return;
      done = true;
      resolve({ stopped: true, pid: child.pid, signal });
    };
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {}
      finish("SIGKILL");
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      finish("SIGTERM");
    });
    try {
      child.kill("SIGTERM");
    } catch {
      clearTimeout(timer);
      finish("gone");
    }
  });
}

module.exports = {
  ensureBlockbenchSource,
  ensureWebBuild,
  createBuildMarker,
  markerMatches,
  copySource,
  sourceRevision,
  runGit,
  ping,
  fetchText,
  isBlockbenchService,
  isPortFree,
  choosePort,
  startHttpServer,
  waitForHttp,
  isAlive,
  stopPid,
  stopChild,
};
