/** Cloudflare Images as the platform's photo resizer, for photos too large for a network. */
import type { ImageResizer } from '@otso/core';

export interface ImagesBindingLike {
	input(stream: ReadableStream<Uint8Array>): {
		transform(options: { width?: number; height?: number; fit?: string }): {
			output(options: { format: string; quality?: number }): Promise<{ response(): Response }>;
		};
	};
}

const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];
/** From a light touch to a small file; most photos fit at the first. */
const QUALITIES = [85, 75, 65];

export function cloudflareImages(images: ImagesBindingLike): ImageResizer {
	return {
		async resize(bytes, options) {
			const type = options.type && TYPES.includes(options.type) ? options.type : 'image/jpeg';
			for (const quality of QUALITIES) {
				const result = await images.input(new Blob([bytes]).stream()).transform({ ...(options.maxWidth ? { width: options.maxWidth } : {}), ...(options.maxHeight ? { height: options.maxHeight } : {}), fit: 'scale-down' }).output({ format: type, quality });
				const output = await result.response().arrayBuffer();
				if (output.byteLength <= options.maxBytes) return { bytes: output, type };
			}
			// The caller tries again at a smaller size.
			return undefined;
		}
	};
}
