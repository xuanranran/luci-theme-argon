'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8').replace(/\r\n/g, '\n');
const template = read('ucode/template/themes/argon/sysauth.ut');
const rpc = read('root/usr/libexec/rpcd/luci.argon_wallpaper');
const script = template.match(/<script>(\s*document\.addEventListener\('DOMContentLoaded',[\s\S]+?)<\/script>/)[1];

function page(dataset) {
	const requests = [];
	const timers = new Set();
	const local = { contains: () => false, querySelector: () => null, remove() { this.removed = true; } };
	const online = { dataset, hidden: true, appendChild(img) { this.img = img; } };
	const document = {
		addEventListener(event, fn) { assert.equal(event, 'DOMContentLoaded'); fn(); },
		getElementById: id => id === 'argon-online-wallpaper' ? online : local
	};
	class Image {
		constructor() { requests.push(this); }
		removeAttribute() {}
	}
	new Function('document', 'Image', 'setTimeout', 'clearTimeout', script)(
		document, Image, fn => { timers.add(fn); return fn; }, fn => timers.delete(fn));
	return { requests, local, online, timers };
}

const url = 'https://www.bing.com/th?id=OHR.Test_ZH-CN123_UHD.jpg';
const mirror = url.replace('www.', 'cn.');

test('Bing: both UHD hosts precede 1080p, including timeout and undersized responses', () => {
	const { requests, local, online, timers } = page({ url, mirror });
	assert.equal(requests.length, 1);
	Object.assign(requests[0], { naturalWidth: 1920, naturalHeight: 1080 }).onload();
	[...timers][0]();
	assert.equal(requests[1].onload, null);
	requests[2].onerror();
	assert.deepEqual(requests.map(img => img.src),
		[url, mirror, url.replace('_UHD', '_1920x1080'), mirror.replace('_UHD', '_1920x1080')]);
	requests[3].onerror();
	assert.equal(timers.size, 0);
	assert.ok(online.hidden && !local.removed);
});

test('Bing: a full UHD image ends the chain', () => {
	const { requests, local, online, timers } = page({ url, mirror });
	Object.assign(requests[0], { naturalWidth: 3840, naturalHeight: 2160 }).onload();
	assert.equal(requests.length, 1);
	assert.equal(online.img, requests[0]);
	assert.ok(local.removed && !online.hidden && !timers.size);
});

test('Wallhaven: only load the alternate image if the primary fails', () => {
	const fallback = 'https://w.wallhaven.cc/full/xy/wallhaven-xy.jpg';
	const { requests, local, online } = page({ url: 'https://w.wallhaven.cc/full/ab/wallhaven-ab.jpg', fallback });
	assert.equal(requests.length, 1);
	requests[0].onerror();
	assert.ok(!local.removed);
	assert.equal(requests[1].src, fallback);
	requests[1].onload();
	assert.equal(online.img, requests[1]);
});

// Source the actual shell functions, with no network calls or device configuration.
function fetchFrom(source, mock, exact = 1) {
	const functions = rpc.slice(rpc.indexOf('CACHE='), rpc.indexOf('cache_current()'));
	const input = [
		'WEB_PIC_SRC=' + source, 'EXACT_RESO=' + exact, 'API_KEY=',
		'jsonfilter() { cat; }', 'curl() { ' + mock + '; }', functions,
		'echo "$CACHE"', 'fetch_pic_url',
		'case "$WEB_PIC_SRC" in wallhaven*) wallhaven_url 1920x1080 ;; esac'
	].join('\n') + '\n';
	const run = spawnSync(process.platform === 'win32' ? 'bash' : 'sh', ['-s'], { input, encoding: 'utf8' });
	assert.equal(run.status, 0, run.stderr);
	return run.stdout.trim().split('\n');
}

test('Bing: discard the 1080p rf parameter, even after metadata failover', () => {
	const result = fetchFrom('bing', 'case "$*" in *www.bing.com*) return 22 ;; *) printf "%s" "/th?id=OHR.Test_ZH-CN123_1920x1080.jpg&rf=LaDigue_1920x1080.jpg&pid=hp" ;; esac');
	assert.deepEqual(result, ['/var/run/argon_bing_uhd.url', url]);
});

test('Wallhaven: use a new cache and retain exact/tag queries at both resolutions', () => {
	for (const [source, exact, filter] of [['wallhaven', 1, 'resolutions'], ['wallhaven_42', 1, 'resolutions'], ['wallhaven_42', 0, 'atleast']]) {
		const prefix = (source === 'wallhaven' ? '?' : '?q=id%3A42&') + filter + '=';
		const mock = 'case "$*" in *"' + prefix + '3840x2160&"*) echo https://w.wallhaven.cc/full/ab/4k.jpg ;; *"' + prefix + '1920x1080&"*) echo https://w.wallhaven.cc/full/ab/hd.jpg ;; esac';
		assert.deepEqual(fetchFrom(source, mock, exact), ['/var/run/argon_' + source + '_uhd.url',
			'https://w.wallhaven.cc/full/ab/4k.jpg', 'https://w.wallhaven.cc/full/ab/hd.jpg']);
	}
});
