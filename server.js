// Live camera relay: the ESP32 uploads JPEG frames, a browser watches them. No dependencies.
//   Device : GET  /api/want   -> {"watch":true|false}     (cheap poll while nobody is watching)
//            POST /api/frame  -> body = JPEG, X-Meta = small JSON, replies {"watch":true|false}
//   Viewer : GET  /api/frame?seq=N  -> long-poll (up to 8 s) for a frame newer than N; 204 if none
//   Tokens : DEVICE_TOKEN (device) and VIEW_TOKEN (browser) come from environment variables, sent in the X-Token header.
const http = require("http");
const crypto = require("crypto");

const PORT = process.env.PORT || 3000;
const DEVICE_TOKEN = process.env.DEVICE_TOKEN || "";
const VIEW_TOKEN = process.env.VIEW_TOKEN || "";
if (!DEVICE_TOKEN || !VIEW_TOKEN) { console.error("Set DEVICE_TOKEN and VIEW_TOKEN"); process.exit(1); }

const MAX_FRAME = 300 * 1024;
const WATCH_WINDOW_MS = 15000;           // the device is told to stream while a viewer polled within this time

const PAGE = "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>Live camera</title>\n<style>\n:root{--bg:#f3f5f8;--card:#fff;--ink:#14213d;--mut:#6b7686;--line:#e3e8ef;--acc:#1f6feb;--ok:#1a9d5a;--bad:#d64545}\n@media (prefers-color-scheme:dark){:root{--bg:#0e131b;--card:#171e29;--ink:#e8edf5;--mut:#93a0b4;--line:#263041;--acc:#5b9bff;--ok:#4cc38a;--bad:#ff7b7b}}\n*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,Roboto,sans-serif;background:var(--bg);color:var(--ink)}\nmain{max-width:720px;margin:0 auto;padding:16px}\n.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px}\ncanvas{width:100%;border-radius:12px;background:#000;display:block}\nbutton,input{font:inherit;padding:9px 12px;border-radius:9px;border:1px solid var(--line);background:var(--bg);color:var(--ink)}\nbutton{background:var(--acc);color:#fff;border:0;font-weight:600;cursor:pointer}\n.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px}.grow{flex:1}.mut{color:var(--mut);font-size:13px}\n.chip{font-size:12px;padding:3px 9px;border-radius:99px;background:var(--line);color:var(--mut)}.ok{color:var(--ok)}.bad{color:var(--bad)}\n.hide{display:none}\n</style></head><body><main>\n<div id=\"login\" class=\"card hide\"><h2 style=\"margin-top:0\">Live camera</h2>\n <div class=\"row\"><input id=\"tok\" type=\"password\" class=\"grow\" placeholder=\"Viewer password\"><button id=\"go\">Watch</button></div>\n <div id=\"loginMsg\" class=\"mut\"></div></div>\n<div id=\"view\" class=\"card hide\">\n <div class=\"row\"><b class=\"grow\">Live camera</b><span id=\"chip\" class=\"chip\">Starting</span><button id=\"stop\">Pause</button></div>\n <canvas id=\"cv\" width=\"320\" height=\"240\"></canvas>\n <div class=\"row mut\" style=\"margin:8px 0 0\"><span id=\"fps\">&mdash;</span><span id=\"info\"></span></div>\n <p class=\"mut\" style=\"margin-bottom:0\" id=\"hint\"></p>\n</div>\n<script>\nconst $=id=>document.getElementById(id); let token=localStorage.getItem(\"view_token\")||\"\", seq=0, on=false;\nfunction chip(t,c){const e=$(\"chip\");e.textContent=t;e.className=\"chip \"+(c||\"\");}\nasync function loop(){\n  if(on)return; on=true; $(\"stop\").textContent=\"Pause\"; const cv=$(\"cv\"),g=cv.getContext(\"2d\"); let frames=0,t0=performance.now(),fails=0,first=true;\n  while(on){\n    try{\n      const r=await fetch(\"/api/frame?seq=\"+seq,{headers:{\"X-Token\":token},cache:\"no-store\"});\n      if(r.status===401){on=false;localStorage.removeItem(\"view_token\");$(\"view\").classList.add(\"hide\");$(\"login\").classList.remove(\"hide\");$(\"loginMsg\").textContent=\"Wrong password\";break;}\n      fails=0;\n      if(r.status===204){const da=+r.headers.get(\"X-Device-Age\");\n        chip(da<0||da>20000?\"Device offline\":\"Waiting for picture\",da<0||da>20000?\"bad\":\"\");\n        $(\"hint\").textContent=da<0||da>20000?\"The device has not contacted the server recently. Check its power and Wi-Fi.\":\"The device starts sending within a few seconds.\"; continue;}\n      seq=+r.headers.get(\"X-Seq\"); const blob=await r.blob(); const img=await createImageBitmap(blob);\n      cv.width=img.width;cv.height=img.height;g.drawImage(img,0,0);\n      let m={}; try{m=JSON.parse(atob(r.headers.get(\"X-Meta\")||\"e30=\"));}catch(e){}\n      if(m.boxes&&m.fw){g.lineWidth=2;g.strokeStyle=\"#4cc38a\";const sx=img.width/m.fw,sy=img.height/m.fh;for(const b of m.boxes)g.strokeRect(b.x1*sx,b.y1*sy,(b.x2-b.x1)*sx,(b.y2-b.y1)*sy);}\n      const age=+r.headers.get(\"X-Age\"); chip(age>5000?\"Delayed\":\"Live\",age>5000?\"bad\":\"ok\"); $(\"hint\").textContent=\"\";\n      $(\"info\").textContent=(m.faces!=null?\" \u00b7 faces: \"+m.faces:\"\")+(m.last?\" \u00b7 last marked: \"+m.last:\"\");\n      frames++; const dt=(performance.now()-t0)/1000; if(dt>=3){$(\"fps\").textContent=(frames/dt).toFixed(1)+\" pictures/s\";frames=0;t0=performance.now();}\n    }catch(e){fails++;chip(\"No connection\",\"bad\");await new Promise(r=>setTimeout(r,Math.min(5000,500*fails)));}\n  }\n  on=false;\n}\n$(\"stop\").onclick=()=>{if(on){on=false;$(\"stop\").textContent=\"Resume\";chip(\"Paused\");}else loop();};\ndocument.addEventListener(\"visibilitychange\",()=>{if(document.hidden)on=false;else if(token&&!on&&$(\"stop\").textContent===\"Pause\")loop();});\n$(\"go\").onclick=()=>{token=$(\"tok\").value.trim();if(!token)return;localStorage.setItem(\"view_token\",token);$(\"login\").classList.add(\"hide\");$(\"view\").classList.remove(\"hide\");loop();};\nif(token){$(\"view\").classList.remove(\"hide\");loop();}else $(\"login\").classList.remove(\"hide\");\n</script></main></body></html>\n";

let frame = null, meta = "{}", seq = 0, frameAt = 0, deviceSeen = 0, lastViewer = 0;
let waiters = [];                         // pending viewer long-polls

const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y); };
const watching = () => Date.now() - lastViewer < WATCH_WINDOW_MS;
const json = (res, code, obj) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(obj)); };
const deny = res => setTimeout(() => json(res, 401, { error: "bad token" }), 400);   // small delay slows guessing

function sendFrame(res) {
  res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-store", "X-Seq": String(seq),
    "X-Meta": Buffer.from(meta).toString("base64"), "X-Age": String(Date.now() - frameAt),
    "X-Device-Age": String(deviceSeen ? Date.now() - deviceSeen : -1), "Access-Control-Expose-Headers": "X-Seq,X-Meta,X-Age,X-Device-Age" });
  res.end(frame);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://x");
  const tok = req.headers["x-token"] || "";

  if (url.pathname === "/healthz") { res.writeHead(200); return res.end("ok"); }

  if (url.pathname === "/api/want" && req.method === "GET") {
    if (!same(tok, DEVICE_TOKEN)) return deny(res);
    deviceSeen = Date.now();
    return json(res, 200, { watch: watching() });
  }

  if (url.pathname === "/api/frame" && req.method === "POST") {
    if (!same(tok, DEVICE_TOKEN)) return deny(res);
    const chunks = []; let size = 0;
    req.on("data", c => { size += c.length; if (size > MAX_FRAME) { req.destroy(); } else chunks.push(c); });
    req.on("end", () => {
      if (size > MAX_FRAME || size < 100) return json(res, 400, { error: "bad frame" });
      frame = Buffer.concat(chunks); seq++; frameAt = deviceSeen = Date.now();
      const m = String(req.headers["x-meta"] || "{}"); meta = m.length < 600 ? m : "{}";
      const w = waiters; waiters = []; w.forEach(f => f());
      json(res, 200, { watch: watching() });
    });
    return;
  }

  if (url.pathname === "/api/frame" && req.method === "GET") {
    if (!same(tok, VIEW_TOKEN)) return deny(res);
    lastViewer = Date.now();
    const since = parseInt(url.searchParams.get("seq") || "0", 10);
    if (frame && seq > since) return sendFrame(res);
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(t); lastViewer = Date.now();
      if (frame && seq > since) sendFrame(res); else { res.writeHead(204, { "X-Device-Age": String(deviceSeen ? Date.now() - deviceSeen : -1), "Access-Control-Expose-Headers": "X-Device-Age" }); res.end(); } };
    const t = setTimeout(finish, 8000);
    waiters.push(finish);
    req.on("close", () => { done = true; clearTimeout(t); });
    return;
  }

  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    return res.end(PAGE);
  }
  res.writeHead(404); res.end("not found");
});
server.listen(PORT, () => console.log("relay listening on", PORT));
