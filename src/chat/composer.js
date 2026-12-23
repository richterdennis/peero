import { createElement, X } from 'lucide';

export function composer(channel, enqueue) {
	const message = document.querySelector('#message');

	const files = document.querySelector('#files');
	document.querySelector('#attach').onclick = () => files.click();
	files.onchange = () => {
		enqueue(Array.from(files.files));
		files.value = '';
	};

	// Pasting stages a screenshot until the user explicitly sends it.
	const draft = document.querySelector('#draft');
	let pasted;
	function clearDraft() {
		if (pasted) URL.revokeObjectURL(draft.querySelector('img').src);
		pasted = null;
		draft.replaceChildren();
		draft.hidden = true;
		message.oninput();
	}

	message.onpaste = (event) => {
		const image = Array.from(event.clipboardData.files).find((file) => /^image\/(png|jpeg|webp|gif|avif)$/.test(file.type));
		if (!image) return;

		event.preventDefault();
		clearDraft();
		pasted = image;

		const img = document.createElement('img');
		img.src = URL.createObjectURL(image);
		img.alt = '';

		const remove = document.createElement('button');
		remove.type = 'button';
		remove.setAttribute('aria-label', 'Remove attachment');
		remove.append(createElement(X));
		remove.onclick = () => {
			clearDraft();
			message.focus();
		};

		draft.append(img, image.name, remove);
		draft.hidden = false;
		message.oninput();
	};

	channel.addEventListener('close', clearDraft);
	message.oninput = () => {
		message.style.height = 'auto';
		message.style.height = `${message.scrollHeight}px`;
		message.form.querySelector('.primary').disabled = !message.value.trim() && !pasted;
	};

	message.form.onsubmit = (event) => {
		event.preventDefault();

		const items = [];
		if (pasted) items.push(pasted);
		if (message.value.trim()) items.push(message.value);
		if (!enqueue(items)) return;

		if (pasted) clearDraft();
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
