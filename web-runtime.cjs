/*
 * DevOrbit web projects: the code that runs a student's HTML / CSS / JS project and its
 * Express-style server.js. The same file is used by the browser preview (loaded as
 * /web-runtime.js, sets window.DevOrbitWeb) and by the server's automatic checker
 * (require()d from backend/src/lib/webGrader.js), so a project behaves the same in both.
 *
 * A project is a list of files: [{ name: "index.html", code: "..." }, ...].
 *  - Pages are .html files. <link href="x.css"> and <script src="x.js"> pointing at project
 *    files are inlined when the page is built.
 *  - server.js (or server/index.js, backend/server.js...) is the backend. It runs in its own
 *    sandbox with a small Express-compatible `express` module and keeps its state while the
 *    student moves between pages, like a real server.
 *  - fetch("/api/...") (or http://localhost:3000/api/...) from a page goes to that server.
 *  - Moving between pages (links, form actions, location.href = "x.html") loads the other page;
 *    localStorage / sessionStorage carry over.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DevOrbitWeb = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var MAX_FILES = 40;
  var MAX_FILE_CHARS = 200000;
  var SERVER_ENTRIES = ["server.js", "server/index.js", "server/server.js", "backend/server.js", "backend/index.js"];

  function normalizeFiles(files) {
    var list = Array.isArray(files) ? files : [];
    var seen = {};
    var out = [];
    for (var i = 0; i < list.length && out.length < MAX_FILES; i += 1) {
      var item = list[i] || {};
      var name = String(item.name || "").trim().replace(/\\/g, "/").replace(/^\.?\/+/, "");
      if (!name || name.length > 120 || /(^|\/)\.\.(\/|$)/.test(name)) continue;
      var key = name.toLowerCase();
      if (seen[key]) continue;
      seen[key] = true;
      out.push({ name: name, code: String(item.code == null ? "" : item.code).slice(0, MAX_FILE_CHARS) });
    }
    return out;
  }

  function findFile(files, name) {
    var key = String(name || "").replace(/^\.?\/+/, "").toLowerCase();
    for (var i = 0; i < files.length; i += 1) if (files[i].name.toLowerCase() === key) return files[i];
    return null;
  }

  function serverEntry(files) {
    for (var i = 0; i < SERVER_ENTRIES.length; i += 1) {
      var file = findFile(files, SERVER_ENTRIES[i]);
      if (file) return file.name;
    }
    return null;
  }

  function pageNames(files) {
    return files.filter(function (file) { return /\.html?$/i.test(file.name); }).map(function (file) { return file.name; });
  }

  // Inline <script> text must not close its own tag early.
  function scriptSafe(text) {
    return String(text).replace(/<\/script/gi, "<\\/script").replace(/<!--/g, "<\\!--");
  }

  function jsonForScript(value) {
    var backslash = String.fromCharCode(92);
    return JSON.stringify(value)
      .replace(/</g, backslash + "u003c")
      .replace(new RegExp(String.fromCharCode(0x2028), "g"), backslash + "u2028")
      .replace(new RegExp(String.fromCharCode(0x2029), "g"), backslash + "u2029");
  }

  // `location.href = "x.html"` cannot be caught in a sandbox, so page code reads and writes
  // location through a stand-in that knows the project's pages.
  function rewriteLocation(code) {
    return String(code).replace(/\b(window\s*\.\s*|document\s*\.\s*)?location\b(?=\s*(\.|=[^=]))/g, function (match, owner, next, offset, text) {
      var before = text.slice(Math.max(0, offset - 1), offset);
      if (/[\w$.]/.test(before)) return match;
      // `location = "x.html"` navigates; it must not replace the stand-in object.
      return next === "." ? "__devorbitLocation" : "__devorbitLocation.href";
    });
  }

  function rewriteHtmlScripts(html) {
    var out = String(html).replace(/(<script\b(?![^>]*\bsrc\s*=)[^>]*>)([\s\S]*?)(<\/script>)/gi, function (all, open, body, close) {
      var type = ((open.match(/\stype\s*=\s*["']?([^"'\s>]+)/i) || [])[1] || "").toLowerCase();
      if (type && ["text/javascript", "application/javascript", "module"].indexOf(type) < 0) return all;
      return open.replace(/\stype\s*=\s*["']?module["']?/i, "") + scriptSafe(rewriteLocation(body)) + close;
    });
    out = out.replace(/(\son[a-z]+\s*=\s*)(["'])([\s\S]*?)\2/gi, function (all, attr, quote, body) {
      return attr + quote + rewriteLocation(body) + quote;
    });
    return out;
  }

  // Builds the full HTML document for one page of the project.
  // options: { query, hash, storage: { local, session }, allowNetwork }
  function buildPage(rawFiles, pageName, options) {
    var files = normalizeFiles(rawFiles);
    var opts = options || {};
    var page = findFile(files, pageName || "index.html") || findFile(files, "index.html") || files.filter(function (f) { return /\.html?$/i.test(f.name); })[0];
    var html = page ? page.code : "<!doctype html><html><body><p>Add an index.html file to see your page.</p></body></html>";
    var current = page ? page.name : "index.html";
    var server = serverEntry(files);

    html = html.replace(/<link\b[^>]*>/gi, function (tag) {
      if (!/rel\s*=\s*["']?stylesheet/i.test(tag)) return tag;
      var href = (tag.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1];
      var file = href && findFile(files, href.split(/[?#]/)[0]);
      if (!file) return tag;
      return '<style data-devorbit-file="' + file.name + '">' + file.code.replace(/<\/style/gi, "<\\/style") + "</style>";
    });

    html = html.replace(/<script\b([^>]*)\bsrc\s*=\s*["']([^"']+)["']([^>]*)>\s*<\/script>/gi, function (tag, before, src, after) {
      var file = findFile(files, src.split(/[?#]/)[0]);
      if (!file) return tag;
      if (server && file.name.toLowerCase() === server.toLowerCase()) {
        return "<!-- " + file.name + " is your server: it runs on the server, not in the page. -->";
      }
      var attrs = (before + after).replace(/\stype\s*=\s*["']?module["']?/i, "").replace(/\s(defer|async)\b/gi, "");
      var isDeferred = /\b(defer)\b/i.test(before + after) || /type\s*=\s*["']?module/i.test(before + after);
      var body = scriptSafe(rewriteLocation(file.code));
      if (isDeferred) body = "document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', function(){\n" + body + "\n}) : (function(){\n" + body + "\n})();";
      return "<script" + attrs + ' data-devorbit-file="' + file.name + '">' + body + "</script>";
    });

    html = rewriteHtmlScripts(html);

    var config = {
      page: current,
      pages: pageNames(files),
      query: opts.query || "",
      hash: opts.hash || "",
      storage: opts.storage || { local: {}, session: {} },
      hasServer: Boolean(server),
      allowNetwork: opts.allowNetwork !== false,
    };
    var boot = "<script>(" + pageRuntime.toString() + ")(" + jsonForScript(config) + ");</script>";

    if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, function (tag) { return tag + boot; });
    if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, function (tag) { return tag + "<head>" + boot + "</head>"; });
    return "<!doctype html><html><head>" + boot + "</head><body>" + html + "</body></html>";
  }

  // The source the server sandbox runs. `serverRuntime(config)` returns { handle(request) }.
  function serverSource(rawFiles) {
    var files = normalizeFiles(rawFiles);
    var entry = serverEntry(files);
    var config = {
      entry: entry,
      files: files.filter(function (f) { return /\.(js|json)$/i.test(f.name); }),
    };
    return "(" + serverRuntime.toString() + ")(" + jsonForScript(config) + ")";
  }

  // HTML for the browser's hidden server frame: runs the server and answers the host's messages.
  function buildServerDocument(rawFiles) {
    var listener = "(" + function () {
      var server = window.__devorbitServer;
      window.addEventListener("message", function (event) {
        var data = event.data;
        if (!data || data.__devorbit !== true || data.kind !== "server-request") return;
        server.handle(data.request).then(function (response) {
          event.source.postMessage({ __devorbit: true, kind: "server-response", id: data.id, response: response }, "*");
        });
      });
      parent.postMessage({ __devorbit: true, kind: "server-ready", error: server.startError || null }, "*");
    }.toString() + ")();";
    return "<!doctype html><html><head><script>" + scriptSafe(serverSource(rawFiles)) + ";\n" + scriptSafe(listener) + "</script></head><body></body></html>";
  }

  /* ───────────────────────── runs inside the server sandbox ───────────────────────── */
  function serverRuntime(config) {
    var host = window.__devorbitHost || null;
    function send(level, text) {
      if (host && host.log) host.log("server", level, text);
      else if (window.parent && window.parent !== window) window.parent.postMessage({ __devorbit: true, kind: "console", source: "server", level: level, text: text }, "*");
    }
    function show(value) {
      if (typeof value === "string") return value;
      if (value instanceof Error) return value.stack || value.message;
      try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
    }
    var serverConsole = {};
    ["log", "info", "warn", "error", "debug"].forEach(function (level) {
      serverConsole[level] = function () { send(level, Array.prototype.map.call(arguments, show).join(" ")); };
    });
    serverConsole.table = serverConsole.log;

    function compilePath(path, prefix) {
      if (path instanceof RegExp) return { regex: path, keys: [] };
      var keys = [];
      var source = String(path || "/").replace(/\/+$/, "") || "";
      var pattern = source.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\\\(\.\*\\\)|\*/g, "(.*)").replace(/:(\w+)(\?)?/g, function (m, key, optional) {
        keys.push(key);
        return optional ? "([^/]*)?" : "([^/]+)";
      });
      return { regex: new RegExp("^" + pattern + (prefix ? "(?=/|$)" : "/?$"), "i"), keys: keys };
    }

    function createRouter() {
      var stack = [];
      function add(method, path, handlers, isUse) {
        if (typeof path === "function" || (path && path.__isRouter)) { handlers = [path].concat(handlers); path = "/"; }
        handlers.forEach(function (fn) {
          if (Array.isArray(fn)) { fn.forEach(function (inner) { add(method, path, [inner], isUse); }); return; }
          if (typeof fn !== "function") return;
          stack.push({ method: method, path: path, match: compilePath(path, isUse), handler: fn, isUse: isUse });
        });
      }
      var router = function (req, res, next) { router.handle(req, res, next); };
      router.__isRouter = true;
      router.use = function (path) { add(null, path, Array.prototype.slice.call(arguments, 1), true); return router; };
      ["get", "post", "put", "patch", "delete", "all", "options", "head"].forEach(function (method) {
        router[method] = function (path) {
          if (method === "get" && arguments.length === 1 && typeof path === "string" && router.settings) return router.settings[path];
          add(method === "all" ? "*" : method.toUpperCase(), path, Array.prototype.slice.call(arguments, 1), false);
          return router;
        };
      });
      router.route = function (path) {
        var chain = {};
        ["get", "post", "put", "patch", "delete", "all"].forEach(function (method) {
          chain[method] = function () { router[method].apply(router, [path].concat(Array.prototype.slice.call(arguments))); return chain; };
        });
        return chain;
      };
      router.handle = function (req, res, done) {
        var index = 0;
        var basePath = req.path;
        function next(error) {
          if (res.finished) return;
          var layer = stack[index++];
          if (!layer) { req.path = basePath; done(error); return; }
          if (layer.method && layer.method !== "*" && layer.method !== req.method && !(layer.method === "GET" && req.method === "HEAD")) { next(error); return; }
          var found = layer.match.regex.exec(basePath);
          if (!found) { next(error); return; }
          var params = {};
          layer.match.keys.forEach(function (key, i) { if (found[i + 1] !== undefined) params[key] = decodeURIComponent(found[i + 1]); });
          req.params = Object.assign({}, req.params, params);
          var isErrorHandler = layer.handler.length === 4;
          if (Boolean(error) !== isErrorHandler) { next(error); return; }
          if (layer.isUse) {
            var rest = basePath.slice(found[0].length);
            req.path = rest.charAt(0) === "/" ? rest : "/" + rest;
            req.baseUrl = (req.baseUrl || "") + found[0];
          } else {
            req.path = basePath;
          }
          try {
            var result = isErrorHandler ? layer.handler(error, req, res, next) : layer.handler(req, res, next);
            if (result && typeof result.then === "function") result.then(null, function (err) { next(err || new Error("Route failed")); });
          } catch (err) {
            next(err);
          }
        }
        next();
      };
      return router;
    }

    function express() {
      var app = createRouter();
      app.settings = {};
      app.set = function (key, value) { app.settings[key] = value; return app; };
      app.enable = function (key) { app.settings[key] = true; return app; };
      app.disable = function (key) { app.settings[key] = false; return app; };
      app.locals = {};
      app.listen = function () {
        var args = Array.prototype.slice.call(arguments);
        var callback = args.filter(function (arg) { return typeof arg === "function"; })[0];
        var port = typeof args[0] === "number" || typeof args[0] === "string" ? args[0] : 3000;
        window.__devorbitApp = app;
        if (callback) setTimeout(function () { try { callback(); } catch (e) { serverConsole.error(e); } }, 0);
        else send("info", "Server listening on port " + port);
        return { close: function (cb) { if (cb) cb(); }, address: function () { return { port: Number(port) || 3000 }; } };
      };
      apps.push(app);
      return app;
    }
    var passThrough = function () { return function (req, res, next) { next(); }; };
    express.json = passThrough;
    express.urlencoded = passThrough;
    express.text = passThrough;
    express.static = passThrough;
    express.Router = createRouter;
    var apps = [];

    var builtins = {
      express: express,
      cors: passThrough,
      "body-parser": { json: passThrough, urlencoded: passThrough, text: passThrough },
      morgan: passThrough,
      dotenv: { config: function () { return { parsed: {} }; } },
    };
    var fileMap = {};
    (config.files || []).forEach(function (file) { fileMap[file.name.toLowerCase()] = file; });
    var cache = {};

    function resolve(fromName, request) {
      var dir = fromName.indexOf("/") >= 0 ? fromName.slice(0, fromName.lastIndexOf("/") + 1) : "";
      var parts = (dir + request.replace(/^\.\//, "")).split("/");
      var out = [];
      parts.forEach(function (part) { if (part === "..") out.pop(); else if (part && part !== ".") out.push(part); });
      var base = out.join("/");
      var candidates = [base, base + ".js", base + ".json", base + "/index.js"];
      for (var i = 0; i < candidates.length; i += 1) if (fileMap[candidates[i].toLowerCase()]) return fileMap[candidates[i].toLowerCase()];
      return null;
    }

    function load(file) {
      var key = file.name.toLowerCase();
      if (cache[key]) return cache[key].exports;
      var module = { exports: {} };
      cache[key] = module;
      if (/\.json$/i.test(file.name)) { module.exports = JSON.parse(file.code || "null"); return module.exports; }
      var localRequire = function (request) {
        request = String(request || "");
        if (Object.prototype.hasOwnProperty.call(builtins, request)) return builtins[request];
        if (request.charAt(0) === "." || request.charAt(0) === "/") {
          var target = resolve(file.name, request.replace(/^\//, ""));
          if (target) return load(target);
          throw new Error("Cannot find module '" + request + "' in your project");
        }
        throw new Error("Module '" + request + "' is not available here. You can use: express, cors, body-parser, and your own project files.");
      };
      var fn = new Function("require", "module", "exports", "console", "process", "__dirname", "__filename", file.code + "\n//# sourceURL=" + file.name);
      fn(localRequire, module, module.exports, serverConsole, { env: { PORT: "3000", NODE_ENV: "development" }, argv: [], cwd: function () { return "/"; } }, "/", "/" + file.name);
      return module.exports;
    }

    var startError = null;
    if (config.entry) {
      try {
        var entryExports = load(fileMap[config.entry.toLowerCase()]);
        if (!window.__devorbitApp) {
          if (entryExports && entryExports.handle && entryExports.listen) window.__devorbitApp = entryExports;
          else if (apps.length) window.__devorbitApp = apps[0];
        }
      } catch (err) {
        startError = (err && err.message) || String(err);
        serverConsole.error("Server crashed while starting: " + startError);
      }
    }

    function parseBody(request) {
      var body = request.body;
      var type = String((request.headers || {})["content-type"] || "").toLowerCase();
      if (body && typeof body === "object") return body;
      if (typeof body !== "string" || !body) return {};
      if (type.indexOf("json") >= 0 || /^[\[{]/.test(body.trim())) {
        try { return JSON.parse(body); } catch (e) { return body; }
      }
      if (type.indexOf("urlencoded") >= 0) {
        var out = {};
        body.split("&").forEach(function (pair) {
          if (!pair) return;
          var bits = pair.split("=");
          out[decodeURIComponent(bits[0].replace(/\+/g, " "))] = decodeURIComponent((bits[1] || "").replace(/\+/g, " "));
        });
        return out;
      }
      return body;
    }

    function handle(request) {
      return new Promise(function (resolveResponse) {
        var app = window.__devorbitApp;
        var method = String(request.method || "GET").toUpperCase();
        var path = String(request.path || "/");
        if (!config.entry) { resolveResponse({ status: 404, headers: { "content-type": "text/plain" }, body: "This project has no server.js, so " + method + " " + path + " has nothing to answer it." }); return; }
        if (startError) { resolveResponse({ status: 500, headers: { "content-type": "text/plain" }, body: "Your server crashed while starting: " + startError }); return; }
        if (!app) { resolveResponse({ status: 500, headers: { "content-type": "text/plain" }, body: "server.js did not create an Express app (const app = express())." }); return; }

        var headers = {};
        Object.keys(request.headers || {}).forEach(function (key) { headers[key.toLowerCase()] = request.headers[key]; });
        var query = {};
        String(request.query || "").replace(/^\?/, "").split("&").forEach(function (pair) {
          if (!pair) return;
          var bits = pair.split("=");
          query[decodeURIComponent(bits[0].replace(/\+/g, " "))] = decodeURIComponent((bits[1] || "").replace(/\+/g, " "));
        });
        var req = {
          method: method, path: path, url: path + (request.query ? "?" + String(request.query).replace(/^\?/, "") : ""),
          originalUrl: path, baseUrl: "", query: query, params: {}, headers: headers, body: parseBody(request),
          cookies: {}, ip: "127.0.0.1", protocol: "http", hostname: "localhost",
          get: function (name) { return headers[String(name).toLowerCase()]; },
        };
        req.header = req.get;
        var outHeaders = {};
        var finished = false;
        var res = {
          statusCode: 200, locals: {}, headersSent: false, finished: false,
          status: function (code) { res.statusCode = Number(code) || 200; return res; },
          set: function (name, value) {
            if (typeof name === "object") Object.keys(name).forEach(function (k) { outHeaders[k.toLowerCase()] = String(name[k]); });
            else outHeaders[String(name).toLowerCase()] = String(value);
            return res;
          },
          get: function (name) { return outHeaders[String(name).toLowerCase()]; },
          type: function (value) { outHeaders["content-type"] = value === "json" ? "application/json" : value === "html" ? "text/html" : String(value); return res; },
          cookie: function () { return res; },
          clearCookie: function () { return res; },
          json: function (value) {
            if (!outHeaders["content-type"]) outHeaders["content-type"] = "application/json";
            return finish(value === undefined ? "" : JSON.stringify(value));
          },
          send: function (value) {
            if (value !== null && typeof value === "object") return res.json(value);
            if (typeof value === "number") { res.statusCode = value; return finish(""); }
            if (!outHeaders["content-type"]) outHeaders["content-type"] = /^\s*</.test(String(value)) ? "text/html" : "text/plain";
            return finish(value === undefined ? "" : String(value));
          },
          sendStatus: function (code) { res.statusCode = code; return finish(String(code)); },
          end: function (value) { return finish(value === undefined ? "" : String(value)); },
          redirect: function (a, b) {
            var code = typeof a === "number" ? a : 302;
            var url = typeof a === "number" ? b : a;
            res.statusCode = code;
            outHeaders.location = String(url);
            return finish("");
          },
          sendFile: function (name) {
            res.statusCode = 404;
            return finish("res.sendFile is not available here. Link to your .html pages directly instead.");
          },
        };
        res.setHeader = res.set;
        res.header = res.set;
        res.getHeader = res.get;
        function finish(body) {
          if (finished) { serverConsole.warn("Response already sent for " + method + " " + path + " (send only one response per request)."); return res; }
          finished = true;
          res.finished = true;
          res.headersSent = true;
          resolveResponse({ status: res.statusCode, headers: outHeaders, body: body });
          return res;
        }
        var timer = setTimeout(function () {
          if (!finished) {
            finished = true;
            serverConsole.warn(method + " " + path + " never sent a response (call res.json(...) or res.send(...)).");
            resolveResponse({ status: 504, headers: { "content-type": "text/plain" }, body: "The server did not respond to " + method + " " + path + "." });
          }
        }, 4000);
        var originalResolve = resolveResponse;
        resolveResponse = function (value) { clearTimeout(timer); originalResolve(value); };
        try {
          app.handle(req, res, function (error) {
            if (finished) return;
            if (error) {
              serverConsole.error(error && error.stack ? error.stack : String(error));
              res.status(500).type("text/plain").send("Internal Server Error: " + ((error && error.message) || error));
            } else {
              res.status(404).type("text/plain").send("Cannot " + method + " " + path);
            }
          });
        } catch (error) {
          serverConsole.error(error && error.stack ? error.stack : String(error));
          if (!finished) res.status(500).type("text/plain").send("Internal Server Error: " + ((error && error.message) || error));
        }
      });
    }

    var server = { handle: handle, startError: startError, hasServer: Boolean(config.entry) };
    window.__devorbitServer = server;
    return server;
  }

  /* ───────────────────────── runs inside every project page ───────────────────────── */
  function pageRuntime(config) {
    if (window.__devorbitPageStarted) return;
    window.__devorbitPageStarted = true;

    var bridge = window.__devorbitBridge || (function () {
      var waiting = {};
      var nextId = 1;
      window.addEventListener("message", function (event) {
        var data = event.data;
        if (!data || data.__devorbit !== true || data.kind !== "fetch-result" || event.source !== window.parent) return;
        var resolve = waiting[data.id];
        delete waiting[data.id];
        if (resolve) resolve(data.response);
      });
      function post(message) { message.__devorbit = true; window.parent.postMessage(message, "*"); }
      return {
        request: function (request) {
          return new Promise(function (resolve) {
            var id = nextId++;
            waiting[id] = resolve;
            post({ kind: "fetch", id: id, request: request });
          });
        },
        log: function (level, text) { post({ kind: "console", source: "page", level: level, text: text }); },
        saveStorage: function (area, data) { post({ kind: "storage", area: area, data: data }); },
        navigate: function (target) { post({ kind: "navigate", target: target }); },
        focus: function (focused) { post({ kind: "focus", focused: focused }); },
      };
    })();
    // The host page uses this to tell "clicked into the preview" apart from "left the page".
    window.addEventListener("focus", function () { if (bridge.focus) bridge.focus(true); });
    window.addEventListener("blur", function () { if (bridge.focus) bridge.focus(false); });

    function show(value) {
      if (typeof value === "string") return value;
      if (value instanceof Error) return value.message;
      if (value && value.nodeType === 1) return "<" + value.tagName.toLowerCase() + (value.id ? "#" + value.id : "") + ">";
      try { return JSON.stringify(value, null, 2); } catch (e) { return String(value); }
    }
    ["log", "info", "warn", "error", "debug"].forEach(function (level) {
      var original = console[level];
      console[level] = function () {
        try { bridge.log(level, Array.prototype.map.call(arguments, show).join(" ")); } catch (e) { /* ignore */ }
        if (original && !window.__devorbitBridge) original.apply(console, arguments);
      };
    });
    window.addEventListener("error", function (event) {
      bridge.log("error", (event.message || "Script error") + (event.lineno ? " (line " + event.lineno + ")" : ""));
    });
    window.addEventListener("unhandledrejection", function (event) {
      var reason = event.reason;
      bridge.log("error", "Unhandled promise rejection: " + (reason && reason.message ? reason.message : show(reason)));
    });

    function makeStorage(area, initial) {
      var data = {};
      Object.keys(initial || {}).forEach(function (key) { data[key] = String(initial[key]); });
      function save() { bridge.saveStorage(area, data); }
      var storage = {
        getItem: function (key) { key = String(key); return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : null; },
        setItem: function (key, value) { data[String(key)] = String(value); save(); },
        removeItem: function (key) { delete data[String(key)]; save(); },
        clear: function () { data = {}; save(); },
        key: function (index) { return Object.keys(data)[index] || null; },
      };
      Object.defineProperty(storage, "length", { get: function () { return Object.keys(data).length; } });
      return storage;
    }
    var storages = { local: makeStorage("local", config.storage && config.storage.local), session: makeStorage("session", config.storage && config.storage.session) };
    try { Object.defineProperty(window, "localStorage", { value: storages.local, configurable: true }); } catch (e) { /* ignore */ }
    try { Object.defineProperty(window, "sessionStorage", { value: storages.session, configurable: true }); } catch (e) { /* ignore */ }

    var pages = (config.pages || []).map(function (name) { return name.toLowerCase(); });
    function splitTarget(target) {
      var text = String(target == null ? "" : target).trim();
      text = text.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, "");
      var hash = "";
      var query = "";
      var hashAt = text.indexOf("#");
      if (hashAt >= 0) { hash = text.slice(hashAt); text = text.slice(0, hashAt); }
      var queryAt = text.indexOf("?");
      if (queryAt >= 0) { query = text.slice(queryAt); text = text.slice(0, queryAt); }
      var dir = config.page.indexOf("/") >= 0 ? config.page.slice(0, config.page.lastIndexOf("/") + 1) : "";
      var path = text.charAt(0) === "/" ? text.slice(1) : dir + text;
      var parts = [];
      path.split("/").forEach(function (part) { if (part === "..") parts.pop(); else if (part && part !== ".") parts.push(part); });
      return { path: parts.join("/"), query: query, hash: hash };
    }
    function isProjectUrl(url) {
      var text = String(url || "");
      if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(text)) return true;
      return !/^[a-z][a-z0-9+.-]*:/i.test(text) && text.indexOf("//") !== 0;
    }
    function navigate(target) {
      var parts = splitTarget(target);
      if (!parts.path && !parts.query && parts.hash) { try { window.location.hash = parts.hash; } catch (e) { /* ignore */ } return; }
      var page = parts.path || config.page;
      bridge.navigate({ page: page, query: parts.query, hash: parts.hash, method: "GET" });
    }

    window.__devorbitLocation = {
      get href() { return "http://localhost:3000/" + config.page + (config.query || "") + (config.hash || ""); },
      set href(value) { navigate(value); },
      get pathname() { return "/" + config.page; },
      set pathname(value) { navigate(value); },
      get search() { return config.query || ""; },
      set search(value) { navigate(config.page + (String(value).charAt(0) === "?" ? value : "?" + value)); },
      get hash() { return config.hash || ""; },
      set hash(value) { config.hash = String(value).charAt(0) === "#" ? String(value) : "#" + value; },
      get origin() { return "http://localhost:3000"; },
      get host() { return "localhost:3000"; },
      get hostname() { return "localhost"; },
      get port() { return "3000"; },
      get protocol() { return "http:"; },
      assign: function (value) { navigate(value); },
      replace: function (value) { navigate(value); },
      reload: function () { navigate(config.page + (config.query || "")); },
      toString: function () { return this.href; },
    };

    function bodyToText(body) {
      if (body == null) return { body: "", type: null };
      if (typeof body === "string") return { body: body, type: null };
      if (typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) return { body: body.toString(), type: "application/x-www-form-urlencoded" };
      if (typeof FormData !== "undefined" && body instanceof FormData) {
        var pairs = [];
        body.forEach(function (value, key) { pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(value))); });
        return { body: pairs.join("&"), type: "application/x-www-form-urlencoded" };
      }
      try { return { body: JSON.stringify(body), type: "application/json" }; } catch (e) { return { body: String(body), type: null }; }
    }

    function makeResponse(raw, url) {
      var text = raw && raw.body != null ? String(raw.body) : "";
      var headers = (raw && raw.headers) || {};
      var status = (raw && raw.status) || 200;
      var response = {
        ok: status >= 200 && status < 300, status: status, statusText: status === 200 ? "OK" : String(status), url: url, redirected: false, type: "basic",
        headers: { get: function (name) { return headers[String(name).toLowerCase()] || null; }, has: function (name) { return String(name).toLowerCase() in headers; } },
        text: function () { return Promise.resolve(text); },
        json: function () {
          return new Promise(function (resolve, reject) {
            try { resolve(JSON.parse(text)); } catch (e) { reject(new SyntaxError("Response is not valid JSON: " + text.slice(0, 80))); }
          });
        },
        clone: function () { return makeResponse(raw, url); },
      };
      return response;
    }

    function requestFor(method, url, headers, body) {
      var target = splitTarget(url);
      var info = bodyToText(body);
      var outHeaders = {};
      Object.keys(headers || {}).forEach(function (key) { outHeaders[key.toLowerCase()] = String(headers[key]); });
      if (info.type && !outHeaders["content-type"]) outHeaders["content-type"] = info.type;
      return { method: String(method || "GET").toUpperCase(), path: "/" + target.path, query: target.query, headers: outHeaders, body: info.body };
    }

    var realFetch = window.fetch;
    window.fetch = function (input, init) {
      init = init || {};
      var url = typeof input === "string" ? input : (input && input.url) || String(input);
      var method = init.method || (input && input.method) || "GET";
      var headers = {};
      var given = init.headers || (input && input.headers);
      if (given && typeof given.forEach === "function" && !Array.isArray(given)) given.forEach(function (value, key) { headers[key] = value; });
      else if (Array.isArray(given)) given.forEach(function (pair) { headers[pair[0]] = pair[1]; });
      else if (given) Object.keys(given).forEach(function (key) { headers[key] = given[key]; });
      if (!isProjectUrl(url)) {
        if (config.allowNetwork && realFetch) return realFetch.apply(window, arguments);
        return Promise.reject(new TypeError("Failed to fetch: requests outside your project (" + url + ") are blocked during checks."));
      }
      return bridge.request(requestFor(method, url, headers, init.body)).then(function (raw) { return makeResponse(raw, url); });
    };

    // A small XMLHttpRequest for project URLs, for code that does not use fetch.
    var RealXHR = window.XMLHttpRequest;
    function ProjectXHR() {
      this.readyState = 0; this.status = 0; this.responseText = ""; this.response = ""; this._headers = {}; this._responseHeaders = {};
      this.onreadystatechange = null; this.onload = null; this.onerror = null; this._listeners = {};
    }
    ProjectXHR.prototype.open = function (method, url) { this._method = method; this._url = url; this.readyState = 1; };
    ProjectXHR.prototype.setRequestHeader = function (name, value) { this._headers[name] = value; };
    ProjectXHR.prototype.getResponseHeader = function (name) { return this._responseHeaders[String(name).toLowerCase()] || null; };
    ProjectXHR.prototype.addEventListener = function (type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn); };
    ProjectXHR.prototype._emit = function (type) {
      var self = this;
      if (typeof self["on" + type] === "function") self["on" + type]({ target: self });
      (self._listeners[type] || []).forEach(function (fn) { fn.call(self, { target: self }); });
    };
    ProjectXHR.prototype.send = function (body) {
      var self = this;
      if (!isProjectUrl(self._url) && RealXHR && config.allowNetwork) {
        var real = new RealXHR();
        real.open(self._method, self._url);
        Object.keys(self._headers).forEach(function (k) { real.setRequestHeader(k, self._headers[k]); });
        real.onreadystatechange = function () {
          self.readyState = real.readyState; self.status = real.status; self.responseText = real.responseText; self.response = real.response;
          self._emit("readystatechange");
          if (real.readyState === 4) self._emit("load");
        };
        real.send(body);
        return;
      }
      bridge.request(requestFor(self._method, self._url, self._headers, body)).then(function (raw) {
        self.status = raw.status; self.responseText = String(raw.body || ""); self.response = self.responseText;
        self._responseHeaders = raw.headers || {};
        self.readyState = 4;
        self._emit("readystatechange");
        self._emit("load");
        self._emit("loadend");
      });
    };
    window.XMLHttpRequest = ProjectXHR;

    // Links, form actions and plain form submits move between project pages like a real site.
    document.addEventListener("click", function (event) {
      if (event.defaultPrevented) return;
      var link = event.target && event.target.closest ? event.target.closest("a[href]") : null;
      if (!link) return;
      var href = link.getAttribute("href") || "";
      if (!href || href.charAt(0) === "#" || /^(javascript|mailto|tel):/i.test(href)) return;
      if (!isProjectUrl(href)) { event.preventDefault(); bridge.log("info", "Opening outside links is turned off in the preview (" + href + ")."); return; }
      event.preventDefault();
      navigate(href);
    });
    document.addEventListener("submit", function (event) {
      var form = event.target;
      if (event.defaultPrevented || !form || form.tagName !== "FORM") return;
      event.preventDefault();
      var action = form.getAttribute("action");
      var method = String(form.getAttribute("method") || "GET").toUpperCase();
      var data = typeof FormData !== "undefined" ? new FormData(form) : null;
      var encoded = data ? bodyToText(data).body : "";
      if (!action) {
        bridge.log("warn", "The form was submitted without event.preventDefault(), so the page reloaded and anything typed was lost.");
        navigate(config.page + (method === "GET" && encoded ? "?" + encoded : ""));
        return;
      }
      if (!isProjectUrl(action)) { bridge.log("info", "Sending forms to outside sites is turned off in the preview."); return; }
      var target = splitTarget(action);
      if (method === "GET" || pages.indexOf(target.path.toLowerCase()) >= 0) { navigate(target.path + (encoded ? "?" + encoded : "")); return; }
      bridge.navigate({ page: target.path, query: target.query, hash: "", method: method, body: encoded, contentType: "application/x-www-form-urlencoded" });
    }, false);

    window.__devorbitConfig = config;
  }

  return {
    normalizeFiles: normalizeFiles,
    findFile: findFile,
    serverEntry: serverEntry,
    pageNames: pageNames,
    buildPage: buildPage,
    serverSource: serverSource,
    buildServerDocument: buildServerDocument,
    rewriteLocation: rewriteLocation,
  };
});
