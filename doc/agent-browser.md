# Agent 浏览器工作流

`tools/agent-browser.cjs` 让 agent 一条命令完成：准备并启动**网页版 Blockbench**（本地静态服务）→ 启动 Playwright 浏览器 → 自动加载当前工作区的 `lattice_model_components.js` → 运行自定义 Playwright 脚本（真实点击、输入、`page.evaluate`、截图、收集 console/pageerror）→ 清理浏览器、临时 profile 和临时服务。

默认不依赖任何本机 Blockbench 路径：首次使用会从官方仓库 `https://github.com/JannisX11/blockbench.git` 浅克隆 tag `v5.2.4` 到 `build/agent-browser/blockbench-src`（需要 `git` 与网络），再把源码复制到 `build/agent-browser/blockbench-web` 并运行 `npm ci --ignore-scripts` + `node build.js --target=web`。克隆与 web 构建按 ref 和 commit 缓存并自动复用，`.agent-build.json` 记录来源类型、URL、ref 与 commit（旧格式缓存会自动失效重建）；`--rebuild` 可强制重建。

## 快速开始

```sh
# 1. 跑仓库自带的真实 UI 示例（headless）
npm run agent:browser:example
# 等价于
node tools/agent-browser.cjs run tools/examples/lattice-panel-smoke.cjs

# 2. 有头模式查看真实浏览器
node tools/agent-browser.cjs run tools/examples/lattice-panel-smoke.cjs --headed

# 3. 启动常驻 web 服务，供多次脚本或现有 host 测试复用
npm run agent:browser:serve
BLOCKBENCH_URL=http://127.0.0.1:8794 NODE_PATH=/path/to/playwright/node_modules npm run test:host
npm run agent:browser:stop

# 4. 交互式打开浏览器并保持会话，Ctrl+C 关闭
node tools/agent-browser.cjs open
```

工具自带的单元测试（不启动浏览器）：

```sh
npm run test:agent-browser
```

## 前置条件与解析顺序

| 依赖 | 默认 / 解析顺序 | 覆盖方式 |
|---|---|---|
| Node.js | >= 20（使用内置 `fetch`、`fs.cpSync`） | — |
| Blockbench 源码 | 默认浅克隆官方仓库 `https://github.com/JannisX11/blockbench.git` 的 tag `v5.2.4` 到 `build/agent-browser/blockbench-src` | `BLOCKBENCH_SRC=/path/to/Blockbench` 或 `--source`（已有 checkout，跳过 clone）；`BLOCKBENCH_REPO_URL`/`--repo`（镜像）；`BLOCKBENCH_REF`/`BLOCKBENCH_VERSION`/`--ref`（tag/ref） |
| 已构建 web 目录 | 无（使用缓存构建 `build/agent-browser/blockbench-web`） | `BLOCKBENCH_WEB_DIR=/path/to/web` 或 `--web`（需含 `index.html` 与 `dist/bundle.js`，跳过构建） |
| 现有 web 服务 | 无 | `BLOCKBENCH_URL=http://127.0.0.1:8794/` 或 `--url`（跳过构建与本地服务；不可达时直接报错） |
| Playwright | `PLAYWRIGHT_PATH` → `PLAYWRIGHT_NODE_PATH` → 当前仓库 `node_modules` → 常见全局路径 → `~/.npm/_npx/*/node_modules/playwright` | `PLAYWRIGHT_PATH=/path/to/node_modules` 或 `--playwright` |
| 浏览器 | `CHROME_PATH` → `/Applications/Google Chrome.app/...` → Playwright 自带 Chromium | `CHROME_PATH=/path/to/chrome` |

- 首次克隆/构建需要 `git` 与网络：`git clone --depth 1 --branch <ref> --single-branch` 下载官方源码，随后 `npm ci --ignore-scripts` 安装构建依赖（跳过 electron 二进制下载）。网络失败会输出 git 错误、URL/ref 与重试/`BLOCKBENCH_SRC` 提示。
- 已有克隆会校验本地 ref 对应 commit 是否与当前 `HEAD` 一致，一致则离线复用；切换 `--ref` 时用浅 fetch 更新。`BLOCKBENCH_SRC` 指向的本地源码优先于 clone。
- 缓存根目录可用 `AGENT_BROWSER_BUILD` 覆盖（例如隔离验证时设为其他目录）；`build/agent-browser/` 已在 `.gitignore` 中显式忽略，克隆源码、web 构建、日志、临时 profile 与运行产物都不会入库。
- 浏览器优先使用系统 Chrome；如果启动失败会自动回退到 Playwright 自带 Chromium，两者都失败会给出明确安装提示。
- 如果默认端口 `8794` 已被非 Blockbench 服务占用，会自动改用后续空闲端口；如果已经是 Blockbench 服务则直接复用。

## 命令

```sh
node tools/agent-browser.cjs <command> [options]
```

| 命令 | 作用 |
|---|---|
| `run <script.cjs>` | 启动/复用服务与浏览器、加载插件、执行脚本，写报告，结束后清理 |
| `open` | 打开可见浏览器（`--headless` 可改无头）并保持会话，直到 Ctrl+C |
| `serve` | 常驻启动本地 web 服务，状态记录在 `build/agent-browser/runtime/server.json` |
| `stop` | 停止 `serve` 启动的服务并清理状态文件 |
| `build` | clone/fetch Blockbench 源码并准备/缓存 web 构建（`--rebuild` 强制重建；`--repo`/`--ref`/`--source` 可覆盖来源） |
| `status` | 显示 Blockbench 仓库/ref、clone 缓存、web 构建标识、常驻服务、Playwright 与浏览器解析结果 |
| `help` | 显示全部参数 |

常用选项（`--help` 有完整列表）：`--headed`、`--url`、`--port`、`--plugin`、`--no-plugin`、`--out`、`--viewport WxH`、`--timeout ms`、`--source`、`--repo`、`--ref`、`--web`、`--rebuild`、`--keep-server`、`--keep-profile`、`--allow-page-errors`、`--fail-on-console-error`。

`run` 默认行为：
- headless 浏览器；`--headed` 或 `AGENT_BROWSER_HEADED=1` 改为有头。
- 自动加载 `<repo>/lattice_model_components.js`（`--plugin` 可换文件，`--no-plugin` 跳过）。
- 等 Blockbench 就绪、等待 `Plugins.loading_promise`、自动接受确认对话框。
- 页面出现未捕获 `pageerror` 默认判定失败；`console.error` 只记录（`--fail-on-console-error` 可改为失败）。网页 Blockbench 自身的 analytics CORS / service worker 404 噪声不会导致插件加载误报。
- 插件加载失败（语法错误、onload 抛错、未注册全局对象）会打印具体 `console.error`/缺失项并以非零退出码结束。
- `run` 自己启动的临时服务与临时 Chromium profile 在结束时清理；`serve` 的常驻服务会被复用且不会被 `run` 停掉。

## 自定义测试脚本

脚本是 CommonJS（或 `.mjs`），导出 `async (ctx) => result`；返回值写入 `report.json` 的 `scriptResult`。

```js
// my-test.cjs — node tools/agent-browser.cjs run my-test.cjs
const assert = require("node:assert/strict");

module.exports = async ({ page, shot, writeJson, log }) => {
  log("open a project and check the plugin panel");
  await page.evaluate(() => {
    newProject(Formats.bedrock);
    const bone = new Group({ name: "tip", origin: [0, 8, 0] }).init();
    new Cube({ from: [-1, 0, -1], to: [1, 8, 1], origin: [0, 0, 0] }).addTo(bone).init();
    bone.select();
  });
  await page.locator("#mode_selector li").filter({ hasText: "IK 配置模式" }).click();
  await page.locator("#panel_lattice_model_components").waitFor({ state: "visible" });
  assert.match(await page.locator("#panel_lattice_model_components").innerText(), /IK 预览/);
  const image = await shot("panel"); // → <outputDir>/panel.png
  writeJson("extra.json", { image });
  return { ok: true };
};
```

`ctx` 提供：

| 字段 | 说明 |
|---|---|
| `page` / `context` / `browser` | Playwright 页面、上下文、浏览器（可执行任意 Playwright API） |
| `url` | 当前 Blockbench 网页地址 |
| `pluginPath` | 已加载插件路径（`--no-plugin` 时为 `null`） |
| `shot(name, options?)` | 截图到 `outputDir/<name>.png`，返回绝对路径并自动记入 artifacts |
| `writeFile(name, content)` / `writeJson(name, value)` | 写产物到 `outputDir` 并记入 artifacts |
| `log(message)` | 同时输出到终端和 `run.log` |
| `diagnostics` / `errors` / `consoleMessages` / `consoleErrors` | 页面诊断对象与实时数组 |
| `reloadPlugin()` | 在当前页面重新加载插件文件 |
| `waitForBlockbenchReady()` | 再次等待 Blockbench 就绪 |
| `allowPageErrors` / `failOnConsoleError` | 脚本内临时修改是否因 pageerror / console.error 失败 |

可通过 `page.evaluate` 调用插件暴露的 `window.LatticeModelComponents`、Blockbench 的 `Codecs`/`Formats`/`Group`/`Cube`/`BarItems`/`Dialog` 等，也可以像真实用户一样用 Playwright 点击面板、切换模式、填表单、上传/打开模型文件、拖拽、截图。参考完整示例：`tools/examples/lattice-panel-smoke.cjs`。

## 产物与失败定位

默认输出目录：`build/agent-browser/runs/<UTC时间>-<脚本名>/`（`--out` 可覆盖；已被 `.gitignore` 忽略）。

```
build/agent-browser/
├── blockbench-src/          # 官方仓库浅克隆（默认 v5.2.4；git checkout + 缓存）
├── blockbench-web/          # 缓存的官方 web 构建（含依赖、.agent-build.json 与 dist/bundle.js）
├── runtime/
│   ├── server.json          # serve 的 PID/端口/根目录
│   └── server.log           # serve 的服务日志
├── logs/                    # 独立服务日志（如存在）
├── tmp/profiles/            # 每次运行的临时 Chromium profile（结束时删除）
└── runs/
    └── <time>-<script>/
        ├── report.json      # ok、脚本返回值、pageErrors、consoleErrors、artifacts、耗时
        ├── run.log          # 工具与脚本日志
        ├── browser.log      # 浏览器 console/pageerror/dialog/requestfailed
        ├── server.log       # 本次临时 web 服务日志（自动启动时）
        └── *.png / *.json   # 脚本产物（如 panel-ik.png、panel-physics.png）
```

- 失败时 `report.json` 仍会写出，终端会打印 `FAILED:`、页面错误/console 错误、report 路径与日志路径，进程以退出码 1 结束。
- web 服务启动失败会附带 `server.log` 末尾内容；插件加载失败会列出缺失的注册/全局对象及捕获到的插件错误；浏览器启动失败会说明 Playwright 与 Chrome 路径。
- `node tools/agent-browser.cjs status` 可快速确认 Blockbench 仓库/ref、clone 缓存、web 构建标识、常驻服务、Playwright 与 Chrome 的解析状态。
- `.agent-build.json` 记录 `{version, source, sourceKind, sourceUrl, ref, requestedRef, revision, builtAt}`；来源类型/URL/ref/commit 任一变化或旧版缓存缺少标识时都会重新构建。
