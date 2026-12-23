export function setupAppearance(notify) {
	const root = document.documentElement;
	const toggle = document.querySelector('#appearance');
	const menu = document.querySelector('#themes');
	const options = menu.querySelectorAll('button');
	const hint = menu.querySelector('p');
	const savedHint = hint.textContent;
	const themeColor = document.querySelector('meta[name="theme-color"]');

	function refresh() {
		const theme = root.dataset.theme ?? 'system';
		themeColor.content = getComputedStyle(root).backgroundColor;
		for (const option of options) {
			const selected = theme === option.value;
			option.ariaPressed = String(selected);
			if (selected) {
				toggle.replaceChildren(option.querySelector('svg').cloneNode(true));
				toggle.title = `Appearance (${option.textContent})`;
			}
		}
	}

	for (const option of options) {
		option.onclick = () => {
			if (option.value === 'system') delete root.dataset.theme;
			else root.dataset.theme = option.value;

			try {
				if (root.dataset.theme) localStorage.setItem('peero.theme', option.value);
				else localStorage.removeItem('peero.theme');
				hint.textContent = savedHint;
			}
			catch {
				hint.textContent = 'This choice applies to this tab only.';
				notify('Could not save your appearance preference. Applied to this tab only.');
			}

			refresh();
			menu.hidePopover();
			toggle.focus({ preventScroll: true });
		};
	}

	matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refresh);
	refresh();
}
