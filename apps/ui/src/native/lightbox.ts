// The session's images full screen (ADR-0018): pinch and double-tap to zoom, swipe to the next or the one before,
// through every image of the turns the page holds. PhotoSwipe (MIT) does the gestures. The images are the URLs the
// shell serves (`/gjetr-image/…`), so a thumbnail already shown is in the WebView's cache, and a neighbour is fetched
// as the viewer comes near it.

import PhotoSwipe, { type SlideData } from 'photoswipe';
import type { ImageEntry, Turn } from '@plugin/native/conversation';

/** One image the viewer can show: where it is, what it is called, and the entry it came from. */
export interface LightboxImage {
	src: string;
	label: string;
	entry: ImageEntry;
}

/** The URL the shell serves an image of the session at: the page's own origin, every part encoded. */
export function imageUrl(sessionKey: string, entry: ImageEntry): string | null {
	if (!sessionKey || !entry.record) return null;
	return `/gjetr-image/${encodeURIComponent(sessionKey)}/${encodeURIComponent(entry.record)}/${entry.index}`;
}

/** Every image of the turns, in reading order, once each. */
export function sessionImages(turns: readonly Turn[]): ImageEntry[] {
	const seen = new Set<string>();
	const out: ImageEntry[] = [];
	for (const turn of turns) {
		for (const entry of turn.entries) {
			if (entry.kind !== 'image' || !entry.record || seen.has(entry.id)) continue;
			seen.add(entry.id);
			out.push(entry);
		}
	}
	return out;
}

/** The place of `entry` among `images`, by its id; 0 when it is not there. */
export function placeOf(images: readonly ImageEntry[], entry: ImageEntry): number {
	return Math.max(0, images.findIndex((image) => image.id === entry.id));
}

interface Size {
	width: number;
	height: number;
}

/** What the viewer needs from the page around it. */
export interface LightboxHost {
	/** Told when the viewer opens and closes, so the shell's Back closes it first. */
	overlay(open: boolean): void;
	/** Measures an image (its natural size), or null when it cannot be loaded. */
	measure?(src: string): Promise<Size | null>;
}

const measureImage = (src: string): Promise<Size | null> =>
	new Promise((resolve) => {
		const img = new Image();
		img.onload = () => resolve(img.naturalWidth && img.naturalHeight ? { width: img.naturalWidth, height: img.naturalHeight } : null);
		img.onerror = () => resolve(null);
		img.src = src;
	});

/** How far ahead and behind the viewer measures, so a swipe lands on an image of the right shape. */
const AROUND = 2;

export class Lightbox {
	private pswp: PhotoSwipe | null = null;
	private readonly sizes = new Map<string, Size>();
	private readonly measuring = new Map<string, Promise<Size | null>>();

	constructor(private readonly host: LightboxHost) {}

	get isOpen(): boolean {
		return this.pswp !== null;
	}

	/** Opens at `index` of `images`. The one opened is measured first, so it opens at its own shape. */
	async open(images: readonly LightboxImage[], index: number): Promise<void> {
		if (!images.length) return;
		this.close();
		const at = Math.min(Math.max(index, 0), images.length - 1);
		await this.measure(images[at]!.src);
		const items: SlideData[] = images.map((image) => ({ src: image.src, alt: image.label }));
		const pswp = new PhotoSwipe({
			dataSource: items,
			index: at,
			loop: false,
			bgOpacity: 1,
			showHideAnimationType: 'fade',
			wheelToZoom: true,
			// Room for the counter and the buttons, so a phone's screenshot fits under them until it is zoomed.
			padding: { top: 52, bottom: 12, left: 0, right: 0 },
			// A screenshot is wider than the phone: a double tap goes to its own pixels, or twice the fit.
			secondaryZoomLevel: (zoom) => Math.max(zoom.initial * 2, Math.min(1, zoom.initial * 4)),
			maxZoomLevel: (zoom) => Math.max(zoom.initial * 6, 2),
			errorMsg: 'The image could not be loaded.',
			closeTitle: 'Close',
			zoomTitle: 'Zoom',
			arrowPrevTitle: 'Previous image',
			arrowNextTitle: 'Next image',
			indexIndicatorSep: ' of ',
		});
		// Each slide takes the size it is known by when it is drawn; one not measured yet fills the screen until it is.
		pswp.addFilter('itemData', (data) => {
			const size = typeof data.src === 'string' ? this.sizes.get(data.src) : undefined;
			return { ...data, width: size?.width ?? window.innerWidth, height: size?.height ?? window.innerHeight };
		});
		const around = (centre: number) => {
			for (let i = Math.max(0, centre - AROUND); i <= Math.min(images.length - 1, centre + AROUND); i++) {
				const src = images[i]!.src;
				if (this.sizes.has(src)) continue;
				void this.measure(src).then((size) => {
					if (size && this.pswp === pswp) pswp.refreshSlideContent(i);
				});
			}
		};
		pswp.on('change', () => around(pswp.currIndex));
		pswp.on('destroy', () => {
			if (this.pswp !== pswp) return;
			this.pswp = null;
			this.host.overlay(false);
		});
		this.pswp = pswp;
		this.host.overlay(true);
		pswp.init();
		around(at);
	}

	/** Closes the viewer, as Back does. */
	close(): void {
		this.pswp?.close();
	}

	private measure(src: string): Promise<Size | null> {
		const known = this.sizes.get(src);
		if (known) return Promise.resolve(known);
		let running = this.measuring.get(src);
		if (!running) {
			running = (this.host.measure ?? measureImage)(src).then((size) => {
				this.measuring.delete(src);
				if (size) this.sizes.set(src, size);
				return size;
			});
			this.measuring.set(src, running);
		}
		return running;
	}
}
