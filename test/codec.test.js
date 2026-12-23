import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';
import { build } from 'vite';
import { chromium } from 'playwright-core';

// Exercise the real typed-array codecs in a browser, without WebRTC or a server.
let browser, page;
test.before(async () => {
	const bundle = await build({
		logLevel: 'silent',
		build: {
			write: false,
			lib: { entry: 'src/pairing/codec.js', name: 'codec', formats: ['iife'] },
		},
	});

	browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge' });
	page = await browser.newPage();
	await page.addScriptTag({ content: bundle[0].output[0].code });
});

test.after(async () => browser?.close());

const base = 'https://example.org/peero/';
const id = randomBytes(16).toString('base64url');
const prefix = `${base}#1o${id}`;
const header = 'v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n';
const digest = Array.from({ length: 32 }, (_, i) => i.toString(16).padStart(2, '0')).join(':');
const fingerprint = `a=fingerprint:sha-256 ${digest.toUpperCase()}\r\n`;

function encode(sdp, type = 'offer', lan = true, origin = base, resume = false) {
	return page.evaluate((args) => globalThis.codec.encode(...args), [origin, id, { type, sdp }, lan, resume]);
}

function decode(link, origin = base) {
	return page.evaluate((args) => globalThis.codec.decode(...args), [origin, link]);
}

test('round trip both modes and roles with packed and fallback fingerprints', async () => {
	for (const type of ['offer', 'answer']) {
		for (const lan of [true, false]) {
			for (const line of [fingerprint, fingerprint.toLowerCase(), '']) {
				const sdp = header + line;
				for (const resume of [false, true]) {
					const link = await encode(sdp, type, lan, base, resume);
					assert.deepEqual(await decode(link), { id, lan, resume, description: { type, sdp } });
				}
			}
		}
	}
});

test('reject invalid links, bad headers, truncated fingerprints and invalid SDP', async () => {
	const link = await encode(header + fingerprint);
	const raw = (sdp, length = 0) => prefix + Buffer.concat([
		Buffer.from([length]),
		Buffer.alloc(length),
		deflateRawSync(sdp),
	]).toString('base64url');

	for (const invalid of [
		link.replace(base, 'https://other.example/'),
		link.replace('/peero/', '/other/'),
		link.replace('#1o', '#1x'),
		link.replace(id, `${id.slice(0, -1)}Z`),
		`${prefix}IA`,
		`${prefix}!`,
		raw(header, 1),
		raw(header, 32),
		raw(`${header}m=audio 9 RTP/AVP 0\r\n`),
	]) {
		await assert.rejects(decode(invalid));
	}
});

test('enforce the payload, full link and restored SDP limits in both directions', async () => {
	const exact = (header + fingerprint).padEnd(32768, 'x');
	assert.equal((await decode(await encode(exact))).description.sdp, exact);
	await assert.rejects(encode(`${exact}x`), /too large/);
	await assert.rejects(encode(header + randomBytes(2750).toString('base64url')), /too large/);
	await assert.rejects(decode(prefix + 'A'.repeat(3501)), /too large/);

	const oversize = Buffer.concat([Buffer.from([0]), deflateRawSync(`${exact}x`)]);
	await assert.rejects(decode(prefix + oversize.toString('base64url')), /too large/);

	const longBase = base + 'a'.repeat(4096);
	await assert.rejects(encode(header, 'offer', true, longBase), /too large/);
	await assert.rejects(decode(`${longBase}#1o`, longBase), /too large/);
});
