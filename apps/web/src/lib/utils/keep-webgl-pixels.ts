export function keepWebglPixels(): void {
	if (typeof HTMLCanvasElement === 'undefined') return;
	HTMLCanvasElement.prototype.getContext = new Proxy(HTMLCanvasElement.prototype.getContext, {
		apply(getContext, canvas, [type, attributes]) {
			const kept = String(type).includes('webgl')
				? { ...attributes, preserveDrawingBuffer: true }
				: attributes;
			return Reflect.apply(getContext, canvas, [type, kept]);
		}
	});
}
