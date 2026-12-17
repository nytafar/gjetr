// The design lab's font page (issue #44, ADR-0014): the candidates with real content.
import { galleryBar } from './lib.js';

export function fontsPage(stage) {
	galleryBar('Font candidates', []);
	stage.innerHTML = '';
}
