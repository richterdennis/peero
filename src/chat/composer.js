import { takeShare } from '../offline/incoming.js';
import { createElement, X } from 'lucide';

const isImage = (file) => /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type);

export function composer(channel, enqueue) {
	const message = document.querySelector('#message');

	const files = document.querySelector('#files');
	document.querySelector('#attach').onclick = () => files.click();
	files.onchange = () => {
		enqueue(Array.from(files.files));
		files.value = '';
	};

	// Shared files and pasted images stay in the draft until Send.
	const draft = document.querySelector('#draft');
	const attachments = new Map();
	function clearDraft() {
		for (const image of draft.querySelectorAll('img')) URL.revokeObjectURL(image.src);
		attachments.clear();
		draft.replaceChildren();
		draft.hidden = true;
		message.oninput();
	}

	function attach(file) {
		const row = document.createElement('div');
		const remove = document.createElement('button');
		remove.type = 'button';
		remove.setAttribute('aria-label', `Remove attachment: ${file.name}`);
		remove.append(createElement(X));
		remove.onclick = () => {
			const image = row.querySelector('img');
			if (image) URL.revokeObjectURL(image.src);
			attachments.delete(row);
			row.remove();
			draft.hidden = !attachments.size;
			message.oninput();
			message.focus();
		};

		if (isImage(file)) {
			const image = document.createElement('img');
			image.loading = 'lazy';
			image.src = URL.createObjectURL(file);
			image.alt = '';
			row.append(image);
		}

		row.append(file.name, remove);
		attachments.set(row, file);
		draft.append(row);
		draft.hidden = false;
	}

	message.onpaste = (event) => {
		const image = Array.from(event.clipboardData.files).find(isImage);
		if (!image) return;

		event.preventDefault();
		attach(image);
		message.oninput();
	};

	channel.addEventListener('close', clearDraft);
	message.oninput = () => {
		message.style.height = 'auto';
		message.style.height = `${message.scrollHeight}px`;
		message.form.querySelector('.primary').disabled = !message.value.trim() && !attachments.size;
	};

	const shared = takeShare();
	if (shared) {
		message.value = shared.text;
		for (const file of shared.files) attach(file);
		message.oninput();
	}

	message.form.onsubmit = (event) => {
		event.preventDefault();

		const items = [...attachments.values()];
		if (message.value.trim()) items.push(message.value);
		if (!enqueue(items)) return;

		if (attachments.size) clearDraft();
		message.value = '';
		message.oninput();
		message.focus();
	};

	message.onkeydown = (event) => {
		if (
			event.key === 'Enter'
			&& !event.shiftKey
			&& !event.isComposing
			&& matchMedia('(pointer:fine)').matches
		) {
			event.preventDefault();
			message.form.requestSubmit();
		}
	};

	document.ondragover = (event) => {
		event.preventDefault();
		if (
			!document.querySelector('#room').hidden
			&& event.dataTransfer.types.includes('Files')
			&& channel.readyState === 'open'
		) {
			document.body.classList.add('drag');
		}
	};

	document.ondragleave = (event) => {
		if (!event.relatedTarget) document.body.classList.remove('drag');
	};

	document.ondrop = (event) => {
		event.preventDefault();
		document.body.classList.remove('drag');
		if (document.querySelector('#room').hidden) return;

		enqueue(Array.from(event.dataTransfer.files));
	};

	return () => {
		channel.removeEventListener('close', clearDraft);
		clearDraft();
		document.ondragover = document.ondragleave = document.ondrop = null;
	};
}
