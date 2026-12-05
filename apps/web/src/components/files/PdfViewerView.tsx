import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Highlighter,
  MessageSquarePlus,
  MousePointer,
  Trash2,
  WifiOff,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  hasWorkspacePermission,
  OFFLINE_BINARY_PLACEHOLDER,
  type PdfAnnotationItem,
  type PdfAnnotationRect,
  type PdfAnnotationType,
  type SyncStatus,
  type WorkspaceFileSummary,
  type WorkspaceRole,
} from '@synapse/shared';
import {
  ApiClientError,
  createPdfAnnotation,
  deletePdfAnnotation,
  downloadWorkspaceFileBlob,
  exportPdfAnnotationsJson,
  listPdfAnnotations,
  syncStatusFromError,
  updatePdfAnnotation,
} from '../../lib/api';
import {
  getCachedFileBinaryOffline,
  getCachedPdfAnnotations,
  saveCachedPdfAnnotations,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { ErrorBanner } from '../ui/ErrorBanner';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfViewerViewProps {
  workspaceId: string;
  file: WorkspaceFileSummary;
  role: WorkspaceRole;
  isOffline?: boolean;
  onBack: () => void;
  onSyncState: (status: SyncStatus) => void;
}

type AnnotationTool = 'pan' | 'highlight' | 'sticky_note';

const ANNOTATION_COLORS = [
  { name: 'Cherry', hex: '#890149' },
  { name: 'Ochre', hex: '#8F4F00' },
  { name: 'Teal', hex: '#156158' },
] as const;

export function PdfViewerView({
  workspaceId,
  file,
  role,
  isOffline = false,
  onBack,
  onSyncState,
}: PdfViewerViewProps) {
  const canEdit = hasWorkspacePermission(role, 'canEdit');

  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState(1.15);
  const [loadingPdf, setLoadingPdf] = useState(true);
  const [offlineUnavailable, setOfflineUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [annotations, setAnnotations] = useState<PdfAnnotationItem[]>([]);
  const [tool, setTool] = useState<AnnotationTool>('pan');
  const [selectedColor, setSelectedColor] = useState<string>(ANNOTATION_COLORS[0].hex);
  const [draftRect, setDraftRect] = useState<PdfAnnotationRect | null>(null);
  const [pendingAnnotation, setPendingAnnotation] = useState<{
    type: PdfAnnotationType;
    rect: PdfAnnotationRect;
  } | null>(null);
  const [pendingComment, setPendingComment] = useState('');
  const [pendingQuote, setPendingQuote] = useState('');
  const [savingAnnotation, setSavingAnnotation] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingComment, setEditingComment] = useState('');

  const [reloadSeq, setReloadSeq] = useState(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);
  const draftRectRef = useRef<PdfAnnotationRect | null>(null);

  // Load PDF binary (from server when online, or IndexedDB cache if offline/cached)
  useEffect(() => {
    let cancelled = false;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;

    async function load() {
      setLoadingPdf(true);
      setError(null);
      setOfflineUnavailable(false);

      try {
        let arrayBuffer: ArrayBuffer;
        if (isOffline) {
          const cached = await getCachedFileBinaryOffline(file.id);
          if (!cached) {
            if (!cancelled) {
              setOfflineUnavailable(true);
              setLoadingPdf(false);
            }
            return;
          }
          arrayBuffer = await cached.blob.arrayBuffer();
        } else {
          try {
            const { blob } = await downloadWorkspaceFileBlob(workspaceId, file.id, {
              inline: true,
            });
            arrayBuffer = await blob.arrayBuffer();
          } catch (err) {
            if (err instanceof ApiClientError) {
              throw err;
            }
            const cached = await getCachedFileBinaryOffline(file.id);
            if (!cached) {
              if (!cancelled) {
                setOfflineUnavailable(true);
                setLoadingPdf(false);
              }
              return;
            }
            arrayBuffer = await cached.blob.arrayBuffer();
          }
        }

        const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
        loadedDoc = await loadingTask.promise;
        if (cancelled) {
          await loadingTask.destroy();
          return;
        }
        setPdfDoc(loadedDoc);
        setNumPages(loadedDoc.numPages);
        setCurrentPage(1);
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Failed to load PDF document.');
        }
      } finally {
        if (!cancelled) {
          setLoadingPdf(false);
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
      if (loadedDoc) {
        void loadedDoc.cleanup();
      }
    };
  }, [workspaceId, file.id, isOffline, reloadSeq]);

  // Load overlay annotations from PostgreSQL (or IndexedDB cache when offline)
  const loadAnnotations = useCallback(async () => {
    if (isOffline) {
      const cached = await getCachedPdfAnnotations(file.id);
      setAnnotations(cached);
      return;
    }
    try {
      const list = await listPdfAnnotations(workspaceId, file.id);
      setAnnotations(list);
      void saveCachedPdfAnnotations(file.id, list);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        onSyncState(syncStatusFromError(err));
      } else {
        const cached = await getCachedPdfAnnotations(file.id);
        setAnnotations(cached);
      }
    }
  }, [workspaceId, file.id, isOffline, onSyncState]);

  useEffect(() => {
    if (isOffline) {
      void getCachedPdfAnnotations(file.id).then((cached) => {
        setAnnotations(cached);
      });
      return;
    }
    const controller = new AbortController();
    listPdfAnnotations(workspaceId, file.id, controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) {
          setAnnotations(list);
          void saveCachedPdfAnnotations(file.id, list);
        }
      })
      .catch(async (err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiClientError) {
          setError(err.message);
          onSyncState(syncStatusFromError(err));
        } else {
          const cached = await getCachedPdfAnnotations(file.id);
          if (!controller.signal.aborted) {
            setAnnotations(cached);
          }
        }
      });
    return () => controller.abort();
  }, [workspaceId, file.id, isOffline, onSyncState]);

  // Render active PDF page onto canvas
  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    async function renderPage() {
      if (!pdfDoc || !canvasRef.current) return;
      try {
        const page = await pdfDoc.getPage(currentPage);
        if (cancelled) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');
        if (!context) return;

        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);

        renderTask = page.render({
          canvasContext: context,
          canvas,
          viewport,
        });
        await renderTask.promise;
      } catch (err) {
        if (!cancelled && (err as { name?: string })?.name !== 'RenderingCancelledException') {
          setError(err instanceof Error ? err.message : 'Failed to render PDF page.');
        }
      }
    }

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [pdfDoc, currentPage, scale]);

  const getNormalizedCoords = (
    event: MouseEvent<HTMLDivElement>,
  ): { x: number; y: number } | null => {
    const el = overlayRef.current;
    if (!el) return null;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const x = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    return { x, y };
  };

  const handleOverlayMouseDown = (event: MouseEvent<HTMLDivElement>) => {
    if (!canEdit || isOffline || tool === 'pan') return;
    const coords = getNormalizedCoords(event);
    if (!coords) return;

    if (tool === 'sticky_note') {
      setPendingAnnotation({
        type: 'sticky_note',
        rect: {
          x: Math.min(0.92, coords.x),
          y: Math.min(0.92, coords.y),
          width: 0.04,
          height: 0.04,
        },
      });
      setPendingComment('');
      setPendingQuote('');
      return;
    }

    if (tool === 'highlight') {
      dragStartRef.current = coords;
      const initialRect = { x: coords.x, y: coords.y, width: 0.01, height: 0.02 };
      draftRectRef.current = initialRect;
      setDraftRect(initialRect);
    }
  };

  const handleOverlayMouseMove = (event: MouseEvent<HTMLDivElement>) => {
    if (!dragStartRef.current || tool !== 'highlight') return;
    const coords = getNormalizedCoords(event);
    if (!coords) return;
    const start = dragStartRef.current;
    const nextRect = {
      x: Math.min(start.x, coords.x),
      y: Math.min(start.y, coords.y),
      width: Math.max(0.02, Math.abs(coords.x - start.x)),
      height: Math.max(0.02, Math.abs(coords.y - start.y)),
    };
    draftRectRef.current = nextRect;
    setDraftRect(nextRect);
  };

  const finalizeHighlightDrag = useCallback(() => {
    if (!dragStartRef.current) return;
    dragStartRef.current = null;
    const rect = draftRectRef.current;
    draftRectRef.current = null;
    if (rect) {
      setPendingAnnotation({
        type: 'highlight',
        rect,
      });
      setPendingComment('');
      setPendingQuote('');
      setDraftRect(null);
    }
  }, []);

  useEffect(() => {
    const handleWindowMouseUp = () => {
      if (dragStartRef.current) {
        finalizeHighlightDrag();
      }
    };
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => window.removeEventListener('mouseup', handleWindowMouseUp);
  }, [finalizeHighlightDrag]);

  const handleOverlayMouseUp = () => {
    if (!dragStartRef.current || tool !== 'highlight') return;
    finalizeHighlightDrag();
  };

  const handleSavePendingAnnotation = async () => {
    if (!pendingAnnotation || savingAnnotation || isOffline) return;
    setSavingAnnotation(true);
    setError(null);
    onSyncState('syncing');
    try {
      const created = await createPdfAnnotation(workspaceId, file.id, {
        pageNumber: currentPage,
        type: pendingAnnotation.type,
        color: selectedColor,
        rect: pendingAnnotation.rect,
        quoteText: pendingQuote.trim() || null,
        comment: pendingComment.trim(),
      });
      setAnnotations((prev) => {
        const next = [...prev, created];
        void saveCachedPdfAnnotations(file.id, next);
        return next;
      });
      setPendingAnnotation(null);
      setPendingComment('');
      setPendingQuote('');
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save annotation.');
      onSyncState(syncStatusFromError(err));
    } finally {
      setSavingAnnotation(false);
    }
  };

  const handleUpdateAnnotation = async (annotationId: string) => {
    if (!canEdit || isOffline) return;
    setError(null);
    onSyncState('syncing');
    try {
      const updated = await updatePdfAnnotation(workspaceId, file.id, annotationId, {
        comment: editingComment.trim(),
      });
      setAnnotations((prev) => {
        const next = prev.map((a) => (a.id === annotationId ? updated : a));
        void saveCachedPdfAnnotations(file.id, next);
        return next;
      });
      setEditingId(null);
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update annotation.');
      onSyncState(syncStatusFromError(err));
    }
  };

  const handleDeleteAnnotation = async (annotationId: string) => {
    if (!canEdit || isOffline) return;
    setError(null);
    onSyncState('syncing');
    try {
      await deletePdfAnnotation(workspaceId, file.id, annotationId);
      setAnnotations((prev) => {
        const next = prev.filter((a) => a.id !== annotationId);
        void saveCachedPdfAnnotations(file.id, next);
        return next;
      });
      onSyncState('synchronized');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete annotation.');
      onSyncState(syncStatusFromError(err));
    }
  };

  const handleExportAnnotations = async () => {
    setError(null);
    try {
      const payload = isOffline
        ? {
            fileId: file.id,
            filename: file.filename,
            workspaceId,
            exportedAt: new Date().toISOString(),
            annotationCount: annotations.length,
            annotations,
          }
        : await exportPdfAnnotationsJson(workspaceId, file.id);

      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = `${file.filename.replace(/\.pdf$/i, '')}-annotations.json`;
      window.document.body.appendChild(a);
      a.click();
      window.document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export annotations.');
    }
  };

  const pageAnnotations = annotations.filter((a) => a.pageNumber === currentPage);

  return (
    <div className="mx-auto max-w-[1280px] space-y-4">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Back to Files</span>
          </Button>
          <div>
            <h1 className="font-display text-[22px] font-medium leading-tight text-ink">
              {file.filename}
            </h1>
            <p className="text-[12px] text-ink-muted">
              Highlight and add sticky-note comments without altering the original PDF.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => void handleExportAnnotations()}>
            <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Export Annotations (JSON)</span>
          </Button>
        </div>
      </div>

      {error ? (
        <ErrorBanner
          message={error}
          onRetry={() => {
            if (!pdfDoc) {
              setReloadSeq((s) => s + 1);
            }
            void loadAnnotations();
          }}
        />
      ) : null}

      {offlineUnavailable ? (
        <div
          role="status"
          className="flex flex-col items-center justify-center rounded-[8px] border border-border-subtle bg-[#E5E5D8] px-6 py-16 text-center"
        >
          <WifiOff className="h-7 w-7 text-[#3F3F38]" strokeWidth={1.5} aria-hidden="true" />
          <p className="mt-3 font-display text-[20px] font-medium text-ink">
            {OFFLINE_BINARY_PLACEHOLDER}
          </p>
          <p className="mt-1 max-w-[440px] text-[13px] text-ink-secondary">
            This PDF is not cached for offline viewing. Reconnect and enable &ldquo;Cache
            Offline&rdquo; in the Files list to view it offline.
          </p>
        </div>
      ) : (
        /* Split view: 70% canvas / 30% annotations panel; stacks vertically below 900px */
        <div className="grid grid-cols-1 gap-4 min-[900px]:grid-cols-[7fr_3fr]">
          {/* Left 70%: PDF Canvas & Overlay */}
          <div className="flex min-w-0 flex-col rounded-[8px] border border-border-subtle bg-paper">
            {/* Canvas Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={currentPage <= 1}
                  onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                  aria-label="Previous page"
                  title="Previous page"
                >
                  <ChevronLeft className="h-4 w-4" strokeWidth={1.5} />
                </Button>
                <span className="font-mono text-[12px] text-ink-secondary">
                  Page {currentPage} / {numPages}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={currentPage >= numPages}
                  onClick={() => setCurrentPage((p) => Math.min(numPages, p + 1))}
                  aria-label="Next page"
                  title="Next page"
                >
                  <ChevronRight className="h-4 w-4" strokeWidth={1.5} />
                </Button>
              </div>

              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                  aria-label="Zoom out"
                  title="Zoom out"
                >
                  <ZoomOut className="h-4 w-4" strokeWidth={1.5} />
                </Button>
                <span className="font-mono text-[12px] text-ink-secondary">
                  {Math.round(scale * 100)}%
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
                  aria-label="Zoom in"
                  title="Zoom in"
                >
                  <ZoomIn className="h-4 w-4" strokeWidth={1.5} />
                </Button>
              </div>

              {canEdit ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    variant={tool === 'pan' ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => setTool('pan')}
                    title="Navigate / View"
                  >
                    <MousePointer className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>View</span>
                  </Button>
                  <Button
                    variant={tool === 'highlight' ? 'primary' : 'ghost'}
                    size="sm"
                    disabled={isOffline}
                    onClick={() => setTool('highlight')}
                    title="Drag on page to highlight"
                  >
                    <Highlighter className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Highlight</span>
                  </Button>
                  <Button
                    variant={tool === 'sticky_note' ? 'primary' : 'ghost'}
                    size="sm"
                    disabled={isOffline}
                    onClick={() => setTool('sticky_note')}
                    title="Click on page to place sticky note"
                  >
                    <MessageSquarePlus className="h-3.5 w-3.5" strokeWidth={1.5} />
                    <span>Sticky Note</span>
                  </Button>
                  <div className="ml-1 flex items-center gap-1">
                    {ANNOTATION_COLORS.map((c) => (
                      <button
                        key={c.hex}
                        type="button"
                        aria-label={`Annotation color ${c.name}`}
                        title={`Annotation color ${c.name}`}
                        onClick={() => setSelectedColor(c.hex)}
                        className={[
                          'h-5 w-5 rounded-full border cursor-pointer',
                          selectedColor === c.hex
                            ? 'ring-2 ring-ink ring-offset-1'
                            : 'border-border-subtle',
                        ].join(' ')}
                        style={{ backgroundColor: c.hex }}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <span className="rounded-[3px] bg-stone px-2 py-0.5 font-mono text-[11px] text-ink-secondary">
                  View only
                </span>
              )}
            </div>

            {/* Canvas Stage */}
            <div className="flex min-h-[420px] items-start justify-center overflow-auto bg-alabaster p-4">
              {loadingPdf ? (
                <div className="h-[460px] w-full max-w-[560px] rounded-[6px] bg-stone" />
              ) : (
                <div
                  ref={overlayRef}
                  data-testid="pdf-page-stage"
                  onMouseDown={handleOverlayMouseDown}
                  onMouseMove={handleOverlayMouseMove}
                  onMouseUp={handleOverlayMouseUp}
                  className={[
                    'relative inline-block border border-border-subtle bg-white shadow-sm select-none',
                    tool !== 'pan' && canEdit && !isOffline ? 'cursor-crosshair' : 'cursor-default',
                  ].join(' ')}
                >
                  <canvas ref={canvasRef} className="block" />

                  {/* Existing Overlay Annotations for current page */}
                  {pageAnnotations.map((ann) =>
                    ann.type === 'highlight' ? (
                      <div
                        key={ann.id}
                        title={ann.comment || 'Highlight'}
                        className="pointer-events-none absolute rounded-[2px]"
                        style={{
                          left: `${ann.rect.x * 100}%`,
                          top: `${ann.rect.y * 100}%`,
                          width: `${ann.rect.width * 100}%`,
                          height: `${ann.rect.height * 100}%`,
                          backgroundColor: `${ann.color}33`,
                          border: `1.5px solid ${ann.color}`,
                        }}
                      />
                    ) : (
                      <div
                        key={ann.id}
                        title={ann.comment || 'Sticky note'}
                        className="pointer-events-none absolute flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[4px] text-[11px] font-bold text-white shadow-sm"
                        style={{
                          left: `${ann.rect.x * 100}%`,
                          top: `${ann.rect.y * 100}%`,
                          backgroundColor: ann.color,
                        }}
                      >
                        N
                      </div>
                    ),
                  )}

                  {/* Draft highlight rectangle */}
                  {draftRect ? (
                    <div
                      className="pointer-events-none absolute rounded-[2px]"
                      style={{
                        left: `${draftRect.x * 100}%`,
                        top: `${draftRect.y * 100}%`,
                        width: `${draftRect.width * 100}%`,
                        height: `${draftRect.height * 100}%`,
                        backgroundColor: `${selectedColor}33`,
                        border: `1.5px dashed ${selectedColor}`,
                      }}
                    />
                  ) : null}
                </div>
              )}
            </div>
          </div>

          {/* Right 30%: Overlay Annotations Panel */}
          <aside className="flex min-w-0 flex-col rounded-[8px] border border-border-subtle bg-paper p-4">
            <div className="flex items-center justify-between border-b border-border-subtle pb-3">
              <div>
                <h2 className="text-[14px] font-semibold text-ink">Overlay Annotations</h2>
                <p className="font-mono text-[11px] text-ink-muted">
                  {annotations.length} total · {pageAnnotations.length} on page {currentPage}
                </p>
              </div>
            </div>

            {pendingAnnotation ? (
              <div className="mt-3 space-y-2 rounded-[6px] border border-cherry bg-cherry-tint/30 p-3">
                <p className="text-[12px] font-semibold text-cherry">
                  New {pendingAnnotation.type === 'highlight' ? 'Highlight' : 'Sticky Note'} (Page{' '}
                  {currentPage})
                </p>
                {pendingAnnotation.type === 'highlight' ? (
                  <input
                    type="text"
                    value={pendingQuote}
                    onChange={(e) => setPendingQuote(e.target.value)}
                    placeholder="Quoted text (optional)"
                    className="w-full rounded-[6px] border border-border-subtle bg-paper px-2.5 py-1.5 text-[13px] text-ink"
                  />
                ) : null}
                <textarea
                  rows={3}
                  value={pendingComment}
                  onChange={(e) => setPendingComment(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') setPendingAnnotation(null);
                  }}
                  placeholder="Add annotation note..."
                  className="w-full rounded-[6px] border border-border-subtle bg-paper px-2.5 py-1.5 text-[13px] text-ink"
                />
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setPendingAnnotation(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={savingAnnotation}
                    onClick={() => void handleSavePendingAnnotation()}
                  >
                    {savingAnnotation ? 'Saving…' : 'Save'}
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto">
              {annotations.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-ink-muted">
                  {canEdit
                    ? 'Select Highlight or Sticky Note above to add non-destructive overlay annotations.'
                    : 'No annotations on this PDF yet.'}
                </p>
              ) : (
                annotations.map((ann) => (
                  <div
                    key={ann.id}
                    className="rounded-[6px] border border-border-subtle bg-alabaster/50 p-3 text-[13px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => setCurrentPage(ann.pageNumber)}
                        className="flex items-center gap-1.5 text-left font-mono text-[11px] font-medium text-cherry hover:underline cursor-pointer"
                      >
                        <span
                          className="inline-block h-2.5 w-2.5 rounded-full"
                          style={{ backgroundColor: ann.color }}
                        />
                        <span>
                          Page {ann.pageNumber} ·{' '}
                          {ann.type === 'highlight' ? 'Highlight' : 'Sticky Note'}
                        </span>
                      </button>
                      {canEdit && !isOffline ? (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(ann.id);
                              setEditingComment(ann.comment);
                            }}
                            className="rounded px-1.5 py-0.5 text-[11px] text-ink-secondary hover:bg-stone cursor-pointer"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            aria-label="Delete annotation"
                            title="Delete annotation"
                            onClick={() => void handleDeleteAnnotation(ann.id)}
                            className="rounded p-1 text-ink-muted hover:bg-[#F8E5E6] hover:text-[#9E1C24] cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
                          </button>
                        </div>
                      ) : null}
                    </div>

                    {ann.quoteText ? (
                      <blockquote className="mt-1.5 border-l-2 border-cherry pl-2 text-[12px] italic text-ink-secondary">
                        &ldquo;{ann.quoteText}&rdquo;
                      </blockquote>
                    ) : null}

                    {editingId === ann.id ? (
                      <div className="mt-2 space-y-2">
                        <textarea
                          rows={2}
                          value={editingComment}
                          onChange={(e) => setEditingComment(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') setEditingId(null);
                          }}
                          className="w-full rounded-[6px] border border-border-subtle bg-paper px-2 py-1 text-[12px]"
                        />
                        <div className="flex justify-end gap-1.5">
                          <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => void handleUpdateAnnotation(ann.id)}
                          >
                            Update
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <p className="mt-1.5 text-[13px] text-ink">
                        {ann.comment || <span className="text-ink-muted">(No comment)</span>}
                      </p>
                    )}

                    <p className="mt-2 font-mono text-[11px] text-ink-muted">
                      {ann.createdByName ?? 'Member'} · {new Date(ann.createdAt).toLocaleString()}
                    </p>
                  </div>
                ))
              )}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
