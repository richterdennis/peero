import { lanDescription } from './network.js';
import { encode, decode } from './codec.js';
import QRCode from 'qrcode';

// In tunnel mode the desktop can load over loopback while both QR codes use HTTPS.
const base =
	document.querySelector('meta[name="peero-origin"]')?.content
	?? location.origin + location.pathname;

export function readLink(link) {
	return decode(base, link);
}

export function createPeer(stun) {
	if (!stun) return new RTCPeerConnection({ iceServers: [] });

	const match = /^stun:(?:[\w.-]+|\[[\da-f:]+\])(?::(\d{1,5}))?$/i.exec(stun);
	if (!match || (match[1] && (+match[1] < 1 || +match[1] > 65535))) {
		throw new TypeError('Invalid STUN address');
	}

	return new RTCPeerConnection({ iceServers: [{ urls: stun }] });
}

// Device B can answer incoming ICE checks while it defers its own.
async function prepareLanReply(peer, offer) {
	const { sdp } = lanDescription(offer);
	const candidates = [];
	const lines = sdp.split('\r\n').filter((line) => {
		if (line.startsWith('a=candidate:')) {
			candidates.push({ candidate: line.slice(2), sdpMLineIndex: 0 });
			return false;
		}

		return line !== 'a=end-of-candidates';
	});
	await peer.setRemoteDescription({ type: 'offer', sdp: lines.join('\r\n') });

	// Release Device A's candidates when the reverse checks start.
	return async () => {
		for (const candidate of candidates) await peer.addIceCandidate(candidate);
		await peer.addIceCandidate(null);
	};
}

export async function generate(peer, id, offer, lan) {
	let startChecks;
	if (offer && lan) startChecks = await prepareLanReply(peer, offer);
	else if (offer) await peer.setRemoteDescription(offer);
	await peer.setLocalDescription();
	if (peer.iceGatheringState !== 'complete') {
		const { promise, resolve } = Promise.withResolvers();
		const signal = AbortSignal.timeout(6000);
		signal.addEventListener('abort', () => resolve(), { once: true });

		function check() {
			if (peer.iceGatheringState === 'complete') resolve();
		}

		peer.addEventListener('icegatheringstatechange', check, { signal });
		await promise;
		peer.removeEventListener('icegatheringstatechange', check);
	}

	if (!peer.localDescription?.sdp.includes('a=candidate:')) throw Error();

	const description = lan
		? lanDescription(peer.localDescription)
		: peer.localDescription;
	return { description, link: encode(base, id, description, lan), startChecks };
}

export function draw(canvas, link) {
	return QRCode.toCanvas(canvas, link, {
		scale: 9,
		margin: 4,
		errorCorrectionLevel: 'L',
		color: { dark: '#000000' },
	});
}
