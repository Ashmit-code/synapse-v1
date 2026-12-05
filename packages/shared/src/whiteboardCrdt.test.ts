import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { HYDRATION_ORIGIN, RESTORE_ORIGIN } from './documentCrdt.js';
import {
  createWhiteboardUndoManager,
  getActiveShapeCount,
  getShapesMap,
  getWhiteboardTitleFromCrdt,
  listShapesSnapshot,
  restoreShape,
  restoreWhiteboardFromSnapshot,
  setWhiteboardTitleInCrdt,
  softDeleteShape,
  updateShapeAttrs,
  upsertShape,
} from './whiteboardCrdt.js';

describe('whiteboardCrdt (DEC-005)', () => {
  it('stores shapes as nested Y.Maps keyed by shapeId and reads snapshots deterministically', () => {
    const doc = new Y.Doc();
    setWhiteboardTitleInCrdt(doc, 'Architecture Sketch');
    expect(getWhiteboardTitleFromCrdt(doc)).toBe('Architecture Sketch');

    const rectId = upsertShape(doc, {
      type: 'rect',
      x: 48,
      y: 72,
      width: 160,
      height: 96,
      fill: '#F6E6EE',
      stroke: '#890149',
    });

    const ellipseId = upsertShape(doc, {
      type: 'ellipse',
      x: 300,
      y: 120,
      width: 100,
      height: 100,
      fill: '#F3F3E7',
      stroke: '#111111',
    });

    const shapesMap = getShapesMap(doc);
    expect(shapesMap.get(rectId)).toBeInstanceOf(Y.Map);
    expect(shapesMap.get(ellipseId)).toBeInstanceOf(Y.Map);

    const shapes = listShapesSnapshot(doc);
    expect(shapes).toHaveLength(2);
    expect(shapes[0]?.id).toBe(rectId);
    expect(shapes[0]?.zIndex).toBe(1);
    expect(shapes[1]?.id).toBe(ellipseId);
    expect(shapes[1]?.zIndex).toBe(2);
    expect(getActiveShapeCount(doc)).toBe(2);
  });

  it('supports partial attribute updates, soft-delete tombstones, and restoration', () => {
    const doc = new Y.Doc();
    const id = upsertShape(doc, {
      type: 'text',
      x: 10,
      y: 20,
      width: 200,
      height: 32,
      text: 'Hello SYNAPSE',
      stroke: '#111111',
    });

    expect(updateShapeAttrs(doc, id, { x: 120, y: 140, rotation: 15, text: 'Updated' })).toBe(true);
    let snap = listShapesSnapshot(doc);
    expect(snap[0]).toMatchObject({
      id,
      x: 120,
      y: 140,
      rotation: 15,
      text: 'Updated',
      deletedAt: null,
    });

    expect(softDeleteShape(doc, id)).toBe(true);
    expect(listShapesSnapshot(doc)).toHaveLength(0);
    expect(getActiveShapeCount(doc)).toBe(0);
    expect(listShapesSnapshot(doc, { includeDeleted: true })).toHaveLength(1);
    expect(listShapesSnapshot(doc, { includeDeleted: true })[0]?.deletedAt).not.toBeNull();

    expect(restoreShape(doc, id)).toBe(true);
    snap = listShapesSnapshot(doc);
    expect(snap).toHaveLength(1);
    expect(snap[0]?.deletedAt).toBeNull();
  });

  it('converges across two Y.Docs with concurrent shape edits and pen strokes', () => {
    const docA = new Y.Doc();
    const docB = new Y.Doc();

    const penId = upsertShape(docA, {
      type: 'pen',
      x: 0,
      y: 0,
      points: [10, 10, 24, 30, 48, 42],
      stroke: '#890149',
    });

    const lineId = upsertShape(docB, {
      type: 'line',
      x: 100,
      y: 100,
      points: [0, 0, 80, 40],
      arrow: true,
      stroke: '#111111',
    });

    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));

    const snapA = listShapesSnapshot(docA);
    const snapB = listShapesSnapshot(docB);
    expect(snapA).toHaveLength(2);
    expect(snapB).toHaveLength(2);
    expect(snapA.map((s) => s.id).sort()).toEqual([penId, lineId].sort());
    expect(snapB.map((s) => s.id).sort()).toEqual([penId, lineId].sort());
  });

  it('UndoManager ignores HYDRATION_ORIGIN and undoes/redoes local shape changes', () => {
    const serverDoc = new Y.Doc();
    upsertShape(serverDoc, {
      type: 'rect',
      x: 0,
      y: 0,
      width: 50,
      height: 50,
    });
    const hydratedBytes = Y.encodeStateAsUpdate(serverDoc);

    const clientDoc = new Y.Doc();
    Y.applyUpdate(clientDoc, hydratedBytes, HYDRATION_ORIGIN);

    const undoManager = createWhiteboardUndoManager(clientDoc, 'local');
    expect(undoManager.canUndo()).toBe(false);

    const addedId = upsertShape(
      clientDoc,
      {
        type: 'ellipse',
        x: 80,
        y: 80,
        width: 40,
        height: 40,
      },
      'local',
    );
    expect(getActiveShapeCount(clientDoc)).toBe(2);
    expect(undoManager.canUndo()).toBe(true);

    undoManager.undo();
    expect(getActiveShapeCount(clientDoc)).toBe(1);
    expect(listShapesSnapshot(clientDoc).some((s) => s.id === addedId)).toBe(false);

    undoManager.redo();
    expect(getActiveShapeCount(clientDoc)).toBe(2);
    expect(listShapesSnapshot(clientDoc).some((s) => s.id === addedId)).toBe(true);
    undoManager.destroy();
  });

  it('restores a live collaborative whiteboard from an immutable snapshot and propagates delta to peers', () => {
    const liveDoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    liveDoc.on('update', (update) => {
      Y.applyUpdate(peerDoc, update);
    });

    setWhiteboardTitleInCrdt(liveDoc, 'Board v1');
    const rectId = upsertShape(liveDoc, {
      type: 'rect',
      x: 20,
      y: 30,
      width: 120,
      height: 80,
      stroke: '#890149',
    });

    const v1Snapshot = Y.encodeStateAsUpdate(liveDoc);

    // Mutate to v2: move rect, add ellipse, rename board
    setWhiteboardTitleInCrdt(liveDoc, 'Board v2');
    updateShapeAttrs(liveDoc, rectId, { x: 250, y: 180 });
    const ellipseId = upsertShape(liveDoc, {
      type: 'ellipse',
      x: 400,
      y: 200,
      width: 60,
      height: 60,
    });
    expect(getActiveShapeCount(peerDoc)).toBe(2);

    let sawRestoreOrigin = false;
    liveDoc.on('update', (_u, origin) => {
      if (origin === RESTORE_ORIGIN) sawRestoreOrigin = true;
    });

    restoreWhiteboardFromSnapshot(liveDoc, v1Snapshot);
    expect(sawRestoreOrigin).toBe(true);

    expect(getWhiteboardTitleFromCrdt(liveDoc)).toBe('Board v1');
    expect(getWhiteboardTitleFromCrdt(peerDoc)).toBe('Board v1');

    const shapesAfter = listShapesSnapshot(liveDoc);
    expect(shapesAfter).toHaveLength(1);
    expect(shapesAfter[0]).toMatchObject({ id: rectId, x: 20, y: 30 });
    expect(listShapesSnapshot(peerDoc).some((s) => s.id === ellipseId)).toBe(false);
    expect(listShapesSnapshot(peerDoc)[0]).toMatchObject({ id: rectId, x: 20, y: 30 });
  });
});
