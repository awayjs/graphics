import { Box, Matrix3D, Sphere, Vector3D, AssetBase, Rectangle, Matrix } from '@awayjs/core';

import {
	PickingCollision,
	PickEntity,
	_Pick_PickableBase,
	IContainer,
	ContainerNode,
	PickGroup,
	IPickable,
} from '@awayjs/view';

import {
	IMaterial,
	StyleEvent,
	Style,
	ElementsEvent,
	IRenderContainer,
	ElementsBase,
	TriangleElements,
	IRenderable
} from '@awayjs/renderer';

import { IFillStyle } from '../draw/IGraphicsData';

import { ParticleCollection } from '../animators/data/ParticleCollection';

/**
 * Graphic wraps a Elements as a scene graph instantiation. A Graphic is owned by a Sprite object.
 *
 *
 * @see away.base.ElementsBase
 * @see away.entities.Sprite
 *
 * @class away.base.Graphic
 */
export class Shape<T extends ElementsBase = ElementsBase> extends AssetBase implements IPickable, IRenderable {
	public _renderObjects: Record<number, _Render_RenderableBase> = {};
	public _pickObjects: Record<number, _Pick_PickableBase> = {};

	private static _pool: Array<Shape> = new Array<Shape>();

	public static getShape<T extends ElementsBase>(
		elements: T,
		material: IMaterial = null,
		style: Style = null,
		count: number = 0,
		offset: number = 0,
	): Shape<T> // eslint-disable-next-line brace-style
	{
		if (Shape._pool.length) {
			const shape: Shape = Shape._pool.pop();

			shape.elements = elements;
			shape.material = material;
			shape.style = style;
			shape.count = count;
			shape.offset = offset;

			return shape as Shape<T>;
		}

		return new Shape<T>(elements, material, style, count, offset);
	}

	public static clearPool() {
		Shape._pool = [];
	}

	public static assetType: string = '[asset Shape]';

	public static quadElement (rect: Rectangle, slices: number = 1, genUv: boolean = false): TriangleElements {

		const verts = [];
		const uvs = [];

		const w = rect.width / slices;
		const h = rect.height / slices;

		const ix = rect.x;
		const iy = rect.y;

		for (let i = 0; i < slices; i++) {
			for (let j = 0; j < slices; j++) {

				const x = ix + j * w;
				const y = iy + i * h;
				const right = x + w;
				const bottom = y + h;

				verts.push(
					x, y , 0,
					right, bottom, 0,
					right, y, 0,

					x, y, 0,
					x, bottom, 0,
					right, bottom, 0,
				);

				if (uvs) {
					uvs.push(
						j / slices, i / slices,
						(j + 1) / slices, (i + 1) / slices,
						(j + 1) / slices, i / slices,

						j / slices, i / slices,
						j / slices, (i + 1) / slices,
						(j + 1) / slices, (i + 1) / slices,
					);
				}

			}
		}

		const elements = new TriangleElements();
		elements.setPositions(verts);
		genUv && elements.setUVs(uvs);

		return elements;
	}

	// legacy
	public static getElement(rectangle: Rectangle): TriangleElements {
		const { x, y, right, bottom } = rectangle;

		const elements = new TriangleElements();

		elements.setPositions(
			[
				x, y, 0,
				right, y, 0,
				right, bottom, 0,

				x, y, 0,
				x, bottom, 0,
				right, bottom, 0,
			]);

		return elements;
	}

	private static _imageShapeElements: Record<string, TriangleElements> = {};
	public static getTriangleElement(rectangle: Rectangle, cache = true, uv = false, slices = 1): TriangleElements {
		const id = rectangle.toString();

		let elements = cache ? this._imageShapeElements[id] : null;

		if (!elements) {
			elements = Shape.quadElement(rectangle, slices, uv);

			if (cache) {
				this._imageShapeElements[id] = elements;
				// remove it from pool, when forget about shared usage
				elements.addEventListener(AssetEvent.CLEAR, () => {
					delete this._imageShapeElements[id];
					elements.usages = 0;
				});
				elements.usages++;
			}
		}

		return elements;
	}

	private _onInvalidatePropertiesDelegate: (event: StyleEvent) => void;
	private _onInvalidateVerticesDelegate: (event: ElementsEvent) => void;

	private _elements: T;
	private _material: IMaterial;
	private _style: Style;

	public usages: number = 0;

	public count: number = 0;

	public offset: number = 0;

	public particleCollection: ParticleCollection = null;

	public originalFillStyle: IFillStyle = null;

	/**
	 * Process per-triangle hit test - superslow for huge elements
	 */
	public deepHitCheck: boolean = true;

	/**
	 * The Elements object which provides the geometry data for this Shape.
	 */
	public get elements(): T {
		return this._elements;
	}

	public set elements(value: T) {
		if (this._elements == value) return;

		if (this._elements) {
			this._elements.removeEventListener(ElementsEvent.INVALIDATE_VERTICES, this._onInvalidateVerticesDelegate);
			this._elements.usages--;

			if (!this._elements.usages) this._elements.dispose();
		}

		this._elements = value;

		if (this._elements) {
			this._elements.addEventListener(ElementsEvent.INVALIDATE_VERTICES, this._onInvalidateVerticesDelegate);
			this._elements.usages++;
		}

		this.invalidateElements();
	}

	/**
	 *
	 */
	public get assetType(): string {
		return Shape.assetType;
	}

	/**
	 * The material used to render the current Shape.
	 * If set to null, the containing Graphics's material will be used instead.
	 */
	public get material(): IMaterial {
		return this._material;
	}

	public set material(value: IMaterial) {
		if (this._material == value) return;

		this._material = value;

		this.invalidateMaterial();
	}

	/**
	 * The style used to render the current Shape. If set to null, its parent Sprite's style will be used instead.
	 */
	public get style(): Style {
		return this._style;
	}

	public set style(value: Style) {
		if (this._style == value) return;

		if (this._style)
			this._style.removeEventListener(StyleEvent.INVALIDATE_PROPERTIES, this._onInvalidatePropertiesDelegate);

		this._style = value;

		if (this._style)
			this._style.addEventListener(StyleEvent.INVALIDATE_PROPERTIES, this._onInvalidatePropertiesDelegate);

		this.invalidateStyle();
	}

	/**
	 * Creates a new Shape object
	 */
	constructor(
		elements: T,
		material: IMaterial = null,
		style: Style = null,
		count: number = 0,
		offset: number = 0,
	) {
		super();

		this._onInvalidatePropertiesDelegate = (event: StyleEvent) => this._onInvalidateProperties(event);
		this._onInvalidateVerticesDelegate = (event: ElementsEvent) => this._onInvalidateVertices(event);

		this._elements = elements;
		this._elements.addEventListener(ElementsEvent.INVALIDATE_VERTICES, this._onInvalidateVerticesDelegate);
		this._elements.usages++;

		this._material = material;

		this._style = style;
		if (this._style)
			this._style.addEventListener(StyleEvent.INVALIDATE_PROPERTIES, this._onInvalidatePropertiesDelegate);

		this.count = count;
		this.offset = offset;
	}

	/**
	 *
	 */
	public dispose(): void {
		super.clear();

		this.usages = 0;
		this.elements = null;
		this.material = null;
		this.style = null;
		this.particleCollection = null;

		Shape._pool.push(this);
	}

	public invalidateElements(): void {
		for (const key in this._pickObjects)
			this._pickObjects[key]._onInvalidateElements();

		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateElements();
	}

	public invalidateMaterial(): void {
		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateMaterial();
	}

	public invalidateStyle(): void {
		for (const key in this._renderObjects)
			this._renderObjects[key]._onInvalidateStyle();
	}

	private _onInvalidateProperties(event: StyleEvent): void {
		this.invalidateStyle();
	}

	private _onInvalidateVertices(event: ElementsEvent): void {
		if (event.attributesView != (<TriangleElements>event.target).positions) return;

		this.invalidate();
	}

	/**
	 * //TODO
	 *
	 * @param shortestCollisionDistance
	 * @param findClosest
	 * @returns {boolean}
	 *
	 * @internal
	 */

	public applyTransformation(transform: Matrix3D): void {
		this._elements.applyTransformation(transform, this.count, this.offset);
	}

	public scale(scale: number): void {
		this._elements.scale(scale, this.count, this.offset);
	}

	public scaleUV(scaleU: number = 1, scaleV: number = 1): void {
		this._elements.scaleUV(scaleU, scaleV, this.count, this.offset);
	}
}

import { AssetEvent } from '@awayjs/core';

import {
	_Render_RenderableBase,
	RenderEntity,
	_Stage_ElementsBase,
	_Render_MaterialBase,
	MaterialUtils,
	LineElements,
	LineElementsUtils,
	LineScaleMode
} from '@awayjs/renderer';

import { AnimatorBase } from '../animators/AnimatorBase';
import { BitmapFillStyle } from '../draw/fills/BitmapFillStyle';
import { Settings } from '../Settings';

/**
 * @class away.pool._Render_Shape
 */
export class _Render_Shape extends _Render_RenderableBase {

	private _scaleX: number;
	private _scaleY: number;
	private _scale9Elements: ElementsBase;
	private _scale9Used: boolean;
	private static _scale9OwnerMatrix: Matrix3D = new Matrix3D();

	/**
	 * //TODO
	 *
	 * @param renderEntity
	 * @param shape
	 * @param level
	 * @param indexOffset
	 */
	public init(shape: Shape, renderEntity: RenderEntity): void {
		super.init(shape, renderEntity);
	}

	public onClear(): void {
		super.onClear();

		this._scaleX = null;
		this._scaleY = null;
		this._scale9Elements = null;
		this._scale9Used = false;
	}

	public draw(): void {
		const owner: IContainer = this.entity.node.getScale9Container(Settings.ADVANCED_9SLICE);
		const applies = !!owner && this._scale9Applies(owner);

		if (applies) {
			// Runtime width/height changes the owner scale after the first draw.
			// Cached stage elements keep the earlier slice unless the scale
			// stored by updateScale9 is checked here and the elements are rebuilt.
			const scale = this._getScale9RelativeScale(owner);
			if (!this._scale9Used || this._scaleX != scale.x || this._scaleY != scale.y)
				this._onInvalidateElements();
		} else if (this._scale9Used) {
			// The owner is rotated, skewed or flipped, or this shape is a bitmap
			// fill, so the cached 9-slice elements must be dropped.
			this._onInvalidateElements();
		}

		super.draw();
	}

	/**
	 *
	 * @returns {ElementsBase}
	 * @protected
	 */
	protected _getStageElements(): _Stage_ElementsBase {
		const shape: Shape = (<Shape> this.renderable);
		this._offset = shape.offset;
		this._count = shape.count;

		const _scale9Container: IContainer = this.entity.node.getScale9Container(Settings.ADVANCED_9SLICE);
		if (_scale9Container && this._scale9Applies(_scale9Container)) {
			// Scale from the scale9 owner down to this shape. A child that
			// counter-scales the owner (decoration kept at authored size)
			// then has a relative scale of 1 and is not sliced again.
			const scale = this._getScale9RelativeScale(_scale9Container);
			this._scale9Used = true;

			return this._stage.abstractions
				.getAbstraction<_Stage_ElementsBase>(this.updateScale9(
				_scale9Container.scale9Grid,
				scale.x,
				scale.y)
			);
		}

		this._scale9Used = false;

		const container = (<IRenderContainer> this.entity.node.container);
		const elements = container.animator
			? (<AnimatorBase> container.animator).getRenderableElements(this, shape.elements)
			: shape.elements;

		return this._stage.abstractions.getAbstraction<_Stage_ElementsBase>(elements);
	}

	protected _getRenderMaterial(): _Render_MaterialBase {
		const shape: Shape = <Shape> this.renderable;

		return this.entity.renderer
			.getRenderElements(shape.elements).abstractions
			.getAbstraction<_Render_MaterialBase>(
			shape.material
				|| (<IRenderContainer> this.entity.node.container).material
				|| this.getDefaultMaterial()
		);
	}

	protected _getStyle(): Style {
		return this.renderable.style || (<IRenderContainer> this.entity.node.container).style;
	}

	protected getDefaultMaterial(): IMaterial {
		return this.stageElements.elements instanceof LineElements
			? MaterialUtils.getDefaultColorMaterial()
			: MaterialUtils.getDefaultTextureMaterial();
	}

	private _scale9Applies(owner: IContainer): boolean {
		const shape: Shape = <Shape> this.renderable;

		// When ADVANCED_9SLICE is false (default), bitmap fills are scaled
		// uniformly, matching Flash. When true, bitmap fills are sliced.
		if (!Settings.ADVANCED_9SLICE && shape.originalFillStyle instanceof BitmapFillStyle)
			return false;

		// When ADVANCED_9SLICE is false (default), a rotated, skewed or flipped
		// owner ignores scale9Grid and scales normally, matching Flash. When
		// true, that owner is still sliced. Use the owner's concatenated
		// transform so a rotated or flipped ancestor counts as well.
		if (!Settings.ADVANCED_9SLICE) {
			const m = _Render_Shape._scale9OwnerMatrix;
			m.identity();
			let container: IContainer = owner;
			while (container) {
				m.append(container.transform.matrix3D);
				container = container.parent;
			}

			const raw = m._rawData;
			const a = raw[0];
			const b = raw[1];
			const c = raw[4];
			const d = raw[5];

			if (Math.abs(b) > 1e-6 || Math.abs(c) > 1e-6)
				return false;

			if (a * d - b * c < 0)
				return false;
		}

		return true;
	}

	private _getScale9RelativeScale(owner: IContainer): Vector3D {
		const relative = new Matrix3D();
		let container: IContainer = this.entity.node.container;

		// Compose the local transforms from this shape up to the scale9 owner.
		// Container transforms are used instead of node matrices: a cached or
		// filtered object is drawn through a local node whose own transform is
		// disabled, which would drop the owner scale and skip 9-slice.
		while (container) {
			relative.append(container.transform.matrix3D);

			if (container === owner)
				break;

			container = container.parent;
		}

		return relative.decompose()[2];
	}

	private _unionScale9VertexBounds(node: ContainerNode, target: Box): Box {
		const root = this.entity.node;

		// Transform from this descendant node into the node being sliced.
		let m: Matrix3D = null;
		if (node !== root) {
			m = node.getMatrix3D().clone();
			m.append(root.getInverseMatrix3D());
		}
		const graphics = (<any> node.container)._graphics;
		if (graphics) {
			for (let i = 0; ; i++) {
				const shape: Shape = graphics.getShapeAt(i);
				if (!shape)
					break;

				target = this._unionShapeVertexBounds(shape, node, m, target);
			}
		}

		for (let i = 0; ; i++) {
			const child = node.getChildAt(i);
			if (!child)
				break;

			target = this._unionScale9VertexBounds(child, target);
		}

		return target;
	}

	private _unionShapeVertexBounds(shape: Shape, node: ContainerNode, matrix: Matrix3D, target: Box): Box {
		const elements = shape.elements;
		const count = shape.count || elements.numElements || elements.numVertices;

		if (elements instanceof LineElements) {
			// Strokes of child objects stay in the bounds, as in the node bounds.
			// Only the stroke of this object's own paths is left out.
			const thickness = node === this.entity.node
				? new Vector3D()
				: elements.getThicknessScale((<RenderEntity> this._pool).renderer.view, node, true);

			return LineElementsUtils.getBoxBounds(
				elements.positions,
				<any> elements.indices,
				matrix,
				thickness,
				null,
				target,
				count,
				shape.offset);
		}

		return elements.getBoxBounds(
			(<RenderEntity> this._pool).renderer.view,
			this.entity.node,
			false,
			matrix,
			null,
			target,
			count,
			shape.offset);
	}

	public updateScale9 (scale9Grid: Rectangle, scaleX: number, scaleY: number): ElementsBase {

		if (!this._scale9Elements) {
			let uvMatrix: Matrix = null;
			let generateUV: boolean = false;
			const shape = <Shape> this.renderable;

			if (shape.originalFillStyle instanceof BitmapFillStyle)
				uvMatrix = shape.originalFillStyle.getUVMatrix();

			if (shape.elements instanceof TriangleElements) {
				generateUV = !shape.elements.uvs && !!uvMatrix;
			}

			// kill UV matrix if we will generate UV
			if (generateUV) {
				shape.style.uvMatrix = null;
			}

			const bounds = PickGroup.getPool((<RenderEntity> this._pool).renderer.view)
				.getBoundsPicker(this.entity.node)
				.getBoxBounds(this.entity.node, true, true);

			// The node bounds grow by half the stroke on every side. That padding
			// moves the bounds origin away from the path, and the origin is added
			// back unscaled after the division by scale, which pushes the sliced
			// border away from a counter-scaled child border. Move the origin to
			// the path vertices and keep the stroke-inclusive size, which sets the
			// far edges. Only do this when the padding pushes the origin past the
			// registration point (bounds origin negative, path starting at or
			// after 0); content drawn at negative coordinates keeps its origin.
			const vertexBounds = this._unionScale9VertexBounds(this.entity.node, null);
			if (vertexBounds) {
				if (bounds.x < 0 && vertexBounds.x >= 0)
					bounds.x = vertexBounds.x;
				if (bounds.y < 0 && vertexBounds.y >= 0)
					bounds.y = vertexBounds.y;
			}

			const grid = scale9Grid.clone();

			// Clip each grid line to the owner's bounds, so only lines that
			// intersect the shape slice it. A grid larger than the shape in
			// every dimension becomes the bounds itself, which gives
			// zero-size corners and a uniform stretch.
			if (grid.x < bounds.x)
				grid.x = bounds.x;
			if (grid.right > bounds.right)
				grid.right = bounds.right;
			if (grid.y < bounds.y)
				grid.y = bounds.y;
			if (grid.bottom > bounds.bottom)
				grid.bottom = bounds.bottom;

			// A grid with no size is grown to a 1x1 minimum so slicing can still run.
			// Applied after clipping so a collapsed edge cannot reach the
			// inner-scale division as a zero width or height.
			if (grid.width <= 0)
				grid.width = 1;
			if (grid.height <= 0)
				grid.height = 1;

			this._scale9Elements = shape.elements.prepareScale9(
					<any>bounds, grid, true, generateUV, uvMatrix);

			// The scale9 line clone has to keep the source half thickness
			// and scale mode; half_thickness and thicknessScale are then
			// adjusted when the owner-relative scale is applied below.
			// ADVANCED_9SLICE false (Flash): inside a scale9 owner the line
			// scale mode is ignored, so every non-hairline stroke is NORMAL.
			// ADVANCED_9SLICE true: the stroke keeps its own LineScaleMode.
			if (shape.elements instanceof LineElements && this._scale9Elements instanceof LineElements) {
				const source = <LineElements> shape.elements;
				const sliced = <LineElements> this._scale9Elements;
				sliced.half_thickness = source.half_thickness;
				sliced.thicknessScale = 1;
				if (!Settings.ADVANCED_9SLICE && source.scaleMode != LineScaleMode.HAIRLINE)
					sliced.scaleMode = LineScaleMode.NORMAL;
			}
		}

		if (this._scaleX != scaleX || this._scaleY != scaleY) {
			this._scaleX = scaleX;
			this._scaleY = scaleY;
			this._scale9Elements.updateScale9(scaleX, scaleY);

			// When ADVANCED_9SLICE is false, a non-hairline stroke uses NORMAL
			// thickness computed without the owner-relative scale, so it
			// follows only the scale above the owner (including the view).
			// The renderer still applies NORMAL to the full concatenated
			// scale, so the owner-relative part is divided out of
			// half_thickness and thicknessScale here.
			// When ADVANCED_9SLICE is true, the stroke keeps its authored
			// thickness and its own LineScaleMode on the full scale.
			if (this._scale9Elements instanceof LineElements) {
				const source = <LineElements> (<Shape> this.renderable).elements;
				const sliced = <LineElements> this._scale9Elements;
				if (!Settings.ADVANCED_9SLICE && sliced.scaleMode != LineScaleMode.HAIRLINE) {
					const rel = (Math.abs(scaleX) + Math.abs(scaleY)) / 2;
					const ts = rel > 0 ? 1 / rel : 1;
					sliced.thicknessScale = ts;
					sliced.half_thickness = source.half_thickness * ts;
				} else {
					sliced.thicknessScale = 1;
					sliced.half_thickness = source.half_thickness;
				}
			}
		}

		return this._scale9Elements;
	}
}

/**
 * @class away.pool._Render_Shape
 */
export class _Pick_Shape extends _Pick_PickableBase {

	public hitTestPoint(x: number, y: number, z: number): boolean {
		const box: Box = this.getBoxBounds();
		const shape = <Shape> this.pickable;

		//early out for box test
		if (box == null || !box.contains(x, y, z)) return false;

		return shape.elements.hitTestPoint(
			(<PickEntity> this._pool).pickPool.view,
			(<PickEntity> this._pool).node,
			x, y, z,
			box,
			shape.count,
			shape.offset,
		);
	}

	public getBoxBounds(
		matrix3D: Matrix3D = null,
		strokeFlag: boolean = true,
		cache: Box = null,
		target: Box = null,
	): Box {
		const shape = <Shape> this.pickable;

		if (matrix3D)
			return shape.elements.getBoxBounds(
				(<PickEntity> this._pool).pickPool.view,
				(<PickEntity> this._pool).node,
				strokeFlag,
				matrix3D,
				cache,
				target,
				shape.count,
				shape.offset,
			);

		if (this._orientedBoxBoundsDirty) {
			this._orientedBoxBoundsDirty = false;

			this._orientedBoxBounds = shape.elements.getBoxBounds(
				(<PickEntity> this._pool).pickPool.view,
				(<PickEntity> this._pool).node,
				strokeFlag,
				null,
				this._orientedBoxBounds,
				null,
				shape.count,
				shape.offset,
			);
		}

		if (this._orientedBoxBounds != null) target = this._orientedBoxBounds.union(target, target || cache);

		return target;
	}

	public getSphereBounds(
		center: Vector3D,
		matrix3D: Matrix3D = null,
		strokeFlag: boolean = true,
		cache: Sphere = null,
		target: Sphere = null,
	): Sphere {
		const shape = <Shape> this.pickable;

		if (matrix3D)
			return shape.elements.getSphereBounds(
				center,
				matrix3D,
				strokeFlag,
				cache,
				target,
				shape.count,
				shape.offset,
			);

		if (this._orientedSphereBoundsDirty) {
			this._orientedSphereBoundsDirty = false;

			this._orientedSphereBounds = shape.elements.getSphereBounds(
				center,
				null,
				strokeFlag,
				this._orientedSphereBounds,
				null,
				shape.count,
				shape.offset,
			);
		}

		if (this._orientedSphereBounds != null) target = this._orientedSphereBounds.union(target, target || cache);

		return target;
	}

	public testCollision(collision: PickingCollision, findClosestCollision: boolean): boolean {
		const box = this.getBoxBounds();
		const shape = <Shape> this.pickable;

		//early out for box test
		if (box == null || !box.rayIntersection(collision.rayPosition, collision.rayDirection))
			return false;

		if (!shape.deepHitCheck) {
			return true;
		}

		return shape.elements.testCollision(
			(<PickEntity> this._pool).pickPool.view,
			collision,
			box,
			findClosestCollision,
			shape.material || (<IRenderContainer>collision.containerNode.container).material,
			shape.count || shape.elements.numVertices,
			shape.offset,
		);
	}
}

RenderEntity.registerRenderable(_Render_Shape, Shape);
PickEntity.registerPickable(_Pick_Shape, Shape);
