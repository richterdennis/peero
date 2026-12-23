import { deflateSync, inflateSync } from 'fflate';

const sessionBytes = 16;
const sessionLength = Math.ceil(sessionBytes * 8 / 6);
const fingerprintBytes = 32;
const fingerprintTextLength = fingerprintBytes * 3 - 1;
const maxSdpBytes = 32768;
const maxPayloadLength = 3500;
export const maxLinkLength = 4096;

const base64 = { alphabet: 'base64url', omitPadding: true };

export function sessionId() {
	return crypto.getRandomValues(new Uint8Array(sessionBytes)).toBase64(base64);
}

// Match contiguous SDP runs. Both setup roles and both common UDP priorities
// are dictionary hints only. Candidates and credentials always come from WebRTC.
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const host = ' typ host generation 0 network-cost 999';
const dictionary = encoder.encode([
	'v=0',
	'o=- ',
	' 2 IN IP4 127.0.0.1',
	's=-',
	't=0 0',
	'a=group:BUNDLE 0',
	'a=extmap-allow-mixed',
	'a=msid-semantic: WMS',
	'm=application 9 UDP/DTLS/SCTP webrtc-datachannel',
	'c=IN IP4 0.0.0.0',
	'a=candidate:',
	' 1 udp 2113937151 ',
	' 1 udp 2113939711 ',
	'.local ',
	host,
	'a=candidate:',
	host,
	'a=ice-ufrag:',
	...['actpass', 'active'].flatMap((role) => [
		'a=ice-pwd:',
		'a=ice-options:trickle',
		'a=fingerprint:sha-256 ',
		`a=setup:${role}`,
		'a=mid:0',
		'a=sctp-port:5000',
		'a=max-message-size:262144',
		'',
	]),
].join('\r\n'));

const fingerprintLine = new RegExp(
	`^a=fingerprint:sha-256 ((?:[0-9A-F]{2}:){${fingerprintBytes - 1}}[0-9A-F]{2})$`,
	'm',
);
const emptyFingerprint = /^a=fingerprint:sha-256 $/m;
// The final Base64URL character of a 16-byte ID has two significant bits.
const validId = new RegExp(`^[\\w-]{${sessionLength - 1}}[AQgw]$`);
const fragment = new RegExp(`^#1(r?)([oaOA])([\\w-]{${sessionLength}})([\\w-]+)$`);

function checkSize(actual, limit) {
	if (actual > limit) throw new RangeError('Pairing data is too large.');
}

function validateSdp(sdp) {
	if (!sdp.startsWith('v=0') || !sdp.includes('m=application ') || /^m=(?!application )/m.test(sdp)) {
		throw new TypeError('Expected a data-only session description.');
	}
}

// #1 + optional r (resume) + o/a (LAN) or O/A (custom STUN) + session ID + payload.
// The first byte gives the raw fingerprint length. Other SDP formats stay intact.
export function encode(base, id, description, lan, resume = false) {
	if (!validId.test(id) || !['offer', 'answer'].includes(description.type)) throw new TypeError();

	validateSdp(description.sdp);

	let fingerprint = new Uint8Array();
	const body = description.sdp.replace(fingerprintLine, (_, hex) => {
		fingerprint = Uint8Array.fromHex(hex.replaceAll(':', ''));
		return 'a=fingerprint:sha-256 ';
	});

	const bytes = encoder.encode(body);
	checkSize(bytes.length + (fingerprint.length ? fingerprintTextLength : 0), maxSdpBytes);

	const compressed = deflateSync(bytes, { dictionary, level: 9 });
	const payload = new Uint8Array(1 + fingerprint.length + compressed.length);
	payload[0] = fingerprint.length;
	payload.set(fingerprint, 1);
	payload.set(compressed, 1 + fingerprint.length);

	const token = payload.toBase64(base64);
	checkSize(token.length, maxPayloadLength);

	const kind = description.type === 'offer' ? 'o' : 'a';
	const link = `${base}#1${resume ? 'r' : ''}${lan ? kind : kind.toUpperCase()}${id}${token}`;
	checkSize(link.length, maxLinkLength);
	return link;
}

export function decode(base, link) {
	const text = link.trim();
	checkSize(text.length, maxLinkLength);

	const url = new URL(text);
	const match = fragment.exec(url.hash);
	if (url.origin + url.pathname !== base || !match) throw new TypeError();

	const [, marker, kind, id, token] = match;
	if (!validId.test(id)) throw new TypeError();

	checkSize(token.length, maxPayloadLength);

	const payload = Uint8Array.fromBase64(token, { alphabet: 'base64url' });
	const length = payload[0];
	if (length !== 0 && length !== fingerprintBytes) throw new TypeError();

	const offset = 1 + length;
	if (payload.length <= offset) throw new TypeError();

	// One extra byte detects truncation when inflation fills its output buffer.
	const bytes = inflateSync(payload.subarray(offset), { dictionary, out: new Uint8Array(maxSdpBytes + 1) });
	checkSize(bytes.length + (length ? fingerprintTextLength : 0), maxSdpBytes);

	let sdp = decoder.decode(bytes);
	if (length) {
		if (!emptyFingerprint.test(sdp)) throw new TypeError();

		const hex = payload.subarray(1, offset).toHex().toUpperCase().match(/../g).join(':');
		sdp = sdp.replace(emptyFingerprint, `a=fingerprint:sha-256 ${hex}`);
	}

	validateSdp(sdp);

	const type = kind.toLowerCase() === 'o' ? 'offer' : 'answer';
	return {
		id,
		resume: marker === 'r',
		lan: kind === kind.toLowerCase(),
		description: { type, sdp },
	};
}
