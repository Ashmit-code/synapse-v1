import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  ArrowLeft,
  Circle,
  Eraser,
  Hand,
  History,
  Lock,
  Maximize2,
  Minus,
  MousePointer2,
  Palette,
  Pencil,
  Plus,
  Redo2,
  Slash,
  Square,
  Trash2,
  Type,
  Undo2,
  Users,
} from 'lucide-react';
import type Konva from 'konva';
import { Arrow, Ellipse, Layer, Line, Rect, Stage, Text, Transformer } from 'react-konva';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import {
  createWhiteboardUndoManager,
  getActiveShapeCount,
  getCollaboratorColor,
  getShapesMap,
  getWhiteboardMetaMap,
  getWhiteboardTitleFromCrdt,
  hasWorkspacePermission,
  isStateVectorCovered,
  listShapesSnapshot,
  parseServerPersistedAck,
  setWhiteboardTitleInCrdt,
  softDeleteShape,
  updateShapeAttrs,
  upsertShape,
  type SyncStatus,
  type UserProfile,
  type VersionSummary,
  type WhiteboardShape,
  type WhiteboardShapeType,
  type WhiteboardSummary,
  type WorkspaceRole,
} from '@synapse/shared';
import {
  createWhiteboardVersion,
  decodeBase64ToUint8Array,
  getWhiteboardVersionDetail,
  listWhiteboardVersions,
  restoreWhiteboardVersion,
  updateWhiteboard,
} from '../../lib/api';
import {
  getDocumentSyncRecord,
  hasUnsyncedLocalChanges,
  markDocumentLocalEdit,
  markDocumentSynced,
  updateDocumentAckVector,
  upsertCachedWhiteboard,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { VersionHistoryDrawer } from '../versions/VersionHistoryDrawer';
import { VersionPreviewBanner } from '../versions/VersionPreviewBanner';

export type WhiteboardTool = 'select' | 'pan' | 'pen' | 'rect' | 'ellipse' | 'line' | 'text';

const STROKE_SWATCHES = [
  { label: 'Ink', hex: '#111111' },
  { label: 'Cherry', hex: '#890149' },
  { label: 'Deep Cobalt', hex: '#1E4E8C' },
  { label: 'Forest Teal', hex: '#156158' },
  { label: 'Burnt Ochre', hex: '#8F4F00' },
  { label: 'Crimson', hex: '#9E1C24' },
] as const;

const FILL_SWATCHES = [
  { label: 'Transparent', hex: 'transparent' },
  { label: 'Alabaster', hex: '#F3F3E7' },
  { label: 'Cherry Tint', hex: '#F6E6EE' },
  { label: 'Sage', hex: '#E4EFE8' },
  { label: 'Sand', hex: '#F7EEDB' },
] as const;

const LOCAL_ORIGIN = 'local';
const MIN_SCALE = 0.25;
const MAX_SCALE = 3;

interface RemotePreviewShape {
  shapeId?: string;
  type: WhiteboardShapeType;
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number;
  points: number[];
}

interface AwarenessPeer {
  clientId: number;
  userId?: string;
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
  preview: RemotePreviewShape | null;
}

export interface WhiteboardEditorViewProps {
  workspaceId: string;
  whiteboard: WhiteboardSummary;
  role: WorkspaceRole;
  user: UserProfile;
  onBack: () => void;
  onWhiteboardUpdated: (wb: WhiteboardSummary) => void;
  onSyncState: (status: SyncStatus) => void;
}

function getCollaborationWsUrl(): string {
  const envUrl = import.meta.env.VITE_COLLAB_WS_URL as string | undefined;
  if (envUrl) return envUrl;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/collaboration`;
}

export function WhiteboardEditorView({
  workspaceId,
  whiteboard,
  role,
  user,
  onBack,
  onWhiteboardUpdated,
  onSyncState,
}: WhiteboardEditorViewProps) {
  const canEdit = hasWorkspacePermission(role, 'canEdit');
  const userColor = useMemo(() => getCollaboratorColor(user.id).hex, [user.id]);

  const [title, setTitle] = useState(whiteboard.title);
  const [shapes, setShapes] = useState<WhiteboardShape[]>([]);
  const [tool, setTool] = useState<WhiteboardTool>(canEdit ? 'select' : 'pan');
  const [strokeColor, setStrokeColor] = useState<string>('#111111');
  const [fillColor, setFillColor] = useState<string>('#F3F3E7');
  const [swatchOpen, setSwatchOpen] = useState(false);

  const [selectedShapeId, setSelectedShapeId] = useState<string | null>(null);
  const [editingTextId, setEditingTextId] = useState<string | null>(null);
  const [editingTextValue, setEditingTextValue] = useState('');

  const [stagePos, setStagePos] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [stageScale, setStageScale] = useState<number>(1);
  const [stageSize, setStageSize] = useState<{ width: number; height: number }>({
    width: 960,
    height: 600,
  });

  const [draftShape, setDraftShape] = useState<WhiteboardShape | null>(null);
  const [peers, setPeers] = useState<AwarenessPeer[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [isHydrated, setIsHydrated] = useState(false);
  const [spacePressed, setSpacePressed] = useState(false);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionCreating, setVersionCreating] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [restoringVersion, setRestoringVersion] = useState(false);
  const [previewState, setPreviewState] = useState<{
    version: VersionSummary;
    shapes: WhiteboardShape[];
  } | null>(null);

  const canManageVersions = hasWorkspacePermission(role, 'canRestoreVersions');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<Konva.Stage | null>(null);
  const transformerRef = useRef<Konva.Transformer | null>(null);
  const shapeNodesRef = useRef<Map<string, Konva.Node>>(new Map());
  const undoManagerRef = useRef<Y.UndoManager | null>(null);
  const providerRef = useRef<HocuspocusProvider | null>(null);
  const ydocRef = useRef<Y.Doc | null>(null);

  const isDrawingRef = useRef(false);
  const drawOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const draftShapeRef = useRef<WhiteboardShape | null>(null);
  const pendingTextPointRef = useRef<{ x: number; y: number } | null>(null);
  const lastAwarenessSentRef = useRef<number>(0);
  const titleSyncTimerRef = useRef<number | null>(null);
  const metaCountTimerRef = useRef<number | null>(null);

  const whiteboardRef = useRef(whiteboard);
  useEffect(() => {
    whiteboardRef.current = whiteboard;
  }, [whiteboard]);

  const onSyncStateRef = useRef(onSyncState);
  useEffect(() => {
    onSyncStateRef.current = onSyncState;
  }, [onSyncState]);

  const onWhiteboardUpdatedRef = useRef(onWhiteboardUpdated);
  useEffect(() => {
    onWhiteboardUpdatedRef.current = onWhiteboardUpdated;
  }, [onWhiteboardUpdated]);

  const effectiveSelectedShapeId = canEdit ? selectedShapeId : null;
  const effectiveSwatchOpen = canEdit ? swatchOpen : false;

  // Measure canvas container for full-bleed responsive Konva Stage
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.floor(rect.width);
      const h = Math.floor(rect.height);
      if (w > 0 && h > 0) {
        setStageSize((prev) =>
          prev.width === w && prev.height === h ? prev : { width: w, height: h },
        );
      }
    };

    updateSize();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateSize);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateSize);
    return () => window.removeEventListener('resize', updateSize);
  }, []);

  // Initialize Y.Doc + y-indexeddb + HocuspocusProvider + Y.UndoManager
  useEffect(() => {
    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;
    let disposed = false;

    const persistence = new IndexeddbPersistence(`synapse-wb-${whiteboard.id}`, ydoc);
    let undoManager: Y.UndoManager | null = null;

    const shapesMap = getShapesMap(ydoc);
    const metaMap = getWhiteboardMetaMap(ydoc);

    const refreshShapes = () => {
      if (disposed) return;
      setShapes(listShapesSnapshot(ydoc));
      const crdtTitle = getWhiteboardTitleFromCrdt(ydoc);
      if (crdtTitle && crdtTitle !== 'Untitled Whiteboard') {
        setTitle(crdtTitle);
      }
    };

    const refreshUndoState = () => {
      if (!undoManager || disposed) return;
      setCanUndo(undoManager.canUndo());
      setCanRedo(undoManager.canRedo());
    };

    shapesMap.observeDeep(refreshShapes);
    metaMap.observe(refreshShapes);

    let providerConnected = false;

    const provider = new HocuspocusProvider({
      url: getCollaborationWsUrl(),
      name: `wb:${whiteboard.id}`,
      document: ydoc,
      onStatus: ({ status }) => {
        if (disposed) return;
        providerConnected = status === 'connected';
        if (status === 'connecting') {
          onSyncStateRef.current(navigator.onLine ? 'reconnecting' : 'offline');
        } else if (status === 'disconnected') {
          void getDocumentSyncRecord(whiteboard.id).then((rec) => {
            if (disposed) return;
            const dirty = hasUnsyncedLocalChanges(ydoc, rec);
            onSyncStateRef.current(
              navigator.onLine ? (dirty ? 'reconnecting' : 'offline') : 'offline',
            );
          });
        }
      },
      onSynced: ({ state }) => {
        if (!state || disposed) return;
        refreshShapes();
        if (canEdit) {
          provider.sendStateless(
            JSON.stringify({ type: 'check_persisted', documentId: whiteboard.id }),
          );
        } else {
          onSyncStateRef.current('synchronized');
        }
      },
      onStateless: ({ payload }) => {
        const ack = parseServerPersistedAck(payload);
        if (!ack || ack.documentId !== whiteboard.id || disposed) return;
        void (async () => {
          await updateDocumentAckVector(whiteboard.id, ack.stateVector, ack.sequenceId);
          if (isStateVectorCovered(ydoc, ack.stateVector)) {
            await markDocumentSynced(whiteboard.id, ydoc, ack.stateVector, ack.sequenceId);
            if (!disposed) {
              onSyncStateRef.current('synchronized');
            }
          }
        })();
      },
      onAwarenessChange: ({ states }) => {
        if (disposed) return;
        const nextPeers: AwarenessPeer[] = [];
        for (const state of states) {
          const clientId = state.clientId as number;
          if (clientId === ydoc.clientID) continue;
          const peerUser = state.user as { id?: string; name?: string; color?: string } | undefined;
          if (!peerUser?.name) continue;
          nextPeers.push({
            clientId,
            userId: peerUser.id,
            name: peerUser.name,
            color: peerUser.color ?? '#1E4E8C',
            cursor: (state.cursor as { x: number; y: number } | null | undefined) ?? null,
            preview: (state.preview as RemotePreviewShape | null | undefined) ?? null,
          });
        }
        setPeers(nextPeers);
      },
    });

    providerRef.current = provider;
    provider.setAwarenessField('user', {
      id: user.id,
      name: user.displayName,
      color: userColor,
    });

    const handleDocUpdate = (_update: Uint8Array, origin: unknown) => {
      if (disposed || !canEdit) return;
      if (origin === LOCAL_ORIGIN || origin === undoManager) {
        onSyncStateRef.current(navigator.onLine && providerConnected ? 'saved_locally' : 'offline');
        void markDocumentLocalEdit(whiteboard.id);

        if (metaCountTimerRef.current) {
          window.clearTimeout(metaCountTimerRef.current);
        }
        metaCountTimerRef.current = window.setTimeout(() => {
          if (disposed || !navigator.onLine) return;
          const count = getActiveShapeCount(ydoc);
          void updateWhiteboard(workspaceId, whiteboard.id, { objectCount: count })
            .then((updated) => {
              if (!disposed) {
                onWhiteboardUpdatedRef.current(updated);
                void upsertCachedWhiteboard(workspaceId, updated);
              }
            })
            .catch(() => undefined);
        }, 1200);
      }
    };
    ydoc.on('update', handleDocUpdate);

    const handleWindowOffline = () => {
      if (disposed) return;
      providerConnected = false;
      provider.disconnect();
      onSyncStateRef.current('offline');
    };

    const handleWindowOnline = () => {
      if (disposed) return;
      onSyncStateRef.current('reconnecting');
      void provider.connect();
    };

    window.addEventListener('offline', handleWindowOffline);
    window.addEventListener('online', handleWindowOnline);

    void persistence.whenSynced.then(() => {
      if (disposed) return;
      refreshShapes();
      // DEC-001 / DEC-005: Bind UndoManager only AFTER y-indexeddb hydration completes
      undoManager = createWhiteboardUndoManager(ydoc, LOCAL_ORIGIN);
      undoManagerRef.current = undoManager;
      undoManager.on('stack-item-added', refreshUndoState);
      undoManager.on('stack-item-popped', refreshUndoState);
      refreshUndoState();
      setIsHydrated(true);
      if (!navigator.onLine) {
        onSyncStateRef.current('offline');
      }
    });

    return () => {
      disposed = true;
      window.removeEventListener('offline', handleWindowOffline);
      window.removeEventListener('online', handleWindowOnline);
      if (titleSyncTimerRef.current) window.clearTimeout(titleSyncTimerRef.current);
      if (metaCountTimerRef.current) window.clearTimeout(metaCountTimerRef.current);
      shapesMap.unobserveDeep(refreshShapes);
      metaMap.unobserve(refreshShapes);
      ydoc.off('update', handleDocUpdate);
      undoManager?.destroy();
      undoManagerRef.current = null;
      provider.destroy();
      providerRef.current = null;
      void persistence.destroy();
      ydoc.destroy();
      ydocRef.current = null;
    };
  }, [whiteboard.id, workspaceId, canEdit, user.id, user.displayName, userColor]);

  // Attach Konva Transformer to selected shape node
  useEffect(() => {
    const tr = transformerRef.current;
    if (!tr) return;
    if (!effectiveSelectedShapeId || tool !== 'select' || !canEdit) {
      tr.nodes([]);
      tr.getLayer()?.batchDraw();
      return;
    }
    const node = shapeNodesRef.current.get(effectiveSelectedShapeId);
    if (node) {
      tr.nodes([node]);
      tr.getLayer()?.batchDraw();
    } else {
      tr.nodes([]);
      tr.getLayer()?.batchDraw();
    }
  }, [effectiveSelectedShapeId, shapes, tool, canEdit]);

  // Throttled awareness broadcast (cursor + live preview)
  const broadcastAwareness = useCallback(
    (
      cursor: { x: number; y: number } | null,
      preview: RemotePreviewShape | null,
      force = false,
    ) => {
      const provider = providerRef.current;
      if (!provider) return;
      const now = performance.now();
      if (!force && now - lastAwarenessSentRef.current < 55) return;
      lastAwarenessSentRef.current = now;
      provider.setAwarenessField('cursor', cursor);
      provider.setAwarenessField('preview', preview);
    },
    [],
  );

  // Screen <-> World coordinate helpers
  const screenToWorld = useCallback(
    (sx: number, sy: number) => ({
      x: (sx - stagePos.x) / stageScale,
      y: (sy - stagePos.y) / stageScale,
    }),
    [stagePos, stageScale],
  );

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    if (!canEdit || !ydocRef.current) return;
    setWhiteboardTitleInCrdt(ydocRef.current, nextTitle, LOCAL_ORIGIN);
    if (titleSyncTimerRef.current) window.clearTimeout(titleSyncTimerRef.current);
    titleSyncTimerRef.current = window.setTimeout(() => {
      const trimmed = nextTitle.trim() || 'Untitled Whiteboard';
      void updateWhiteboard(workspaceId, whiteboard.id, { title: trimmed })
        .then((updated) => {
          onWhiteboardUpdated(updated);
          void upsertCachedWhiteboard(workspaceId, updated);
        })
        .catch(() => undefined);
    }, 600);
  };

  const isPreviewing = previewState !== null;
  const effectiveCanEdit = canEdit && !isPreviewing;

  const handleUndo = useCallback(() => {
    if (!effectiveCanEdit || !undoManagerRef.current) return;
    undoManagerRef.current.undo();
  }, [effectiveCanEdit]);

  const handleRedo = useCallback(() => {
    if (!effectiveCanEdit || !undoManagerRef.current) return;
    undoManagerRef.current.redo();
  }, [effectiveCanEdit]);

  const handleDeleteSelected = useCallback(() => {
    if (!effectiveCanEdit || !selectedShapeId || !ydocRef.current) return;
    softDeleteShape(ydocRef.current, selectedShapeId, LOCAL_ORIGIN);
    setSelectedShapeId(null);
  }, [effectiveCanEdit, selectedShapeId]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.isContentEditable;

      if (e.code === 'Space' && !isInput) {
        setSpacePressed(true);
      }

      if (isInput) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }

      if (e.key === 'Escape') {
        if (swatchOpen) {
          setSwatchOpen(false);
        } else if (selectedShapeId) {
          setSelectedShapeId(null);
        }
        return;
      }

      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedShapeId && effectiveCanEdit) {
          e.preventDefault();
          handleDeleteSelected();
        }
        return;
      }

      if (!effectiveCanEdit) {
        if (e.key.toLowerCase() === 'h') setTool('pan');
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'v':
          setTool('select');
          break;
        case 'h':
          setTool('pan');
          break;
        case 'p':
          setTool('pen');
          break;
        case 'r':
          setTool('rect');
          break;
        case 'o':
          setTool('ellipse');
          break;
        case 'l':
          setTool('line');
          break;
        case 't':
          setTool('text');
          break;
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        setSpacePressed(false);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [effectiveCanEdit, handleDeleteSelected, handleRedo, handleUndo, selectedShapeId, swatchOpen]);

  const effectiveTool: WhiteboardTool = spacePressed ? 'pan' : effectiveCanEdit ? tool : 'pan';

  const handleStagePointerDown = (e: Konva.KonvaEventObject<PointerEvent>) => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    if (editingTextId) {
      commitInlineTextEdit();
    }
    if (swatchOpen) {
      setSwatchOpen(false);
    }

    if (effectiveTool === 'pan') return;

    const clickedOnEmpty = e.target === stage;
    if (effectiveTool === 'select') {
      if (clickedOnEmpty) {
        setSelectedShapeId(null);
      }
      return;
    }

    if (!canEdit) return;

    const world = screenToWorld(pointer.x, pointer.y);

    if (effectiveTool === 'text') {
      pendingTextPointRef.current = world;
      return;
    }

    isDrawingRef.current = true;
    drawOriginRef.current = world;

    const initialDraft: WhiteboardShape = {
      id: '__draft__',
      type: effectiveTool,
      x: effectiveTool === 'pen' ? 0 : world.x,
      y: effectiveTool === 'pen' ? 0 : world.y,
      width: 0,
      height: 0,
      rotation: 0,
      fill: fillColor,
      stroke: strokeColor,
      points:
        effectiveTool === 'pen' ? [world.x, world.y] : effectiveTool === 'line' ? [0, 0, 0, 0] : [],
      text: '',
      zIndex: 999999,
      deletedAt: null,
      arrow: effectiveTool === 'line',
      strokeWidth: 2,
    };
    draftShapeRef.current = initialDraft;
    setDraftShape(initialDraft);
  };

  const handleStagePointerMove = () => {
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;
    const world = screenToWorld(pointer.x, pointer.y);

    if (!isDrawingRef.current || !draftShapeRef.current) {
      broadcastAwareness(world, null);
      return;
    }

    const origin = drawOriginRef.current;
    const prev = draftShapeRef.current;
    let next: WhiteboardShape;

    if (prev.type === 'pen') {
      next = {
        ...prev,
        points: [...prev.points, world.x, world.y],
      };
    } else if (prev.type === 'line') {
      next = {
        ...prev,
        points: [0, 0, world.x - origin.x, world.y - origin.y],
      };
    } else {
      const x = Math.min(origin.x, world.x);
      const y = Math.min(origin.y, world.y);
      const width = Math.abs(world.x - origin.x);
      const height = Math.abs(world.y - origin.y);
      next = {
        ...prev,
        x,
        y,
        width,
        height,
      };
    }

    draftShapeRef.current = next;
    setDraftShape(next);
    broadcastAwareness(world, {
      type: next.type,
      x: next.x,
      y: next.y,
      width: next.width,
      height: next.height,
      rotation: next.rotation,
      points: next.points,
    });
  };

  const handleStagePointerUp = () => {
    if (pendingTextPointRef.current) {
      const world = pendingTextPointRef.current;
      pendingTextPointRef.current = null;
      const ydoc = ydocRef.current;
      if (ydoc && canEdit) {
        const newId = upsertShape(
          ydoc,
          {
            type: 'text',
            x: world.x,
            y: world.y,
            width: 180,
            height: 36,
            stroke: strokeColor,
            fill: 'transparent',
            text: 'Note',
          },
          LOCAL_ORIGIN,
        );
        setSelectedShapeId(newId);
        setEditingTextId(newId);
        setEditingTextValue('Note');
        setTool('select');
      }
      return;
    }

    if (!isDrawingRef.current || !draftShapeRef.current) return;
    isDrawingRef.current = false;
    const finished = draftShapeRef.current;
    draftShapeRef.current = null;
    setDraftShape(null);
    broadcastAwareness(null, null, true);

    const ydoc = ydocRef.current;
    if (!ydoc || !canEdit) return;

    if (finished.type === 'pen') {
      if (finished.points.length < 4) return;
      upsertShape(
        ydoc,
        {
          type: 'pen',
          x: 0,
          y: 0,
          points: finished.points,
          stroke: finished.stroke,
          fill: 'transparent',
          strokeWidth: 2,
        },
        LOCAL_ORIGIN,
      );
      return;
    }

    if (finished.type === 'line') {
      const dx = finished.points[2] ?? 0;
      const dy = finished.points[3] ?? 0;
      const len = Math.hypot(dx, dy);
      const pts = len < 6 ? [0, 0, 120, 0] : finished.points;
      const newId = upsertShape(
        ydoc,
        {
          type: 'line',
          x: finished.x,
          y: finished.y,
          points: pts,
          stroke: finished.stroke,
          fill: finished.stroke,
          arrow: true,
          strokeWidth: 2,
        },
        LOCAL_ORIGIN,
      );
      setSelectedShapeId(newId);
      setTool('select');
      return;
    }

    const w = finished.width < 6 ? 120 : finished.width;
    const h = finished.height < 6 ? 80 : finished.height;
    const newId = upsertShape(
      ydoc,
      {
        type: finished.type,
        x: finished.x,
        y: finished.y,
        width: w,
        height: h,
        fill: finished.fill,
        stroke: finished.stroke,
        strokeWidth: 2,
      },
      LOCAL_ORIGIN,
    );
    setSelectedShapeId(newId);
    setTool('select');
  };

  const commitInlineTextEdit = () => {
    if (!editingTextId || !ydocRef.current) {
      setEditingTextId(null);
      return;
    }
    const trimmed = editingTextValue.trim();
    updateShapeAttrs(ydocRef.current, editingTextId, { text: trimmed || 'Note' }, LOCAL_ORIGIN);
    setEditingTextId(null);
  };

  // Zoom controls
  const zoomTo = (nextScale: number, anchor?: { x: number; y: number }) => {
    const clamped = Math.min(MAX_SCALE, Math.max(MIN_SCALE, nextScale));
    const center = anchor ?? { x: stageSize.width / 2, y: stageSize.height / 2 };
    const worldPoint = {
      x: (center.x - stagePos.x) / stageScale,
      y: (center.y - stagePos.y) / stageScale,
    };
    setStageScale(clamped);
    setStagePos({
      x: center.x - worldPoint.x * clamped,
      y: center.y - worldPoint.y * clamped,
    });
  };

  const handleWheel = (e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    const pointer = stage.getPointerPosition();
    if (!pointer) return;
    const factor = e.evt.deltaY > 0 ? 0.92 : 1.08;
    zoomTo(stageScale * factor, pointer);
  };

  const handleFitToScreen = () => {
    if (shapes.length === 0) {
      setStageScale(1);
      setStagePos({ x: 0, y: 0 });
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const s of shapes) {
      if (s.type === 'pen' || s.type === 'line') {
        for (let i = 0; i < s.points.length; i += 2) {
          const px = s.x + (s.points[i] ?? 0);
          const py = s.y + (s.points[i + 1] ?? 0);
          minX = Math.min(minX, px);
          minY = Math.min(minY, py);
          maxX = Math.max(maxX, px);
          maxY = Math.max(maxY, py);
        }
      } else {
        minX = Math.min(minX, s.x);
        minY = Math.min(minY, s.y);
        maxX = Math.max(maxX, s.x + Math.max(20, s.width));
        maxY = Math.max(maxY, s.y + Math.max(20, s.height));
      }
    }
    if (!Number.isFinite(minX)) return;
    const padding = 64;
    const boxW = Math.max(40, maxX - minX);
    const boxH = Math.max(40, maxY - minY);
    const scaleX = (stageSize.width - padding * 2) / boxW;
    const scaleY = (stageSize.height - padding * 2) / boxH;
    const nextScale = Math.min(1.5, Math.max(MIN_SCALE, Math.min(scaleX, scaleY)));
    setStageScale(nextScale);
    setStagePos({
      x: (stageSize.width - boxW * nextScale) / 2 - minX * nextScale,
      y: (stageSize.height - boxH * nextScale) / 2 - minY * nextScale,
    });
  };

  const handleRegisterShapeNode = useCallback((shapeId: string, node: Konva.Node | null) => {
    if (node) {
      shapeNodesRef.current.set(shapeId, node);
    } else {
      shapeNodesRef.current.delete(shapeId);
    }
  }, []);

  const handleShapeDragMove = useCallback(
    (shape: WhiteboardShape, evt: Konva.KonvaEventObject<DragEvent>) => {
      const node = evt.target;
      const nx = node.x();
      const ny = node.y();
      const prevX = shape.type === 'ellipse' ? nx - shape.width / 2 : nx;
      const prevY = shape.type === 'ellipse' ? ny - shape.height / 2 : ny;
      broadcastAwareness(null, {
        shapeId: shape.id,
        type: shape.type,
        x: prevX,
        y: prevY,
        width: shape.width,
        height: shape.height,
        rotation: shape.rotation,
        points: shape.points,
      });
    },
    [broadcastAwareness],
  );

  const handleShapeDragEnd = useCallback(
    (shape: WhiteboardShape, evt: Konva.KonvaEventObject<DragEvent>) => {
      if (!ydocRef.current || !canEdit) return;
      const node = evt.target;
      const nx = shape.type === 'ellipse' ? node.x() - shape.width / 2 : node.x();
      const ny = shape.type === 'ellipse' ? node.y() - shape.height / 2 : node.y();
      updateShapeAttrs(ydocRef.current, shape.id, { x: nx, y: ny }, LOCAL_ORIGIN);
      broadcastAwareness(null, null, true);
    },
    [broadcastAwareness, canEdit],
  );

  const handleShapeTransformMove = useCallback(
    (shape: WhiteboardShape, evt: Konva.KonvaEventObject<Event>) => {
      const node = evt.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();

      if (shape.type === 'ellipse') {
        const nextW = Math.max(12, Math.abs(shape.width * scaleX));
        const nextH = Math.max(12, Math.abs(shape.height * scaleY));
        broadcastAwareness(null, {
          shapeId: shape.id,
          type: shape.type,
          x: node.x() - nextW / 2,
          y: node.y() - nextH / 2,
          width: nextW,
          height: nextH,
          rotation: node.rotation(),
          points: shape.points,
        });
      } else if (shape.type === 'pen' || shape.type === 'line') {
        const scaledPoints: number[] = [];
        for (let i = 0; i < shape.points.length; i += 2) {
          scaledPoints.push((shape.points[i] ?? 0) * scaleX, (shape.points[i + 1] ?? 0) * scaleY);
        }
        broadcastAwareness(null, {
          shapeId: shape.id,
          type: shape.type,
          x: node.x(),
          y: node.y(),
          width: shape.width,
          height: shape.height,
          rotation: node.rotation(),
          points: scaledPoints,
        });
      } else {
        broadcastAwareness(null, {
          shapeId: shape.id,
          type: shape.type,
          x: node.x(),
          y: node.y(),
          width: Math.max(12, Math.abs(node.width() * scaleX)),
          height: Math.max(12, Math.abs(node.height() * scaleY)),
          rotation: node.rotation(),
          points: shape.points,
        });
      }
    },
    [broadcastAwareness],
  );

  const handleShapeTransformEnd = useCallback(
    (shape: WhiteboardShape, evt: Konva.KonvaEventObject<Event>) => {
      if (!ydocRef.current || !canEdit) return;
      const node = evt.target;
      const scaleX = node.scaleX();
      const scaleY = node.scaleY();
      node.scaleX(1);
      node.scaleY(1);

      if (shape.type === 'ellipse') {
        const nextW = Math.max(12, Math.abs(shape.width * scaleX));
        const nextH = Math.max(12, Math.abs(shape.height * scaleY));
        updateShapeAttrs(
          ydocRef.current,
          shape.id,
          {
            x: node.x() - nextW / 2,
            y: node.y() - nextH / 2,
            width: nextW,
            height: nextH,
            rotation: node.rotation(),
          },
          LOCAL_ORIGIN,
        );
      } else if (shape.type === 'pen' || shape.type === 'line') {
        const scaledPoints: number[] = [];
        for (let i = 0; i < shape.points.length; i += 2) {
          scaledPoints.push((shape.points[i] ?? 0) * scaleX, (shape.points[i + 1] ?? 0) * scaleY);
        }
        updateShapeAttrs(
          ydocRef.current,
          shape.id,
          {
            x: node.x(),
            y: node.y(),
            points: scaledPoints,
            rotation: node.rotation(),
          },
          LOCAL_ORIGIN,
        );
      } else {
        updateShapeAttrs(
          ydocRef.current,
          shape.id,
          {
            x: node.x(),
            y: node.y(),
            width: Math.max(12, Math.abs(node.width() * scaleX)),
            height: Math.max(12, Math.abs(node.height() * scaleY)),
            rotation: node.rotation(),
          },
          LOCAL_ORIGIN,
        );
      }
      broadcastAwareness(null, null, true);
    },
    [broadcastAwareness, canEdit],
  );

  const handleStartTextEdit = useCallback(
    (shape: WhiteboardShape) => {
      if (!effectiveCanEdit) return;
      setEditingTextId(shape.id);
      setEditingTextValue(shape.text);
    },
    [effectiveCanEdit],
  );

  const editingShape = editingTextId ? (shapes.find((s) => s.id === editingTextId) ?? null) : null;
  const displayedShapes = previewState ? previewState.shapes : shapes;
  const displayedTitle = previewState ? previewState.version.title : title;

  const refreshVersions = useCallback(async () => {
    setVersionsLoading(true);
    setVersionError(null);
    try {
      const list = await listWhiteboardVersions(workspaceId, whiteboard.id);
      setVersions(list);
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to load version history.');
    } finally {
      setVersionsLoading(false);
    }
  }, [workspaceId, whiteboard.id]);

  const handleCreateCheckpoint = async (label: string) => {
    if (!canManageVersions) return;
    setVersionCreating(true);
    setVersionError(null);
    try {
      const created = await createWhiteboardVersion(workspaceId, whiteboard.id, {
        label: label || undefined,
        checkpointType: 'manual',
      });
      setVersions((prev) => [created, ...prev]);
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to create checkpoint.');
    } finally {
      setVersionCreating(false);
    }
  };

  const handleSelectVersion = async (ver: VersionSummary) => {
    setVersionError(null);
    try {
      const detail = await getWhiteboardVersionDetail(workspaceId, whiteboard.id, ver.id);
      const previewDoc = new Y.Doc();
      try {
        Y.applyUpdate(previewDoc, decodeBase64ToUint8Array(detail.snapshotBase64));
        const snapShapes = listShapesSnapshot(previewDoc);
        setSelectedShapeId(null);
        setEditingTextId(null);
        setPreviewState({
          version: detail.version,
          shapes: snapShapes,
        });
      } finally {
        previewDoc.destroy();
      }
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to load snapshot preview.');
    }
  };

  const handleRestoreSelectedVersion = async () => {
    if (!previewState || !canManageVersions) return;
    setRestoringVersion(true);
    setVersionError(null);
    try {
      const res = await restoreWhiteboardVersion(
        workspaceId,
        whiteboard.id,
        previewState.version.id,
      );
      setPreviewState(null);
      setTitle(res.title);
      onWhiteboardUpdated({
        ...whiteboard,
        title: res.title,
        objectCount: res.itemCount,
      });
      await refreshVersions();
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to restore version.');
    } finally {
      setRestoringVersion(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={onBack}
            aria-label="Back to whiteboards"
            title="Back to whiteboards"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} />
            <span className="hidden sm:inline">Whiteboards</span>
          </Button>
          <input
            type="text"
            value={displayedTitle}
            readOnly={!effectiveCanEdit}
            onChange={(e) => handleTitleChange(e.target.value)}
            aria-label="Whiteboard title"
            className="min-w-[160px] max-w-[360px] rounded-[6px] border border-transparent bg-transparent px-2 py-1 font-display text-[22px] font-medium text-ink hover:border-border-subtle focus:border-cherry focus:bg-paper focus:outline-none"
          />
          {!canEdit ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-stone px-2.5 py-0.5 text-[12px] font-medium text-ink-secondary">
              <Lock className="h-3 w-3" strokeWidth={1.5} />
              View only
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2">
          <span className="font-mono text-[12px] text-ink-muted">
            {displayedShapes.length} {displayedShapes.length === 1 ? 'object' : 'objects'}
          </span>
          {peers.length > 0 ? (
            <div
              className="flex items-center gap-1.5 rounded-full border border-border-subtle bg-paper px-2.5 py-1 text-[12px] text-ink-secondary"
              title={peers.map((p) => p.name).join(', ')}
            >
              <Users className="h-3.5 w-3.5 text-cherry" strokeWidth={1.5} />
              <span>{peers.length} online</span>
            </div>
          ) : null}
          <Button
            type="button"
            variant={historyOpen ? 'primary' : 'secondary'}
            size="sm"
            onClick={() => {
              const next = !historyOpen;
              setHistoryOpen(next);
              if (next) {
                void refreshVersions();
              }
            }}
            data-testid="toggle-version-history-btn"
            aria-expanded={historyOpen}
          >
            <History className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>History</span>
          </Button>
        </div>
      </div>

      {previewState ? (
        <VersionPreviewBanner
          version={previewState.version}
          canRestore={canManageVersions}
          restoring={restoringVersion}
          error={versionError}
          onExitPreview={() => setPreviewState(null)}
          onRestore={() => void handleRestoreSelectedVersion()}
        />
      ) : null}

      {/* Canvas + Optional 340px Version History Inspector */}
      <div className="flex min-h-0 flex-1 flex-col gap-4 min-[900px]:flex-row">
        {/* Full-bleed Konva Canvas Surface (DESIGN_SYSTEM.md §6.2) */}
        <div
          ref={containerRef}
          data-testid="whiteboard-canvas-container"
          className="relative min-h-[500px] flex-1 overflow-hidden rounded-[8px] border border-border-subtle bg-paper select-none"
          style={{
            backgroundImage: 'radial-gradient(circle, #D2D2BF 1px, transparent 1px)',
            backgroundSize: `${24 * stageScale}px ${24 * stageScale}px`,
            backgroundPosition: `${stagePos.x}px ${stagePos.y}px`,
            cursor:
              effectiveTool === 'pan'
                ? 'grab'
                : effectiveTool === 'select'
                  ? 'default'
                  : effectiveTool === 'text'
                    ? 'text'
                    : 'crosshair',
          }}
        >
          <div className="absolute inset-0">
            <Stage
              ref={stageRef}
              width={stageSize.width}
              height={stageSize.height}
              x={stagePos.x}
              y={stagePos.y}
              scaleX={stageScale}
              scaleY={stageScale}
              draggable={effectiveTool === 'pan' || isPreviewing}
              onDragEnd={(e) => {
                if (e.target === stageRef.current) {
                  setStagePos({ x: e.target.x(), y: e.target.y() });
                }
              }}
              onWheel={handleWheel}
              onPointerDown={isPreviewing ? undefined : handleStagePointerDown}
              onPointerMove={isPreviewing ? undefined : handleStagePointerMove}
              onPointerUp={isPreviewing ? undefined : handleStagePointerUp}
              onPointerLeave={() => broadcastAwareness(null, null, true)}
            >
              <Layer>
                {displayedShapes.map((shape) => (
                  <WhiteboardShapeItem
                    key={shape.id}
                    shape={shape}
                    isDraft={false}
                    canSelect={effectiveCanEdit && effectiveTool === 'select'}
                    onRegisterNode={handleRegisterShapeNode}
                    onSelect={setSelectedShapeId}
                    onDragMoveShape={handleShapeDragMove}
                    onDragEndShape={handleShapeDragEnd}
                    onTransformMoveShape={handleShapeTransformMove}
                    onTransformEndShape={handleShapeTransformEnd}
                    onStartTextEdit={handleStartTextEdit}
                  />
                ))}
                {!isPreviewing && draftShape ? (
                  <WhiteboardShapeItem
                    key={draftShape.id}
                    shape={draftShape}
                    isDraft={true}
                    canSelect={false}
                    onRegisterNode={handleRegisterShapeNode}
                    onSelect={setSelectedShapeId}
                    onDragMoveShape={handleShapeDragMove}
                    onDragEndShape={handleShapeDragEnd}
                    onTransformMoveShape={handleShapeTransformMove}
                    onTransformEndShape={handleShapeTransformEnd}
                    onStartTextEdit={handleStartTextEdit}
                  />
                ) : null}
                {effectiveCanEdit && tool === 'select' ? (
                  <Transformer
                    ref={transformerRef}
                    borderStroke="#890149"
                    borderStrokeWidth={1.5}
                    anchorStroke="#890149"
                    anchorFill="#FAFBF5"
                    anchorSize={8}
                    rotateAnchorOffset={18}
                  />
                ) : null}
              </Layer>

              {/* Remote collaborator dashed previews (DESIGN_SYSTEM.md §6.2) */}
              <Layer listening={false}>
                {peers.map((peer) => {
                  const p = peer.preview;
                  if (!p) return null;
                  if (p.type === 'rect') {
                    return (
                      <Rect
                        key={`preview-${peer.clientId}`}
                        x={p.x}
                        y={p.y}
                        width={p.width}
                        height={p.height}
                        rotation={p.rotation}
                        stroke={peer.color}
                        strokeWidth={1.5}
                        dash={[6, 4]}
                        fill="transparent"
                      />
                    );
                  }
                  if (p.type === 'ellipse') {
                    return (
                      <Ellipse
                        key={`preview-${peer.clientId}`}
                        x={p.x + p.width / 2}
                        y={p.y + p.height / 2}
                        radiusX={Math.max(4, p.width / 2)}
                        radiusY={Math.max(4, p.height / 2)}
                        rotation={p.rotation}
                        stroke={peer.color}
                        strokeWidth={1.5}
                        dash={[6, 4]}
                        fill="transparent"
                      />
                    );
                  }
                  if (p.type === 'pen' || p.type === 'line') {
                    return (
                      <Line
                        key={`preview-${peer.clientId}`}
                        x={p.x}
                        y={p.y}
                        points={p.points}
                        rotation={p.rotation}
                        stroke={peer.color}
                        strokeWidth={1.5}
                        dash={[6, 4]}
                      />
                    );
                  }
                  if (p.type === 'text') {
                    return (
                      <Rect
                        key={`preview-${peer.clientId}`}
                        x={p.x}
                        y={p.y}
                        width={Math.max(80, p.width)}
                        height={Math.max(28, p.height)}
                        rotation={p.rotation}
                        stroke={peer.color}
                        strokeWidth={1.5}
                        dash={[6, 4]}
                        fill="transparent"
                      />
                    );
                  }
                  return null;
                })}
              </Layer>
            </Stage>
          </div>

          {/* Remote Collaborator Cursors (GPU translate3d per MOTION_GUIDELINES.md §4.5) */}
          <div className="pointer-events-none absolute inset-0 overflow-hidden">
            {peers.map((peer) => {
              if (!peer.cursor) return null;
              const sx = peer.cursor.x * stageScale + stagePos.x;
              const sy = peer.cursor.y * stageScale + stagePos.y;
              return (
                <div
                  key={`cursor-${peer.clientId}`}
                  className="absolute left-0 top-0 will-change-transform"
                  style={{
                    transform: `translate3d(${sx}px, ${sy}px, 0)`,
                    transition: 'transform 80ms linear',
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path
                      d="M2 2L13 7L8 9L6 14L2 2Z"
                      fill={peer.color}
                      stroke="#FAFBF5"
                      strokeWidth="1.2"
                    />
                  </svg>
                  <span
                    className="ml-3 -mt-1 inline-block rounded-[3px] px-1.5 py-0.5 text-[10px] font-medium text-white shadow-sm"
                    style={{ backgroundColor: peer.color }}
                  >
                    {peer.name}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Inline Text Editor Overlay */}
          {editingShape && canEdit ? (
            <textarea
              value={editingTextValue}
              onChange={(e) => setEditingTextValue(e.target.value)}
              onBlur={commitInlineTextEdit}
              onKeyDown={(e) => {
                if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) {
                  e.preventDefault();
                  commitInlineTextEdit();
                }
              }}
              autoFocus
              aria-label="Edit text shape"
              className="absolute z-20 min-w-[160px] resize rounded-[6px] border border-cherry bg-paper px-2 py-1 text-[16px] text-ink shadow-md focus:outline-none"
              style={{
                left: `${editingShape.x * stageScale + stagePos.x}px`,
                top: `${editingShape.y * stageScale + stagePos.y}px`,
              }}
            />
          ) : null}

          {/* Bottom-Center Floating Tool Dock (UI_UX_GUIDELINES.md §2.6 & DESIGN_SYSTEM.md §6.2) */}
          <div
            role="toolbar"
            aria-label="Whiteboard tools"
            className="absolute bottom-4 left-1/2 z-10 flex max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-1 overflow-x-auto rounded-[8px] border border-ink bg-paper p-1.5 shadow-[0_8px_24px_-4px_rgba(17,17,17,0.08)]"
          >
            {effectiveCanEdit ? (
              <>
                <ToolButton
                  active={tool === 'select'}
                  label="Select (V)"
                  onClick={() => setTool('select')}
                  icon={<MousePointer2 className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={tool === 'pan'}
                  label="Pan (H)"
                  onClick={() => setTool('pan')}
                  icon={<Hand className="h-4 w-4" strokeWidth={1.5} />}
                />
                <div className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />
                <ToolButton
                  active={tool === 'pen'}
                  label="Pen (P)"
                  onClick={() => setTool('pen')}
                  icon={<Pencil className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={tool === 'rect'}
                  label="Rectangle (R)"
                  onClick={() => setTool('rect')}
                  icon={<Square className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={tool === 'ellipse'}
                  label="Ellipse (O)"
                  onClick={() => setTool('ellipse')}
                  icon={<Circle className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={tool === 'line'}
                  label="Line / Arrow (L)"
                  onClick={() => setTool('line')}
                  icon={<Slash className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={tool === 'text'}
                  label="Text (T)"
                  onClick={() => setTool('text')}
                  icon={<Type className="h-4 w-4" strokeWidth={1.5} />}
                />
                <div className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />
                <button
                  type="button"
                  aria-label="Stroke & Fill Swatch"
                  title="Stroke & Fill Swatch"
                  onClick={() => setSwatchOpen((v) => !v)}
                  className={[
                    'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] transition-colors cursor-pointer',
                    effectiveSwatchOpen
                      ? 'bg-cherry-tint text-cherry'
                      : 'text-ink-secondary hover:bg-stone hover:text-ink',
                  ].join(' ')}
                >
                  <Palette className="h-4 w-4" strokeWidth={1.5} />
                  <span
                    className="absolute bottom-1 right-1 h-2 w-2 rounded-full border border-paper"
                    style={{ backgroundColor: strokeColor }}
                  />
                </button>
                <div className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />
                <ToolButton
                  active={false}
                  disabled={!isHydrated || !canUndo}
                  label="Undo (Ctrl+Z)"
                  onClick={handleUndo}
                  icon={<Undo2 className="h-4 w-4" strokeWidth={1.5} />}
                />
                <ToolButton
                  active={false}
                  disabled={!isHydrated || !canRedo}
                  label="Redo (Ctrl+Shift+Z)"
                  onClick={handleRedo}
                  icon={<Redo2 className="h-4 w-4" strokeWidth={1.5} />}
                />
                {effectiveSelectedShapeId ? (
                  <>
                    <div className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />
                    <ToolButton
                      active={false}
                      label="Delete selected (Del)"
                      onClick={handleDeleteSelected}
                      icon={<Trash2 className="h-4 w-4 text-status-error-fg" strokeWidth={1.5} />}
                    />
                  </>
                ) : null}
              </>
            ) : (
              <div className="flex items-center gap-2 px-1">
                <ToolButton
                  active={true}
                  label="Pan (H)"
                  onClick={() => setTool('pan')}
                  icon={<Hand className="h-4 w-4" strokeWidth={1.5} />}
                />
                <span className="inline-flex items-center gap-1 rounded-full bg-stone px-2.5 py-1 text-[12px] font-medium text-ink-secondary">
                  <Lock className="h-3 w-3" strokeWidth={1.5} />
                  View only
                </span>
              </div>
            )}
          </div>

          {/* Swatch Popover */}
          {effectiveSwatchOpen && canEdit ? (
            <div className="absolute bottom-16 left-1/2 z-20 w-[240px] -translate-x-1/2 rounded-[8px] border border-border-subtle bg-paper p-3 shadow-[0_8px_24px_-4px_rgba(17,17,17,0.12)]">
              <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted">
                Stroke
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {STROKE_SWATCHES.map((sw) => (
                  <button
                    key={sw.hex}
                    type="button"
                    title={sw.label}
                    aria-label={`Stroke ${sw.label}`}
                    onClick={() => {
                      setStrokeColor(sw.hex);
                      if (selectedShapeId && ydocRef.current) {
                        updateShapeAttrs(
                          ydocRef.current,
                          selectedShapeId,
                          { stroke: sw.hex },
                          LOCAL_ORIGIN,
                        );
                      }
                    }}
                    className={[
                      'h-6 w-6 rounded-full border cursor-pointer',
                      strokeColor === sw.hex
                        ? 'ring-2 ring-cherry ring-offset-1'
                        : 'border-border-subtle',
                    ].join(' ')}
                    style={{ backgroundColor: sw.hex }}
                  />
                ))}
              </div>

              <p className="mt-3 text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted">
                Fill
              </p>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {FILL_SWATCHES.map((sw) => (
                  <button
                    key={sw.hex}
                    type="button"
                    title={sw.label}
                    aria-label={`Fill ${sw.label}`}
                    onClick={() => {
                      setFillColor(sw.hex);
                      if (selectedShapeId && ydocRef.current) {
                        updateShapeAttrs(
                          ydocRef.current,
                          selectedShapeId,
                          { fill: sw.hex },
                          LOCAL_ORIGIN,
                        );
                      }
                    }}
                    className={[
                      'flex h-6 w-6 items-center justify-center rounded-full border cursor-pointer',
                      fillColor === sw.hex
                        ? 'ring-2 ring-cherry ring-offset-1'
                        : 'border-border-subtle',
                    ].join(' ')}
                    style={{
                      backgroundColor: sw.hex === 'transparent' ? '#FAFBF5' : sw.hex,
                    }}
                  >
                    {sw.hex === 'transparent' ? (
                      <Eraser className="h-3 w-3 text-ink-muted" strokeWidth={1.5} />
                    ) : null}
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          {/* Bottom-Right Zoom Controls (top-right on mobile per UI_UX_GUIDELINES.md §2.6) */}
          <div
            aria-label="Zoom controls"
            className="absolute top-3 right-3 z-10 flex items-center gap-1 rounded-[8px] border border-border-subtle bg-paper p-1 shadow-sm md:top-auto md:bottom-4 md:right-4"
          >
            <button
              type="button"
              aria-label="Zoom out"
              title="Zoom out"
              onClick={() => zoomTo(stageScale - 0.15)}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
            >
              <Minus className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Reset zoom to 100%"
              title="Reset zoom to 100%"
              onClick={() => {
                setStageScale(1);
                setStagePos({ x: 0, y: 0 });
              }}
              className="min-w-[48px] rounded-[5px] px-1.5 py-1 font-mono text-[12px] text-ink hover:bg-stone cursor-pointer"
            >
              {Math.round(stageScale * 100)}%
            </button>
            <button
              type="button"
              aria-label="Zoom in"
              title="Zoom in"
              onClick={() => zoomTo(stageScale + 0.15)}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
            <button
              type="button"
              aria-label="Fit to screen"
              title="Fit to screen"
              onClick={handleFitToScreen}
              className="flex h-7 w-7 items-center justify-center rounded-[5px] text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer"
            >
              <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.5} />
            </button>
          </div>
        </div>

        <VersionHistoryDrawer
          open={historyOpen}
          resourceKind="whiteboard"
          versions={versions}
          loading={versionsLoading}
          creating={versionCreating}
          error={versionError}
          selectedVersionId={previewState?.version.id ?? null}
          canManageVersions={canManageVersions}
          onClose={() => setHistoryOpen(false)}
          onCreateCheckpoint={handleCreateCheckpoint}
          onSelectVersion={(ver) => void handleSelectVersion(ver)}
        />
      </div>
    </div>
  );
}

interface ToolButtonProps {
  active: boolean;
  disabled?: boolean;
  label: string;
  icon: React.ReactNode;
  onClick: () => void;
}

function ToolButton({ active, disabled = false, label, icon, onClick }: ToolButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      title={label}
      onClick={onClick}
      className={[
        'flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] transition-colors',
        disabled
          ? 'cursor-not-allowed opacity-45 text-ink-muted'
          : active
            ? 'bg-cherry-tint text-cherry cursor-pointer'
            : 'text-ink-secondary hover:bg-stone hover:text-ink cursor-pointer',
      ].join(' ')}
    >
      {icon}
    </button>
  );
}

interface WhiteboardShapeItemProps {
  shape: WhiteboardShape;
  isDraft: boolean;
  canSelect: boolean;
  onRegisterNode: (shapeId: string, node: Konva.Node | null) => void;
  onSelect: (shapeId: string) => void;
  onDragMoveShape: (shape: WhiteboardShape, evt: Konva.KonvaEventObject<DragEvent>) => void;
  onDragEndShape: (shape: WhiteboardShape, evt: Konva.KonvaEventObject<DragEvent>) => void;
  onTransformMoveShape: (shape: WhiteboardShape, evt: Konva.KonvaEventObject<Event>) => void;
  onTransformEndShape: (shape: WhiteboardShape, evt: Konva.KonvaEventObject<Event>) => void;
  onStartTextEdit: (shape: WhiteboardShape) => void;
}

function WhiteboardShapeItem({
  shape,
  isDraft,
  canSelect,
  onRegisterNode,
  onSelect,
  onDragMoveShape,
  onDragEndShape,
  onTransformMoveShape,
  onTransformEndShape,
  onStartTextEdit,
}: WhiteboardShapeItemProps) {
  const refCallback = useCallback(
    (node: Konva.Node | null) => {
      if (!isDraft) {
        onRegisterNode(shape.id, node);
      }
    },
    [isDraft, onRegisterNode, shape.id],
  );

  const handleSelect = () => {
    if (!isDraft && canSelect) {
      onSelect(shape.id);
    }
  };

  const commonProps = {
    ref: refCallback,
    draggable: !isDraft && canSelect,
    onClick: handleSelect,
    onTap: handleSelect,
    onDragMove: (evt: Konva.KonvaEventObject<DragEvent>) => {
      if (!isDraft) onDragMoveShape(shape, evt);
    },
    onDragEnd: (evt: Konva.KonvaEventObject<DragEvent>) => {
      if (!isDraft) onDragEndShape(shape, evt);
    },
    onTransform: (evt: Konva.KonvaEventObject<Event>) => {
      if (!isDraft) onTransformMoveShape(shape, evt);
    },
    onTransformEnd: (evt: Konva.KonvaEventObject<Event>) => {
      if (!isDraft) onTransformEndShape(shape, evt);
    },
  };

  if (shape.type === 'rect') {
    return (
      <Rect
        {...commonProps}
        x={shape.x}
        y={shape.y}
        width={shape.width}
        height={shape.height}
        rotation={shape.rotation}
        fill={shape.fill}
        stroke={shape.stroke}
        strokeWidth={shape.strokeWidth ?? 2}
        cornerRadius={2}
      />
    );
  }

  if (shape.type === 'ellipse') {
    return (
      <Ellipse
        {...commonProps}
        x={shape.x + shape.width / 2}
        y={shape.y + shape.height / 2}
        radiusX={Math.max(4, shape.width / 2)}
        radiusY={Math.max(4, shape.height / 2)}
        rotation={shape.rotation}
        fill={shape.fill}
        stroke={shape.stroke}
        strokeWidth={shape.strokeWidth ?? 2}
      />
    );
  }

  if (shape.type === 'pen') {
    return (
      <Line
        {...commonProps}
        x={shape.x}
        y={shape.y}
        points={shape.points}
        rotation={shape.rotation}
        stroke={shape.stroke}
        strokeWidth={shape.strokeWidth ?? 2}
        tension={0.4}
        lineCap="round"
        lineJoin="round"
        hitStrokeWidth={14}
      />
    );
  }

  if (shape.type === 'line') {
    return (
      <Arrow
        {...commonProps}
        x={shape.x}
        y={shape.y}
        points={shape.points.length >= 4 ? shape.points : [0, 0, 100, 0]}
        rotation={shape.rotation}
        stroke={shape.stroke}
        fill={shape.stroke}
        strokeWidth={shape.strokeWidth ?? 2}
        pointerLength={10}
        pointerWidth={8}
        hitStrokeWidth={14}
      />
    );
  }

  return (
    <Text
      {...commonProps}
      x={shape.x}
      y={shape.y}
      width={Math.max(80, shape.width)}
      rotation={shape.rotation}
      text={shape.text || 'Note'}
      fontFamily="Plus Jakarta Sans, system-ui, sans-serif"
      fontSize={16}
      fill={shape.stroke}
      padding={4}
      onDblClick={() => {
        if (!isDraft) onStartTextEdit(shape);
      }}
    />
  );
}
