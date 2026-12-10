/* PV を1コマずつ描くための仕掛け。
   #t=<秒> を付けて開くと、その時刻で全部の動きを止める。ハッシュだけを
   変えた移動はページを読み直さないので、撮影は「開く→撮る」の繰り返しで済む。
   詳しくは video/README.md を見る。 */

(() => {
	"use strict";

	/** 画面に出す時間の総尺（秒）。pv.css の --pv-len と合わせる。 */
	const LENGTH = 40;

	let ready = false;

	function seek() {
		const raw = new URLSearchParams(location.hash.slice(1)).get("t");
		const at = Number(raw) * 1000;
		if (!Number.isFinite(at)) return;

		const all = document.getAnimations();
		for (const a of all) {
			a.currentTime = at;
			a.pause();
		}
		document.title = (ready ? "READY" : "WAIT") + " t=" + raw + " n=" + all.length;
	}

	addEventListener("hashchange", seek);

	// 字が入れ替わったコマを撮らないよう、書体がそろってから「撮ってよい」と出す。
	document.fonts.ready.then(() => {
		ready = true;
		// デモは LP では JS が付ける印で動き出すので、ここでも同じ印を付ける。
		for (const s of document.querySelectorAll(".stage")) s.dataset.demo = "play";
		requestAnimationFrame(() => requestAnimationFrame(seek));
	});

	addEventListener("load", seek);

	// 撮る側が総尺を読めるようにしておく。
	document.documentElement.dataset.pvLength = String(LENGTH);
})();
