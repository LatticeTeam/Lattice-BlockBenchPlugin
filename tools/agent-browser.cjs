#!/usr/bin/env node
/* Agent workflow tool: start the Blockbench web host and drive it with Playwright. */
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const {
  repoRoot,
  buildRoot,
  runtimeDir,
  serverStateFile,
  serverLogFile,
  defaultPluginPath,
  sourceCacheDir,
  DEFAULT_BLOCKBENCH_REPO_URL,
  DEFAULT_BLOCKBENCH_REF,
  resolveBlockbenchRepoUrl,
  resolveBlockbenchRef,
  resolveExplicitSourceDir,
  isBlockbenchSourceDir,
  resolvePlaywrightPackage,
  resolveWebDir,
  resolveChromeExecutable,
} = require("./agent-browser/paths.cjs");
const {
  ensureWebBuild,
  sourceRevision,
  isBlockbenchService,
  isPortFree,
  choosePort,
  startHttpServer,
  waitForHttp,
  isAlive,
  stopPid,
  stopChild,
} = require("./agent-browser/web.cjs");
const {
  launchBrowser,
  openBlockbenchPage,
  loadPlugin,
  createContextExtras,
  waitForBlockbenchReady,
} = require("./agent-browser/harness.cjs");

const BOOLEAN_FLAGS = new Set([
  "help",
  "force",
  "rebuild",
  "headed",
  "headless",
  "keep-server",
  "keep-profile",
  "no-plugin",
  "allow-page-errors",
  "fail-on-console-error",
  "json",
]);
const VALUE_FLAGS = new Set([
  "port",
  "host",
  "source",
  "repo",
  "ref",
  "web",
  "out",
  "plugin",
  "timeout",
  "url",
  "viewport",
  "playwright",
]);

function parseArgs(argv) {
  const opts = { positional: [] };
  if (!argv.length) opts.command = "help";
  else if (!argv[0].startsWith("--")) opts.command = argv.shift();
  else opts.command = "help";
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      opts.positional.push(arg);
      continue;
    }
    const eq = arg.indexOf("=");
    let key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    let value = eq >= 0 ? arg.slice(eq + 1) : undefined;
    if (BOOLEAN_FLAGS.has(key)) {
      const enabled = value === undefined ? true : value !== "false" && value !== "0";
      opts[key] = enabled;
      const camelKey = key.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
      if (camelKey !== key) opts[camelKey] = enabled;
    } else if (VALUE_FLAGS.has(key)) {
      if (value === undefined) {
        if (i + 1 >= argv.length) throw Error(`Missing value for --${key}`);
        value = argv[++i];
      }
      opts[key] = value;
    } else {
      throw Error(`Unknown option --${key}. Run with --help to see supported options.`);
    }
  }
  return opts;
}

function helpText() {
  return `agent-browser — Blockbench web host + Playwright workflow for agents

Usage:
  node tools/agent-browser.cjs <command> [options]

Commands:
  run <script.cjs>     Launch Blockbench web, load the workspace plugin, run a test script
  open                 Open an interactive browser session (headed by default) until Ctrl+C
  serve                Start a persistent local Blockbench web server (reused by later runs)
  stop                 Stop the persistent web server started by "serve"
  build                Clone/fetch Blockbench and cache its web build (first run needs network)
  status               Show source clone, web build, server and Playwright resolution status
  help                 Show this help

Common options:
  --headed / --headless   Show or hide the browser (run default: headless, open default: headed)
  --url <url>            Use an existing Blockbench web service instead of starting one
  --port <n>             Web server port (default: env BLOCKBENCH_WEB_PORT or 8794)
  --host <addr>          Bind address (default: 127.0.0.1)
  --plugin <path>        Plugin file to load (default: <repo>/lattice_model_components.js)
  --no-plugin            Skip loading the plugin before running the script
  --out <dir>            Output directory (default: build/agent-browser/runs/<time>-<script>)
  --source <dir>         Existing local Blockbench checkout (skips clone; env BLOCKBENCH_SRC)
  --ref <ref>            Blockbench git tag/ref to clone (default: env BLOCKBENCH_REF/BLOCKBENCH_VERSION or ${DEFAULT_BLOCKBENCH_REF})
  --repo <url>           Blockbench git repository URL (default: env BLOCKBENCH_REPO_URL or ${DEFAULT_BLOCKBENCH_REPO_URL})
  --web <dir>            Ready Blockbench web build directory (same as BLOCKBENCH_WEB_DIR)
  --rebuild              Force rebuilding the cached Blockbench web bundle
  --timeout <ms>         Navigation/boot timeout (default: 30000)
  --keep-server          Leave a web server started by "run" running afterwards
  --keep-profile         Keep the temporary Chromium profile directory (default: remove)
  --allow-page-errors    Do not fail the run when the page emits an uncaught error
  --fail-on-console-error Fail on console.error messages as well
  --viewport <WxH>       Browser viewport (default: 1440x1000)
  --playwright <path>    Playwright module/node_modules directory (same as PLAYWRIGHT_PATH)

Source / cache:
  By default the tool shallow-clones ${DEFAULT_BLOCKBENCH_REPO_URL}
  at tag ${DEFAULT_BLOCKBENCH_REF} into build/agent-browser/blockbench-src and bundles the web build
  into build/agent-browser/blockbench-web. The first build requires git and network access; later
  runs reuse the cached clone/build by ref and commit. Override the source with --source/BLOCKBENCH_SRC
  (existing checkout), --repo/BLOCKBENCH_REPO_URL (mirror), --ref/BLOCKBENCH_REF (tag/ref), or
  --web/BLOCKBENCH_WEB_DIR / --url/BLOCKBENCH_URL to skip building entirely.

Environment:
  BLOCKBENCH_URL         Existing Blockbench web URL; skips build and server startup
  BLOCKBENCH_REPO_URL    Blockbench git repository URL (default: ${DEFAULT_BLOCKBENCH_REPO_URL})
  BLOCKBENCH_REF         Blockbench tag/ref to clone (default: ${DEFAULT_BLOCKBENCH_REF})
  BLOCKBENCH_VERSION     Alias for BLOCKBENCH_REF
  BLOCKBENCH_SRC         Optional existing local Blockbench checkout (skips clone)
  BLOCKBENCH_WEB_DIR     Existing built web directory (index.html + dist/bundle.js)
  BLOCKBENCH_WEB_PORT    Default port for managed server
  PLAYWRIGHT_PATH        Directory containing playwright (node_modules or package dir)
  CHROME_PATH            Chrome/Chromium executable; otherwise Chrome app or Playwright bundled
  AGENT_BROWSER_BUILD    Override cache/build root (default: build/agent-browser)

Examples:
  npm run agent:browser:serve
  npm run agent:browser:example
  node tools/agent-browser.cjs run tools/examples/lattice-panel-smoke.cjs --headed
  node tools/agent-browser.cjs run my-test.cjs --url http://127.0.0.1:8794/
  node tools/agent-browser.cjs stop
`;
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").replace("T", "_").slice(0, 19);
}

function defaultPort() {
  return Number(process.env.BLOCKBENCH_WEB_PORT || 8794);
}

function baseUrl(host, port) {
  return `http://${host}:${port}/`;
}

function normalizeUrl(url) {
  return url.endsWith("/") ? url : `${url}/`;
}

function tailFile(file, lines = 30) {
  try {
    return fs.readFileSync(file, "utf8").trim().split("\n").slice(-lines).join("\n");
  } catch {
    return "";
  }
}

function readServerState() {
  try {
    return JSON.parse(fs.readFileSync(serverStateFile, "utf8"));
  } catch {
    return null;
  }
}

function writeServerState(state) {
  fs.mkdirSync(path.dirname(serverStateFile), { recursive: true });
  fs.writeFileSync(serverStateFile, JSON.stringify(state, null, 2) + "\n");
}

function parseViewport(value) {
  if (!value) return { width: 1440, height: 1000 };
  const match = /^(\d+)x(\d+)$/i.exec(String(value).trim());
  if (!match) throw Error(`Invalid --viewport ${value}; expected WIDTHxHEIGHT such as 1440x1000`);
  return { width: Number(match[1]), height: Number(match[2]) };
}

function makeLogger(logFile) {
  return (message) => {
    const line = String(message);
    console.error(line);
    if (logFile) {
      try {
        fs.mkdirSync(path.dirname(logFile), { recursive: true });
        fs.appendFileSync(logFile, line + "\n");
      } catch {}
    }
  };
}

async function commandBuild(opts) {
  if (opts.web) process.env.BLOCKBENCH_WEB_DIR = opts.web;
  const result = ensureWebBuild({
    source: opts.source,
    ref: opts.ref,
    repo: opts.repo,
    webDir: opts.web,
    force: !!(opts.force || opts.rebuild),
  });
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}

async function commandServe(opts) {
  if (process.env.BLOCKBENCH_URL) {
    console.log(`Using existing BLOCKBENCH_URL: ${normalizeUrl(process.env.BLOCKBENCH_URL)}`);
    return;
  }
  const host = opts.host || "127.0.0.1";
  const port = Number(opts.port || defaultPort());
  const url = baseUrl(host, port);
  const state = readServerState();
  if (state && isAlive(state.pid) && (await isBlockbenchService(state.url || url))) {
    console.log(`Blockbench web server already running: ${state.url} (pid ${state.pid})`);
    return;
  }
  if (state && !isAlive(state.pid)) fs.rmSync(serverStateFile, { force: true });
  if (await isBlockbenchService(url)) {
    console.log(`Reusing existing Blockbench web server: ${url}`);
    return;
  }
  if (!(await isPortFree(port, host))) {
    throw Error(`Port ${port} on ${host} is in use by another service. Pass --port <port> or stop it first.`);
  }
  const build = ensureWebBuild({
    source: opts.source,
    ref: opts.ref,
    repo: opts.repo,
    webDir: opts.web,
    force: !!(opts.force || opts.rebuild),
  });
  const { child, pid, logFile } = startHttpServer({
    webDir: build.webDir,
    host,
    port,
    detached: true,
    logFile: serverLogFile,
  });
  try {
    await waitForHttp(url, 15000);
  } catch (error) {
    await stopPid(pid);
    throw Error(`${error.message}\nServer log (${logFile}):\n${tailFile(logFile)}`);
  }
  writeServerState({
    pid,
    host,
    port,
    url,
    root: build.webDir,
    startedAt: new Date().toISOString(),
    logFile,
  });
  console.log(`Blockbench web server started: ${url} (pid ${pid})`);
  console.log(`  web root: ${build.webDir}${build.reused ? " (cached)" : " (built)"}`);
  console.log(`  log: ${logFile}`);
  console.log("Stop with: node tools/agent-browser.cjs stop");
}

async function commandStop() {
  const state = readServerState();
  if (!state) {
    console.log("No persistent Blockbench web server is recorded.");
    return;
  }
  const result = await stopPid(state.pid);
  fs.rmSync(serverStateFile, { force: true });
  if (!result.alreadyGone) console.log(`Stopped Blockbench web server pid ${state.pid} (${state.url}).`);
  else console.log(`Removed stale server state for pid ${state.pid} (${state.url}).`);
}

async function commandStatus(opts) {
  const info = { repoRoot, buildRoot, plugin: opts.plugin ? path.resolve(opts.plugin) : defaultPluginPath };
  const repoUrl = resolveBlockbenchRepoUrl(opts.repo);
  const ref = resolveBlockbenchRef(opts.ref);
  let localOverride = null;
  let localSourceError = null;
  try {
    localOverride = resolveExplicitSourceDir(opts.source);
  } catch (error) {
    localSourceError = error.message;
  }
  info.blockbenchSource = {
    repoUrl,
    ref,
    defaultRepoUrl: DEFAULT_BLOCKBENCH_REPO_URL,
    defaultRef: DEFAULT_BLOCKBENCH_REF,
    localOverride,
    localSourceError,
    cacheDir: sourceCacheDir,
    cachePresent: isBlockbenchSourceDir(sourceCacheDir),
    cacheRevision: isBlockbenchSourceDir(sourceCacheDir) ? sourceRevision(sourceCacheDir) : null,
  };
  try {
    const { dir, managed } = resolveWebDir(opts.web);
    let marker = null;
    try {
      marker = JSON.parse(fs.readFileSync(path.join(dir, ".agent-build.json"), "utf8"));
    } catch {}
    info.webBuild = {
      dir,
      managed,
      ready: fs.existsSync(path.join(dir, "index.html")) && fs.existsSync(path.join(dir, "dist/bundle.js")),
      marker,
    };
  } catch (error) {
    info.webBuild = { error: error.message };
  }
  try {
    info.playwright = resolvePlaywrightPackage(process.env.PLAYWRIGHT_PATH);
  } catch (error) {
    info.playwright = { error: error.message };
  }
  info.chrome = resolveChromeExecutable();
  const state = readServerState();
  if (state) {
    info.persistentServer = {
      ...state,
      alive: isAlive(state.pid),
      responding: await isBlockbenchService(state.url),
    };
  } else info.persistentServer = null;
  if (process.env.BLOCKBENCH_URL) info.externalUrl = normalizeUrl(process.env.BLOCKBENCH_URL);
  if (opts.json) console.log(JSON.stringify(info, null, 2));
  else {
    console.log(`repo: ${info.repoRoot}`);
    console.log(`plugin: ${info.plugin}`);
    console.log(`blockbench repo: ${repoUrl} (ref ${ref})`);
    console.log(
      `blockbench source cache: ${sourceCacheDir} present=${info.blockbenchSource.cachePresent}` +
        `${info.blockbenchSource.cacheRevision ? ` revision=${info.blockbenchSource.cacheRevision}` : ""}`,
    );
    console.log(
      `blockbench local source: ${
        localSourceError || localOverride || "(none; clones official repo on first build)"
      }`,
    );
    const marker = info.webBuild.marker;
    console.log(
      `web build: ${
        info.webBuild.error ||
        `${info.webBuild.dir}${info.webBuild.managed ? " (cached)" : " (external)"}` +
          (marker
            ? ` revision=${marker.revision || "unknown"} kind=${marker.sourceKind || "legacy"} ref=${marker.ref || "n/a"}`
            : "")
      }`,
    );
    console.log(`playwright: ${typeof info.playwright === "string" ? info.playwright : info.playwright.error}`);
    console.log(`chrome: ${info.chrome || "(use Playwright bundled Chromium)"}`);
    console.log(
      `persistent server: ${
        state ? `${state.url} pid ${state.pid} alive=${info.persistentServer.alive} responding=${info.persistentServer.responding}` : "none"
      }`,
    );
    if (info.externalUrl) console.log(`BLOCKBENCH_URL: ${info.externalUrl}`);
  }
}

async function prepareServer({ opts, log, logFile }) {
  const explicitUrl = opts.url || process.env.BLOCKBENCH_URL;
  if (explicitUrl) {
    const url = normalizeUrl(explicitUrl);
    const probe = await isBlockbenchService(url);
    if (!probe)
      throw Error(
        `Configured Blockbench URL is not responding like Blockbench: ${url}. ` +
          "Start a server with `npm run agent:browser:serve` or omit --url/BLOCKBENCH_URL.",
      );
    return { url, mode: "external" };
  }
  const host = opts.host || "127.0.0.1";
  const preferredPort = Number(opts.port || defaultPort());
  const preferredUrl = baseUrl(host, preferredPort);
  const state = readServerState();
  if (state && isAlive(state.pid) && state.host === host && Number(state.port) === preferredPort && (await isBlockbenchService(state.url))) {
    try {
      const ready = resolveWebDir(opts.web);
      log(`[agent-browser] reusing persistent server ${state.url} (pid ${state.pid}, web ${ready.dir})`);
    } catch {}
    return { url: state.url, mode: "reused-persistent", state };
  }
  if (await isBlockbenchService(preferredUrl)) {
    log(`[agent-browser] reusing existing Blockbench service at ${preferredUrl}`);
    return { url: preferredUrl, mode: "reused" };
  }
  const build = ensureWebBuild({
    source: opts.source,
    ref: opts.ref,
    repo: opts.repo,
    webDir: opts.web,
    force: !!(opts.force || opts.rebuild),
    log,
  });
  const port = await choosePort(preferredPort, host);
  if (port !== preferredPort) log(`[agent-browser] port ${preferredPort} is busy; using ${port}`);
  const url = baseUrl(host, port);
  const serverLog = logFile || path.join(runtimeDir, "server.log");
  const { child, logFile: actualLog } = startHttpServer({ webDir: build.webDir, host, port, detached: false, logFile: serverLog });
  try {
    await waitForHttp(url, 15000);
  } catch (error) {
    await stopChild(child);
    throw Error(`${error.message}\nServer log (${actualLog}):\n${tailFile(actualLog)}`);
  }
  log(`[agent-browser] started managed server ${url} (web ${build.webDir}${build.reused ? ", cached" : ", built"})`);
  return { url, mode: "managed", child, build };
}

async function loadUserScript(scriptPath) {
  if (scriptPath.endsWith(".mjs")) return import(pathToFileURL(scriptPath).href);
  return require(scriptPath);
}

async function commandRun(opts) {
  const scriptArg = opts.positional[0];
  if (!scriptArg) throw Error("Missing test script. Usage: node tools/agent-browser.cjs run <script.cjs>");
  let scriptPath = path.resolve(process.cwd(), scriptArg);
  if (!fs.existsSync(scriptPath)) scriptPath = path.resolve(repoRoot, scriptArg);
  if (!fs.existsSync(scriptPath)) throw Error(`Test script not found: ${scriptArg}`);
  if (opts.playwright) process.env.PLAYWRIGHT_PATH = opts.playwright;
  const scriptName = path.basename(scriptPath).replace(/\.(c|m)?js$/, "");
  const outputDir = opts.out
    ? path.resolve(opts.out)
    : path.join(buildRoot, "runs", `${timestamp()}-${scriptName}`);
  fs.mkdirSync(outputDir, { recursive: true });
  const runLog = path.join(outputDir, "run.log");
  const log = makeLogger(runLog);
  const headless = opts.headless ? true : opts.headed ? false : process.env.AGENT_BROWSER_HEADED !== "1";
  const viewport = parseViewport(opts.viewport);
  const timeout = Number(opts.timeout || 30000);
  const pluginPath = path.resolve(opts.plugin || defaultPluginPath);
  const result = {
    ok: false,
    script: scriptPath,
    url: null,
    serverMode: null,
    plugin: opts.noPlugin ? null : pluginPath,
    outputDir,
    logFile: runLog,
    browserLog: path.join(outputDir, "browser.log"),
    report: path.join(outputDir, "report.json"),
    startedAt: new Date().toISOString(),
    artifacts: [],
    pageErrors: [],
    consoleErrors: [],
    scriptResult: null,
  };
  let server = null;
  let session = null;
  let diagnostics = null;
  let extras = null;
  const started = Date.now();
  try {
    server = await prepareServer({ opts, log, logFile: path.join(outputDir, "server.log") });
    result.url = server.url;
    result.serverMode = server.mode;
    log(`[agent-browser] Blockbench web: ${server.url} (${server.mode}, ${headless ? "headless" : "headed"})`);
    session = await launchBrowser({ headless, viewport });
    if (session.warning) log(`[agent-browser] warning: ${session.warning}`);
    log(
      `[agent-browser] browser: ${session.executablePath || "Playwright bundled Chromium"} ` +
        `(playwright ${session.packageDir})`,
    );
    const opened = await openBlockbenchPage(session.context, {
      url: server.url,
      viewport,
      logFile: result.browserLog,
      log,
      timeout,
    });
    diagnostics = opened.diagnostics;
    const page = opened.page;
    if (!opts.noPlugin) {
      const loaded = await loadPlugin(page, { pluginPath, diagnostics });
      log(`[agent-browser] plugin loaded: ${loaded.pluginPath}`);
    }
    extras = createContextExtras({ page, outputDir, diagnostics, log, artifacts: result.artifacts });
    const ctx = {
      ...extras,
      page,
      context: session.context,
      browser: session.browser,
      url: server.url,
      outputDir,
      pluginPath: opts.noPlugin ? null : pluginPath,
      allowPageErrors: !!opts.allowPageErrors,
      failOnConsoleError: !!opts.failOnConsoleError,
      reloadPlugin: () => loadPlugin(page, { pluginPath, diagnostics }),
      waitForBlockbenchReady: () => waitForBlockbenchReady(page, { timeout }),
    };
    const mod = await loadUserScript(scriptPath);
    const fn = typeof mod === "function" ? mod : mod.default || mod.run;
    if (typeof fn !== "function")
      throw Error(`Test script ${scriptPath} must export an async function (module.exports = async (ctx) => {})`);
    log(`[agent-browser] running ${path.relative(repoRoot, scriptPath) || scriptPath}`);
    result.scriptResult = (await fn(ctx)) ?? null;
    result.pageErrors = diagnostics.pageErrors;
    result.consoleErrors = diagnostics.consoleErrors();
    if (result.pageErrors.length && !opts.allowPageErrors && !ctx.allowPageErrors) {
      throw Error(
        `Page emitted ${result.pageErrors.length} uncaught error(s): ` +
          result.pageErrors.map((e) => e.message).join("; "),
      );
    }
    if (result.consoleErrors.length && (opts.failOnConsoleError || ctx.failOnConsoleError)) {
      throw Error(
        `Page emitted ${result.consoleErrors.length} console.error message(s): ` +
          result.consoleErrors.map((e) => e.text).join("; "),
      );
    }
    result.ok = true;
  } catch (error) {
    result.error = error.stack || error.message || String(error);
    if (diagnostics) {
      result.pageErrors = diagnostics.pageErrors;
      result.consoleErrors = diagnostics.consoleErrors();
    }
    log(`[agent-browser] FAILED: ${error.message || error}`);
  } finally {
    result.artifacts = extras?.artifacts || result.artifacts;
    if (diagnostics) {
      await diagnostics.closeLog();
      if (!result.pageErrors.length) result.pageErrors = diagnostics.pageErrors;
      if (!result.consoleErrors.length) result.consoleErrors = diagnostics.consoleErrors();
    }
    if (session) {
      try {
        await session.context.close();
      } catch {}
      if (opts.keepProfile) log(`[agent-browser] kept Chromium profile: ${session.userDataDir}`);
      else session.cleanupProfile();
    }
    if (server?.child) {
      if (opts.keepServer) {
        server.child.unref();
        log(`[agent-browser] kept managed server pid ${server.child.pid} at ${server.url}`);
      } else {
        await stopChild(server.child);
      }
    }
  }
  result.finishedAt = new Date().toISOString();
  result.durationMs = Date.now() - started;
  fs.writeFileSync(result.report, JSON.stringify(result, null, 2) + "\n");
  log(`[agent-browser] report: ${result.report}`);
  if (result.artifacts.length) log(`[agent-browser] artifacts: ${result.artifacts.join(", ")}`);
  if (result.ok) {
    log(`[agent-browser] PASS ${path.basename(scriptPath)} (${result.durationMs} ms)`);
  } else {
    if (result.pageErrors.length)
      log(`[agent-browser] page errors: ${result.pageErrors.map((e) => e.message).join("; ")}`);
    if (result.consoleErrors.length)
      log(`[agent-browser] console errors: ${result.consoleErrors.map((e) => e.text).join("; ")}`);
    process.exitCode = 1;
  }
  return result;
}

async function commandOpen(opts) {
  if (opts.playwright) process.env.PLAYWRIGHT_PATH = opts.playwright;
  const outputDir = opts.out
    ? path.resolve(opts.out)
    : path.join(buildRoot, "runs", `${timestamp()}-open`);
  fs.mkdirSync(outputDir, { recursive: true });
  const logFile = path.join(outputDir, "run.log");
  const log = makeLogger(logFile);
  const headless = opts.headless ? true : opts.headed ? false : false;
  const viewport = parseViewport(opts.viewport);
  const timeout = Number(opts.timeout || 30000);
  const pluginPath = path.resolve(opts.plugin || defaultPluginPath);
  let server = null;
  let session = null;
  try {
    server = await prepareServer({ opts, log, logFile: path.join(outputDir, "server.log") });
    session = await launchBrowser({ headless, viewport });
    if (session.warning) log(`[agent-browser] warning: ${session.warning}`);
    const opened = await openBlockbenchPage(session.context, {
      url: server.url,
      viewport,
      logFile: path.join(outputDir, "browser.log"),
      log,
      timeout,
    });
    if (!opts.noPlugin) {
      const loaded = await loadPlugin(opened.page, { pluginPath, diagnostics: opened.diagnostics });
      log(`[agent-browser] plugin loaded: ${loaded.pluginPath}`);
    }
    const extras = createContextExtras({
      page: opened.page,
      outputDir,
      diagnostics: opened.diagnostics,
      log,
      artifacts: [],
    });
    if (!headless) {
      await opened.page.bringToFront().catch(() => {});
    }
    const screenshot = await extras.shot("session-start");
    console.log(`Blockbench web session ready: ${server.url}`);
    console.log(`  browser: ${headless ? "headless" : "headed"} ${session.executablePath || "Playwright bundled Chromium"}`);
    console.log(`  output: ${outputDir}`);
    console.log(`  initial screenshot: ${screenshot}`);
    console.log(`  browser log: ${path.join(outputDir, "browser.log")}`);
    console.log("Press Ctrl+C to close the browser and stop a managed server.");
    await new Promise((resolve) => {
      const stop = () => resolve();
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
  } finally {
    if (session) {
      try {
        await session.context.close();
      } catch {}
      if (opts.keepProfile) log(`[agent-browser] kept Chromium profile: ${session.userDataDir}`);
      else session.cleanupProfile();
    }
    if (server?.child && !opts.keepServer) await stopChild(server.child);
    else if (server?.child && opts.keepServer) {
      server.child.unref();
      log(`[agent-browser] kept managed server pid ${server.child.pid} at ${server.url}`);
    }
  }
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
    return;
  }
  if (opts.help || opts.command === "help") {
    console.log(helpText());
    return;
  }
  switch (opts.command) {
    case "build":
      await commandBuild(opts);
      break;
    case "serve":
      await commandServe(opts);
      break;
    case "stop":
      await commandStop();
      break;
    case "status":
      await commandStatus(opts);
      break;
    case "run":
      await commandRun(opts);
      break;
    case "open":
      await commandOpen(opts);
      break;
    default:
      console.error(`Unknown command: ${opts.command}\n`);
      console.error(helpText());
      process.exitCode = 2;
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.stack || error.message || String(error));
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, helpText, commandRun, commandServe, commandStop };
