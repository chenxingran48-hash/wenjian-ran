const http = require("http");
const fs = require("fs/promises");
const path = require("path");
const { execFile } = require("child_process");
const crypto = require("crypto");

const root = __dirname;
const port = Number(process.env.PORT || 8787);
const nodePath = process.env.CODEX_NODE_PATH || process.execPath;
const adminPassword = process.env.ADMIN_PASSWORD || "";
const adminSession = crypto.randomBytes(32).toString("hex");
const dataDir = process.env.DATA_DIR || root;
const dataPath = path.join(dataDir, "data.json");
const uploadsDir = path.join(dataDir, "uploads");

const types = {
  ".html": "text/html; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".jpg": "image/jpeg",
  ".png": "image/png"
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function redirect(res, location) {
  res.writeHead(302, { location, "cache-control": "no-store" });
  res.end();
}

function parseCookies(req) {
  return Object.fromEntries(String(req.headers.cookie || "")
    .split(";")
    .map(part => part.trim())
    .filter(Boolean)
    .map(part => {
      const index = part.indexOf("=");
      return index === -1 ? [part, ""] : [part.slice(0, index), decodeURIComponent(part.slice(index + 1))];
    }));
}

function isAuthed(req) {
  return parseCookies(req).admin_session === adminSession;
}

function requireAdmin(req, res, wantsJson = true) {
  if (isAuthed(req)) return true;
  if (wantsJson) {
    send(res, 401, JSON.stringify({ error: "请先登录后台" }), types[".json"]);
  } else {
    redirect(res, "/admin-login");
  }
  return false;
}

function loginPage(message = "") {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>后台登录</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      color: #f3f0e8;
      font-family: "Noto Serif SC", "Songti SC", SimSun, serif;
      background:
        linear-gradient(90deg, rgba(0,0,0,.72), rgba(0,0,0,.28), rgba(0,0,0,.78)),
        url("assets/taishan-ink-bg.png") center 18% / cover fixed no-repeat,
        #080909;
    }
    .card {
      width: min(420px, calc(100% - 32px));
      padding: 28px;
      border: 1px solid rgba(255,255,255,.16);
      background: linear-gradient(140deg, rgba(255,255,255,.08), rgba(255,255,255,.025)), rgba(8,9,9,.68);
      backdrop-filter: blur(12px);
      box-shadow: 0 28px 80px rgba(0,0,0,.35);
    }
    h1 { margin: 0 0 10px; font-weight: 500; letter-spacing: .12em; }
    p { color: rgba(243,240,232,.68); line-height: 1.8; }
    input {
      width: 100%;
      height: 46px;
      margin: 14px 0;
      padding: 0 12px;
      color: #f3f0e8;
      border: 1px solid rgba(255,255,255,.22);
      background: rgba(0,0,0,.36);
      outline: none;
      font: inherit;
    }
    button {
      width: 100%;
      height: 46px;
      border: 1px solid rgba(255,255,255,.24);
      color: #f3f0e8;
      background: rgba(169,31,36,.76);
      font: inherit;
      cursor: pointer;
    }
    .msg { color: #ffad9d; min-height: 24px; }
  </style>
</head>
<body>
  <form class="card" method="post" action="/admin-login">
    <h1>后台登录</h1>
    <p>请输入后台密码，登录后才能上传 Excel 更新主榜。</p>
    <input name="password" type="password" placeholder="后台密码" autofocus>
    <button type="submit">进入后台</button>
    <div class="msg">${message}</div>
  </form>
</body>
</html>`;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 2_000_000) {
        req.destroy();
        reject(new Error("数据太大"));
      }
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function readBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", chunk => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 20_000_000) {
        req.destroy();
        reject(new Error("文件太大"));
      }
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function parseMultipart(buffer, contentType) {
  const boundaryMatch = contentType.match(/boundary=(.+)$/);
  if (!boundaryMatch) return [];
  const boundaryText = boundaryMatch[1].replace(/^"|"$/g, "");
  const boundary = Buffer.from(`--${boundaryText}`);
  const files = [];

  let start = buffer.indexOf(boundary);
  while (start !== -1) {
    let partStart = start + boundary.length;
    if (buffer.subarray(partStart, partStart + 2).toString() === "--") break;
    if (buffer.subarray(partStart, partStart + 2).toString() === "\r\n") partStart += 2;
    else if (buffer.subarray(partStart, partStart + 1).toString() === "\n") partStart += 1;

    const next = buffer.indexOf(boundary, partStart);
    if (next === -1) break;

    let partEnd = next;
    if (buffer.subarray(partEnd - 2, partEnd).toString() === "\r\n") partEnd -= 2;
    else if (buffer.subarray(partEnd - 1, partEnd).toString() === "\n") partEnd -= 1;

    const part = buffer.subarray(partStart, partEnd);
    let split = part.indexOf(Buffer.from("\r\n\r\n"));
    let headerSize = 4;
    if (split === -1) {
      split = part.indexOf(Buffer.from("\n\n"));
      headerSize = 2;
    }

    if (split !== -1) {
      const header = part.subarray(0, split).toString("utf8");
      const body = part.subarray(split + headerSize);
      const nameMatch = header.match(/name="([^"]+)"/);
      const fileMatch = header.match(/filename="([^"]*)"/);
      const typeMatch = header.match(/Content-Type:\s*([^\r\n]+)/i);
      if (nameMatch && fileMatch && fileMatch[1] && (nameMatch[1] === "files" || nameMatch[1] === "file")) {
        files.push({
          filename: fileMatch[1],
          type: typeMatch ? typeMatch[1] : "application/octet-stream",
          body
        });
      }
    }
    start = next;
  }

  return files;
}

async function ocrSpace(file) {
  const form = new FormData();
  form.append("apikey", process.env.OCR_SPACE_KEY || "helloworld");
  form.append("language", "chs");
  form.append("OCREngine", "2");
  form.append("scale", "true");
  form.append("isTable", "true");
  form.append("file", new Blob([file.body], { type: file.type }), file.filename);

  const res = await fetch("https://api.ocr.space/parse/image", {
    method: "POST",
    body: form
  });
  const json = await res.json();
  if (!res.ok || json.IsErroredOnProcessing) {
    const msg = Array.isArray(json.ErrorMessage) ? json.ErrorMessage.join("；") : json.ErrorMessage;
    throw new Error(msg || "云识别失败");
  }
  return (json.ParsedResults || []).map(item => item.ParsedText || "").join("\n");
}

function parseExcelFile(filePath) {
  return new Promise((resolve, reject) => {
    execFile(nodePath, [path.join(root, "parse_excel.mjs"), filePath], {
      cwd: root,
      env: {
        ...process.env,
        NODE_PATH: path.join(root, "node_modules")
      },
      maxBuffer: 2_000_000
    }, (error, stdout, stderr) => {
      if (error) return reject(new Error(stderr || error.message));
      try {
        resolve(JSON.parse(stdout).items || []);
      } catch (err) {
        reject(new Error("Excel 读取失败"));
      }
    });
  });
}

function cleanItems(items) {
  const seen = new Set();
  return items
    .map(item => ({
      name: String(item.name || "").trim(),
      realm: String(item.realm || "").trim(),
      power: Number(item.power)
    }))
    .filter(item => item.name && item.realm && Number.isFinite(item.power))
    .sort((a, b) => b.power - a.power)
    .filter(item => {
      const key = `${item.name}|${item.realm}|${item.power}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function ensureDataFile() {
  try {
    await fs.access(dataPath);
  } catch {
    await fs.mkdir(dataDir, { recursive: true });
    await fs.copyFile(path.join(root, "data.json"), dataPath);
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (req.method === "GET" && url.pathname === "/") {
      const html = await fs.readFile(path.join(root, "rank.html"));
      return send(res, 200, html, types[".html"]);
    }

    if (req.method === "GET" && url.pathname === "/admin-login") {
      return send(res, 200, loginPage(), types[".html"]);
    }

    if (req.method === "POST" && url.pathname === "/admin-login") {
      const body = new URLSearchParams(await readBody(req));
      if (body.get("password") === adminPassword) {
        res.writeHead(302, {
          location: "/admin",
          "set-cookie": `admin_session=${encodeURIComponent(adminSession)}; HttpOnly; SameSite=Lax; Path=/`,
          "cache-control": "no-store"
        });
        return res.end();
      }
      return send(res, 401, loginPage("密码不对，请重新输入。"), types[".html"]);
    }

    if (req.method === "POST" && url.pathname === "/admin-logout") {
      res.writeHead(302, {
        location: "/admin-login",
        "set-cookie": "admin_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0",
        "cache-control": "no-store"
      });
      return res.end();
    }

    if (req.method === "GET" && url.pathname === "/admin") {
      if (!requireAdmin(req, res, false)) return;
      const html = await fs.readFile(path.join(root, "admin.html"));
      return send(res, 200, html, types[".html"]);
    }

    if (req.method === "GET" && url.pathname === "/api/rankings") {
      const json = await fs.readFile(dataPath, "utf8");
      return send(res, 200, json, types[".json"]);
    }

    if (req.method === "POST" && url.pathname === "/api/rankings") {
      if (!requireAdmin(req, res)) return;
      const payload = JSON.parse(await readBody(req));
      const items = cleanItems(payload.items || []);
      if (!items.length) return send(res, 400, JSON.stringify({ error: "没有可保存的数据" }), types[".json"]);

      const data = {
        updatedAt: new Date().toISOString(),
        source: payload.source || "后台上传截图后整理",
        items
      };
      await fs.mkdir(dataDir, { recursive: true });
      await fs.writeFile(dataPath, JSON.stringify(data, null, 2), "utf8");
      return send(res, 200, JSON.stringify({ ok: true, count: items.length, updatedAt: data.updatedAt }), types[".json"]);
    }

    if (req.method === "POST" && url.pathname === "/api/ocr") {
      if (!requireAdmin(req, res)) return;
      const buffer = await readBuffer(req);
      const files = parseMultipart(buffer, req.headers["content-type"] || "");
      if (!files.length) return send(res, 400, JSON.stringify({ error: "没有收到截图" }), types[".json"]);

      const texts = [];
      for (const file of files) {
        texts.push(await ocrSpace(file));
      }
      return send(res, 200, JSON.stringify({ text: texts.join("\n\n") }), types[".json"]);
    }

    if (req.method === "POST" && url.pathname === "/api/upload-excel") {
      if (!requireAdmin(req, res)) return;
      const buffer = await readBuffer(req);
      const files = parseMultipart(buffer, req.headers["content-type"] || "");
      if (!files.length) return send(res, 400, JSON.stringify({ error: "没有收到 Excel 文件" }), types[".json"]);

      await fs.mkdir(uploadsDir, { recursive: true });
      const safeName = `${Date.now()}-${files[0].filename.replace(/[^\u4e00-\u9fa5A-Za-z0-9._-]/g, "_")}`;
      const uploadPath = path.join(uploadsDir, safeName);
      await fs.writeFile(uploadPath, files[0].body);

      const items = cleanItems(await parseExcelFile(uploadPath));
      if (!items.length) return send(res, 400, JSON.stringify({ error: "Excel 里没有读到昵称、位面、战力" }), types[".json"]);

      const data = {
        updatedAt: new Date().toISOString(),
        source: `Excel上传：${files[0].filename}`,
        items
      };
      await fs.mkdir(dataDir, { recursive: true });
      await fs.writeFile(dataPath, JSON.stringify(data, null, 2), "utf8");
      return send(res, 200, JSON.stringify({ ok: true, count: items.length, updatedAt: data.updatedAt, items }), types[".json"]);
    }

    if (req.method === "GET") {
      if (url.pathname === "/admin.html") {
        if (!requireAdmin(req, res, false)) return;
      }
      const safePath = path.normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
      const file = path.join(root, safePath === "/" ? "rank.html" : safePath);
      if (!file.startsWith(root)) return send(res, 403, "禁止访问");
      const body = await fs.readFile(file);
      return send(res, 200, body, types[path.extname(file).toLowerCase()] || "application/octet-stream");
    }

    send(res, 404, "没找到");
  } catch (err) {
    send(res, 500, err.message || "出错了");
  }
});

ensureDataFile().then(() => {
  server.listen(port, () => {
    console.log(`主榜：http://127.0.0.1:${port}/`);
    console.log(`后台：http://127.0.0.1:${port}/admin`);
  });
}).catch(err => {
  console.error(err);
  process.exit(1);
});
