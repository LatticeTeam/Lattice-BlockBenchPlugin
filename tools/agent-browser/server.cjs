/* Minimal static file server for a built Blockbench web directory. */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".glsl": "text/plain; charset=utf-8",
};

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    if (eq >= 0) args[arg.slice(2, eq)] = arg.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith("--"))
      args[arg.slice(2)] = argv[++i];
    else args[arg.slice(2)] = true;
  }
  return args;
}

function createStaticServer(root) {
  const rootDir = path.resolve(root);
  return http.createServer((req, res) => {
    const method = req.method || "GET";
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "content-type": "text/plain" });
      res.end("Method Not Allowed");
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("Bad Request");
      return;
    }
    const relative = pathname.replace(/^\/+/, "");
    let filePath = path.resolve(rootDir, relative || "index.html");
    if (filePath !== rootDir && !filePath.startsWith(rootDir + path.sep)) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Forbidden");
      return;
    }
    try {
      let stat = fs.statSync(filePath);
      if (stat.isDirectory()) {
        filePath = path.join(filePath, "index.html");
        stat = fs.statSync(filePath);
      }
      const headers = {
        "content-type": MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream",
        "content-length": stat.size,
        "cache-control": "no-store",
      };
      res.writeHead(200, headers);
      if (method === "HEAD") {
        res.end();
        return;
      }
      fs.createReadStream(filePath)
        .on("error", () => {
          res.destroy();
        })
        .pipe(res);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Not Found: ${pathname}`);
    }
  });
}

if (require.main === module) {
  const args = parseArgs(process.argv.slice(2));
  const root = path.resolve(args.root || ".");
  const host = args.host || "127.0.0.1";
  const port = Number(args.port || 8794);
  if (!fs.existsSync(path.join(root, "index.html"))) {
    console.error(`[blockbench-web] missing index.html in ${root}`);
    process.exit(1);
  }
  const server = createStaticServer(root);
  server.on("error", (error) => {
    console.error(`[blockbench-web] ${error.code || "error"}: ${error.message}`);
    process.exit(1);
  });
  server.listen(port, host, () => {
    const address = server.address();
    console.log(`[blockbench-web] listening http://${host}:${address.port}/ root=${root}`);
  });
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

module.exports = { createStaticServer, parseArgs };
