#!/usr/bin/env node
/* PV を書き出す。
 *
 *   node video/render.mjs
 *
 * やること
 *   1. リポジトリの根を別プロセス（serve.mjs）から no-store で配る
 *   2. video/pv.html を1回だけ開き、#t=<秒> を付け替えながら1コマずつ撮る
 *      （ハッシュだけの移動はページを読み直さないので、コマ落ちも字の入れ替わりも起きない）
 *   3. ffmpeg で MP4 と WebM、cwebp でポスターを作り、public/ に置く
 *
 * 要るもの: agent-browser, ffmpeg（libx264 と libvpx-vp9）, cwebp
 */

import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const OUT = join(ROOT, "public");

/* pv.html のスマホは index.html のヒーローからの写し。ずれていたら止める。 */
const demoMarkup = (file) => {
	const s = readFileSync(join(ROOT, file), "utf8");
	const from = s.indexOf('<div class="stage" data-demo');
	if (from < 0) throw new Error(`${file} からデモのマークアップが見つかりません`);
	// <div> を数えて、対になる </div> までを取る
	let depth = 0;
	const tag = /<(\/?)div\b[^>]*>/g;
	tag.lastIndex = from;
	for (let m; (m = tag.exec(s)); ) {
		depth += m[1] ? -1 : 1;
		if (depth === 0) {
			return s
				.slice(from, m.index + m[0].length)
				.replace(/\s+/g, " ")
				// pv.html は素材を相対で読むので、そこだけは違っていてよい
				.replace(/"(?:\.\.\/public)?\/brand\//g, '"/brand/')
				.trim();
		}
	}
	throw new Error(`${file} のデモのマークアップが閉じていません`);
};

if (demoMarkup("index.html") !== demoMarkup("video/pv.html")) {
	throw new Error(
		"video/pv.html のスマホが index.html のヒーローとずれています。\n" +
			"index.html の <div class=\"stage\" data-demo …> から </figure> の手前までを写し直してください。",
	);
}

const FPS = 25;
const LENGTH = 40; // 秒。video/pv.css の時間割と pv.js の LENGTH に合わせる
const FRAMES = FPS * LENGTH;
const PORT = 4571;
const SESSION = `pv-render-${Date.now()}`; // 走るたびに新しくして、前回の頁と daemon を引きずらない
const POSTER_AT = 2.6; // ポスターにする時刻（タイトルが出きったところ）

const run = (cmd, args, opts = {}) => {
	const r = spawnSync(cmd, args, { encoding: "utf8", ...opts });
	if (r.status !== 0) throw new Error(`${cmd} ${args.join(" ")}\n${r.stderr || r.stdout}`);
	return r.stdout;
};

/* やり直しを入れておく。理由は2つ。
   ・最初の1回はブラウザの起動を待つので、返事が来る前に時間切れになりやすい
   ・1000 コマ撮るあいだに daemon がたまに取りこぼす
   open も screenshot も同じことを繰り返すだけなので、やり直して困らない。 */
const ab = (...args) => {
	let last;
	for (let i = 0; i < 6; i++) {
		try {
			return run("agent-browser", ["--session", SESSION, ...args], { cwd: ROOT });
		} catch (err) {
			last = err;
			spawnSync("sleep", ["3"]);
		}
	}
	throw last;
};

const dir = mkdtempSync(join(tmpdir(), "pv-"));
const frames = join(dir, "frames");
mkdirSync(frames);

/* サーバーは必ず別プロセスで起こす。render.mjs は agent-browser を
   spawnSync で呼ぶので、その間 event loop が止まる。同じプロセスに
   サーバーを置くと要求に答えられず、open がいつまでも返らない。 */
const server = spawn("node", [join(HERE, "serve.mjs"), String(PORT), ROOT], { stdio: "ignore" });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* 走るたびに変わる ?r= を付ける。これが無いと、前回の書き出しで開いたままの
   ページ（同じ URL）に対して open がハッシュだけの移動になり、ページが
   読み直されない。結果、場面の CSS を直しても前回の見た目のまま書き出される。
   ?r= が変われば最初の1回は本当の移動になり、あとはハッシュだけなので速い。 */
const RUN = Date.now();
const url = (t) => `http://127.0.0.1:${PORT}/video/pv.html?r=${RUN}#t=${t}`;

try {
	await sleep(1500);

	// 1回だけ開く。書体がそろうまで待つ（title が READY になる）。
	ab("open", url(0));
	for (let i = 0; i < 40; i++) {
		if (ab("get", "title").includes("READY")) break;
		await sleep(250);
	}
	if (!ab("get", "title").includes("READY")) throw new Error("書体がそろわなかった");

	console.log(`${FRAMES} コマを撮ります（${LENGTH}秒 × ${FPS}fps）`);
	for (let i = 0; i < FRAMES; i++) {
		const t = (i / FPS).toFixed(3);
		ab("open", url(t));
		ab("screenshot", "#stage", join(frames, String(i).padStart(5, "0") + ".png"));
		if (i % 100 === 0) console.log(`  ${i}/${FRAMES}`);
	}

	const got = readdirSync(frames).filter((f) => f.endsWith(".png")).length;
	if (got !== FRAMES) throw new Error(`コマが足りません: ${got}/${FRAMES}`);

	const inSeq = ["-framerate", String(FPS), "-i", join(frames, "%05d.png")];

	console.log("MP4 を作ります");
	run("ffmpeg", ["-y", ...inSeq, "-c:v", "libx264", "-preset", "slow", "-crf", "23",
		"-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an", join(OUT, "pv.mp4")]);

	console.log("WebM を作ります");
	run("ffmpeg", ["-y", ...inSeq, "-c:v", "libvpx-vp9", "-crf", "34", "-b:v", "0",
		"-row-mt", "1", "-pix_fmt", "yuv420p", "-an", join(OUT, "pv.webm")]);

	console.log("ポスターを作ります");
	const poster = join(dir, "poster.png");
	run("ffmpeg", ["-y", "-i", join(frames, String(Math.round(POSTER_AT * FPS)).padStart(5, "0") + ".png"),
		"-vf", "scale=1280:-2", poster]);
	run("cwebp", ["-q", "86", poster, "-o", join(OUT, "pv-poster.webp")]);

	for (const f of ["pv.mp4", "pv.webm", "pv-poster.webp"]) {
		console.log(`  public/${f}  ${(statSync(join(OUT, f)).size / 1024 / 1024).toFixed(2)} MB`);
	}
} finally {
	spawnSync("agent-browser", ["--session", SESSION, "close"], { cwd: ROOT, stdio: "ignore" });
	server.kill();
	rmSync(dir, { recursive: true, force: true });
}
