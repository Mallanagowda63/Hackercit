import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { spawn } from "node:child_process";
import Babel from "@babel/standalone";

const host = process.env.HOST || "0.0.0.0";
const port = Number(process.env.PORT || 3000);
const rootDir = process.cwd();
const backendPort = process.env.BACKEND_PORT || "4000";
const defaultBackendProxyBase = `http://127.0.0.1:${backendPort}`;
const backendProxyBase = (process.env.BACKEND_API_PROXY_URL || defaultBackendProxyBase).replace(/\/+$/, "");
const shouldStartBackend = process.env.START_BACKEND !== "false" && backendProxyBase === defaultBackendProxyBase;
let backendProcess = null;

// The only files served from the project folder, by URL path. Nothing else in it
// (backend/.env, source code, logs) is ever sent to a browser.
const PUBLIC_FILES = new Map([
  ["/index.html", "index.html"],
  ["/favicon.svg", "favicon.svg"],
  ["/scholarlogic-logo.png", "scholarlogic-logo.png"],
  ["/web-runtime.js", "web-runtime.cjs"],
  ["/web-presets.js", "web-presets.cjs"],
  ["/data-tools.js", "data-tools.cjs"],
  ["/data-presets.js", "data-presets.cjs"],
  // SQLite for running students' SQL in the browser (loaded only when a SQL screen opens).
  ["/vendor/sql-wasm.js", "node_modules/sql.js/dist/sql-wasm.js"],
  ["/vendor/sql-wasm.wasm", "node_modules/sql.js/dist/sql-wasm.wasm"],
]);

const contentTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".jsx": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".pdf": "application/pdf",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".wasm": "application/wasm",
};

// The app is written in JSX. Compile it once here (and again only when the file changes)
// so students' browsers don't download Babel and compile ~460 KB on every page load.
const APP_SOURCE_PATH = join(rootDir, "hacker.jsx");
let compiledApp = { mtimeMs: -1, code: "" };

function getCompiledApp() {
  const { mtimeMs } = statSync(APP_SOURCE_PATH);
  if (mtimeMs !== compiledApp.mtimeMs) {
    const source = readFileSync(APP_SOURCE_PATH, "utf8");
    const { code } = Babel.transform(source, {
      presets: [[Babel.availablePresets.react, { runtime: "classic" }]],
      filename: "hacker.jsx",
    });
    compiledApp = { mtimeMs, code };
  }
  return compiledApp.code;
}

function sendJson(res, statusCode, payload) {
  if (res.headersSent) return;
  res.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function startBackendServer() {
  if (!shouldStartBackend) return;

  backendProcess = spawn(process.execPath, ["src/index.js"], {
    cwd: join(rootDir, "backend"),
    env: {
      ...process.env,
      PORT: backendPort,
    },
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });

  backendProcess.on("exit", (code, signal) => {
    if (code === 0 || signal) return;
    console.error(`Backend process exited with code ${code}. Database API routes will be unavailable until it is restarted.`);
  });
}

function stopBackendServer() {
  if (backendProcess && !backendProcess.killed) {
    backendProcess.kill();
  }
}

function readRequestBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = "";

    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > limit) {
        reject(new Error("Request body is too large."));
        req.destroy();
      }
    });

    req.on("end", () => {
      resolve(body);
    });

    req.on("error", reject);
  });
}

function buildProxyHeaders(req, hasBody) {
  const headers = {};

  Object.entries(req.headers || {}).forEach(([key, value]) => {
    if (!value) return;

    const loweredKey = key.toLowerCase();
    if (loweredKey === "host" || loweredKey === "connection" || loweredKey === "content-length") {
      return;
    }

    headers[key] = Array.isArray(value) ? value.join(", ") : value;
  });

  if (hasBody && !headers["Content-Type"] && !headers["content-type"]) {
    headers["Content-Type"] = "application/json";
  }

  return headers;
}

async function proxyBackendRequest(req, res, requestUrl) {
  const method = req.method || "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  const targetUrl = new URL(`${requestUrl.pathname}${requestUrl.search}`, `${backendProxyBase}/`).toString();

  try {
    const upstreamResponse = await fetch(targetUrl, {
      method,
      headers: buildProxyHeaders(req, hasBody),
      body: hasBody ? await readRequestBody(req, 5 * 1024 * 1024) : undefined,
      redirect: "manual",
    });

    const responseBody = Buffer.from(await upstreamResponse.arrayBuffer());
    const responseHeaders = {};

    upstreamResponse.headers.forEach((value, key) => {
      const loweredKey = key.toLowerCase();
      if (loweredKey === "connection" || loweredKey === "content-encoding" || loweredKey === "transfer-encoding") {
        return;
      }

      responseHeaders[key] = value;
    });

    if (!res.headersSent) {
      res.writeHead(upstreamResponse.status, responseHeaders);
      res.end(responseBody);
    }
  } catch (error) {
    const isProduction = process.env.NODE_ENV === "production";
    const userMessage = isProduction
      ? "Unable to connect to the exam server. Please try again in a moment."
      : "Unable to connect to the local backend server. Please verify the backend process is running.";

    sendJson(res, 502, {
      error: userMessage,
      ...(isProduction ? {} : { detail: error.message, backendProxyBase }),
    });
  }
}

startBackendServer();
try {
  getCompiledApp();
} catch (err) {
  console.error("Failed to compile hacker.jsx at startup:", err?.message || err);
}
process.on("SIGINT", () => {
  stopBackendServer();
  process.exit(0);
});
process.on("SIGTERM", () => {
  stopBackendServer();
  process.exit(0);
});

process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception in server process:", err);
});

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection in server process:", reason);
});

createServer(async (req, res) => {
  // Security headers: other sites cannot show this app inside a frame (clickjacking), browsers do
  // not guess file types, and full addresses are not leaked to other sites.
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "SAMEORIGIN");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  if (String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  req.on("error", (err) => {
    console.error("Request socket error:", err?.message || err);
  });
  res.on("error", (err) => {
    console.error("Response socket error:", err?.message || err);
  });

  const requestUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = requestUrl.pathname;

  if (req.method === "GET" && pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      service: "devorbit",
      executionProvider: "Judge0",
      judge0Url: (process.env.JUDGE0_URL || (process.env.JUDGE0_RAPIDAPI_KEY ? `https://${process.env.JUDGE0_RAPIDAPI_HOST || "judge0-ce.p.rapidapi.com"}` : "https://ce.judge0.com")).replace(/\/+$/, ""),
      host,
      port,
    });
    return;
  }

  if (pathname === "/run") {
    const proxyUrl = new URL(requestUrl.toString());
    proxyUrl.pathname = "/api/run";
    await proxyBackendRequest(req, res, proxyUrl);
    return;
  }

  if (pathname === "/app.js") {
    try {
      const code = getCompiledApp();
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache" });
      res.end(code);
    } catch (err) {
      console.error("Failed to compile hacker.jsx:", err?.message || err);
      res.writeHead(500, { "Content-Type": "text/javascript; charset=utf-8" });
      res.end(`document.body.innerHTML = ${JSON.stringify(`<pre style="color:#f87171;padding:24px">App failed to compile:\n${String(err?.message || err)}</pre>`)};`);
    }
    return;
  }

  if (pathname.startsWith("/vendor/")) {
    let vendorPath = "";
    if (pathname === "/vendor/react.js") {
      vendorPath = join(rootDir, "node_modules/react/umd/react.production.min.js");
    } else if (pathname === "/vendor/react-dom.js") {
      vendorPath = join(rootDir, "node_modules/react-dom/umd/react-dom.production.min.js");
    } else if (pathname === "/vendor/babel.js") {
      vendorPath = join(rootDir, "node_modules/@babel/standalone/babel.min.js");
    }

    if (vendorPath && existsSync(vendorPath)) {
      res.writeHead(200, { "Content-Type": "text/javascript; charset=utf-8" });
      const stream = createReadStream(vendorPath);
      stream.on("error", () => {
        if (!res.headersSent) sendJson(res, 500, { error: "Failed to read vendor script" });
      });
      stream.pipe(res);
      return;
    }
  }

  if (pathname.startsWith("/api/")) {
    await proxyBackendRequest(req, res, requestUrl);
    return;
  }

  // Only listed public files are served. Page routes without an extension (/admin, /test/<id>,
  // /code) get the app; any other path with an extension is a 404.
  const reqPath = pathname === "/" ? "/index.html" : pathname || "/index.html";
  let filePath;
  if (PUBLIC_FILES.has(reqPath)) {
    filePath = join(rootDir, PUBLIC_FILES.get(reqPath));
  } else if (!extname(reqPath)) {
    filePath = join(rootDir, "index.html");
  } else {
    if (!res.headersSent) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
    return;
  }
  if (!existsSync(filePath)) {
    if (!res.headersSent) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    }
    return;
  }

  const contentType = contentTypes[extname(filePath)] || "application/octet-stream";
  if (!res.headersSent) {
    res.writeHead(200, { "Content-Type": contentType });
  }
  const fileStream = createReadStream(filePath);
  fileStream.on("error", (err) => {
    console.error("File stream error:", err?.message || err);
    if (!res.headersSent) {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Server Error");
    }
  });
  res.on("error", () => {
    fileStream.destroy();
  });
  fileStream.pipe(res);
}).listen(port, host, () => {
  const displayHost = host === "0.0.0.0" ? "127.0.0.1" : host;
  console.log(`DevOrbit is running at http://${displayHost}:${port}`);
});
