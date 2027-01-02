import {
	AttributesBuffer,
	Float1Attributes,
	Float2Attributes,
	Short3Attributes
} from '@awayjs/stage';
import { LineElements, LineScaleMode, TriangleElements } from '@awayjs/renderer';
import { GraphicsPath } from '../draw/GraphicsPath';
import { Settings } from '../Settings';
import { STROKE_TESS_WASM_BASE64 } from '../wasm/strokeTessWasmBinary';

export interface IStrokeTessExports {
	memory: WebAssembly.Memory;
	stroke_begin(inputBytes: number): number;
	stroke_get_out_ptr(): number;
	stroke_get_out_len(): number;
	stroke_get_idx_ptr(): number;
	stroke_tesselate_lines(
		coordsPtr: number,
		metaPtr: number,
		numContours: number,
		dimension: number,
		eps: number
	): number;
	stroke_tesselate_triangles(
		coordsPtr: number,
		metaPtr: number,
		numContours: number,
		curves: number,
		maxCurveIters: number
	): number;
}

function decodeBase64(b64: string): Uint8Array {
	if (typeof atob === 'function') {
		const bin = atob(b64);
		const len = bin.length;
		const out = new Uint8Array(len);
		for (let i = 0; i < len; i++) {
			out[i] = bin.charCodeAt(i);
		}
		return out;
	}
	// Node fallback
	const buf = (globalThis as any).Buffer.from(b64, 'base64');
	return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export class StrokeTessAsyncService {
	private static _instance: StrokeTessAsyncService;
	public static get instance(): StrokeTessAsyncService {
		return this._instance || (this._instance = new StrokeTessAsyncService());
	}

	public readonly name = 'strokeTessWasm';
	public status: 'pending' | 'error' | 'done' = 'pending';
	public exports: IStrokeTessExports = null;
	private _initPromise: Promise<void> = null;

	public init(): Promise<void> {
		if (this.exports) {
			return Promise.resolve();
		}
		if (this._initPromise) {
			return this._initPromise;
		}

		const wasmObj = typeof WebAssembly !== 'undefined' ? WebAssembly : null;
		if (!wasmObj) {
			this.status = 'error';
			console.warn('[StrokeTess Wasm] Wasm not supported');
			return Promise.resolve();
		}

		const bytes = decodeBase64(STROKE_TESS_WASM_BASE64);
		this._initPromise = wasmObj.instantiate(bytes, {}).then(
			(res) => {
				const exp = <IStrokeTessExports><any>res.instance.exports;
				if ((<any>exp)._initialize) {
					(<any>exp)._initialize();
				}
				this.exports = exp;
				this.status = 'done';
			},
			(err) => {
				this.status = 'error';
				console.warn('[StrokeTess Wasm] Error while initializing', err);
			}
		);

		return this._initPromise;
	}

	public dispose(): void {
		// Linear memory is reused across calls
	}
}

export class StrokeTessProvider {
	public static isReady(): boolean {
		return StrokeTessAsyncService.instance.status === 'done'
			&& StrokeTessAsyncService.instance.exports != null;
	}

	public static fillLineElements(
		graphic_pathes: GraphicsPath[],
		scaleMode: LineScaleMode,
		eps: number,
		target: LineElements
	): LineElements | undefined {
		const exp = StrokeTessAsyncService.instance.exports;
		if (!exp) {
			return undefined;
		}

		const l0 = graphic_pathes.length;
		let totalContours = 0;
		let totalDoubles = 0;

		for (let cp = 0; cp < l0; cp++) {
			const path = graphic_pathes[cp];
			path.prepare();
			const positions = path._positions;
			for (let k = 0, l1 = positions.length; k < l1; k++) {
				const data = positions[k];
				if (data.length >= 4) {
					totalContours++;
					totalDoubles += data.length;
				}
			}
		}

		if (totalContours === 0) {
			return null;
		}

		// Layout: [coords: f64[totalDoubles]] [meta: 16B * totalContours]
		const coordsBytes = totalDoubles * 8;
		const metaBytes = totalContours * 16;
		const basePtr = exp.stroke_begin(coordsBytes + metaBytes);
		if (!basePtr) {
			return undefined;
		}

		const metaPtr = basePtr + coordsBytes;
		const memBuf = exp.memory.buffer;
		const f64 = new Float64Array(memBuf);
		const u32 = new Uint32Array(memBuf);

		let coordIdx = basePtr >>> 3;
		let metaU32 = metaPtr >>> 2;
		let coordOff = 0;

		for (let cp = 0; cp < l0; cp++) {
			const path = graphic_pathes[cp];
			const positions = path._positions;
			const strokeStyle = path.stroke;
			const halfThickness = (scaleMode != LineScaleMode.HAIRLINE)
				? strokeStyle.half_thickness
				: 0.5;

			for (let k = 0, l1 = positions.length; k < l1; k++) {
				const data = positions[k];
				const dlen = data.length;
				if (dlen < 4) continue;

				for (let i = 0; i < dlen; i++) {
					f64[coordIdx++] = data[i];
				}
				u32[metaU32] = coordOff;
				u32[metaU32 + 1] = dlen;
				f64[(metaU32 + 2) >>> 1] = halfThickness;
				metaU32 += 4;
				coordOff += dlen;
			}
		}

		const elements = target || new LineElements(new AttributesBuffer());
		const dim = elements.dimension;
		if (dim !== 2 && dim !== 3) {
			return undefined;
		}

		const segCount = exp.stroke_tesselate_lines(
			basePtr,
			metaPtr,
			totalContours,
			dim,
			eps
		);

		if ((segCount >>> 0) === 0xffffffff) {
			return undefined;
		}

		if (segCount === 0) {
			return null;
		}

		if (!elements.thickness) {
			elements.setThickness(new Float1Attributes(elements.concatenatedBuffer));
		}

		const concat = elements.concatenatedBuffer;
		const strideFloats = dim * 2 + 1;
		const vertCount = segCount * 4;
		concat.count = vertCount;
		if (concat.stride !== strideFloats * 4) {
			return undefined;
		}

		const outPtr = exp.stroke_get_out_ptr();
		const idxPtr = exp.stroke_get_idx_ptr();
		const outBuf = exp.memory.buffer;
		const vertBytes = vertCount * strideFloats * 4;
		concat.bufferView.set(new Uint8Array(outBuf, outPtr, vertBytes));
		concat.invalidate();

		elements._numVertices = vertCount;
		elements.invalidateVertices(elements.positions);
		(<any>elements)._verticesDirty[elements.positions.id] = false;
		elements.invalidateVertices(elements.thickness);
		(<any>elements)._verticesDirty[elements.thickness.id] = false;

		const triCount = segCount * 2;
		const idxBytes = segCount * 12;
		let indices = elements.indices;
		if (!indices) {
			indices = new Short3Attributes(triCount);
			indices.attributesBuffer.bufferView.set(new Uint8Array(outBuf, idxPtr, idxBytes));
			elements.setIndices(indices);
		} else {
			indices.attributesBuffer.count = triCount;
			indices.attributesBuffer.bufferView.set(new Uint8Array(outBuf, idxPtr, idxBytes));
			indices.invalidate();
			(<any>elements)._numElements = triCount;
			elements.invalidateIndices();
		}

		return elements;
	}

	public static getTriangleElements(
		graphic_pathes: GraphicsPath[],
		curves: boolean
	): TriangleElements | undefined {
		const exp = StrokeTessAsyncService.instance.exports;
		if (!exp) {
			return undefined;
		}

		const len = graphic_pathes.length;
		let totalContours = 0;
		let totalDoubles = 0;

		for (let cp = 0; cp < len; cp++) {
			const positions = graphic_pathes[cp]._positions;
			for (let k = 0, l1 = positions.length; k < l1; k++) {
				const data = positions[k];
				if (data.length >= 4) {
					totalContours++;
					totalDoubles += data.length;
				}
			}
		}

		if (totalContours === 0) {
			return undefined;
		}

		// Layout: [coords: f64[totalDoubles]] [meta: 32B * totalContours]
		const coordsBytes = totalDoubles * 8;
		const metaBytes = totalContours * 32;
		const basePtr = exp.stroke_begin(coordsBytes + metaBytes);
		if (!basePtr) {
			return undefined;
		}

		const metaPtr = basePtr + coordsBytes;
		const memBuf = exp.memory.buffer;
		const f64 = new Float64Array(memBuf);
		const u32 = new Uint32Array(memBuf);

		let coordIdx = basePtr >>> 3;
		let metaU32 = metaPtr >>> 2;
		let coordOff = 0;

		for (let cp = 0; cp < len; cp++) {
			const positions = graphic_pathes[cp]._positions;
			const strokeStyle = graphic_pathes[cp].stroke;
			const capstyle = strokeStyle.capstyle | 0;
			const jointstyle = strokeStyle.jointstyle | 0;
			const halfThickness = strokeStyle.half_thickness;
			const miterLimit = strokeStyle.miterLimit;

			for (let k = 0, l1 = positions.length; k < l1; k++) {
				const data = positions[k];
				const dlen = data.length;
				if (dlen < 4) continue;

				for (let i = 0; i < dlen; i++) {
					f64[coordIdx++] = data[i];
				}
				u32[metaU32] = coordOff;
				u32[metaU32 + 1] = dlen;
				u32[metaU32 + 2] = capstyle;
				u32[metaU32 + 3] = jointstyle;
				f64[(metaU32 + 4) >>> 1] = halfThickness;
				f64[(metaU32 + 6) >>> 1] = miterLimit;
				metaU32 += 8;
				coordOff += dlen;
			}
		}

		const floatCount = exp.stroke_tesselate_triangles(
			basePtr,
			metaPtr,
			totalContours,
			curves ? 1 : 0,
			Settings.CURVE_TESSELATION_COUNT | 0
		);

		if ((floatCount >>> 0) === 0xffffffff || floatCount === 0) {
			return undefined;
		}

		const outPtr = exp.stroke_get_out_ptr();
		const outBuf = exp.memory.buffer;
		const dims = curves ? 3 : 2;
		const vertCount = (floatCount / dims) | 0;
		const stride = dims * 4;

		const attributesBuffer = new AttributesBuffer(stride, vertCount);
		attributesBuffer.bufferView.set(new Uint8Array(outBuf, outPtr, vertCount * stride));
		const elements = new TriangleElements(attributesBuffer);
		elements.setPositions(new Float2Attributes(attributesBuffer));

		return elements;
	}
}
