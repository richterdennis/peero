import { chat } from './chat.js';
import { composer } from './composer.js';
import { transfers } from './transfers.js';
import { setupFolder } from './folder.js';

export function share(channel, notify, copy, preview, refreshWarning) {
	const { entry, showText, dispose } = chat(copy, preview);
	const pending = new Map();
	const seen = new Set();
	let nextId = 0;
	let reconnecting = false;

	channel.binaryType = 'arraybuffer';

	const transfer = transfers(entry, send, refreshWarning);
	setupFolder(transfer, notify);

	function send(data) {
		if (channel.readyState !== 'open') return;

		try {
			channel.send(data instanceof Uint8Array ? data : JSON.stringify(data));
		}
		catch {
			channel.close();
		}
	}

	async function receive(data) {
		if (data instanceof ArrayBuffer) return transfer.receive(data);

		if (data.length > 30000) throw Error();

		const packet = JSON.parse(data);
		const { type, id, text } = packet;
		if (type === 'leave') return channel.close();

		if (!Number.isInteger(id) || id < 1 || id > 1000) throw Error();

		switch (type) {
			case 'pull':
				return transfer.pull(id, packet.offset);
			case 'result':
				return transfer.result(id, packet.status);
			case 'stop':
				return transfer.stop(id, packet.failed);
			case 'ack':
				pending.get(id)?.update('Delivered');
				if (pending.delete(id)) refreshWarning();
				return;
		}

		// Text can pass queued files while an offer awaits a decision.
		if (seen.has(id)) throw Error();

		seen.add(id);

		if (type === 'file') return transfer.offer(packet);

		if (type !== 'text' || typeof text !== 'string' || text.length > 4000) {
			throw Error();
		}

		showText(false, text).update('Received');
		send({ type: 'ack', id });
	}

	channel.onmessage = (event) => receive(event.data).catch(() => channel.close());

	function close() {
		channel.onmessage = null;
		channel.removeEventListener('close', close);
		for (const row of pending.values()) row.update('Delivery unconfirmed');
		pending.clear();
		document.body.classList.remove('drag');
		transfer.close();
	}

	channel.addEventListener('close', close);

	// Validate the entire submission before consuming an ID or clearing the draft.
	function enqueue(items) {
		if (channel.readyState !== 'open') return notify('Disconnected');

		if (nextId + items.length > 1000) {
			return notify('Session full. Start a new connection.');
		}

		if (items.some((item) => item instanceof File && item.name.length > 512)) {
			return notify('File name too long');
		}

		for (const item of items) {
			if (item instanceof File) transfer.enqueue(++nextId, item);
			else sendText(item);
		}

		return true;
	}

	function sendText(value) {
		const row = showText(true, value);
		row.update(reconnecting ? 'Waiting for connection' : 'Sending…');
		pending.set(++nextId, row);
		refreshWarning();
		send({ type: 'text', id: nextId, text: value });
	}

	const disposeComposer = composer(channel, enqueue);

	return {
		setReconnecting(value) {
			reconnecting = value;
			for (const row of pending.values()) {
				row.update(value ? 'Waiting for connection' : 'Sending…');
			}
		},
		leaveWarning() {
			const warnings = [];
			if (transfer.active) warnings.push('Unfinished file transfers will stop.');
			if (transfer.savingEarlier) warnings.push('Leaving will stop the remaining folder saves.');
			if (pending.size) warnings.push('Some messages may not have reached the other device.');
			if (transfer.awaitingDownload) warnings.push('Save received files you want to keep before leaving.');
			warnings.push('This chat will be cleared on this device.');
			return warnings.join(' ');
		},
		dispose() {
			close();
			disposeComposer();
			dispose();
			transfer.dispose();
		},
	};
}
