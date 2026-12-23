import { collectChecks, iceConnected, lanDescription } from './network.js';
import { encode, decode } from './codec.js';
import QRCode from 'qrcode';

// In tunnel mode the desktop can load over loopback while both QR codes use HTTPS.
const base =
	document.querySelector('meta[name="peero-origin"]')?.content
	?? location.origin + location.pathname.replace(/\/index\.html$/, '/');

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

// Keep candidates separate so a fallback can wait without starting outbound ICE.
function splitDescription({ type, sdp }) {
	const candidates = [];
	const lines = sdp.split('\r\n').filter((line) => {
		if (line.startsWith('a=candidate:')) {
			candidates.push({ candidate: line.slice(2), sdpMLineIndex: 0 });
			return false;
		}

		return line !== 'a=end-of-candidates';
	});
	return { description: { type, sdp: lines.join('\r\n') }, candidates };
}

async function startChecks(peer, candidates) {
	for (const candidate of candidates) await peer.addIceCandidate(candidate);
	await peer.addIceCandidate(null);
}

function reached(peer, checks) {
	return peer.connectionState !== 'failed'
		&& peer.iceConnectionState !== 'failed'
		&& (iceConnected(peer) || checks?.reached);
}

async function waitForIce(peer, event, ready, timeout, signal) {
	signal.throwIfAborted();
	if (ready()) return;

	const { promise, resolve } = Promise.withResolvers();
	const timer = setTimeout(resolve, timeout);
	function check() {
		if (ready()) resolve();
	}

	signal.addEventListener('abort', resolve, { once: true });
	peer.addEventListener(event, check);
	await promise;
	clearTimeout(timer);
	signal.removeEventListener('abort', resolve);
	peer.removeEventListener(event, check);
	signal.throwIfAborted();
}

async function gather(peer, lan, signal) {
	await peer.setLocalDescription();
	await waitForIce(peer, 'icegatheringstatechange', () => peer.iceGatheringState === 'complete', 6000, signal);

	const description = peer.localDescription;
	if (!description?.sdp.includes('a=candidate:')) throw Error();

	return lan ? lanDescription(description) : description;
}

async function probe(peer, candidates, signal) {
	try {
		await startChecks(peer, candidates);
	}
	catch {
		// A browser can reject a remote candidate. A can still try our reply.
		return;
	}

	await waitForIce(peer, 'iceconnectionstatechange', () => reached(peer) || peer.iceConnectionState === 'failed', 1200, signal);
}

// Exchange a fresh offer/answer over the working channel. Neither end probes
// the standby route until recovery, so it can wait through a long suspension.
export async function prepareRecovery(peer, attempt, link, signal) {
	const { id, lan, offer } = attempt;
	let candidates, reply;
	if (link) {
		const remote = readLink(link);
		if (remote.id !== id || remote.lan !== lan || remote.description.type !== (offer ? 'offer' : 'answer')) throw Error();

		const parts = splitDescription(lan ? lanDescription(remote.description) : remote.description);
		await peer.setRemoteDescription(parts.description);
		candidates = parts.candidates;
	}

	if (!link || offer) {
		const description = await gather(peer, lan, signal);
		reply = writeLink({ id, lan, description });
	}

	return { reply, start: candidates && (() => startChecks(peer, candidates)) };
}

export async function generate(peer, { offer, lan }, stun, signal) {
	if (!offer) {
		const channel = peer.createDataChannel('peero');
		return { peer, channel, description: await gather(peer, lan, signal) };
	}

	const remote = splitDescription(lan ? lanDescription(offer) : offer);
	await peer.setRemoteDescription(remote.description);

	const active = { peer, description: await gather(peer, lan, signal) };
	await probe(peer, remote.candidates, signal);
	signal.throwIfAborted();
	if (reached(peer)) return active;

	// Keep the trial alive during fallback gathering. A late successful check
	// can already have established a route at A, even before B's event fires.
	const fallback = peer.getConfiguration().certificates?.length
		? new RTCPeerConnection(peer.getConfiguration())
		: createPeer(lan ? undefined : stun);
	const cancel = () => fallback.close();
	signal.addEventListener('abort', cancel, { once: true });
	try {
		await fallback.setRemoteDescription(remote.description);

		const description = await gather(fallback, lan, signal);
		const checks = {};
		await collectChecks(peer, checks).catch(() => {});
		signal.throwIfAborted();
		if (reached(peer, checks)) {
			fallback.close();
			return active;
		}

		peer.close();
		return { peer: fallback, description, startChecks: () => startChecks(fallback, remote.candidates) };
	}
	catch (error) {
		fallback.close();
		if (!signal.aborted && reached(peer)) return active;

		throw error;
	}
	finally {
		signal.removeEventListener('abort', cancel);
	}
}

export function writeLink({ id, description, lan, resume }) {
	return encode(base, id, description, lan, resume);
}

export function draw(canvas, link) {
	return QRCode.toCanvas(canvas, link, {
		scale: 9,
		margin: 4,
		errorCorrectionLevel: 'L',
		color: { dark: '#000000' },
	});
}
