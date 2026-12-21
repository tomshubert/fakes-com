// Renders the Scam Meter as PNGs for the Gmail panel (Gmail cards can only show images):
// office/addin/gauge/0.png (the meter in the middle ~65% of a wide white strip, so Gmail's full-width image stays modest)
//  ... 100.png in steps of 5. Run: node tools/office-addin/make-gauges.mjs
// (needs Python Playwright with Chromium installed).
import { gaugeSvg } from "./gauge.js";
import fs from "fs";
import { execFileSync } from "child_process";
const out = new URL("../../office/addin/gauge/", import.meta.url).pathname;
const html = (v) => `<html><body style="margin:0;background:#ffffff;color:#0f1d30"><div id="g" style="width:620px;padding:4px 0;display:flex;justify-content:center"><div style="width:400px">${gaugeSvg(v, { ink: "#0f1d30", width: 400 })}</div></div></body></html>`;
const jobs = [];
for (let v = 0; v <= 100; v += 5) { const f = `/tmp/gauge-${v}.html`; fs.writeFileSync(f, html(v)); jobs.push([f, `${out}${v}.png`]); }
fs.writeFileSync("/tmp/gauge-jobs.json", JSON.stringify(jobs));
execFileSync("python3", ["-c", `
import json
from playwright.sync_api import sync_playwright
jobs=json.load(open('/tmp/gauge-jobs.json'))
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':620,'height':300})
    for src,dst in jobs:
        pg.goto('file://'+src); pg.locator('#g').screenshot(path=dst)
    b.close()
`], { stdio: "inherit" });
console.log("wrote", jobs.length);
