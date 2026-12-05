import { useEffect, useMemo, useRef, useState } from 'react';
import { HocuspocusProvider } from '@hocuspocus/provider';
import { Extension } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import CollaborationCaret from '@tiptap/extension-collaboration-caret';
import Placeholder from '@tiptap/extension-placeholder';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  AlertTriangle,
  ArchiveRestore,
  ArrowDown,
  ArrowDownToLine,
  ArrowLeft,
  ArrowUp,
  Bold,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Code,
  Download,
  FileCode,
  Heading1,
  Heading2,
  Heading3,
  History,
  Image as ImageIcon,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Plus,
  Quote,
  Redo2,
  SeparatorHorizontal,
  Settings2,
  SplitSquareVertical,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Undo2,
  Users,
} from 'lucide-react';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import {
  clearPageEditDeleteConflict,
  computePageDimensionsPx,
  createPage,
  DEFAULT_PAGE_LAYOUT,
  detectEditDeleteConflicts,
  ensureInitialPage,
  extractPagePlainText,
  flagPageEditDeleteConflict,
  getCollaboratorColor,
  getDocumentPageLayoutFromCrdt,
  getMetaMap,
  getPageFragment,
  hasWorkspacePermission,
  HYDRATION_ORIGIN,
  isStateVectorCovered,
  listPagesSnapshot,
  movePage,
  parseServerPersistedAck,
  renamePage,
  restorePage,
  restorePageAsNew,
  setDocumentPageLayoutInCrdt,
  setDocumentTitleInCrdt,
  setPageLayoutInCrdt,
  softDeletePage,
  touchPageEdited,
  type DocumentPageMeta,
  type DocumentSummary,
  type PageLayout,
  type SyncStatus,
  type UserProfile,
  type VersionSummary,
  type WorkspaceRole,
} from '@synapse/shared';
import {
  createDocumentVersion,
  decodeBase64ToUint8Array,
  exportDocumentBlob,
  getDocumentVersionDetail,
  listDocumentVersions,
  restoreDocumentVersion,
  updateDocument,
} from '../../lib/api';
import {
  createAndSaveConflictCopy,
  downloadConflictCopy,
  getDocumentSyncRecord,
  hasUnsyncedLocalChanges,
  markDocumentLocalEdit,
  markDocumentSynced,
  updateDocumentAckVector,
  upsertCachedDocument,
  type OfflineConflictCopy,
} from '../../lib/offlineStore';
import { Button } from '../ui/Button';
import { VersionHistoryDrawer } from '../versions/VersionHistoryDrawer';
import { VersionPreviewBanner } from '../versions/VersionPreviewBanner';
import {
  createPaginationPlugin,
  PageBreakBeforeExtension,
  PageBreakNode,
  PageChromeOverlay,
  PageSetupModal,
  PaginatedImage,
  PaginatedTable,
  PaginatedTableCell,
  PaginatedTableHeader,
  PaginatedTableRow,
  SectionBreakNode,
} from './pagination';

export interface DocumentEditorViewProps {
  workspaceId: string;
  document: DocumentSummary;
  role: WorkspaceRole;
  user: UserProfile;
  onBack: () => void;
  onDocumentUpdated: (doc: DocumentSummary) => void;
  onSyncState: (status: SyncStatus) => void;
}

interface AwarenessPeer {
  clientId: number;
  name: string;
  color: string;
}

interface ReadOnlyTiptapPreviewProps {
  ydoc: Y.Doc;
  pageId: string;
  pageLayout: PageLayout;
}

function ReadOnlyTiptapPreview({ ydoc, pageId, pageLayout }: ReadOnlyTiptapPreviewProps) {
  const fragment = useMemo(() => getPageFragment(ydoc, pageId), [ydoc, pageId]);
  const dims = useMemo(() => computePageDimensionsPx(pageLayout), [pageLayout]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [pageCount, setPageCount] = useState(1);

  const [paginationHandle] = useState(() =>
    createPaginationPlugin(computePageDimensionsPx(pageLayout), (next) =>
      setPageCount(next.pageCount),
    ),
  );

  const PaginationExtension = useMemo(
    () =>
      Extension.create({
        name: 'synapsePaginationPreview',
        addProseMirrorPlugins() {
          return [paginationHandle.plugin];
        },
      }),
    [paginationHandle],
  );

  const editor = useEditor(
    {
      editable: false,
      editorProps: {
        attributes: {
          class: 'synapse-prose',
          'aria-label': 'Read-only version preview',
        },
      },
      extensions: [
        StarterKit.configure({
          undoRedo: false,
          link: {
            openOnClick: false,
          },
        }),
        TaskList,
        TaskItem.configure({
          nested: true,
        }),
        PaginatedTable,
        PaginatedTableRow,
        PaginatedTableCell,
        PaginatedTableHeader,
        PaginatedImage,
        PageBreakNode,
        SectionBreakNode,
        PageBreakBeforeExtension,
        Collaboration.configure({
          fragment,
        }),
        PaginationExtension,
      ],
    },
    [fragment, PaginationExtension],
  );

  useEffect(() => {
    paginationHandle.setScrollWrapper(stageRef.current);
    paginationHandle.setDimensions(dims);
    if (!editor || editor.isDestroyed) return;
    const raf = requestAnimationFrame(() => {
      if (!editor.isDestroyed) {
        paginationHandle.recompute(editor.view);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [editor, dims, paginationHandle]);

  if (!editor) {
    return (
      <div className="space-y-3" aria-label="Loading snapshot preview">
        <div className="h-5 w-3/4 rounded bg-stone" />
        <div className="h-5 w-full rounded bg-stone" />
      </div>
    );
  }

  return (
    <PageChromeOverlay dims={dims} pageCount={pageCount} stageRef={stageRef}>
      <EditorContent editor={editor} />
    </PageChromeOverlay>
  );
}

interface TiptapPageSurfaceProps {
  ydoc: Y.Doc;
  provider: HocuspocusProvider;
  pageId: string;
  pageLayout: PageLayout;
  canEdit: boolean;
  userName: string;
  userColor: string;
  onPageLocalEdit: (pageId: string) => void;
}

function TiptapPageSurface({
  ydoc,
  provider,
  pageId,
  pageLayout,
  canEdit,
  userName,
  userColor,
  onPageLocalEdit,
}: TiptapPageSurfaceProps) {
  const fragment = useMemo(() => getPageFragment(ydoc, pageId), [ydoc, pageId]);
  const dims = useMemo(() => computePageDimensionsPx(pageLayout), [pageLayout]);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const onPageLocalEditRef = useRef(onPageLocalEdit);

  useEffect(() => {
    onPageLocalEditRef.current = onPageLocalEdit;
  }, [onPageLocalEdit]);

  useEffect(() => {
    const handleFragmentChange = (
      _events: Y.YEvent<Y.AbstractType<unknown>>[],
      transaction: Y.Transaction,
    ) => {
      if (!canEdit) return;
      if (transaction.local && transaction.origin !== HYDRATION_ORIGIN) {
        onPageLocalEditRef.current(pageId);
      }
    };
    fragment.observeDeep(handleFragmentChange);
    return () => {
      fragment.unobserveDeep(handleFragmentChange);
    };
  }, [fragment, pageId, canEdit]);

  const [paginationHandle] = useState(() =>
    createPaginationPlugin(computePageDimensionsPx(pageLayout), (next) =>
      setPageCount(next.pageCount),
    ),
  );

  const PaginationExtension = useMemo(
    () =>
      Extension.create({
        name: 'synapsePagination',
        addProseMirrorPlugins() {
          return [paginationHandle.plugin];
        },
      }),
    [paginationHandle],
  );

  const editor = useEditor(
    {
      editable: canEdit,
      editorProps: {
        attributes: {
          class: 'synapse-prose',
          'aria-label': 'Document page editor',
        },
      },
      extensions: [
        StarterKit.configure({
          undoRedo: false,
          link: {
            openOnClick: false,
            autolink: true,
          },
        }),
        TaskList,
        TaskItem.configure({
          nested: true,
        }),
        PaginatedTable,
        PaginatedTableRow,
        PaginatedTableCell,
        PaginatedTableHeader,
        PaginatedImage,
        PageBreakNode,
        SectionBreakNode,
        PageBreakBeforeExtension,
        Placeholder.configure({
          placeholder: canEdit ? 'Begin writing on this page...' : 'Read-only view (Viewer access)',
        }),
        Collaboration.configure({
          fragment,
          provider,
        }),
        CollaborationCaret.configure({
          provider,
          user: {
            name: userName,
            color: userColor,
          },
          render: (caretUser) => {
            const cursor = window.document.createElement('span');
            cursor.classList.add('collaboration-carets__caret');
            cursor.style.borderColor = String(caretUser.color ?? '#890149');

            const label = window.document.createElement('div');
            label.classList.add('collaboration-carets__label');
            label.style.backgroundColor = String(caretUser.color ?? '#890149');
            label.textContent = String(caretUser.name ?? 'Collaborator');

            cursor.appendChild(label);
            return cursor;
          },
        }),
        PaginationExtension,
      ],
    },
    [fragment, provider, canEdit, userName, userColor, PaginationExtension],
  );

  useEffect(() => {
    paginationHandle.setScrollWrapper(stageRef.current);
    paginationHandle.setDimensions(dims);
    if (!editor || editor.isDestroyed) return;
    const raf = requestAnimationFrame(() => {
      if (!editor.isDestroyed) {
        paginationHandle.recompute(editor.view);
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [editor, dims, paginationHandle]);

  const handleSetLink = () => {
    if (!editor || !canEdit) return;
    const previousUrl = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('Enter URL', previousUrl ?? 'https://');
    if (url === null) return;
    if (url.trim() === '') {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url.trim() }).run();
  };

  const handleInsertImage = () => {
    if (!editor || !canEdit) return;
    const src = window.prompt('Enter image URL', 'https://');
    if (!src || !src.trim()) return;
    editor.chain().focus().setImage({ src: src.trim() }).run();
  };

  const getCurrentBlockPageBreakBefore = (): { typeName: string; active: boolean } | null => {
    if (!editor) return null;
    const { $from } = editor.state.selection;
    const supported = new Set([
      'heading',
      'paragraph',
      'blockquote',
      'codeBlock',
      'table',
      'bulletList',
      'orderedList',
      'taskList',
    ]);
    for (let depth = $from.depth; depth >= 1; depth -= 1) {
      const node = $from.node(depth);
      if (supported.has(node.type.name)) {
        return {
          typeName: node.type.name,
          active: Boolean(node.attrs?.pageBreakBefore),
        };
      }
    }
    return null;
  };

  const handleTogglePageBreakBefore = () => {
    if (!editor || !canEdit) return;
    const info = getCurrentBlockPageBreakBefore();
    if (!info) return;
    editor.chain().focus().updateAttributes(info.typeName, { pageBreakBefore: !info.active }).run();
  };

  const pageBreakBeforeActive = Boolean(getCurrentBlockPageBreakBefore()?.active);

  const toolbarBtnClass = (active: boolean) =>
    [
      'inline-flex h-8 w-8 items-center justify-center rounded-[6px] transition-colors duration-[140ms] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed',
      active ? 'bg-cherry-tint text-cherry' : 'text-ink-secondary hover:bg-stone hover:text-ink',
    ].join(' ');

  return (
    <div className="flex flex-col">
      {/* Sticky Formatting Toolbar */}
      {canEdit ? (
        <div
          role="toolbar"
          aria-label="Text formatting"
          className="sticky top-0 z-20 mb-6 flex flex-nowrap items-center gap-1 overflow-x-auto rounded-[8px] border border-border-subtle bg-paper px-2.5 py-1.5 sm:flex-wrap"
        >
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('bold')))}
            onClick={() => editor?.chain().focus().toggleBold().run()}
            aria-label="Bold"
            title="Bold"
          >
            <Bold className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('italic')))}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
            aria-label="Italic"
            title="Italic"
          >
            <Italic className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('strike')))}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
            aria-label="Strikethrough"
            title="Strikethrough"
          >
            <Strikethrough className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('code')))}
            onClick={() => editor?.chain().focus().toggleCode().run()}
            aria-label="Inline code"
            title="Inline code"
          >
            <Code className="h-4 w-4" strokeWidth={1.5} />
          </button>

          <span className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />

          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('heading', { level: 1 })))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
            aria-label="Heading 1"
            title="Heading 1"
          >
            <Heading1 className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('heading', { level: 2 })))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            aria-label="Heading 2"
            title="Heading 2"
          >
            <Heading2 className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('heading', { level: 3 })))}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            aria-label="Heading 3"
            title="Heading 3"
          >
            <Heading3 className="h-4 w-4" strokeWidth={1.5} />
          </button>

          <span className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />

          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('bulletList')))}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
            aria-label="Bullet list"
            title="Bullet list"
          >
            <List className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('orderedList')))}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            aria-label="Ordered list"
            title="Ordered list"
          >
            <ListOrdered className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('taskList')))}
            onClick={() => editor?.chain().focus().toggleTaskList().run()}
            aria-label="Checklist"
            title="Checklist"
          >
            <CheckSquare className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('blockquote')))}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            aria-label="Blockquote"
            title="Blockquote"
          >
            <Quote className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('codeBlock')))}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
            aria-label="Code block"
            title="Code block"
          >
            <FileCode className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('link')))}
            onClick={handleSetLink}
            aria-label="Insert link"
            title="Insert link"
          >
            <LinkIcon className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(Boolean(editor?.isActive('table')))}
            onClick={() =>
              editor?.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
            }
            aria-label="Insert table"
            title="Insert table"
            data-testid="btn-insert-table"
          >
            <TableIcon className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(false)}
            onClick={handleInsertImage}
            aria-label="Insert image"
            title="Insert image"
            data-testid="btn-insert-image"
          >
            <ImageIcon className="h-4 w-4" strokeWidth={1.5} />
          </button>

          <span className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />

          <button
            type="button"
            className={toolbarBtnClass(false)}
            onClick={() =>
              editor
                ?.chain()
                .focus()
                .insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }])
                .run()
            }
            aria-label="Insert page break"
            title="Insert page break (Ctrl+Enter)"
            data-testid="btn-insert-page-break"
          >
            <SeparatorHorizontal className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(false)}
            onClick={() =>
              editor
                ?.chain()
                .focus()
                .insertContent([{ type: 'sectionBreak' }, { type: 'paragraph' }])
                .run()
            }
            aria-label="Insert section break"
            title="Insert section break"
            data-testid="btn-insert-section-break"
          >
            <SplitSquareVertical className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(pageBreakBeforeActive)}
            onClick={handleTogglePageBreakBefore}
            aria-label="Toggle page break before"
            title="Page break before block"
            data-testid="btn-page-break-before"
          >
            <ArrowDownToLine className="h-4 w-4" strokeWidth={1.5} />
          </button>

          <span className="mx-1 h-5 w-px bg-border-subtle" aria-hidden="true" />

          <button
            type="button"
            className={toolbarBtnClass(false)}
            disabled={!editor?.can().undo()}
            onClick={() => editor?.chain().focus().undo().run()}
            aria-label="Undo"
            title="Undo"
          >
            <Undo2 className="h-4 w-4" strokeWidth={1.5} />
          </button>
          <button
            type="button"
            className={toolbarBtnClass(false)}
            disabled={!editor?.can().redo()}
            onClick={() => editor?.chain().focus().redo().run()}
            aria-label="Redo"
            title="Redo"
          >
            <Redo2 className="h-4 w-4" strokeWidth={1.5} />
          </button>
        </div>
      ) : null}

      <PageChromeOverlay dims={dims} pageCount={pageCount} stageRef={stageRef}>
        <EditorContent editor={editor} />
      </PageChromeOverlay>
    </div>
  );
}

export function DocumentEditorView({
  workspaceId,
  document: initialDocument,
  role,
  user,
  onBack,
  onDocumentUpdated,
  onSyncState,
}: DocumentEditorViewProps) {
  const canEdit = hasWorkspacePermission(role, 'canEdit');
  const canRestoreTombstones = hasWorkspacePermission(role, 'canResolveConflictsAndDelete');
  const userColor = useMemo(() => getCollaboratorColor(user.id).hex, [user.id]);

  const [collabSession, setCollabSession] = useState<{
    ydoc: Y.Doc;
    provider: HocuspocusProvider;
  } | null>(null);
  const [localHydrated, setLocalHydrated] = useState(false);

  const [docTitle, setDocTitle] = useState(initialDocument.title);
  const [pages, setPages] = useState<DocumentPageMeta[]>([]);
  const [activePageId, setActivePageId] = useState<string | null>(null);
  const [deletedExpanded, setDeletedExpanded] = useState(false);
  const [peers, setPeers] = useState<AwarenessPeer[]>([]);
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [editingPageTitle, setEditingPageTitle] = useState('');
  const [conflictCopy, setConflictCopy] = useState<OfflineConflictCopy | null>(null);
  const [editDeleteConflicts, setEditDeleteConflicts] = useState<DocumentPageMeta[]>([]);
  const [resolvingConflictPageId, setResolvingConflictPageId] = useState<string | null>(null);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [pageSetupOpen, setPageSetupOpen] = useState(false);
  const [docPageLayout, setDocPageLayout] = useState<PageLayout>(DEFAULT_PAGE_LAYOUT);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [exportingFormat, setExportingFormat] = useState<'docx' | 'md' | 'txt' | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionCreating, setVersionCreating] = useState(false);
  const [versionError, setVersionError] = useState<string | null>(null);
  const [restoringVersion, setRestoringVersion] = useState(false);
  const [previewState, setPreviewState] = useState<{
    version: VersionSummary;
    ydoc: Y.Doc;
    pages: DocumentPageMeta[];
    activePageId: string | null;
  } | null>(null);

  const ydocRef = useRef<Y.Doc | null>(null);
  const titleSyncTimerRef = useRef<number | null>(null);
  const onDocumentUpdatedRef = useRef(onDocumentUpdated);
  const onSyncStateRef = useRef(onSyncState);
  const initialTitleRef = useRef(initialDocument.title);
  const locallyEditedPageIdsRef = useRef<Set<string>>(new Set());
  const lastTouchEditRef = useRef<Record<string, number>>({});

  useEffect(() => {
    onDocumentUpdatedRef.current = onDocumentUpdated;
  }, [onDocumentUpdated]);

  useEffect(() => {
    onSyncStateRef.current = onSyncState;
  }, [onSyncState]);

  useEffect(() => {
    initialTitleRef.current = initialDocument.title;
  }, [initialDocument.title]);

  useEffect(() => {
    let disposed = false;
    onSyncStateRef.current(navigator.onLine ? 'syncing' : 'offline');

    const ydoc = new Y.Doc();
    ydocRef.current = ydoc;

    const idb = new IndexeddbPersistence(`synapse-doc-${initialDocument.id}`, ydoc);

    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}/collaboration`;

    let idbSynced = false;
    let serverSyncedOrOffline = !navigator.onLine;
    let isConnected = false;
    let providerSynced = false;
    let hasUnsynced = false;
    let serverReadOnly = false;
    let conflictDetected = false;

    const preserveRejectedEditsAsConflict = async (reason: string, onlyIfUnsynced = false) => {
      if (disposed || ydoc.isDestroyed || conflictDetected) return;
      const record = await getDocumentSyncRecord(initialDocument.id);
      const unsynced = hasUnsynced || hasUnsyncedLocalChanges(ydoc, record);
      if (unsynced && !disposed && !conflictDetected) {
        conflictDetected = true;
        const rawTitle = getMetaMap(ydoc).get('title');
        const copy = await createAndSaveConflictCopy({
          documentId: initialDocument.id,
          documentTitle:
            (typeof rawTitle === 'string' && rawTitle.trim().length > 0
              ? rawTitle
              : initialTitleRef.current) || initialTitleRef.current,
          workspaceId,
          reason,
          ydoc,
        });
        if (!disposed) {
          setConflictCopy(copy);
          onSyncStateRef.current('conflict');
        }
      } else if (!onlyIfUnsynced && !disposed) {
        onSyncStateRef.current('conflict');
      }
    };

    const refreshFromCrdt = () => {
      if (disposed || ydoc.isDestroyed) return;
      const rawTitle = getMetaMap(ydoc).get('title');
      if (typeof rawTitle === 'string' && rawTitle.trim().length > 0) {
        setDocTitle(rawTitle);
      }
      setDocPageLayout(getDocumentPageLayoutFromCrdt(ydoc));
      const snapshot = listPagesSnapshot(ydoc);
      setPages(snapshot);

      // Flag any locally edited page that was soft-deleted remotely
      if (canEdit) {
        for (const page of snapshot) {
          if (
            page.status === 'soft_deleted' &&
            locallyEditedPageIdsRef.current.has(page.id) &&
            !page.conflictFlaggedAt
          ) {
            flagPageEditDeleteConflict(
              ydoc,
              page.id,
              `Page "${page.title}" was edited offline while deleted by another collaborator.`,
            );
          }
        }
      }

      const conflicts = detectEditDeleteConflicts(ydoc, locallyEditedPageIdsRef.current);
      setEditDeleteConflicts(conflicts);

      const active = snapshot.filter((p) => p.status === 'active');
      setActivePageId((current) => {
        if (current && active.some((p) => p.id === current)) {
          return current;
        }
        return active[0]?.id ?? null;
      });
    };

    const finalizeHydration = () => {
      if (disposed || ydoc.isDestroyed || !idbSynced || !serverSyncedOrOffline) return;
      ensureInitialPage(ydoc, 'Page 1', HYDRATION_ORIGIN);
      refreshFromCrdt();
      setCollabSession({ ydoc, provider: hpProvider });
      setLocalHydrated(true);
    };

    const hpProvider = new HocuspocusProvider({
      url: wsUrl,
      name: `doc:${initialDocument.id}`,
      document: ydoc,
      token: user.id,
      onStatus: ({ status }) => {
        if (disposed) return;
        if (status === 'connected') {
          isConnected = true;
          if (hasUnsynced) {
            onSyncStateRef.current('syncing');
          }
        } else if (status === 'connecting') {
          isConnected = false;
          providerSynced = false;
          onSyncStateRef.current(navigator.onLine ? 'reconnecting' : 'offline');
        } else if (status === 'disconnected') {
          isConnected = false;
          providerSynced = false;
          onSyncStateRef.current(navigator.onLine ? 'reconnecting' : 'offline');
          if (!serverSyncedOrOffline) {
            serverSyncedOrOffline = true;
            finalizeHydration();
          }
        }
      },
      onSynced: ({ state }) => {
        if (disposed) return;
        if (state) {
          isConnected = true;
          providerSynced = true;
          refreshFromCrdt();
          if (serverReadOnly) {
            void getDocumentSyncRecord(initialDocument.id).then((record) => {
              if (disposed || ydoc.isDestroyed) return;
              const unsynced = hasUnsynced || hasUnsyncedLocalChanges(ydoc, record);
              if (unsynced || conflictDetected) {
                void preserveRejectedEditsAsConflict(
                  'Your write access was downgraded to Viewer while offline. Your local edits were preserved in a conflict copy.',
                  true,
                );
              } else {
                onSyncStateRef.current('synchronized');
              }
            });
          } else if (!conflictDetected) {
            if (!hasUnsynced) {
              void markDocumentSynced(initialDocument.id, ydoc);
              locallyEditedPageIdsRef.current.clear();
              onSyncStateRef.current('synchronized');
            } else {
              // DEC-002: Wait for explicit server_persisted acknowledgement after PG commit.
              // Also request an ack in case the server already persisted these updates earlier.
              onSyncStateRef.current('saved_locally');
              hpProvider.sendStateless(
                JSON.stringify({ type: 'check_persisted', documentId: initialDocument.id }),
              );
            }

            // Sync any offline title edit to REST metadata on reconnect
            const crdtTitle = getMetaMap(ydoc).get('title');
            if (
              canEdit &&
              typeof crdtTitle === 'string' &&
              crdtTitle.trim().length > 0 &&
              crdtTitle.trim() !== initialTitleRef.current
            ) {
              const activeCount = listPagesSnapshot(ydoc).filter(
                (p) => p.status === 'active',
              ).length;
              void updateDocument(workspaceId, initialDocument.id, {
                title: crdtTitle.trim(),
                pageCount: Math.max(1, activeCount),
              })
                .then((updated) => {
                  onDocumentUpdatedRef.current(updated);
                  return upsertCachedDocument(workspaceId, updated);
                })
                .catch(() => {
                  // Ignore if REST metadata update fails transiently
                });
            }
          }

          if (!serverSyncedOrOffline) {
            serverSyncedOrOffline = true;
            finalizeHydration();
          }
          refreshFromCrdt();
        } else if (!conflictDetected) {
          providerSynced = false;
          onSyncStateRef.current('syncing');
        }
      },
      onUnsyncedChanges: ({ number }) => {
        if (disposed || conflictDetected) return;
        if (number > 0 && hasUnsynced) {
          if (!navigator.onLine || !isConnected) {
            onSyncStateRef.current('offline');
          } else {
            onSyncStateRef.current('saved_locally');
          }
        }
        // Note (DEC-002): Do NOT transition to 'synchronized' here; wait for `server_persisted` ack
      },
      onStateless: ({ payload }) => {
        if (disposed || ydoc.isDestroyed) return;
        const ack = parseServerPersistedAck(payload);
        if (!ack || ack.documentId !== initialDocument.id) return;

        let unackedRemain = false;
        try {
          unackedRemain = !isStateVectorCovered(ydoc, ack.stateVector);
        } catch {
          unackedRemain = false;
        }

        if (!unackedRemain && !serverReadOnly && !conflictDetected) {
          hasUnsynced = false;
          if (providerSynced) {
            refreshFromCrdt();
            locallyEditedPageIdsRef.current.clear();
          }
          void markDocumentSynced(initialDocument.id, ydoc, ack.stateVector, ack.sequenceId);
          onSyncStateRef.current('synchronized');
        } else if (unackedRemain) {
          void updateDocumentAckVector(initialDocument.id, ack.stateVector, ack.sequenceId);
          if (!conflictDetected) {
            onSyncStateRef.current(!navigator.onLine || !isConnected ? 'offline' : 'saved_locally');
          }
        }
      },
      onAuthenticated: ({ scope }) => {
        if (disposed) return;
        serverReadOnly = scope === 'readonly';
        if (serverReadOnly) {
          void preserveRejectedEditsAsConflict(
            'Your write access was downgraded to Viewer while offline. Your local edits were preserved in a conflict copy.',
            true,
          );
        }
      },
      onAuthenticationFailed: () => {
        if (disposed) return;
        isConnected = false;
        void preserveRejectedEditsAsConflict(
          'Write permission was revoked or session authentication failed while synchronizing offline edits.',
        );
      },
    });

    hpProvider.setAwarenessField('user', {
      name: user.displayName,
      color: userColor,
    });

    const handleAwarenessChange = () => {
      if (disposed || !hpProvider.awareness) return;
      const nextPeers: AwarenessPeer[] = [];
      hpProvider.awareness.getStates().forEach((state, clientId) => {
        const u = state.user as { name?: string; color?: string } | undefined;
        if (u?.name) {
          nextPeers.push({
            clientId,
            name: u.name,
            color: u.color ?? '#890149',
          });
        }
      });
      setPeers(nextPeers);
    };

    const handleYdocUpdate = (_update: Uint8Array, origin: unknown) => {
      refreshFromCrdt();
      if (disposed || ydoc.isDestroyed) return;
      if (origin === HYDRATION_ORIGIN || origin === hpProvider || origin === idb) {
        return;
      }
      hasUnsynced = true;
      void markDocumentLocalEdit(initialDocument.id);
      if (!navigator.onLine || !isConnected) {
        onSyncStateRef.current('offline');
      } else {
        onSyncStateRef.current('saved_locally');
      }
    };

    const handleWindowOnline = () => {
      if (disposed) return;
      if (hasUnsynced) {
        onSyncStateRef.current('reconnecting');
      }
      void hpProvider.connect();
    };

    const handleWindowOffline = () => {
      if (disposed) return;
      isConnected = false;
      providerSynced = false;
      hpProvider.disconnect();
      onSyncStateRef.current('offline');
    };

    ydoc.on('update', handleYdocUpdate);
    hpProvider.awareness?.on('change', handleAwarenessChange);
    window.addEventListener('online', handleWindowOnline);
    window.addEventListener('offline', handleWindowOffline);

    // DEC-001 UndoManager Guard: wait for y-indexeddb whenSynced (and initial server sync if online and uncached)
    void idb.whenSynced.then(async () => {
      if (disposed || ydoc.isDestroyed) return;
      idbSynced = true;
      const syncRecord = await getDocumentSyncRecord(initialDocument.id);
      if (disposed || ydoc.isDestroyed) return;

      if (syncRecord?.editedPageIds) {
        syncRecord.editedPageIds.forEach((pid) => locallyEditedPageIdsRef.current.add(pid));
      }

      hasUnsynced = hasUnsyncedLocalChanges(ydoc, syncRecord);
      if (listPagesSnapshot(ydoc).length > 0) {
        serverSyncedOrOffline = true;
      }
      if (!navigator.onLine || (!isConnected && hasUnsynced)) {
        onSyncStateRef.current('offline');
      }
      finalizeHydration();
    });

    return () => {
      disposed = true;
      if (ydocRef.current === ydoc) {
        ydocRef.current = null;
      }
      if (titleSyncTimerRef.current) {
        window.clearTimeout(titleSyncTimerRef.current);
      }
      ydoc.off('update', handleYdocUpdate);
      hpProvider.awareness?.off('change', handleAwarenessChange);
      window.removeEventListener('online', handleWindowOnline);
      window.removeEventListener('offline', handleWindowOffline);
      hpProvider.destroy();
      void idb.destroy();
      ydoc.destroy();
    };
  }, [initialDocument.id, workspaceId, canEdit, user.id, user.displayName, userColor]);

  const canManageVersions = hasWorkspacePermission(role, 'canRestoreVersions');

  const refreshVersions = async () => {
    setVersionsLoading(true);
    setVersionError(null);
    try {
      const list = await listDocumentVersions(workspaceId, initialDocument.id);
      setVersions(list);
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to load version history.');
    } finally {
      setVersionsLoading(false);
    }
  };

  useEffect(() => {
    return () => {
      previewState?.ydoc.destroy();
    };
  }, [previewState]);

  const handleCreateCheckpoint = async (label: string) => {
    if (!canManageVersions) return;
    setVersionCreating(true);
    setVersionError(null);
    try {
      const created = await createDocumentVersion(workspaceId, initialDocument.id, {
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
      const detail = await getDocumentVersionDetail(workspaceId, initialDocument.id, ver.id);
      const previewDoc = new Y.Doc();
      Y.applyUpdate(previewDoc, decodeBase64ToUint8Array(detail.snapshotBase64));
      const snapPages = listPagesSnapshot(previewDoc).filter((p) => p.status === 'active');
      setPreviewState({
        version: detail.version,
        ydoc: previewDoc,
        pages: snapPages,
        activePageId: snapPages[0]?.id ?? null,
      });
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to load snapshot preview.');
    }
  };

  const handleExitPreview = () => {
    setPreviewState(null);
  };

  const handleRestoreSelectedVersion = async () => {
    if (!previewState || !canManageVersions) return;
    setRestoringVersion(true);
    setVersionError(null);
    try {
      const res = await restoreDocumentVersion(
        workspaceId,
        initialDocument.id,
        previewState.version.id,
      );
      setPreviewState(null);
      setDocTitle(res.title);
      onDocumentUpdated({
        ...initialDocument,
        title: res.title,
        pageCount: res.itemCount,
      });
      await refreshVersions();
    } catch (err) {
      setVersionError(err instanceof Error ? err.message : 'Failed to restore version.');
    } finally {
      setRestoringVersion(false);
    }
  };

  const activePages = useMemo(() => pages.filter((p) => p.status === 'active'), [pages]);
  const deletedPages = useMemo(() => pages.filter((p) => p.status === 'soft_deleted'), [pages]);
  const activePage = activePages.find((p) => p.id === activePageId) ?? activePages[0] ?? null;
  const isPreviewing = previewState !== null;
  const effectiveCanEdit = canEdit && !isPreviewing;
  const handleExportDocument = async (format: 'docx' | 'md' | 'txt') => {
    setExportMenuOpen(false);
    setExportingFormat(format);
    setExportError(null);
    try {
      const blob = await exportDocumentBlob(workspaceId, initialDocument.id, format);
      const safeTitle =
        displayedTitle
          .replace(/[^\w\s-]+/g, '')
          .trim()
          .replace(/\s+/g, '-')
          .slice(0, 80) || 'document';
      const url = URL.createObjectURL(blob);
      const a = window.document.createElement('a');
      a.href = url;
      a.download = `${safeTitle}.${format}`;
      window.document.body.appendChild(a);
      a.click();
      window.document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      setExportError(err instanceof Error ? err.message : 'Failed to export document.');
    } finally {
      setExportingFormat(null);
    }
  };

  const displayedTitle = previewState ? previewState.version.title : docTitle;
  const sidebarPages = previewState ? previewState.pages : activePages;
  const sidebarActivePageId = previewState
    ? (previewState.activePageId ?? previewState.pages[0]?.id ?? null)
    : (activePage?.id ?? null);

  const handleDocumentTitleChange = (nextTitle: string) => {
    const ydoc = ydocRef.current;
    if (!canEdit || !ydoc || ydoc.isDestroyed) return;
    setDocTitle(nextTitle);
    setDocumentTitleInCrdt(ydoc, nextTitle.trim() || 'Untitled Document');

    if (titleSyncTimerRef.current) {
      window.clearTimeout(titleSyncTimerRef.current);
    }
    titleSyncTimerRef.current = window.setTimeout(() => {
      void updateDocument(workspaceId, initialDocument.id, {
        title: nextTitle.trim() || 'Untitled Document',
        pageCount: Math.max(1, activePages.length),
      })
        .then((updated) => {
          onDocumentUpdated(updated);
          return upsertCachedDocument(workspaceId, updated);
        })
        .catch(() => {
          // Will sync via Hocuspocus when online
        });
    }, 500);
  };

  const handleCreatePage = () => {
    const ydoc = ydocRef.current;
    if (!canEdit || !ydoc || ydoc.isDestroyed) return;
    const newId = createPage(ydoc);
    setActivePageId(newId);
  };

  const handleSoftDeletePage = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canEdit || !ydoc || ydoc.isDestroyed) return;
    const ok = softDeletePage(ydoc, pageId, user.id);
    if (ok && activePageId === pageId) {
      const remaining = activePages.filter((p) => p.id !== pageId);
      setActivePageId(remaining[0]?.id ?? null);
    }
  };

  const handleRestorePage = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canRestoreTombstones || !ydoc || ydoc.isDestroyed) return;
    if (restorePage(ydoc, pageId)) {
      locallyEditedPageIdsRef.current.delete(pageId);
      setActivePageId(pageId);
    }
  };

  const handlePageLocalEdit = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canEdit || !ydoc || ydoc.isDestroyed) return;
    locallyEditedPageIdsRef.current.add(pageId);
    void markDocumentLocalEdit(initialDocument.id, undefined, pageId);
    const now = Date.now();
    const last = lastTouchEditRef.current[pageId] ?? 0;
    if (now - last >= 1000) {
      lastTouchEditRef.current[pageId] = now;
      touchPageEdited(ydoc, pageId);
    }
  };

  const resolvingConflictPage =
    editDeleteConflicts.find((p) => p.id === resolvingConflictPageId) ?? null;

  const resolvingConflictPreview = useMemo(() => {
    const ydoc = collabSession?.ydoc;
    if (!resolvingConflictPage || !ydoc || ydoc.isDestroyed) return '';
    return extractPagePlainText(ydoc, resolvingConflictPage.id);
  }, [resolvingConflictPage, collabSession]);

  const handleResolveRestorePage = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canRestoreTombstones || !ydoc || ydoc.isDestroyed) return;
    restorePage(ydoc, pageId);
    locallyEditedPageIdsRef.current.delete(pageId);
    setActivePageId(pageId);
    setResolvingConflictPageId(null);
  };

  const handleResolveKeepDeletedInHistory = async (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canRestoreTombstones || !ydoc || ydoc.isDestroyed) return;
    const targetPage = editDeleteConflicts.find((p) => p.id === pageId);
    await createAndSaveConflictCopy({
      documentId: initialDocument.id,
      documentTitle: docTitle,
      workspaceId,
      reason: `Edit-vs-delete conflict resolved by keeping "${targetPage?.title ?? 'Page'}" deleted and preserving edited content in history.`,
      ydoc,
    });
    clearPageEditDeleteConflict(ydoc, pageId);
    locallyEditedPageIdsRef.current.delete(pageId);
    setResolvingConflictPageId(null);
  };

  const handleResolveRestoreAsNewPage = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (!canRestoreTombstones || !ydoc || ydoc.isDestroyed) return;
    const newPageId = restorePageAsNew(ydoc, pageId);
    locallyEditedPageIdsRef.current.delete(pageId);
    if (newPageId) {
      setActivePageId(newPageId);
    }
    setResolvingConflictPageId(null);
  };

  const commitPageRename = (pageId: string) => {
    const ydoc = ydocRef.current;
    if (canEdit && editingPageTitle.trim() && ydoc && !ydoc.isDestroyed) {
      renamePage(ydoc, pageId, editingPageTitle.trim());
    }
    setEditingPageId(null);
  };

  return (
    <div className="mx-auto flex max-w-[1440px] flex-col gap-5">
      {/* Editor Top Context Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-4">
        <div className="flex min-w-0 flex-1 items-center gap-3">
          <Button variant="ghost" size="sm" onClick={onBack}>
            <ArrowLeft className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
            <span>Documents</span>
          </Button>
          <span className="h-5 w-px bg-border-subtle" aria-hidden="true" />
          <input
            type="text"
            value={displayedTitle}
            disabled={!effectiveCanEdit}
            onChange={(e) => handleDocumentTitleChange(e.target.value)}
            aria-label="Document title"
            className="min-w-0 flex-1 bg-transparent font-display text-[24px] font-medium tracking-[-0.015em] text-ink focus:outline-none disabled:cursor-default"
          />
        </div>

        <div className="flex items-center gap-3">
          {!canEdit ? (
            <span className="rounded-[3px] bg-stone px-2.5 py-1 font-mono text-[11px] font-medium text-ink-secondary">
              Viewer · Read-only
            </span>
          ) : null}

          {/* Collaborator Presence Stack */}
          <div className="flex items-center gap-1.5" aria-label="Active collaborators">
            <Users className="h-4 w-4 text-ink-muted" strokeWidth={1.5} aria-hidden="true" />
            <div className="flex -space-x-1.5">
              {peers.map((peer) => (
                <span
                  key={peer.clientId}
                  title={peer.name}
                  style={{ backgroundColor: peer.color }}
                  className="inline-flex h-6 w-6 items-center justify-center rounded-full border-2 border-alabaster text-[11px] font-semibold text-white"
                >
                  {peer.name.charAt(0).toUpperCase()}
                </span>
              ))}
            </div>
          </div>

          {effectiveCanEdit ? (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => setPageSetupOpen(true)}
              data-testid="page-setup-btn"
            >
              <Settings2 className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              <span>Page Setup</span>
            </Button>
          ) : null}

          <div className="relative">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={exportingFormat !== null}
              onClick={() => setExportMenuOpen((prev) => !prev)}
              data-testid="toggle-doc-export-btn"
              aria-expanded={exportMenuOpen}
            >
              <Download className="h-4 w-4" strokeWidth={1.5} aria-hidden="true" />
              <span>{exportingFormat ? 'Exporting…' : 'Export'}</span>
            </Button>
            {exportMenuOpen ? (
              <div
                role="menu"
                className="absolute right-0 z-30 mt-1 w-48 rounded-[6px] border border-border-subtle bg-paper py-1 shadow-md"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportDocument('docx')}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[13px] text-ink hover:bg-stone cursor-pointer"
                >
                  <span>Word (.docx)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportDocument('md')}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[13px] text-ink hover:bg-stone cursor-pointer"
                >
                  <span>Markdown (.md)</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void handleExportDocument('txt')}
                  className="flex w-full items-center justify-between px-3 py-1.5 text-left text-[13px] text-ink hover:bg-stone cursor-pointer"
                >
                  <span>Plain Text (.txt)</span>
                </button>
              </div>
            ) : null}
          </div>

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

      {exportError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-[8px] border border-[#9E1C24]/25 bg-[#F8E5E6] px-4 py-2.5 text-[13px] text-[#9E1C24]"
        >
          <span>{exportError}</span>
          <Button variant="ghost" size="sm" onClick={() => setExportError(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}

      {previewState ? (
        <VersionPreviewBanner
          version={previewState.version}
          canRestore={canManageVersions}
          restoring={restoringVersion}
          error={versionError}
          onExitPreview={handleExitPreview}
          onRestore={() => void handleRestoreSelectedVersion()}
        />
      ) : null}

      {editDeleteConflicts.length > 0 ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-status-warning-fg/25 bg-status-warning-bg px-4 py-3 text-[13px] text-status-warning-fg"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">
                Edit-vs-delete conflict detected on{' '}
                {editDeleteConflicts.length === 1
                  ? `"${editDeleteConflicts[0]?.title}"`
                  : `${editDeleteConflicts.length} pages`}
              </p>
              <p className="mt-0.5 text-[12px] opacity-90">
                {canRestoreTombstones
                  ? 'A page with concurrent edits was soft-deleted. Choose whether to restore it, keep it deleted in history, or restore as a new page.'
                  : 'A page you edited was deleted by another collaborator. Your edits are preserved in the tombstone; a Workspace Owner must resolve this conflict.'}
              </p>
            </div>
          </div>
          {canRestoreTombstones ? (
            <div className="flex items-center gap-2">
              {editDeleteConflicts.map((conflictPage) => (
                <Button
                  key={conflictPage.id}
                  variant="primary"
                  size="sm"
                  onClick={() => setResolvingConflictPageId(conflictPage.id)}
                >
                  Resolve Conflict{editDeleteConflicts.length > 1 ? `: ${conflictPage.title}` : ''}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {conflictCopy ? (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-[8px] border border-status-warning-fg/25 bg-status-warning-bg px-4 py-3 text-[13px] text-status-warning-fg"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle
              className="mt-0.5 h-4 w-4 shrink-0"
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <div>
              <p className="font-semibold">Offline edits preserved as a local conflict copy</p>
              <p className="mt-0.5 text-[12px] opacity-90">{conflictCopy.reason}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => downloadConflictCopy(conflictCopy)}
            >
              <Download className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              <span>Download Conflict Copy</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConflictCopy(null)}>
              Dismiss
            </Button>
          </div>
        </div>
      ) : null}

      {/* Editor Body: Left Page Tree + Paper Sheet + Optional 340px Version Inspector */}
      <div className="flex flex-col gap-6 min-[900px]:flex-row min-[900px]:items-start">
        {/* Page Tree Sidebar */}
        <aside
          aria-label="Document pages"
          className="w-full shrink-0 rounded-[8px] border border-border-subtle bg-paper p-3 min-[900px]:w-[250px]"
        >
          <div className="mb-2 flex items-center justify-between px-1">
            <p className="text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted">
              Pages ({sidebarPages.length})
            </p>
            {effectiveCanEdit ? (
              <button
                type="button"
                onClick={handleCreatePage}
                className="inline-flex items-center gap-1 rounded-[4px] px-1.5 py-0.5 text-[12px] font-medium text-cherry hover:bg-cherry-tint cursor-pointer"
              >
                <Plus className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>New Page</span>
              </button>
            ) : null}
          </div>

          <ul className="space-y-1">
            {sidebarPages.map((page, index) => {
              const isSelected = page.id === sidebarActivePageId;
              return (
                <li
                  key={page.id}
                  className={[
                    'group flex items-center justify-between gap-1 rounded-[6px] px-2 py-1.5 text-[13px]',
                    isSelected
                      ? 'bg-cherry-tint font-medium text-cherry'
                      : 'text-ink-secondary hover:bg-stone hover:text-ink',
                  ].join(' ')}
                >
                  {effectiveCanEdit && editingPageId === page.id ? (
                    <input
                      type="text"
                      value={editingPageTitle}
                      onChange={(e) => setEditingPageTitle(e.target.value)}
                      onBlur={() => commitPageRename(page.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') commitPageRename(page.id);
                        if (e.key === 'Escape') setEditingPageId(null);
                      }}
                      autoFocus
                      className="w-full rounded-[4px] border border-cherry bg-paper px-1.5 py-0.5 text-[13px] text-ink focus:outline-none"
                    />
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        if (isPreviewing) {
                          setPreviewState((prev) =>
                            prev ? { ...prev, activePageId: page.id } : null,
                          );
                        } else {
                          setActivePageId(page.id);
                        }
                      }}
                      onDoubleClick={() => {
                        if (!effectiveCanEdit) return;
                        setEditingPageId(page.id);
                        setEditingPageTitle(page.title);
                      }}
                      className="min-w-0 flex-1 truncate text-left cursor-pointer"
                    >
                      {page.title}
                    </button>
                  )}

                  {effectiveCanEdit ? (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-80 group-hover:opacity-100">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => {
                          if (ydocRef.current && !ydocRef.current.isDestroyed) {
                            movePage(ydocRef.current, page.id, 'up');
                          }
                        }}
                        aria-label={`Move ${page.title} up`}
                        title="Move up"
                        className="rounded p-0.5 hover:bg-paper disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowUp className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        disabled={index === activePages.length - 1}
                        onClick={() => {
                          if (ydocRef.current && !ydocRef.current.isDestroyed) {
                            movePage(ydocRef.current, page.id, 'down');
                          }
                        }}
                        aria-label={`Move ${page.title} down`}
                        title="Move down"
                        className="rounded p-0.5 hover:bg-paper disabled:opacity-30 cursor-pointer"
                      >
                        <ArrowDown className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                      <button
                        type="button"
                        disabled={activePages.length <= 1}
                        onClick={() => handleSoftDeletePage(page.id)}
                        aria-label={`Soft-delete ${page.title}`}
                        title={
                          activePages.length <= 1
                            ? 'At least one active page is required'
                            : 'Move page to Deleted Pages'
                        }
                        className="rounded p-0.5 text-status-error-fg hover:bg-paper disabled:opacity-30 cursor-pointer"
                      >
                        <Trash2 className="h-3 w-3" strokeWidth={1.5} />
                      </button>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>

          {/* Deleted Pages (Tombstones) per DEC-001 */}
          {!isPreviewing ? (
            <div className="mt-4 border-t border-border-subtle pt-3">
              <button
                type="button"
                onClick={() => setDeletedExpanded((prev) => !prev)}
                className="flex w-full items-center justify-between px-1 text-[11px] font-bold uppercase tracking-[0.08em] text-ink-muted hover:text-ink cursor-pointer"
              >
                <span>Deleted Pages ({deletedPages.length})</span>
                {deletedExpanded ? (
                  <ChevronDown className="h-3.5 w-3.5" strokeWidth={1.5} />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
              </button>

              {deletedExpanded ? (
                deletedPages.length === 0 ? (
                  <p className="mt-2 px-1 text-[12px] text-ink-muted">No deleted pages.</p>
                ) : (
                  <ul className="mt-2 space-y-1.5">
                    {deletedPages.map((page) => (
                      <li
                        key={page.id}
                        className="flex items-center justify-between gap-2 rounded-[6px] bg-stone/60 px-2 py-1.5 text-[12px]"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium text-ink-secondary line-through">
                            {page.title}
                          </p>
                          {page.deletedAt ? (
                            <p className="font-mono text-[10px] text-ink-muted">
                              {new Date(page.deletedAt).toLocaleDateString()}
                            </p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          disabled={!canRestoreTombstones}
                          onClick={() => handleRestorePage(page.id)}
                          title={
                            canRestoreTombstones
                              ? 'Restore page'
                              : 'Only Workspace Owners can restore deleted pages'
                          }
                          aria-label={`Restore ${page.title}`}
                          className="inline-flex shrink-0 items-center gap-1 rounded-[4px] bg-paper px-1.5 py-0.5 text-[11px] font-medium text-cherry hover:bg-cherry-tint disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer"
                        >
                          <ArchiveRestore className="h-3 w-3" strokeWidth={1.5} />
                          <span>Restore</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : null}
            </div>
          ) : null}
        </aside>

        {/* Paginated #FAFBF5 Paper Sheets */}
        <div className="min-w-0 flex-1">
          {previewState ? (
            (() => {
              const previewPage =
                previewState.pages.find((p) => p.id === previewState.activePageId) ??
                previewState.pages[0] ??
                null;
              const previewLayout =
                previewPage?.layout ?? getDocumentPageLayoutFromCrdt(previewState.ydoc);
              return previewPage ? (
                <div className="space-y-4">
                  {previewState.pages.length > 1 ? (
                    <div className="flex flex-wrap gap-1.5 rounded-[8px] border border-border-subtle bg-paper px-3 py-2">
                      {previewState.pages.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() =>
                            setPreviewState((prev) =>
                              prev ? { ...prev, activePageId: p.id } : null,
                            )
                          }
                          className={[
                            'rounded-[4px] px-2.5 py-1 text-[12px] font-medium cursor-pointer',
                            p.id === previewPage.id
                              ? 'bg-cherry-tint text-cherry'
                              : 'bg-stone text-ink-secondary hover:text-ink',
                          ].join(' ')}
                        >
                          {p.title}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  <div className="rounded-[8px] border border-border-subtle bg-paper px-4 py-3">
                    <h2 className="font-display text-[26px] font-medium leading-[1.2] tracking-[-0.02em] text-ink">
                      {previewPage.title}
                    </h2>
                    <p className="mt-0.5 text-[12px] text-ink-muted">Read-only snapshot</p>
                  </div>
                  <ReadOnlyTiptapPreview
                    key={`${previewState.version.id}:${previewPage.id}`}
                    ydoc={previewState.ydoc}
                    pageId={previewPage.id}
                    pageLayout={previewLayout}
                  />
                </div>
              ) : (
                <div className="rounded-[8px] border border-border-subtle bg-paper p-6">
                  <p className="text-[14px] text-ink-secondary">
                    This snapshot has no active pages.
                  </p>
                </div>
              );
            })()
          ) : activePage ? (
            <div className="space-y-4">
              <div className="rounded-[8px] border border-border-subtle bg-paper px-4 py-3">
                <input
                  type="text"
                  value={activePage.title}
                  disabled={!canEdit}
                  onChange={(e) => {
                    if (ydocRef.current && !ydocRef.current.isDestroyed) {
                      locallyEditedPageIdsRef.current.add(activePage.id);
                      void markDocumentLocalEdit(initialDocument.id, undefined, activePage.id);
                      renamePage(ydocRef.current, activePage.id, e.target.value);
                    }
                  }}
                  aria-label="Page title"
                  className="w-full bg-transparent font-display text-[26px] font-medium leading-[1.2] tracking-[-0.02em] text-ink focus:outline-none disabled:cursor-default"
                />
              </div>

              {localHydrated && collabSession ? (
                <TiptapPageSurface
                  key={activePage.id}
                  ydoc={collabSession.ydoc}
                  provider={collabSession.provider}
                  pageId={activePage.id}
                  pageLayout={activePage.layout ?? docPageLayout}
                  canEdit={canEdit}
                  userName={user.displayName}
                  userColor={userColor}
                  onPageLocalEdit={handlePageLocalEdit}
                />
              ) : (
                <div
                  className="mx-auto max-w-[794px] space-y-3 rounded-[8px] border border-border-subtle bg-paper p-8"
                  aria-label="Hydrating local document state"
                >
                  <div className="h-5 w-3/4 rounded bg-stone" />
                  <div className="h-5 w-full rounded bg-stone" />
                  <div className="h-5 w-5/6 rounded bg-stone" />
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-[8px] border border-border-subtle bg-paper p-6">
              <p className="text-[14px] text-ink-secondary">Loading document page...</p>
            </div>
          )}
        </div>

        <VersionHistoryDrawer
          open={historyOpen}
          resourceKind="document"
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

      {/* Page Setup Modal */}
      {activePage && effectiveCanEdit ? (
        <PageSetupModal
          open={pageSetupOpen}
          currentLayout={activePage.layout ?? docPageLayout}
          hasPageOverride={Boolean(activePage.layout)}
          pageTitle={activePage.title}
          onClose={() => setPageSetupOpen(false)}
          onApplyDocumentLayout={(nextLayout) => {
            const ydoc = ydocRef.current;
            if (!ydoc || ydoc.isDestroyed) return;
            setDocumentPageLayoutInCrdt(ydoc, nextLayout);
          }}
          onApplyPageLayout={(nextLayout) => {
            const ydoc = ydocRef.current;
            if (!ydoc || ydoc.isDestroyed) return;
            setPageLayoutInCrdt(ydoc, activePage.id, nextLayout);
          }}
          onResetPageLayout={() => {
            const ydoc = ydocRef.current;
            if (!ydoc || ydoc.isDestroyed) return;
            setPageLayoutInCrdt(ydoc, activePage.id, null);
          }}
        />
      ) : null}

      {/* 3-Option Edit-vs-Delete Conflict Resolution Modal (DEC-001, plan.md §5.3) */}
      {resolvingConflictPage && canRestoreTombstones ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
          onKeyDown={(e) => {
            if (e.key === 'Escape') setResolvingConflictPageId(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="conflict-modal-title"
            className="w-full max-w-[540px] rounded-[8px] border border-border-subtle bg-paper p-6 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <AlertTriangle
                className="mt-0.5 h-5 w-5 shrink-0 text-status-warning-fg"
                strokeWidth={1.5}
                aria-hidden="true"
              />
              <div className="min-w-0 flex-1">
                <h2
                  id="conflict-modal-title"
                  className="font-display text-[22px] font-medium text-ink"
                >
                  Resolve Edit-vs-Delete Conflict
                </h2>
                <p className="mt-1 text-[13px] text-ink-secondary">
                  Page <span className="font-semibold text-ink">{resolvingConflictPage.title}</span>{' '}
                  was soft-deleted while concurrent edits were made. Choose how to resolve this
                  conflict:
                </p>
              </div>
            </div>

            <div className="mt-4 rounded-[6px] border border-border-subtle bg-alabaster p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-ink-muted">
                <span>
                  Deleted:{' '}
                  {resolvingConflictPage.deletedAt
                    ? new Date(resolvingConflictPage.deletedAt).toLocaleString()
                    : 'Unknown'}
                </span>
                <span>
                  Last edited: {new Date(resolvingConflictPage.lastEditedAt).toLocaleString()}
                </span>
              </div>
              <p className="mt-2 max-h-32 overflow-y-auto whitespace-pre-wrap text-[13px] text-ink">
                {resolvingConflictPreview || '(Empty page content)'}
              </p>
            </div>

            <div className="mt-5 flex flex-col gap-2.5">
              <Button
                variant="primary"
                onClick={() => handleResolveRestorePage(resolvingConflictPage.id)}
              >
                Restore Page
              </Button>
              <Button
                variant="secondary"
                onClick={() => handleResolveRestoreAsNewPage(resolvingConflictPage.id)}
              >
                Restore as New Page
              </Button>
              <Button
                variant="secondary"
                onClick={() => void handleResolveKeepDeletedInHistory(resolvingConflictPage.id)}
              >
                Keep Deleted &amp; Save in History
              </Button>
              <Button variant="ghost" onClick={() => setResolvingConflictPageId(null)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
