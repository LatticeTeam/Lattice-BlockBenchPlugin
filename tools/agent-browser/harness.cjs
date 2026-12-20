/* Playwright harness for the real Blockbench web host with the local plugin loaded. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  repoRoot,
  buildRoot,
  defaultPluginPath,
  resolvePlaywrightPackage,
  resolveChromeExecutable,
} = require("./paths.cjs");

function loadPlaywright(explicit) {
  const pkgDir = resolvePlaywrightPackage(explicit);
  const playwright = require(pkgDir);
  return { playwright, packageDir: pkgDir };
}

async function launchBrowser({ headless = true, viewport, profileRoot, attempt } = {}) {
  const { playwright, packageDir } = loadPlaywright(process.env.PLAYWRIGHT_PATH);
  const baseRoot = profileRoot || path.join(buildRoot, "tmp", "profiles");
  fs.mkdirSync(baseRoot, { recursive: true });
  const userDataDir = fs.mkdtempSync(path.join(baseRoot, "profile-"));
  const executablePath = attempt === "bundled" ? undefined : resolveChromeExecutable();
  const options = {
    headless,
    viewport: viewport || { width: 1440, height: 1000 },
    acceptDownloads: true,
    timeout: 20000,
    args: ["--no-sandbox", "--disable-dev-shm-usage", ...(attempt === "bundled" ? [] : ["--use-angle=metal"])],
    ...(executablePath ? { executablePath } : {}),
  };
  try {
    const context = await playwright.chromium.launchPersistentContext(userDataDir, options);
    return {
      context,
      browser: context.browser(),
      userDataDir,
      packageDir,
      executablePath: executablePath || null,
      cleanupProfile: () => {
        try {
          fs.rmSync(userDataDir, { recursive: true, force: true });
        } catch {}
      },
    };
  } catch (error) {
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {}
    if (!executablePath) {
      const hint =
        "Could not launch a Chromium browser. Install Chrome (or set CHROME_PATH) " +
        "or run `npx playwright install chromium` for the Playwright in PLAYWRIGHT_PATH.";
      throw Error(`${error.message}\n${hint}\nplaywright: ${packageDir}`);
    }
    if (attempt !== "fallback") {
      // Retry without the system Chrome executable using Playwright's managed browser.
      try {
        const fallback = await launchBrowser({ headless, viewport, profileRoot, attempt: "bundled" });
        return {
          ...fallback,
          warning: `Chrome executable failed (${error.message.split("\n")[0]}); using Playwright bundled Chromium.`,
        };
      } catch (fallbackError) {
        throw Error(
          `Failed to launch Chrome at ${executablePath}: ${error.message}\n` +
            `Also failed to launch Playwright bundled Chromium: ${fallbackError.message}\n` +
            `Playwright: ${packageDir}`,
        );
      }
    }
    throw error;
  }
}

function attachDiagnostics(page, { logFile, log = () => {} } = {}) {
  const consoleMessages = [];
  const pageErrors = [];
  let logStream = null;
  if (logFile) {
    fs.mkdirSync(path.dirname(logFile), { recursive: true });
    logStream = fs.createWriteStream(logFile, { flags: "a" });
  }
  const write = (line) => {
    const entry = `${new Date().toISOString()} ${line}`;
    logStream?.write(entry + "\n");
    log(`[browser] ${line}`);
  };
  page.on("console", (message) => {
    const location = message.location();
    const entry = {
      type: message.type(),
      text: message.text(),
      location: location.url
        ? `${location.url}:${location.lineNumber}:${location.columnNumber}`
        : undefined,
    };
    consoleMessages.push(entry);
    write(`[console.${entry.type}] ${entry.text}${entry.location ? ` (${entry.location})` : ""}`);
  });
  page.on("pageerror", (error) => {
    const text = error.stack || error.message || String(error);
    pageErrors.push({ message: error.message, stack: error.stack });
    write(`[pageerror] ${text}`);
  });
  page.on("dialog", async (dialog) => {
    write(`[dialog:${dialog.type()}] ${dialog.message()} -> accept`);
    try {
      await dialog.accept();
    } catch {}
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure();
    write(`[requestfailed] ${request.method()} ${request.url()} ${failure?.errorText || ""}`);
  });
  return {
    consoleMessages,
    pageErrors,
    consoleErrors: () => consoleMessages.filter((m) => m.type === "error"),
    closeLog: () =>
      new Promise((resolve) => {
        if (!logStream) return resolve();
        logStream.end(resolve);
      }),
  };
}

async function waitForBlockbenchReady(page, { timeout = 30000 } = {}) {
  await page.waitForFunction(
    () => typeof Codecs !== "undefined" && typeof Plugin !== "undefined" && typeof Blockbench !== "undefined",
    null,
    { timeout },
  );
  await page.evaluate(async () => {
    if (Plugins.loading_promise) await Plugins.loading_promise;
  });
  await page.waitForFunction(() => document.readyState === "complete" || !!window.Blockbench, null, {
    timeout,
  });
}

async function openBlockbenchPage(context, {
  url,
  viewport,
  logFile,
  log,
  timeout = 30000,
} = {}) {
  const page = await context.newPage();
  if (viewport) await page.setViewportSize(viewport);
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(timeout);
  const diagnostics = attachDiagnostics(page, { logFile, log });
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout });
    if (response && response.status() >= 400) {
      throw Error(`Blockbench web host returned HTTP ${response.status()} for ${url}`);
    }
    await waitForBlockbenchReady(page, { timeout });
  } catch (error) {
    await diagnostics.closeLog();
    throw Error(
      `Failed to open Blockbench web host at ${url}: ${error.message}\n` +
        `Page errors: ${diagnostics.pageErrors.map((e) => e.message).join("; ") || "none"}`,
    );
  }
  return { page, diagnostics };
}

async function loadPlugin(page, {
  pluginPath = defaultPluginPath,
  pluginId = "lattice_model_components",
  diagnostics,
  expectGlobal = pluginId === "lattice_model_components" ? "LatticeModelComponents" : null,
} = {}) {
  const resolved = path.resolve(pluginPath);
  if (!fs.existsSync(resolved)) throw Error(`Plugin file not found: ${resolved}`);
  const content = fs.readFileSync(resolved, "utf8");
  const beforeErrors = diagnostics ? diagnostics.consoleErrors().length : 0;
  const beforePageErrors = diagnostics ? diagnostics.pageErrors.length : 0;
  await page.evaluate(
    async ({ content, pluginId }) => {
      const captured = [];
      const originalError = console.error;
      console.error = (...args) => {
        try {
          captured.push(
            args
              .map((arg) => (arg && arg.stack ? arg.stack : arg instanceof Error ? arg.message : String(arg)))
              .join(" "),
          );
        } catch {}
        return originalError.apply(console, args);
      };
      try {
        const file = { path: `${pluginId}.js`, name: `${pluginId}.js`, content };
        await new Plugin().loadFromFile(file, true);
      } finally {
        console.error = originalError;
      }
      window.__agentBrowserPluginErrors = captured;
    },
    { content, pluginId },
  );
  const hookErrors = await page.evaluate(() => window.__agentBrowserPluginErrors || []);
  await page.waitForFunction(
    ({ pluginId, expectGlobal }) => {
      const plugin = (typeof Plugins !== "undefined" && Plugins.registered && Plugins.registered[pluginId]) ||
        (typeof Plugins !== "undefined" && Plugins.all && Plugins.all.find((p) => p.id === pluginId));
      const loaded = !!plugin && plugin.installed !== false;
      return loaded && (!expectGlobal || typeof window[expectGlobal] !== "undefined");
    },
    { pluginId, expectGlobal },
    { timeout: 10000 },
  ).catch(() => {});
  const state = await page.evaluate(
    ({ pluginId, expectGlobal }) => {
      const plugin =
        (Plugins.registered && Plugins.registered[pluginId]) ||
        (Plugins.all && Plugins.all.find((p) => p.id === pluginId));
      return {
        registered: !!plugin,
        installed: !!plugin && plugin.installed !== false,
        disabled: !!plugin && !!plugin.disabled,
        globalPresent: !expectGlobal || typeof window[expectGlobal] !== "undefined",
      };
    },
    { pluginId, expectGlobal },
  );
  const newConsoleErrors = diagnostics ? diagnostics.consoleErrors().slice(beforeErrors) : [];
  const newPageErrors = diagnostics ? diagnostics.pageErrors.slice(beforePageErrors) : [];
  // #runCode catches plugin errors and reports them through console.error; capture only those
  // explicit JS calls. Browser-generated noise (analytics CORS, service worker 404) is not
  // routed through console.error and is kept in diagnostics only.
  const pluginErrors = hookErrors;
  if (!state.registered || !state.installed || !state.globalPresent || newPageErrors.length || pluginErrors.length) {
    const details = [
      !state.registered ? "plugin was not registered" : null,
      !state.installed ? "plugin is not marked installed" : null,
      !state.globalPresent ? `expected window.${expectGlobal} after onload` : null,
      ...newPageErrors.map((e) => `pageerror: ${e.message}`),
      ...pluginErrors.map((e) => `console.error: ${e}`),
      ...(pluginErrors.length || newPageErrors.length
        ? []
        : newConsoleErrors.map((e) => `console.error: ${e.text}`)),
    ].filter(Boolean);
    throw Error(`Failed to load plugin ${pluginId} from ${resolved}:\n  - ${details.join("\n  - ")}`);
  }
  return { pluginPath: resolved, pluginId, state };
}

function createContextExtras({ page, outputDir, diagnostics, log = () => {}, artifacts }) {
  const shot = async (name, options = {}) => {
    const safe = String(name).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "screenshot";
    const filename = safe.endsWith(".png") ? safe : `${safe}.png`;
    const file = path.join(outputDir, filename);
    fs.mkdirSync(outputDir, { recursive: true });
    await page.screenshot({ path: file, ...options });
    artifacts.push(file);
    return file;
  };
  const writeFile = (name, content) => {
    const file = path.join(outputDir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
    artifacts.push(file);
    return file;
  };
  const writeJson = (name, value) => writeFile(name, JSON.stringify(value, null, 2) + "\n");
  return {
    shot,
    writeFile,
    writeJson,
    log,
    diagnostics,
    errors: diagnostics.pageErrors,
    consoleMessages: diagnostics.consoleMessages,
    consoleErrors: diagnostics.consoleErrors,
  };
}

module.exports = {
  loadPlaywright,
  launchBrowser,
  attachDiagnostics,
  waitForBlockbenchReady,
  openBlockbenchPage,
  loadPlugin,
  createContextExtras,
};
