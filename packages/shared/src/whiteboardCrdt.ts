import * as Y from 'yjs';
import { HYDRATION_ORIGIN, RESTORE_ORIGIN } from './documentCrdt.js';

export type WhiteboardShapeType = 'pen' | 'rect' | 'ellipse' | 'line' | 'text';

export interface WhiteboardShape {
  id: string;
  type: WhiteboardShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  fill: string;
  stroke: string;
  points: number[];
  text: string;
  zIndex: number;
  deletedAt: string | null;
  arrow?: boolean;
  strokeWidth?: number;
}

export interface WhiteboardShapeInput {
  id?: string;
  type: WhiteboardShapeType;
  x: number;
  y: number;
  width?: number;
  height?: number;
  rotation?: number;
  fill?: string;
  stroke?: string;
  points?: number[];
  text?: string;
  zIndex?: number;
  deletedAt?: string | null;
  arrow?: boolean;
  strokeWidth?: number;
}

const VALID_SHAPE_TYPES = new Set<WhiteboardShapeType>(['pen', 'rect', 'ellipse', 'line', 'text']);

function generateUuid(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function getWhiteboardMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>('meta');
}

export function getWhiteboardTitleFromCrdt(doc: Y.Doc): string {
  const title = getWhiteboardMetaMap(doc).get('title');
  return typeof title === 'string' && title.trim().length > 0 ? title : 'Untitled Whiteboard';
}

export function setWhiteboardTitleInCrdt(
  doc: Y.Doc,
  title: string,
  origin: unknown = 'local',
): void {
  const trimmed = title.trim() || 'Untitled Whiteboard';
  doc.transact(() => {
    getWhiteboardMetaMap(doc).set('title', trimmed);
  }, origin);
}

/**
 * DEC-005: `Y.Map` of `shapes` keyed by UUID (`shapeId`), where each value is a
 * nested `Y.Map` holding the shape's attributes.
 */
export function getShapesMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('shapes');
}

function toFiniteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function toNumberArray(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    if (typeof item === 'number' && Number.isFinite(item)) {
      out.push(item);
    }
  }
  return out;
}

export function readShapeSnapshot(
  shapeId: string,
  shapeMap: Y.Map<unknown>,
): WhiteboardShape | null {
  const rawType = shapeMap.get('type');
  if (typeof rawType !== 'string' || !VALID_SHAPE_TYPES.has(rawType as WhiteboardShapeType)) {
    return null;
  }

  const deletedAtRaw = shapeMap.get('deletedAt');
  const arrowRaw = shapeMap.get('arrow');
  const strokeWidthRaw = shapeMap.get('strokeWidth');

  return {
    id: shapeId,
    type: rawType as WhiteboardShapeType,
    x: toFiniteNumber(shapeMap.get('x'), 0),
    y: toFiniteNumber(shapeMap.get('y'), 0),
    width: toFiniteNumber(shapeMap.get('width'), 0),
    height: toFiniteNumber(shapeMap.get('height'), 0),
    rotation: toFiniteNumber(shapeMap.get('rotation'), 0),
    fill:
      typeof shapeMap.get('fill') === 'string' ? (shapeMap.get('fill') as string) : 'transparent',
    stroke:
      typeof shapeMap.get('stroke') === 'string' ? (shapeMap.get('stroke') as string) : '#111111',
    points: toNumberArray(shapeMap.get('points')),
    text: typeof shapeMap.get('text') === 'string' ? (shapeMap.get('text') as string) : '',
    zIndex: toFiniteNumber(shapeMap.get('zIndex'), 0),
    deletedAt: typeof deletedAtRaw === 'string' && deletedAtRaw.length > 0 ? deletedAtRaw : null,
    ...(typeof arrowRaw === 'boolean' ? { arrow: arrowRaw } : {}),
    ...(typeof strokeWidthRaw === 'number' && Number.isFinite(strokeWidthRaw)
      ? { strokeWidth: strokeWidthRaw }
      : {}),
  };
}

export function listShapesSnapshot(
  doc: Y.Doc,
  options?: { includeDeleted?: boolean },
): WhiteboardShape[] {
  const includeDeleted = options?.includeDeleted ?? false;
  const shapesMap = getShapesMap(doc);
  const shapes: WhiteboardShape[] = [];

  shapesMap.forEach((shapeMap, shapeId) => {
    if (!(shapeMap instanceof Y.Map)) return;
    const snap = readShapeSnapshot(shapeId, shapeMap);
    if (!snap) return;
    if (!includeDeleted && snap.deletedAt !== null) return;
    shapes.push(snap);
  });

  shapes.sort((a, b) => {
    if (a.zIndex !== b.zIndex) return a.zIndex - b.zIndex;
    return a.id.localeCompare(b.id);
  });

  return shapes;
}

export function getActiveShapeCount(doc: Y.Doc): number {
  return listShapesSnapshot(doc, { includeDeleted: false }).length;
}

export function getNextShapeZIndex(doc: Y.Doc): number {
  const shapes = listShapesSnapshot(doc, { includeDeleted: true });
  let maxZ = 0;
  for (const s of shapes) {
    if (s.zIndex > maxZ) maxZ = s.zIndex;
  }
  return maxZ + 1;
}

export function upsertShape(
  doc: Y.Doc,
  input: WhiteboardShapeInput,
  origin: unknown = 'local',
): string {
  const shapeId = input.id ?? generateUuid();
  doc.transact(() => {
    const shapesMap = getShapesMap(doc);
    let shapeMap = shapesMap.get(shapeId);
    if (!(shapeMap instanceof Y.Map)) {
      shapeMap = new Y.Map<unknown>();
      shapesMap.set(shapeId, shapeMap);
    }

    const zIndex = input.zIndex ?? getNextShapeZIndex(doc);
    shapeMap.set('type', input.type);
    shapeMap.set('x', input.x);
    shapeMap.set('y', input.y);
    shapeMap.set('width', input.width ?? 0);
    shapeMap.set('height', input.height ?? 0);
    shapeMap.set('rotation', input.rotation ?? 0);
    shapeMap.set('fill', input.fill ?? 'transparent');
    shapeMap.set('stroke', input.stroke ?? '#111111');
    shapeMap.set('points', input.points ? [...input.points] : []);
    shapeMap.set('text', input.text ?? '');
    shapeMap.set('zIndex', zIndex);
    shapeMap.set('deletedAt', input.deletedAt ?? null);
    if (input.arrow !== undefined) {
      shapeMap.set('arrow', input.arrow);
    }
    if (input.strokeWidth !== undefined) {
      shapeMap.set('strokeWidth', input.strokeWidth);
    }
  }, origin);

  return shapeId;
}

export type WhiteboardShapePatch = Partial<Omit<WhiteboardShape, 'id'>>;

export function updateShapeAttrs(
  doc: Y.Doc,
  shapeId: string,
  patch: WhiteboardShapePatch,
  origin: unknown = 'local',
): boolean {
  const shapesMap = getShapesMap(doc);
  const existing = shapesMap.get(shapeId);
  if (!(existing instanceof Y.Map)) {
    return false;
  }

  doc.transact(() => {
    if (patch.type !== undefined) existing.set('type', patch.type);
    if (patch.x !== undefined) existing.set('x', patch.x);
    if (patch.y !== undefined) existing.set('y', patch.y);
    if (patch.width !== undefined) existing.set('width', patch.width);
    if (patch.height !== undefined) existing.set('height', patch.height);
    if (patch.rotation !== undefined) existing.set('rotation', patch.rotation);
    if (patch.fill !== undefined) existing.set('fill', patch.fill);
    if (patch.stroke !== undefined) existing.set('stroke', patch.stroke);
    if (patch.points !== undefined) existing.set('points', [...patch.points]);
    if (patch.text !== undefined) existing.set('text', patch.text);
    if (patch.zIndex !== undefined) existing.set('zIndex', patch.zIndex);
    if (patch.deletedAt !== undefined) existing.set('deletedAt', patch.deletedAt);
    if (patch.arrow !== undefined) existing.set('arrow', patch.arrow);
    if (patch.strokeWidth !== undefined) existing.set('strokeWidth', patch.strokeWidth);
  }, origin);

  return true;
}

export function softDeleteShape(doc: Y.Doc, shapeId: string, origin: unknown = 'local'): boolean {
  return updateShapeAttrs(doc, shapeId, { deletedAt: new Date().toISOString() }, origin);
}

export function restoreShape(doc: Y.Doc, shapeId: string, origin: unknown = 'local'): boolean {
  return updateShapeAttrs(doc, shapeId, { deletedAt: null }, origin);
}

export function createWhiteboardUndoManager(
  doc: Y.Doc,
  trackedOrigin: unknown = 'local',
): Y.UndoManager {
  const shapesMap = getShapesMap(doc);
  const trackedOrigins = new Set<unknown>([trackedOrigin]);
  return new Y.UndoManager([shapesMap], {
    trackedOrigins,
    captureTimeout: 0,
  });
}

export function isHydrationOrigin(origin: unknown): boolean {
  return origin === HYDRATION_ORIGIN;
}

/**
 * Restores a live collaborative whiteboard Y.Doc to the exact state encoded in `targetSnapshot`
 * using forward CRDT mutations so connected clients receive the update cleanly.
 */
export function restoreWhiteboardFromSnapshot(
  liveDoc: Y.Doc,
  targetSnapshot: Uint8Array,
  origin: unknown = RESTORE_ORIGIN,
): void {
  const targetDoc = new Y.Doc();
  try {
    if (targetSnapshot.byteLength > 0) {
      Y.applyUpdate(targetDoc, targetSnapshot);
    }

    liveDoc.transact(() => {
      const liveMeta = getWhiteboardMetaMap(liveDoc);
      const targetMeta = getWhiteboardMetaMap(targetDoc);
      liveMeta.set('title', getWhiteboardTitleFromCrdt(targetDoc));
      targetMeta.forEach((val, key) => {
        liveMeta.set(key, val);
      });

      const targetShapes = getShapesMap(targetDoc);
      const liveShapes = getShapesMap(liveDoc);

      for (const shapeId of Array.from(liveShapes.keys())) {
        if (!targetShapes.has(shapeId)) {
          liveShapes.delete(shapeId);
        }
      }

      targetShapes.forEach((targetShapeMap, shapeId) => {
        if (!(targetShapeMap instanceof Y.Map)) return;
        let liveShapeMap = liveShapes.get(shapeId);
        if (!(liveShapeMap instanceof Y.Map)) {
          liveShapeMap = new Y.Map<unknown>();
          liveShapes.set(shapeId, liveShapeMap);
        }

        for (const existingKey of Array.from(liveShapeMap.keys())) {
          if (!targetShapeMap.has(existingKey)) {
            liveShapeMap.delete(existingKey);
          }
        }

        targetShapeMap.forEach((val, key) => {
          liveShapeMap!.set(key, Array.isArray(val) ? [...val] : val);
        });
      });
    }, origin);
  } finally {
    targetDoc.destroy();
  }
}
