function nativeReader() {
	try {
		return new BarcodeDetector({ formats: ['qr_code'] });
	}
	catch {
		return null;
	}
}

// Wait for a fresh frame, throttling high frame rates. A still camera frame
// can also benefit from another pass at the alternate resolution.
async function nextFrame(video, signal) {
	const { promise, resolve } = Promise.withResolvers();
	let callback;
	const earliest = performance.now() + 130;
	function frame(now) {
		if (now >= earliest) resolve();
		else callback = video.requestVideoFrameCallback(frame);
	}

	if (video.requestVideoFrameCallback) {
		callback = video.requestVideoFrameCallback(frame);
	}

	const timer = setTimeout(resolve, callback === undefined ? 130 : 500);
	signal.addEventListener('abort', resolve, { once: true });
	await promise;
	clearTimeout(timer);
	if (callback !== undefined) video.cancelVideoFrameCallback(callback);
	signal.removeEventListener('abort', resolve);
}

export async function scan(video, signal) {
	const stream = video.srcObject;
	if (!stream) return;

	const canvas = document.createElement('canvas');
	const ctx = canvas.getContext('2d', { willReadFrequently: true });
	let native = nativeReader();
	let attempts = 0;
	let misses = 0;
	let decoder;
	const active = () => !signal.aborted && video.isConnected && video.srcObject === stream;

	// Keep the entire visible frame and don't overlap asynchronous detections.
	while (active()) {
		const { videoWidth: w, videoHeight: h } = video;
		if (video.readyState >= 2 && w && h) {
			let text;
			if (native) {
				try {
					text = (await native.detect(video))[0]?.rawValue;
				}
				catch {
					native = null;
				}
			}

			if (!active()) return;

			if (!text && (!native || ++misses >= 3)) {
				decoder ??= await import('./decoder.js');
				if (!active()) return;

				// Alternate full resolution with a smaller image to reduce screen moiré.
				const scale = Math.min(
					1,
					(attempts++ % 3 === 2 ? 960 : 1920) / Math.max(w, h),
				);
				const width = Math.round(w * scale),
					height = Math.round(h * scale);
				if (canvas.width !== width) canvas.width = width;
				if (canvas.height !== height) canvas.height = height;
				ctx.drawImage(video, 0, 0, width, height);

				const pixels = ctx.getImageData(0, 0, width, height);
				const results = await decoder.readBarcodes(pixels, {
					formats: ['QRCode'],
					tryHarder: true,
					tryRotate: true,
					tryInvert: true,
					maxNumberOfSymbols: 1,
				});
				text = results[0]?.text;
			}

			if (text && active()) return text;
		}

		if (active()) await nextFrame(video, signal);
	}
}
