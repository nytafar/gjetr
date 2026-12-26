/**
 * The host's theme as a sheet on the page (`<style id="gj-host-theme">`, the id the app's session view uses
 * before the first paint too), or none. The text is the app's, built from tables it has checked; it is set as text, never as markup.
 */
export function applyHostSheet(doc: Document, css: string | null | undefined): void {
	const old = doc.getElementById('gj-host-theme');
	if (!css) {
		old?.remove();
		return;
	}
	if (old?.textContent === css) return;
	const style = old ?? doc.createElement('style');
	style.id = 'gj-host-theme';
	style.textContent = css;
	if (!old) doc.head.appendChild(style);
}
