/*
 * Data analytics tools shared by the browser (window.DevOrbitData) and the server's SQL checker:
 * CSV tables, SQL result comparison, an Excel-style formula engine and dashboard chart data.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.DevOrbitData = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ── CSV tables ─────────────────────────────────────────────────────────────
  var TABLE_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,40}$/;
  var MAX_TABLES = 8;
  var MAX_CSV_CHARS = 400000;

  function parseCsv(text) {
    var source = String(text == null ? "" : text).replace(/^﻿/, "");
    var rows = [];
    var row = [];
    var field = "";
    var quoted = false;
    for (var i = 0; i < source.length; i += 1) {
      var ch = source[i];
      if (quoted) {
        if (ch === '"') {
          if (source[i + 1] === '"') { field += '"'; i += 1; }
          else quoted = false;
        } else field += ch;
        continue;
      }
      if (ch === '"' && field === "") quoted = true;
      else if (ch === ",") { row.push(field); field = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && source[i + 1] === "\n") i += 1;
        row.push(field); field = "";
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
      } else field += ch;
    }
    row.push(field);
    if (row.length > 1 || row[0] !== "") rows.push(row);
    var header = (rows.shift() || []).map(function (name, index) {
      var clean = String(name).trim().replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
      if (!clean) clean = "column_" + (index + 1);
      if (/^[0-9]/.test(clean)) clean = "c_" + clean;
      return clean;
    });
    var seen = {};
    header = header.map(function (name) {
      var key = name.toLowerCase();
      if (!seen[key]) { seen[key] = 1; return name; }
      seen[key] += 1;
      return name + "_" + seen[key];
    });
    var width = header.length;
    return {
      columns: header,
      rows: rows.map(function (cells) {
        var out = [];
        for (var c = 0; c < width; c += 1) out.push(cells[c] == null ? "" : String(cells[c]).trim());
        return out;
      }),
    };
  }

  function isNumberText(value) {
    return /^-?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(String(value).trim());
  }

  function inferColumnType(values) {
    var sawValue = false;
    var integer = true;
    for (var i = 0; i < values.length; i += 1) {
      var value = values[i];
      if (value === "" || value == null) continue;
      sawValue = true;
      if (!isNumberText(value)) return "TEXT";
      // Codes such as 007, PIN codes or 16-digit card numbers stay text (no lost zeros).
      if (/^-?0\d/.test(String(value).trim()) || String(value).replace(/[^0-9]/g, "").length > 15) return "TEXT";
      if (!/^-?\d+$/.test(String(value).trim()) || Math.abs(Number(value)) > 9007199254740991) integer = false;
    }
    if (!sawValue) return "TEXT";
    return integer ? "INTEGER" : "REAL";
  }

  // { name, csv } → { name, columns: [{ name, type }], rows: typed values (number | string | null) }
  function tableFromCsv(table) {
    var parsed = parseCsv(table.csv);
    var columns = parsed.columns.map(function (name, index) {
      return { name: name, type: inferColumnType(parsed.rows.map(function (row) { return row[index]; })) };
    });
    return {
      name: table.name,
      columns: columns,
      rows: parsed.rows.map(function (row) {
        return row.map(function (value, index) {
          if (value === "") return null;
          return columns[index].type === "TEXT" ? value : Number(value);
        });
      }),
    };
  }

  function normalizeTables(value) {
    if (!Array.isArray(value)) return [];
    var seen = {};
    var out = [];
    for (var i = 0; i < value.length && out.length < MAX_TABLES; i += 1) {
      var name = String((value[i] && value[i].name) || "").trim();
      var csv = String((value[i] && value[i].csv) || "").slice(0, MAX_CSV_CHARS);
      if (!TABLE_NAME_PATTERN.test(name) || seen[name.toLowerCase()] || !csv.trim()) continue;
      seen[name.toLowerCase()] = true;
      out.push({ name: name, csv: csv });
    }
    return out;
  }

  function quoteIdent(name) { return '"' + String(name).replace(/"/g, '""') + '"'; }
  function quoteValue(value) {
    if (value === null || value === undefined) return "NULL";
    if (typeof value === "number") return isFinite(value) ? String(value) : "NULL";
    return "'" + String(value).replace(/'/g, "''") + "'";
  }

  // SQL that creates every table and fills it, for SQLite.
  function tablesToSql(tables) {
    return normalizeTables(tables).map(function (raw) {
      var table = tableFromCsv(raw);
      var create = "CREATE TABLE " + quoteIdent(table.name) + " (" + table.columns.map(function (column) {
        return quoteIdent(column.name) + " " + column.type;
      }).join(", ") + ");";
      var inserts = [];
      for (var start = 0; start < table.rows.length; start += 200) {
        var chunk = table.rows.slice(start, start + 200);
        inserts.push("INSERT INTO " + quoteIdent(table.name) + " VALUES " + chunk.map(function (row) {
          return "(" + row.map(quoteValue).join(", ") + ")";
        }).join(", ") + ";");
      }
      return [create].concat(inserts).join("\n");
    }).join("\n");
  }

  // ── SQL results ────────────────────────────────────────────────────────────
  // Runs every statement on a sql.js database and returns the last one that has columns, even
  // when it returns no rows (db.exec drops empty results).
  function runSql(db, sql, maxRows) {
    var limit = maxRows || 200000;
    var last = null;
    var it = db.iterateStatements(String(sql || ""));
    for (var step = it.next(); !step.done; step = it.next()) {
      var stmt = step.value;
      var columns = stmt.getColumnNames();
      var rows = [];
      while (stmt.step()) {
        if (rows.length >= limit) throw new Error("Your query returns more than " + limit + " rows. Check your joins (a missing ON condition multiplies the rows).");
        rows.push(stmt.get());
      }
      if (columns.length) last = { columns: columns, rows: rows };
    }
    return last;
  }

  // A result is { columns: [...], rows: [[...]] } (the last statement that returned columns).
  function lastResult(execResults) {
    var list = Array.isArray(execResults) ? execResults : [];
    for (var i = list.length - 1; i >= 0; i -= 1) {
      if (list[i] && list[i].columns && list[i].columns.length) return { columns: list[i].columns, rows: list[i].values || [] };
    }
    return null;
  }

  function normalizeCell(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "number") return Math.round(value * 10000) / 10000;
    if (typeof value === "boolean") return value ? 1 : 0;
    if (typeof value === "string") {
      var trimmed = value.trim();
      return isNumberText(trimmed) ? Math.round(Number(trimmed) * 10000) / 10000 : trimmed;
    }
    return String(value);
  }

  function rowKey(row) { return JSON.stringify(row.map(normalizeCell)); }

  function formatRow(row) {
    return "(" + row.map(function (value) { return value === null ? "NULL" : String(value); }).join(", ") + ")";
  }

  function compareCells(a, b) {
    if (a === b) return 0;
    if (a === null) return -1;
    if (b === null) return 1;
    if (typeof a === "number" && typeof b === "number") return a < b ? -1 : 1;
    if (typeof a === "number") return -1;
    if (typeof b === "number") return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  // The columns the expected result is sorted by, worked out from its rows: for example
  // "total descending, then name ascending". Rows that are equal on all of them are ties, and a
  // tie can be listed in any order. Returns a function giving each row's sort key.
  function sortKeyOf(rows) {
    var cells = rows.map(function (row) { return row.map(normalizeCell); });
    var width = cells.length ? cells[0].length : 0;
    var keys = [];
    var groups = [cells.map(function (_, i) { return i; })];
    var progress = true;
    while (progress && groups.some(function (g) { return g.length > 1; })) {
      progress = false;
      for (var c = 0; c < width && !progress; c += 1) {
        if (keys.indexOf(c) !== -1) continue;
        var direction = 0;
        var varies = false;
        var ok = groups.every(function (group) {
          for (var k = 1; k < group.length; k += 1) {
            var cmp = compareCells(cells[group[k - 1]][c], cells[group[k]][c]);
            if (cmp === 0) continue;
            varies = true;
            if (direction === 0) direction = cmp;
            else if (direction !== cmp) return false;
          }
          return true;
        });
        if (!ok || !varies) continue;
        keys.push(c);
        progress = true;
        var next = [];
        groups.forEach(function (group) {
          var current = [group[0]];
          for (var k = 1; k < group.length; k += 1) {
            if (compareCells(cells[group[k - 1]][c], cells[group[k]][c]) === 0) current.push(group[k]);
            else { next.push(current); current = [group[k]]; }
          }
          next.push(current);
        });
        groups = next;
      }
    }
    // No shown column explains the order (e.g. ORDER BY a column that is not returned): be strict.
    if (!keys.length) return null;
    return function (row) { return JSON.stringify(keys.map(function (c) { return normalizeCell(row[c]); })); };
  }

  // If the student's columns are the right ones in a different order, returns that order hint.
  function columnOrderHint(actual, expected) {
    var width = expected.columns.length;
    if (width < 2 || width > 6 || actual.rows.length !== expected.rows.length) return "";
    var want = expected.rows.map(rowKey).sort().join("|");
    var perm = [];
    var used = [];
    var found = null;
    (function search() {
      if (found) return;
      if (perm.length === width) {
        if (perm.every(function (p, i) { return p === i; })) return;
        var got = actual.rows.map(function (row) { return rowKey(perm.map(function (p) { return row[p]; })); }).sort().join("|");
        if (got === want) found = perm.slice();
        return;
      }
      for (var c = 0; c < width; c += 1) {
        if (used[c]) continue;
        used[c] = true; perm.push(c);
        search();
        perm.pop(); used[c] = false;
      }
    })();
    if (!found) return "";
    return "Your columns are right but in a different order. Return them in this order: " + found.map(function (p) { return actual.columns[p]; }).join(", ") + ".";
  }

  // Compares a student's result with the expected one. Column names do not matter (aliases differ).
  function compareResults(actual, expected, options) {
    var orderMatters = Boolean(options && options.orderMatters);
    if (!actual) return { match: false, message: "Your query did not return a table. Write a SELECT query." };
    if (!expected) return { match: false, message: "The question's correct query returned nothing." };
    if (actual.columns.length !== expected.columns.length) {
      return { match: false, message: "Your result has " + actual.columns.length + " column" + (actual.columns.length === 1 ? "" : "s") + "; the expected result has " + expected.columns.length + "." };
    }
    if (actual.rows.length !== expected.rows.length) {
      return { match: false, message: "Your result has " + actual.rows.length + " row" + (actual.rows.length === 1 ? "" : "s") + "; the expected result has " + expected.rows.length + "." };
    }
    var a = actual.rows.map(rowKey);
    var e = expected.rows.map(rowKey);
    var sameRows = a.slice().sort().join("|") === e.slice().sort().join("|");
    if (!sameRows) {
      var hint = columnOrderHint(actual, expected);
      if (hint) return { match: false, message: hint };
      var counts = {};
      e.forEach(function (key) { counts[key] = (counts[key] || 0) + 1; });
      for (var i = 0; i < a.length; i += 1) {
        if (!counts[a[i]]) {
          return { match: false, message: orderMatters
            ? "Row " + (i + 1) + " is different: you returned " + formatRow(actual.rows[i]) + "."
            : "Your rows are not the same as the expected rows. For example, your row " + formatRow(actual.rows[i]) + " is not in the expected result." };
        }
        counts[a[i]] -= 1;
      }
      return { match: false, message: "Your rows are not the same as the expected rows (some rows appear a different number of times)." };
    }
    if (!orderMatters) return { match: true, message: "Your result matches the expected result." };
    if (a.join("|") === e.join("|")) return { match: true, message: "Your result matches the expected result, in the right order." };
    // Same rows, different order: fine if only rows that tie on the sort columns moved.
    var keyOf = sortKeyOf(expected.rows);
    for (var j = 0; j < a.length; j += 1) {
      if (keyOf ? keyOf(actual.rows[j]) !== keyOf(expected.rows[j]) : a[j] !== e[j]) {
        return { match: false, message: "You have the right rows but in the wrong order (first difference at row " + (j + 1) + "). Check your ORDER BY." };
      }
    }
    return { match: true, message: "Your result matches the expected result, in the right order (rows with equal values may be in any order)." };
  }

  // ── Spreadsheet formula engine ─────────────────────────────────────────────
  // A workbook is { sheets: [{ name, cells: { A1: "raw text or =formula" } }] }.
  var MAX_CELLS = 30000;

  function colToIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i += 1) n = n * 26 + (letters.charCodeAt(i) - 64);
    return n - 1;
  }
  function indexToCol(index) {
    var s = "";
    var n = index + 1;
    while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); }
    return s;
  }
  function cellId(col, row) { return indexToCol(col) + (row + 1); }
  function parseCellId(id) {
    var m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(String(id).toUpperCase());
    return m ? { col: colToIndex(m[1]), row: Number(m[2]) - 1 } : null;
  }

  function err(code) { return { error: code }; }
  function isErr(value) { return Boolean(value && typeof value === "object" && value.error); }

  function literalValue(raw) {
    var text = String(raw == null ? "" : raw);
    var trimmed = text.trim();
    if (trimmed === "") return null;
    if (isNumberText(trimmed)) return Number(trimmed);
    if (/^-?\d+(\.\d+)?%$/.test(trimmed)) return Number(trimmed.slice(0, -1)) / 100;
    if (/^(true|false)$/i.test(trimmed)) return trimmed.toUpperCase() === "TRUE";
    return text;
  }

  var REF_SOURCE = "(?:(?:([A-Za-z_][A-Za-z0-9_]*)|'([^']+)')!)?(\\$?[A-Z]{1,3}\\$?\\d+(?::\\$?[A-Z]{1,3}\\$?\\d+)?|\\$?[A-Z]{1,3}:\\$?[A-Z]{1,3})";

  function tokenize(formula) {
    var tokens = [];
    var i = 0;
    var s = formula;
    var refRe = new RegExp("^" + REF_SOURCE, "i");
    while (i < s.length) {
      var ch = s[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      var rest = s.slice(i);
      var m;
      if (ch === '"') {
        var j = i + 1;
        var str = "";
        while (j < s.length) {
          if (s[j] === '"') { if (s[j + 1] === '"') { str += '"'; j += 2; continue; } break; }
          str += s[j]; j += 1;
        }
        if (j >= s.length) throw err("#ERROR!");
        tokens.push({ t: "str", v: str });
        i = j + 1;
        continue;
      }
      if ((m = /^(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?/.exec(rest))) { tokens.push({ t: "num", v: Number(m[0]) }); i += m[0].length; continue; }
      if ((m = /^([A-Za-z_][A-Za-z0-9_.]*)\s*\(/.exec(rest))) {
        tokens.push({ t: "func", v: m[1].toUpperCase() });
        i += m[0].length;
        continue;
      }
      if ((m = refRe.exec(rest)) && !/^[A-Za-z0-9_]/.test(rest.slice(m[0].length))) {
        tokens.push({ t: "ref", sheet: m[1] || m[2] || null, v: m[3].toUpperCase() });
        i += m[0].length;
        continue;
      }
      if ((m = /^(TRUE|FALSE)\b/i.exec(rest))) { tokens.push({ t: "bool", v: m[1].toUpperCase() === "TRUE" }); i += m[0].length; continue; }
      if ((m = /^(<=|>=|<>|[-+*\/^&=<>%(),;])/.exec(rest))) {
        var op = m[1] === ";" ? "," : m[1];
        tokens.push({ t: op === "(" || op === ")" || op === "," ? op : "op", v: op });
        i += m[1].length;
        continue;
      }
      if ((m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(rest))) throw err("#NAME?");
      throw err("#ERROR!");
    }
    return tokens;
  }

  function parseFormula(formula) {
    var tokens = tokenize(formula);
    var pos = 0;
    function peek() { return tokens[pos]; }
    function next() { return tokens[pos++]; }
    function isOp(values) { var t = peek(); return t && t.t === "op" && values.indexOf(t.v) !== -1; }
    function binary(sub, ops) {
      return function () {
        var left = sub();
        while (isOp(ops)) { var op = next().v; left = { k: "bin", op: op, a: left, b: sub() }; }
        return left;
      };
    }
    function primary() {
      var t = next();
      if (!t) throw err("#ERROR!");
      if (t.t === "num") return { k: "lit", v: t.v };
      if (t.t === "str") return { k: "lit", v: t.v };
      if (t.t === "bool") return { k: "lit", v: t.v };
      if (t.t === "ref") return { k: "ref", sheet: t.sheet, ref: t.v };
      if (t.t === "(") { var inner = comparison(); if (!peek() || next().t !== ")") throw err("#ERROR!"); return inner; }
      if (t.t === "func") {
        var args = [];
        if (peek() && peek().t === ")") { next(); return { k: "fn", name: t.v, args: args }; }
        while (true) {
          if (peek() && (peek().t === "," || peek().t === ")")) args.push({ k: "lit", v: null });
          else args.push(comparison());
          var sep = next();
          if (!sep) throw err("#ERROR!");
          if (sep.t === ")") break;
          if (sep.t !== ",") throw err("#ERROR!");
        }
        return { k: "fn", name: t.v, args: args };
      }
      if (t.t === "op" && (t.v === "-" || t.v === "+")) return { k: "neg", sign: t.v, a: unary() };
      throw err("#ERROR!");
    }
    function postfix() {
      var node = primary();
      while (isOp(["%"])) { next(); node = { k: "pct", a: node }; }
      return node;
    }
    function unary() {
      if (isOp(["-", "+"])) { var sign = next().v; return { k: "neg", sign: sign, a: unary() }; }
      return postfix();
    }
    var power = binary(unary, ["^"]);
    var mult = binary(power, ["*", "/"]);
    var add = binary(mult, ["+", "-"]);
    var concat = binary(add, ["&"]);
    var comparison = binary(concat, ["=", "<>", "<", ">", "<=", ">="]);
    var tree = comparison();
    if (pos < tokens.length) throw err("#ERROR!");
    return tree;
  }

  function toNumber(value) {
    if (isErr(value)) return value;
    if (value === null || value === undefined || value === "") return 0;
    if (typeof value === "number") return value;
    if (typeof value === "boolean") return value ? 1 : 0;
    var text = String(value).trim();
    if (isNumberText(text)) return Number(text);
    if (/^-?\d+(\.\d+)?%$/.test(text)) return Number(text.slice(0, -1)) / 100;
    return err("#VALUE!");
  }
  function toText(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (typeof value === "number") return formatNumber(value);
    return String(value);
  }
  function toBool(value) {
    if (isErr(value)) return value;
    if (typeof value === "boolean") return value;
    if (value === null || value === "") return false;
    if (typeof value === "number") return value !== 0;
    if (/^true$/i.test(value)) return true;
    if (/^false$/i.test(value)) return false;
    return err("#VALUE!");
  }
  function formatNumber(value) {
    if (!isFinite(value)) return "#NUM!";
    if (Number.isInteger(value)) return String(value);
    return String(parseFloat(value.toPrecision(12)));
  }

  function isRange(value) { return Boolean(value && typeof value === "object" && value.range); }
  function rangeValues(value) {
    if (isRange(value)) { var out = []; value.values.forEach(function (row) { row.forEach(function (v) { out.push(v); }); }); return out; }
    return [value];
  }
  function scalar(value) {
    if (isRange(value)) {
      if (value.values.length === 1 && value.values[0].length === 1) return value.values[0][0];
      return err("#VALUE!");
    }
    return value;
  }

  // Numbers for SUM/AVERAGE…: from ranges only real numbers count; typed arguments are converted.
  function numbersFrom(args) {
    var out = [];
    for (var i = 0; i < args.length; i += 1) {
      var arg = args[i];
      if (isRange(arg)) {
        var values = rangeValues(arg);
        for (var j = 0; j < values.length; j += 1) {
          if (isErr(values[j])) return values[j];
          if (typeof values[j] === "number") out.push(values[j]);
        }
      } else {
        if (arg === null) continue;
        var n = toNumber(arg);
        if (isErr(n)) return n;
        out.push(n);
      }
    }
    return out;
  }

  function wildcardRegex(text) {
    return new RegExp("^" + String(text).replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
  }
  function makeCriteria(criteria) {
    if (typeof criteria === "number" || typeof criteria === "boolean") {
      return function (value) { return value === criteria || (typeof value === "string" && isNumberText(value) && Number(value) === criteria); };
    }
    var text = toText(criteria);
    var m = /^(<=|>=|<>|<|>|=)?(.*)$/.exec(text);
    var op = m[1] || "=";
    var target = m[2];
    var numeric = isNumberText(target);
    var targetNumber = numeric ? Number(target) : null;
    return function (value) {
      if (numeric && (typeof value === "number" || (typeof value === "string" && isNumberText(value)))) {
        var v = Number(value);
        switch (op) {
          case "=": return v === targetNumber;
          case "<>": return v !== targetNumber;
          case "<": return v < targetNumber;
          case ">": return v > targetNumber;
          case "<=": return v <= targetNumber;
          default: return v >= targetNumber;
        }
      }
      var s = toText(value);
      if (op === "=") return target === "" ? s === "" : wildcardRegex(target).test(s);
      if (op === "<>") return target === "" ? s !== "" : !wildcardRegex(target).test(s);
      if (numeric) return false;
      var cmp = s.toLowerCase() < target.toLowerCase() ? -1 : s.toLowerCase() > target.toLowerCase() ? 1 : 0;
      if (op === "<") return cmp < 0;
      if (op === ">") return cmp > 0;
      if (op === "<=") return cmp <= 0;
      return cmp >= 0;
    };
  }

  function flatList(range) { return isRange(range) ? rangeValues(range) : [range]; }

  function compareValues(a, b) {
    if (typeof a === "number" && typeof b === "number") return a - b;
    var sa = toText(a).toLowerCase();
    var sb = toText(b).toLowerCase();
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }
  function sameValue(a, b) {
    if (typeof a === "number" || typeof b === "number") {
      var na = toNumber(a); var nb = toNumber(b);
      return !isErr(na) && !isErr(nb) && na === nb && typeof a === typeof b;
    }
    return toText(a).toLowerCase() === toText(b).toLowerCase();
  }

  function round(value, digits, mode) {
    var factor = Math.pow(10, digits);
    var x = value * factor;
    var r = mode === "up" ? (x < 0 ? -Math.ceil(-x - 1e-9) : Math.ceil(x - 1e-9))
      : mode === "down" ? (x < 0 ? -Math.floor(-x + 1e-9) : Math.floor(x + 1e-9))
      : (x < 0 ? -Math.round(-x) : Math.round(x + 1e-9));
    return r / factor;
  }

  var FUNCTIONS = {
    SUM: function (args) { var n = numbersFrom(args); if (isErr(n)) return n; return n.reduce(function (s, v) { return s + v; }, 0); },
    AVERAGE: function (args) { var n = numbersFrom(args); if (isErr(n)) return n; return n.length ? n.reduce(function (s, v) { return s + v; }, 0) / n.length : err("#DIV/0!"); },
    MIN: function (args) { var n = numbersFrom(args); if (isErr(n)) return n; return n.length ? Math.min.apply(null, n) : 0; },
    MAX: function (args) { var n = numbersFrom(args); if (isErr(n)) return n; return n.length ? Math.max.apply(null, n) : 0; },
    COUNT: function (args) { var c = 0; args.forEach(function (a) { flatList(a).forEach(function (v) { if (typeof v === "number") c += 1; }); }); return c; },
    COUNTA: function (args) { var c = 0; args.forEach(function (a) { flatList(a).forEach(function (v) { if (v !== null && v !== "") c += 1; }); }); return c; },
    COUNTBLANK: function (args) { var c = 0; flatList(args[0]).forEach(function (v) { if (v === null || v === "") c += 1; }); return c; },
    MEDIAN: function (args) {
      var n = numbersFrom(args); if (isErr(n)) return n; if (!n.length) return err("#NUM!");
      n.sort(function (a, b) { return a - b; }); var mid = Math.floor(n.length / 2);
      return n.length % 2 ? n[mid] : (n[mid - 1] + n[mid]) / 2;
    },
    "STDEV": function (args) {
      var n = numbersFrom(args); if (isErr(n)) return n; if (n.length < 2) return err("#DIV/0!");
      var mean = n.reduce(function (s, v) { return s + v; }, 0) / n.length;
      return Math.sqrt(n.reduce(function (s, v) { return s + (v - mean) * (v - mean); }, 0) / (n.length - 1));
    },
    LARGE: function (args) { var n = numbersFrom([args[0]]); if (isErr(n)) return n; var k = toNumber(scalar(args[1])); if (isErr(k)) return k; n.sort(function (a, b) { return b - a; }); return k >= 1 && k <= n.length ? n[k - 1] : err("#NUM!"); },
    SMALL: function (args) { var n = numbersFrom([args[0]]); if (isErr(n)) return n; var k = toNumber(scalar(args[1])); if (isErr(k)) return k; n.sort(function (a, b) { return a - b; }); return k >= 1 && k <= n.length ? n[k - 1] : err("#NUM!"); },
    RANK: function (args) {
      var v = toNumber(scalar(args[0])); if (isErr(v)) return v;
      var n = numbersFrom([args[1]]); if (isErr(n)) return n;
      var asc = args[2] !== undefined && toNumber(scalar(args[2])) !== 0;
      if (n.indexOf(v) === -1) return err("#N/A");
      return 1 + n.filter(function (x) { return asc ? x < v : x > v; }).length;
    },
    COUNTIF: function (args) { var test = makeCriteria(scalar(args[1])); return flatList(args[0]).filter(function (v) { return test(v); }).length; },
    SUMIF: function (args) {
      var test = makeCriteria(scalar(args[1]));
      var check = flatList(args[0]); var sum = args[2] !== undefined ? flatList(args[2]) : check;
      var total = 0; check.forEach(function (v, i) { if (test(v) && typeof sum[i] === "number") total += sum[i]; }); return total;
    },
    AVERAGEIF: function (args) {
      var test = makeCriteria(scalar(args[1]));
      var check = flatList(args[0]); var values = args[2] !== undefined ? flatList(args[2]) : check;
      var total = 0; var count = 0;
      check.forEach(function (v, i) { if (test(v) && typeof values[i] === "number") { total += values[i]; count += 1; } });
      return count ? total / count : err("#DIV/0!");
    },
    COUNTIFS: function (args) {
      var lists = []; for (var i = 0; i < args.length; i += 2) lists.push({ values: flatList(args[i]), test: makeCriteria(scalar(args[i + 1])) });
      var length = lists[0] ? lists[0].values.length : 0; var c = 0;
      for (var r = 0; r < length; r += 1) if (lists.every(function (l) { return l.test(l.values[r]); })) c += 1;
      return c;
    },
    SUMIFS: function (args) {
      var sum = flatList(args[0]); var lists = [];
      for (var i = 1; i < args.length; i += 2) lists.push({ values: flatList(args[i]), test: makeCriteria(scalar(args[i + 1])) });
      var total = 0;
      sum.forEach(function (v, r) { if (typeof v === "number" && lists.every(function (l) { return l.test(l.values[r]); })) total += v; });
      return total;
    },
    AVERAGEIFS: function (args) {
      var values = flatList(args[0]); var lists = [];
      for (var i = 1; i < args.length; i += 2) lists.push({ values: flatList(args[i]), test: makeCriteria(scalar(args[i + 1])) });
      var total = 0; var count = 0;
      values.forEach(function (v, r) { if (typeof v === "number" && lists.every(function (l) { return l.test(l.values[r]); })) { total += v; count += 1; } });
      return count ? total / count : err("#DIV/0!");
    },
    AND: function (args) { var all = true; for (var i = 0; i < args.length; i += 1) { var list = flatList(args[i]); for (var j = 0; j < list.length; j += 1) { if (list[j] === null) continue; var b = toBool(list[j]); if (isErr(b)) return b; if (!b) all = false; } } return all; },
    OR: function (args) { var any = false; for (var i = 0; i < args.length; i += 1) { var list = flatList(args[i]); for (var j = 0; j < list.length; j += 1) { if (list[j] === null) continue; var b = toBool(list[j]); if (isErr(b)) return b; if (b) any = true; } } return any; },
    NOT: function (args) { var b = toBool(scalar(args[0])); return isErr(b) ? b : !b; },
    ROUND: function (args) { var v = toNumber(scalar(args[0])); var d = toNumber(scalar(args[1] === undefined ? 0 : args[1])); if (isErr(v)) return v; if (isErr(d)) return d; return round(v, d, "half"); },
    ROUNDUP: function (args) { var v = toNumber(scalar(args[0])); var d = toNumber(scalar(args[1] === undefined ? 0 : args[1])); if (isErr(v)) return v; if (isErr(d)) return d; return round(v, d, "up"); },
    ROUNDDOWN: function (args) { var v = toNumber(scalar(args[0])); var d = toNumber(scalar(args[1] === undefined ? 0 : args[1])); if (isErr(v)) return v; if (isErr(d)) return d; return round(v, d, "down"); },
    INT: function (args) { var v = toNumber(scalar(args[0])); return isErr(v) ? v : Math.floor(v); },
    ABS: function (args) { var v = toNumber(scalar(args[0])); return isErr(v) ? v : Math.abs(v); },
    SQRT: function (args) { var v = toNumber(scalar(args[0])); return isErr(v) ? v : v < 0 ? err("#NUM!") : Math.sqrt(v); },
    POWER: function (args) { var a = toNumber(scalar(args[0])); var b = toNumber(scalar(args[1])); if (isErr(a)) return a; if (isErr(b)) return b; return Math.pow(a, b); },
    MOD: function (args) { var a = toNumber(scalar(args[0])); var b = toNumber(scalar(args[1])); if (isErr(a)) return a; if (isErr(b)) return b; if (b === 0) return err("#DIV/0!"); return a - b * Math.floor(a / b); },
    LEN: function (args) { return toText(scalar(args[0])).length; },
    UPPER: function (args) { return toText(scalar(args[0])).toUpperCase(); },
    LOWER: function (args) { return toText(scalar(args[0])).toLowerCase(); },
    PROPER: function (args) { return toText(scalar(args[0])).toLowerCase().replace(/(^|[^a-z])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); }); },
    TRIM: function (args) { return toText(scalar(args[0])).trim().replace(/\s+/g, " "); },
    LEFT: function (args) { var n = args[1] === undefined ? 1 : toNumber(scalar(args[1])); if (isErr(n)) return n; return toText(scalar(args[0])).slice(0, Math.max(0, n)); },
    RIGHT: function (args) { var n = args[1] === undefined ? 1 : toNumber(scalar(args[1])); if (isErr(n)) return n; var s = toText(scalar(args[0])); return n <= 0 ? "" : s.slice(-n); },
    MID: function (args) { var start = toNumber(scalar(args[1])); var n = toNumber(scalar(args[2])); if (isErr(start)) return start; if (isErr(n)) return n; return toText(scalar(args[0])).substr(Math.max(0, start - 1), Math.max(0, n)); },
    CONCAT: function (args) { return args.map(function (a) { return flatList(a).map(toText).join(""); }).join(""); },
    CONCATENATE: function (args) { return args.map(function (a) { return toText(scalar(a)); }).join(""); },
    TEXTJOIN: function (args) {
      var sep = toText(scalar(args[0])); var skip = toBool(scalar(args[1]));
      var parts = []; args.slice(2).forEach(function (a) { flatList(a).forEach(function (v) { var t = toText(v); if (!(skip === true && t === "")) parts.push(t); }); });
      return parts.join(sep);
    },
    VLOOKUP: function (args) {
      var key = scalar(args[0]); var table = args[1]; var col = toNumber(scalar(args[2]));
      if (!isRange(table)) return err("#VALUE!"); if (isErr(col)) return col;
      var exact = args[3] !== undefined && args[3] !== null && toBool(scalar(args[3])) === false;
      if (col < 1 || col > (table.values[0] || []).length) return err("#REF!");
      var found = -1;
      for (var r = 0; r < table.values.length; r += 1) {
        var v = table.values[r][0];
        if (exact) { if (sameValue(v, key)) { found = r; break; } }
        else if (v !== null && compareValues(v, key) <= 0) found = r;
        else if (v !== null) break;
      }
      return found === -1 ? err("#N/A") : table.values[found][col - 1];
    },
    HLOOKUP: function (args) {
      var key = scalar(args[0]); var table = args[1]; var row = toNumber(scalar(args[2]));
      if (!isRange(table)) return err("#VALUE!"); if (isErr(row)) return row;
      if (row < 1 || row > table.values.length) return err("#REF!");
      var first = table.values[0];
      for (var c = 0; c < first.length; c += 1) if (sameValue(first[c], key)) return table.values[row - 1][c];
      return err("#N/A");
    },
    INDEX: function (args) {
      var table = args[0]; if (!isRange(table)) return scalar(table);
      var r = toNumber(scalar(args[1])); var c = args[2] === undefined ? 1 : toNumber(scalar(args[2]));
      if (isErr(r)) return r; if (isErr(c)) return c;
      if (table.values.length === 1 && args[2] === undefined) { c = r; r = 1; }
      if (r < 1 || r > table.values.length || c < 1 || c > table.values[0].length) return err("#REF!");
      return table.values[r - 1][c - 1];
    },
    MATCH: function (args) {
      var key = scalar(args[0]); var list = flatList(args[1]);
      var type = args[2] === undefined ? 1 : toNumber(scalar(args[2]));
      if (type === 0) { for (var i = 0; i < list.length; i += 1) if (sameValue(list[i], key)) return i + 1; return err("#N/A"); }
      var found = -1;
      for (var j = 0; j < list.length; j += 1) {
        if (list[j] === null) continue;
        var cmp = compareValues(list[j], key);
        if (type > 0 ? cmp <= 0 : cmp >= 0) found = j; else break;
      }
      return found === -1 ? err("#N/A") : found + 1;
    },
    XLOOKUP: function (args) {
      var key = scalar(args[0]); var lookup = flatList(args[1]); var result = flatList(args[2]);
      for (var i = 0; i < lookup.length; i += 1) if (sameValue(lookup[i], key)) return result[i] === undefined ? err("#N/A") : result[i];
      return args[3] !== undefined ? scalar(args[3]) : err("#N/A");
    },
    UNIQUECOUNT: function (args) { var seen = {}; flatList(args[0]).forEach(function (v) { if (v !== null && v !== "") seen[toText(v).toLowerCase()] = true; }); return Object.keys(seen).length; },
  };
  FUNCTIONS["STDEV.S"] = FUNCTIONS.STDEV;
  FUNCTIONS.AVG = FUNCTIONS.AVERAGE;
  var FUNCTION_NAMES = Object.keys(FUNCTIONS).concat(["IF", "IFERROR", "IFS"]).sort();

  function createWorkbookEngine(workbook) {
    var sheets = (workbook && Array.isArray(workbook.sheets) ? workbook.sheets : []);
    var byName = {};
    sheets.forEach(function (sheet) { byName[String(sheet.name).toLowerCase()] = sheet; });
    var cache = {};
    var evaluating = {};
    var parsed = {};
    var usedRows = {};

    function sheetRows(sheet) {
      var key = sheet.name;
      if (usedRows[key] !== undefined) return usedRows[key];
      var max = 0;
      Object.keys(sheet.cells || {}).forEach(function (id) { var p = parseCellId(id); if (p && p.row + 1 > max) max = p.row + 1; });
      usedRows[key] = max;
      return max;
    }

    function resolveSheet(name, current) {
      if (!name) return current;
      return byName[String(name).toLowerCase()] || null;
    }

    function cellValue(sheet, id) {
      var key = sheet.name + "!" + id;
      if (Object.prototype.hasOwnProperty.call(cache, key)) return cache[key];
      var raw = (sheet.cells || {})[id];
      if (raw === undefined || raw === null || raw === "") { cache[key] = null; return null; }
      var text = String(raw);
      if (text[0] !== "=" || text.length === 1) { cache[key] = literalValue(text); return cache[key]; }
      if (evaluating[key]) return err("#CIRC!");
      evaluating[key] = true;
      var value;
      try {
        if (!parsed[key]) parsed[key] = parseFormula(text.slice(1));
        value = scalarResult(evaluate(parsed[key], sheet));
      } catch (e) {
        value = isErr(e) ? e : err("#ERROR!");
      }
      delete evaluating[key];
      cache[key] = value;
      return value;
    }

    function scalarResult(value) {
      if (isRange(value)) return value.values.length === 1 && value.values[0].length === 1 ? value.values[0][0] : err("#VALUE!");
      return value === undefined ? null : value;
    }

    function rangeFrom(sheet, ref) {
      var parts = ref.replace(/\$/g, "").split(":");
      var start;
      var end;
      if (/^[A-Z]+$/.test(parts[0])) {
        var rows = Math.max(1, sheetRows(sheet));
        start = { col: colToIndex(parts[0]), row: 0 };
        end = { col: colToIndex(parts[1]), row: rows - 1 };
      } else {
        start = parseCellId(parts[0]);
        end = parts[1] ? parseCellId(parts[1]) : start;
      }
      var top = Math.min(start.row, end.row); var bottom = Math.max(start.row, end.row);
      var left = Math.min(start.col, end.col); var right = Math.max(start.col, end.col);
      if ((bottom - top + 1) * (right - left + 1) > 200000) throw err("#REF!");
      var values = [];
      for (var r = top; r <= bottom; r += 1) {
        var row = [];
        for (var c = left; c <= right; c += 1) row.push(cellValue(sheet, cellId(c, r)));
        values.push(row);
      }
      return { range: true, values: values };
    }

    function evaluate(node, sheet) {
      switch (node.k) {
        case "lit": return node.v;
        case "ref": {
          var target = resolveSheet(node.sheet, sheet);
          if (!target) return err("#REF!");
          if (node.ref.indexOf(":") === -1) return cellValue(target, node.ref.replace(/\$/g, ""));
          return rangeFrom(target, node.ref);
        }
        case "neg": {
          var v = toNumber(scalar(evaluate(node.a, sheet)));
          if (isErr(v)) return v;
          return node.sign === "-" ? -v : v;
        }
        case "pct": {
          var p = toNumber(scalar(evaluate(node.a, sheet)));
          return isErr(p) ? p : p / 100;
        }
        case "bin": {
          var a = scalar(evaluate(node.a, sheet));
          var b = scalar(evaluate(node.b, sheet));
          if (isErr(a)) return a;
          if (isErr(b)) return b;
          if (node.op === "&") return toText(a) + toText(b);
          if (["=", "<>", "<", ">", "<=", ">="].indexOf(node.op) !== -1) {
            var cmp;
            var an = a === null ? (typeof b === "string" ? "" : 0) : a;
            var bn = b === null ? (typeof a === "string" ? "" : 0) : b;
            if (typeof an === "number" && typeof bn === "number") cmp = an - bn;
            else if (typeof an === "boolean" && typeof bn === "boolean") cmp = Number(an) - Number(bn);
            else if (typeof an === "number" && typeof bn === "string") cmp = -1;
            else if (typeof an === "string" && typeof bn === "number") cmp = 1;
            else { var sa = toText(an).toLowerCase(); var sb = toText(bn).toLowerCase(); cmp = sa < sb ? -1 : sa > sb ? 1 : 0; }
            switch (node.op) {
              case "=": return cmp === 0;
              case "<>": return cmp !== 0;
              case "<": return cmp < 0;
              case ">": return cmp > 0;
              case "<=": return cmp <= 0;
              default: return cmp >= 0;
            }
          }
          var x = toNumber(a);
          var y = toNumber(b);
          if (isErr(x)) return x;
          if (isErr(y)) return y;
          switch (node.op) {
            case "+": return x + y;
            case "-": return x - y;
            case "*": return x * y;
            case "/": return y === 0 ? err("#DIV/0!") : x / y;
            default: { var pw = Math.pow(x, y); return isFinite(pw) ? pw : err("#NUM!"); }
          }
        }
        case "fn": {
          var name = node.name;
          if (name === "IF") {
            var condition = toBool(scalar(evaluate(node.args[0], sheet)));
            if (isErr(condition)) return condition;
            if (condition) return node.args[1] ? evaluate(node.args[1], sheet) : true;
            return node.args[2] ? evaluate(node.args[2], sheet) : false;
          }
          if (name === "IFS") {
            for (var i = 0; i + 1 < node.args.length; i += 2) {
              var test = toBool(scalar(evaluate(node.args[i], sheet)));
              if (isErr(test)) return test;
              if (test) return evaluate(node.args[i + 1], sheet);
            }
            return err("#N/A");
          }
          if (name === "IFERROR") {
            var first = scalar(evaluate(node.args[0], sheet));
            return isErr(first) ? (node.args[1] ? evaluate(node.args[1], sheet) : "") : first;
          }
          var fn = FUNCTIONS[name];
          if (!fn) return err("#NAME?");
          var args = node.args.map(function (arg) { return evaluate(arg, sheet); });
          for (var j = 0; j < args.length; j += 1) if (isErr(args[j])) return args[j];
          var out = fn(args);
          if (typeof out === "number" && !isFinite(out)) return err("#NUM!");
          return out;
        }
        default: return err("#ERROR!");
      }
    }

    return {
      value: function (sheetName, id) {
        var sheet = resolveSheet(sheetName, null);
        return sheet ? cellValue(sheet, String(id).toUpperCase()) : null;
      },
    };
  }

  function displayValue(value) {
    if (value === null || value === undefined) return "";
    if (isErr(value)) return value.error;
    if (typeof value === "boolean") return value ? "TRUE" : "FALSE";
    if (typeof value === "number") return formatNumber(value);
    return String(value);
  }

  // Moves the relative references in a formula, as Excel does when a formula is copied or filled.
  function shiftFormula(raw, rowOffset, colOffset) {
    var text = String(raw || "");
    if (text[0] !== "=") return text;
    var out = "";
    var inString = false;
    var segment = "";
    function shift(part) {
      return part.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/g, function (match, absCol, col, absRow, row, offset, whole) {
        var before = whole[offset - 1];
        if (before && /[A-Za-z0-9_.]/.test(before)) return match;
        var c = absCol ? colToIndex(col) : colToIndex(col) + colOffset;
        var r = absRow ? Number(row) - 1 : Number(row) - 1 + rowOffset;
        if (c < 0 || r < 0) return "#REF!";
        return absCol + indexToCol(c) + absRow + (r + 1);
      });
    }
    for (var i = 0; i < text.length; i += 1) {
      var ch = text[i];
      if (ch === '"') {
        if (inString) { out += segment + ch; segment = ""; inString = false; }
        else { out += shift(segment) + ch; segment = ""; inString = true; }
      } else segment += ch;
    }
    out += inString ? segment : shift(segment);
    return out;
  }

  // A workbook made from data tables: one sheet per table, header in row 1.
  function workbookFromTables(tables) {
    var list = normalizeTables(tables);
    var sheets = list.map(function (table) {
      var parsed = parseCsv(table.csv);
      var cells = {};
      parsed.columns.forEach(function (name, c) { cells[cellId(c, 0)] = name; });
      parsed.rows.forEach(function (row, r) { row.forEach(function (value, c) { if (value !== "") cells[cellId(c, r + 1)] = value; }); });
      return { name: table.name, cells: cells };
    });
    if (!sheets.length) sheets.push({ name: "Sheet1", cells: {} });
    return { sheets: sheets };
  }

  function normalizeWorkbook(value) {
    var sheets = value && Array.isArray(value.sheets) ? value.sheets : [];
    var count = 0;
    var out = sheets.slice(0, 10).map(function (sheet, index) {
      var name = String((sheet && sheet.name) || ("Sheet" + (index + 1))).replace(/[^A-Za-z0-9_ ]/g, "").slice(0, 31) || ("Sheet" + (index + 1));
      var cells = {};
      Object.keys((sheet && sheet.cells) || {}).forEach(function (id) {
        if (count >= MAX_CELLS) return;
        var key = String(id).toUpperCase();
        var raw = sheet.cells[id];
        if (!/^[A-Z]{1,3}\d{1,5}$/.test(key) || raw === null || raw === undefined || raw === "") return;
        cells[key] = String(raw).slice(0, 2000);
        count += 1;
      });
      var widths = {};
      Object.keys((sheet && sheet.widths) || {}).forEach(function (col) {
        if (/^[A-Z]{1,3}$/.test(col)) widths[col] = Math.max(40, Math.min(600, Number(sheet.widths[col]) || 100));
      });
      return { name: name, cells: cells, widths: widths };
    });
    return { sheets: out.length ? out : [{ name: "Sheet1", cells: {}, widths: {} }] };
  }

  // ── Dashboards ─────────────────────────────────────────────────────────────
  // A dashboard is { title, charts: [chart], insights } and each chart
  // { id, type, table, x, y, agg, group, filterField, filterOp, filterValue, sort, limit, title }.
  var CHART_TYPES = ["bar", "column", "line", "pie", "scatter", "kpi", "table"];
  var AGGREGATIONS = ["count", "sum", "avg", "min", "max", "distinct"];

  function normalizeDashboard(value) {
    var dashboard = value && typeof value === "object" ? value : {};
    var charts = Array.isArray(dashboard.charts) ? dashboard.charts.slice(0, 12) : [];
    return {
      title: String(dashboard.title || "").slice(0, 120),
      insights: String(dashboard.insights || "").slice(0, 6000),
      charts: charts.map(function (chart, index) {
        chart = chart || {};
        return {
          id: String(chart.id || ("chart-" + (index + 1))).slice(0, 40),
          type: CHART_TYPES.indexOf(chart.type) !== -1 ? chart.type : "bar",
          title: String(chart.title || "").slice(0, 120),
          table: String(chart.table || "").slice(0, 41),
          x: String(chart.x || "").slice(0, 60),
          y: String(chart.y || "").slice(0, 60),
          agg: AGGREGATIONS.indexOf(chart.agg) !== -1 ? chart.agg : "sum",
          group: ["none", "month", "year"].indexOf(chart.group) !== -1 ? chart.group : "none",
          filterField: String(chart.filterField || "").slice(0, 60),
          filterOp: ["=", "!=", ">", "<", ">=", "<=", "contains"].indexOf(chart.filterOp) !== -1 ? chart.filterOp : "=",
          filterValue: String(chart.filterValue == null ? "" : chart.filterValue).slice(0, 120),
          sort: ["none", "value-desc", "value-asc", "label"].indexOf(chart.sort) !== -1 ? chart.sort : "none",
          limit: Math.max(0, Math.min(100, Number(chart.limit) || 0)),
          // Student-chosen colours: the main colour, and one per donut slice (by label).
          color: cleanColor(chart.color),
          sliceColors: cleanSliceColors(chart.sliceColors),
        };
      }),
    };
  }

  // Only "#rrggbb" colours are kept.
  function cleanColor(value) {
    var text = String(value || "").trim();
    return /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : "";
  }
  function cleanSliceColors(value) {
    var result = {};
    if (!value || typeof value !== "object" || Array.isArray(value)) return result;
    Object.keys(value).slice(0, 40).forEach(function (label) {
      var color = cleanColor(value[label]);
      if (color) result[String(label).slice(0, 80)] = color;
    });
    return result;
  }

  function passesFilter(value, op, target) {
    if (target === "") return true;
    // Like SQL: a blank cell never passes a <, >, <=, >= or contains test.
    if ((value === null || value === undefined || value === "") && op !== "=" && op !== "!=") return false;
    var numeric = typeof value === "number" && isNumberText(target);
    var a = numeric ? value : String(value == null ? "" : value).toLowerCase();
    var b = numeric ? Number(target) : String(target).toLowerCase();
    switch (op) {
      case "!=": return a !== b;
      case ">": return a > b;
      case "<": return a < b;
      case ">=": return a >= b;
      case "<=": return a <= b;
      case "contains": return String(a).indexOf(String(b)) !== -1;
      default: return a === b;
    }
  }

  // "2025-01-26", "2025/1/26", "26-01-2025", "26/01/2025", "26.01.2025", "2025-01" → "2025-01-26"
  // style keys (day first, as in India); anything else → null.
  function dateKey(value) {
    var text = String(value == null ? "" : value).trim();
    var pad = function (n) { return (Number(n) < 10 ? "0" : "") + Number(n); };
    var m = text.match(/^(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})(?:$|[ T])/);
    if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return m[1] + "-" + pad(m[2]) + "-" + pad(m[3]);
    m = text.match(/^(\d{1,2})[-\/.](\d{1,2})[-\/.](\d{4})(?:$|[ T])/);
    if (m && Number(m[2]) >= 1 && Number(m[2]) <= 12) return m[3] + "-" + pad(m[2]) + "-" + pad(m[1]);
    m = text.match(/^(\d{4})-(\d{2})$/);
    if (m) return m[1] + "-" + m[2] + "-01";
    return null;
  }

  function groupLabel(value, group) {
    if (value === null || value === undefined || value === "") return "(blank)";
    var text = String(value);
    var date = group === "month" || group === "year" ? dateKey(text) : null;
    if (group === "month" && date) return date.slice(0, 7);
    if (group === "year" && date) return date.slice(0, 4);
    return typeof value === "number" ? formatNumber(value) : text;
  }

  // Data for one chart: { labels, values } for bar/column/line/pie, { points } for scatter,
  // { value } for kpi, { columns, rows } for table; or { error }.
  function chartData(chart, tables) {
    var source = (tables || []).filter(function (t) { return t.name === chart.table; })[0];
    if (!source) return { error: "Choose a table." };
    var index = {};
    source.columns.forEach(function (column, i) { index[column.name] = i; });
    var rows = source.rows;
    if (chart.filterField && index[chart.filterField] !== undefined && chart.filterValue !== "") {
      var fi = index[chart.filterField];
      rows = rows.filter(function (row) { return passesFilter(row[fi], chart.filterOp, chart.filterValue); });
    }
    var yi = index[chart.y];
    function aggregate(list) {
      if (chart.agg === "count") return list.length;
      // Like SQL COUNT(DISTINCT y): blanks are not counted.
      if (chart.agg === "distinct") { var seen = {}; list.forEach(function (row) { var v = row[yi]; if (v !== null && v !== undefined && v !== "") seen[typeof v + ":" + v] = true; }); return yi === undefined ? 0 : Object.keys(seen).length; }
      if (yi === undefined) return null;
      var nums = list.map(function (row) { return row[yi]; }).filter(function (v) { return typeof v === "number"; });
      if (!nums.length) return 0;
      if (chart.agg === "sum") return nums.reduce(function (s, v) { return s + v; }, 0);
      if (chart.agg === "avg") return nums.reduce(function (s, v) { return s + v; }, 0) / nums.length;
      if (chart.agg === "min") return Math.min.apply(null, nums);
      return Math.max.apply(null, nums);
    }
    if (chart.agg !== "count" && chart.type !== "table" && chart.type !== "scatter" && yi === undefined) return { error: "Choose a value field." };
    if (chart.type === "kpi") return { value: aggregate(rows), rows: rows.length };
    if (chart.type === "table") {
      var limitRows = chart.limit || 50;
      return { columns: source.columns.map(function (c) { return c.name; }), rows: rows.slice(0, limitRows), total: rows.length };
    }
    var xi = index[chart.x];
    if (xi === undefined) return { error: "Choose a field for the " + (chart.type === "scatter" ? "X axis" : "categories") + "." };
    if (chart.type === "scatter") {
      if (yi === undefined) return { error: "Choose a value field." };
      return { points: rows.filter(function (row) { return typeof row[xi] === "number" && typeof row[yi] === "number"; }).slice(0, 2000).map(function (row) { return [row[xi], row[yi]]; }) };
    }
    var groups = {};
    var keys = {};
    var order = [];
    rows.forEach(function (row) {
      var label = groupLabel(row[xi], chart.group);
      if (!groups[label]) {
        groups[label] = [];
        order.push(label);
        keys[label] = typeof row[xi] === "number" && chart.group === "none" ? row[xi] : label;
      }
      groups[label].push(row);
    });
    var items = order.map(function (label) { return { label: label, key: keys[label], value: aggregate(groups[label]) }; });
    // Numbers sort as numbers (5 before 10); "(blank)" goes last; equal values keep a stable label order.
    var byLabel = function (a, b) {
      if ((a.label === "(blank)") !== (b.label === "(blank)")) return a.label === "(blank)" ? 1 : -1;
      return compareValues(a.key, b.key);
    };
    if (chart.sort === "value-desc") items.sort(function (a, b) { return (b.value - a.value) || byLabel(a, b); });
    else if (chart.sort === "value-asc") items.sort(function (a, b) { return (a.value - b.value) || byLabel(a, b); });
    else if (chart.sort === "label" || chart.type === "line" || chart.group !== "none") items.sort(byLabel);
    if (chart.limit) items = items.slice(0, chart.limit);
    if (items.length > 200) items = items.slice(0, 200);
    return { labels: items.map(function (i) { return i.label; }), values: items.map(function (i) { return i.value; }) };
  }

  return {
    TABLE_NAME_PATTERN: TABLE_NAME_PATTERN,
    parseCsv: parseCsv,
    tableFromCsv: tableFromCsv,
    normalizeTables: normalizeTables,
    tablesToSql: tablesToSql,
    lastResult: lastResult,
    runSql: runSql,
    dateKey: dateKey,
    compareResults: compareResults,
    colToIndex: colToIndex,
    indexToCol: indexToCol,
    cellId: cellId,
    parseCellId: parseCellId,
    parseFormula: parseFormula,
    createWorkbookEngine: createWorkbookEngine,
    displayValue: displayValue,
    isError: isErr,
    shiftFormula: shiftFormula,
    workbookFromTables: workbookFromTables,
    normalizeWorkbook: normalizeWorkbook,
    FUNCTION_NAMES: FUNCTION_NAMES,
    CHART_TYPES: CHART_TYPES,
    AGGREGATIONS: AGGREGATIONS,
    normalizeDashboard: normalizeDashboard,
    chartData: chartData,
    formatNumber: formatNumber,
  };
});
