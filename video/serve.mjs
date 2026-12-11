#!/usr/bin/env node
/* コマを撮るあいだだけリポジトリを配る小さなサーバー。
 *
 *   node video/serve.mjs <ポート> <配る根>
 *
 * render.mjs から別のプロセスとして起こす。同じプロセスに置いてはいけない。
 * render.mjs は agent-browser を spawnSync で呼ぶので、その間 event loop が
 * 止まり、同居させるとブラウザからの要求に答えられず open が返らなくなる。
 *
 * Cache-Control: no-store を必ず付ける。これが無いと、場面の CSS を直しても
 * 前回の版が使われ、古い見た目のまま書き出される。
 */

import { readFile } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";

const PORT = Number(process.argv[2]);
const ROOT = resolve(process.argv[3]);

const TYPES = {
	".html": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".mjs": "text/javascript; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".png": "image/png",
	".jpg": "image/jpeg",
	".woff2": "font/woff2",
};

createServer((req, res) => {
	const rel = decodeURIComponent(req.url.split("?")[0].split("#")[0]).replace(/^\/+/, "");
	const path = resolve(ROOT, rel);
	if (path !== ROOT && !path.startsWith(ROOT + "/")) return res.writeHead(403).end();
	readFile(path, (err, buf) => {
		if (err) return res.writeHead(404).end();
		res.writeHead(200, {
			"content-type": TYPES[extname(path)] || "application/octet-stream",
			"cache-control": "no-store",
		});
		res.end(buf);
	});
}).listen(PORT, "127.0.0.1", () => console.log(`serving ${ROOT} on ${PORT}`));
