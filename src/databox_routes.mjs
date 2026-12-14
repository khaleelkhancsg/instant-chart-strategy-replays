// The learned databox's routes (server.mjs), taking `here` (the project folder) and `run` (how
// the fit command is started) so a test can point them at a temporary folder.
//
//   GET  /api/databox/labels   the labels: [{from, to, code}] (bar times in ms, DATABOX codes 1-5)
//   POST /api/databox/labels   {labels} replaces them (this machine only: it writes a file)
//   GET  /api/databox/model    the fitted model, or null
//   POST /api/databox/fit      runs databox_fit.mjs (a process of its own) and returns its report
//
// The labels live in data/databox_labels.json and the model in data/databox_model.json.

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fromThisMachine } from "./datajobs.mjs";
import { setDataboxModel } from "./databox_model.mjs";

export function validLabels(list) {
  if (!Array.isArray(list)) throw new Error("labels must be a list");
  if (list.length > 5000) throw new Error("at most 5,000 labels");
  return list.map((l, k) => {
    const from = Number(l && l.from), to = Number(l && l.to), code = Number(l && l.code);
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) throw new Error(`label ${k + 1}: from and to must be times with from <= to`);
    if (![1, 2, 3, 4, 5].includes(code)) throw new Error(`label ${k + 1}: code must be 1-5`);
    return { from, to, code };
  });
}

function runNode(here, args) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, ["--max-old-space-size=8192", ...args], { cwd: here });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => resolve({ code, out, err }));
    p.on("error", (e) => resolve({ code: -1, out, err: e.message }));
  });
}

export function databoxRoutes({ here, port, sendJson, readBody, run = (args) => runNode(here, args) }) {
  const LABELS = path.join(here, "data", "databox_labels.json"), MODEL = path.join(here, "data", "databox_model.json");
  const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return dflt; } };
  const load = () => { setDataboxModel(readJson(MODEL, null)); };
  load();
  let fitting = null;
  return async function handle(req, res, url) {
    const p = url.pathname;
    if (req.method === "POST" && !fromThisMachine(req, port)) { req.resume(); return sendJson(res, 403, { error: "Labels and fits only work on the computer the lab runs on" }); }
    if (p === "/api/databox/labels" && req.method === "GET") return sendJson(res, 200, readJson(LABELS, []));
    if (p === "/api/databox/labels" && req.method === "POST") {
      const body = await readBody(req);
      let labels; try { labels = validLabels(body.labels); } catch (e) { return sendJson(res, 400, { error: e.message }); }
      fs.mkdirSync(path.dirname(LABELS), { recursive: true });
      fs.writeFileSync(LABELS + ".tmp", JSON.stringify(labels, null, 1)); fs.renameSync(LABELS + ".tmp", LABELS);
      return sendJson(res, 200, { saved: labels.length });
    }
    if (p === "/api/databox/model") return sendJson(res, 200, readJson(MODEL, null));
    if (p === "/api/databox/fit" && req.method === "POST") {
      if (!fitting) fitting = run(["databox_fit.mjs", "--json"]).finally(() => { fitting = null; });
      const r = await fitting;
      let o = null; try { o = JSON.parse(r.out.trim().split(/\r?\n/).pop()); } catch { o = null; }
      if (!o) return sendJson(res, 500, { error: (r.err || r.out || "the fit did not report").trim().slice(-800) });
      if (!o.ok) return sendJson(res, 400, { error: o.error });
      load();
      return sendJson(res, 200, { ...o, model: readJson(MODEL, null) });
    }
    return sendJson(res, 404, { error: "Not found" });
  };
}
