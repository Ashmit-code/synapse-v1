import * as Y from 'yjs';

export type PageStatus = 'active' | 'soft_deleted';

export type PaperSize = 'A4' | 'LETTER';
export type PageOrientation = 'portrait' | 'landscape';

export interface PageMarginsMm {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface PageLayout {
  paperSize: PaperSize;
  orientation: PageOrientation;
  margins: PageMarginsMm;
}

/** Compatibility alias matching Stage 0 prototype naming */
export type PageSetup = PageLayout;

export interface PageDimensionsMm {
  widthMm: number;
  heightMm: number;
  marginTopMm: number;
  marginRightMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  contentWidthMm: number;
  contentHeightMm: number;
}

export interface PageDimensionsPx {
  widthMm: number;
  heightMm: number;
  widthPx: number;
  heightPx: number;
  marginTopPx: number;
  marginRightPx: number;
  marginBottomPx: number;
  marginLeftPx: number;
  contentWidthPx: number;
  contentHeightPx: number;
  pageGapPx: number;
}

export const MM_PER_INCH = 25.4;
export const CSS_DPI = 96;
export const CSS_PX_PER_MM = CSS_DPI / MM_PER_INCH;
export const TWIPS_PER_INCH = 1440;
export const TWIPS_PER_MM = TWIPS_PER_INCH / MM_PER_INCH;
export const PAGE_GAP_PX = 24;

export const PAPER_SIZES_MM: Record<
  PaperSize,
  { readonly width: number; readonly height: number }
> = {
  A4: { width: 210, height: 297 },
  LETTER: { width: 215.9, height: 279.4 },
};

export const DEFAULT_MARGINS_MM: PageMarginsMm = {
  top: 25.4,
  right: 25.4,
  bottom: 25.4,
  left: 25.4,
};

export const DEFAULT_PAGE_LAYOUT: PageLayout = {
  paperSize: 'A4',
  orientation: 'portrait',
  margins: { ...DEFAULT_MARGINS_MM },
};

export const DEFAULT_PAGE_SETUP: PageSetup = DEFAULT_PAGE_LAYOUT;

export function mmToPx(mm: number): number {
  if (!Number.isFinite(mm)) return 0;
  const px = mm * CSS_PX_PER_MM;
  return px === 0 ? 0 : px;
}

export function pxToMm(px: number): number {
  if (!Number.isFinite(px)) return 0;
  const mm = px / CSS_PX_PER_MM;
  return mm === 0 ? 0 : mm;
}

export function mmToTwips(mm: number): number {
  if (!Number.isFinite(mm)) return 0;
  const twips = Math.round(mm * TWIPS_PER_MM);
  return twips === 0 ? 0 : twips;
}

export function twipsToMm(twips: number): number {
  if (!Number.isFinite(twips)) return 0;
  const mm = twips / TWIPS_PER_MM;
  return mm === 0 ? 0 : mm;
}

export function normalizePaperSize(raw: unknown, fallback: PaperSize = 'A4'): PaperSize {
  if (typeof raw === 'string') {
    const upper = raw.trim().toUpperCase();
    if (upper === 'A4') return 'A4';
    if (upper === 'LETTER') return 'LETTER';
  }
  return fallback;
}

export function normalizePageOrientation(
  raw: unknown,
  fallback: PageOrientation = 'portrait',
): PageOrientation {
  if (typeof raw === 'string') {
    const lower = raw.trim().toLowerCase();
    if (lower === 'portrait') return 'portrait';
    if (lower === 'landscape') return 'landscape';
  }
  return fallback;
}

function normalizeSingleMarginMm(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  return raw <= 0 ? 0 : raw;
}

export function normalizePageMarginsMm(
  raw: unknown,
  fallback: PageMarginsMm = DEFAULT_MARGINS_MM,
): PageMarginsMm {
  const source =
    raw instanceof Y.Map
      ? {
          top: raw.get('top'),
          right: raw.get('right'),
          bottom: raw.get('bottom'),
          left: raw.get('left'),
        }
      : typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : null;

  if (!source) {
    return { ...fallback };
  }

  return {
    top: normalizeSingleMarginMm(source.top, fallback.top),
    right: normalizeSingleMarginMm(source.right, fallback.right),
    bottom: normalizeSingleMarginMm(source.bottom, fallback.bottom),
    left: normalizeSingleMarginMm(source.left, fallback.left),
  };
}

export function normalizePageLayout(
  raw: unknown,
  fallback: PageLayout = DEFAULT_PAGE_LAYOUT,
): PageLayout {
  const source =
    raw instanceof Y.Map
      ? {
          paperSize: raw.get('paperSize'),
          orientation: raw.get('orientation'),
          margins: raw.get('margins'),
        }
      : typeof raw === 'object' && raw !== null
        ? (raw as Record<string, unknown>)
        : null;

  if (!source) {
    return {
      paperSize: fallback.paperSize,
      orientation: fallback.orientation,
      margins: { ...fallback.margins },
    };
  }

  return {
    paperSize: normalizePaperSize(source.paperSize, fallback.paperSize),
    orientation: normalizePageOrientation(source.orientation, fallback.orientation),
    margins: normalizePageMarginsMm(source.margins, fallback.margins),
  };
}

export function getPageDimensionsMm(layout?: Partial<PageLayout> | null): PageDimensionsMm {
  const normalized = normalizePageLayout(layout);
  const base = PAPER_SIZES_MM[normalized.paperSize];
  const widthMm = normalized.orientation === 'portrait' ? base.width : base.height;
  const heightMm = normalized.orientation === 'portrait' ? base.height : base.width;

  const contentWidthMm =
    Math.round(Math.max(0, widthMm - normalized.margins.left - normalized.margins.right) * 1e6) /
    1e6;
  const contentHeightMm =
    Math.round(Math.max(0, heightMm - normalized.margins.top - normalized.margins.bottom) * 1e6) /
    1e6;

  return {
    widthMm,
    heightMm,
    marginTopMm: normalized.margins.top,
    marginRightMm: normalized.margins.right,
    marginBottomMm: normalized.margins.bottom,
    marginLeftMm: normalized.margins.left,
    contentWidthMm,
    contentHeightMm,
  };
}

export function computePageDimensionsPx(layout?: Partial<PageLayout> | null): PageDimensionsPx {
  const dimsMm = getPageDimensionsMm(layout);
  const widthPx = mmToPx(dimsMm.widthMm);
  const heightPx = mmToPx(dimsMm.heightMm);
  const marginTopPx = mmToPx(dimsMm.marginTopMm);
  const marginRightPx = mmToPx(dimsMm.marginRightMm);
  const marginBottomPx = mmToPx(dimsMm.marginBottomMm);
  const marginLeftPx = mmToPx(dimsMm.marginLeftMm);

  return {
    widthMm: dimsMm.widthMm,
    heightMm: dimsMm.heightMm,
    widthPx,
    heightPx,
    marginTopPx,
    marginRightPx,
    marginBottomPx,
    marginLeftPx,
    contentWidthPx: Math.max(120, widthPx - marginLeftPx - marginRightPx),
    contentHeightPx: Math.max(120, heightPx - marginTopPx - marginBottomPx),
    pageGapPx: PAGE_GAP_PX,
  };
}

export interface DocumentPageMeta {
  id: string;
  title: string;
  order: number;
  status: PageStatus;
  deletedAt: string | null;
  deletedBy: string | null;
  lastEditedAt: string;
  conflictFlaggedAt?: string | null;
  conflictResolvedAt?: string | null;
  conflictReason?: string | null;
  layout?: PageLayout | null;
}

export interface CreatePageOptions {
  layout?: Partial<PageLayout>;
}

export const HYDRATION_ORIGIN = 'synapse:hydration';
export const LOCAL_EDIT_ORIGIN = 'synapse:local';
export const RESTORE_ORIGIN = 'synapse:restore';

function generatePageId(): string {
  if (
    typeof globalThis.crypto !== 'undefined' &&
    typeof globalThis.crypto.randomUUID === 'function'
  ) {
    return globalThis.crypto.randomUUID();
  }
  return `page-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function getMetaMap(doc: Y.Doc): Y.Map<unknown> {
  return doc.getMap<unknown>('meta');
}

export function getPageOrderArray(doc: Y.Doc): Y.Array<string> {
  return doc.getArray<string>('pageOrder');
}

export function getPagesMap(doc: Y.Doc): Y.Map<Y.Map<unknown>> {
  return doc.getMap<Y.Map<unknown>>('pages');
}

export function getPageFragment(doc: Y.Doc, pageId: string): Y.XmlFragment {
  return doc.getXmlFragment(`page:${pageId}`);
}

export function getDocumentTitleFromCrdt(doc: Y.Doc): string {
  const title = getMetaMap(doc).get('title');
  return typeof title === 'string' && title.trim().length > 0 ? title : 'Untitled Document';
}

export function setDocumentTitleInCrdt(
  doc: Y.Doc,
  title: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): void {
  doc.transact(() => {
    const meta = getMetaMap(doc);
    meta.set('title', title);
    meta.set('updatedAt', new Date().toISOString());
  }, origin);
}

export function getDocumentPageLayoutFromCrdt(doc: Y.Doc): PageLayout {
  const raw = getMetaMap(doc).get('pageLayout');
  return normalizePageLayout(raw, DEFAULT_PAGE_LAYOUT);
}

export function setDocumentPageLayoutInCrdt(
  doc: Y.Doc,
  layout: Partial<PageLayout>,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): PageLayout {
  const current = getDocumentPageLayoutFromCrdt(doc);
  const next = normalizePageLayout(layout, current);
  doc.transact(() => {
    const meta = getMetaMap(doc);
    meta.set('pageLayout', next);
    meta.set('updatedAt', new Date().toISOString());
  }, origin);
  return normalizePageLayout(next);
}

export function ensureDocumentPageLayoutInCrdt(
  doc: Y.Doc,
  defaultLayout?: Partial<PageLayout>,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): PageLayout {
  const meta = getMetaMap(doc);
  const existing = meta.get('pageLayout');
  if (existing !== undefined && existing !== null) {
    return normalizePageLayout(existing, DEFAULT_PAGE_LAYOUT);
  }
  const next = normalizePageLayout(defaultLayout, DEFAULT_PAGE_LAYOUT);
  doc.transact(() => {
    meta.set('pageLayout', next);
  }, origin);
  return normalizePageLayout(next);
}

export function getPageLayoutOverrideFromCrdt(doc: Y.Doc, pageId: string): PageLayout | null {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return null;
  const rawLayout = pageMap.get('layout');
  if (rawLayout === undefined || rawLayout === null) {
    return null;
  }
  return normalizePageLayout(rawLayout, getDocumentPageLayoutFromCrdt(doc));
}

export function getPageLayoutFromCrdt(doc: Y.Doc, pageId: string): PageLayout {
  const docLayout = getDocumentPageLayoutFromCrdt(doc);
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return docLayout;
  const rawLayout = pageMap.get('layout');
  if (rawLayout === undefined || rawLayout === null) {
    return docLayout;
  }
  return normalizePageLayout(rawLayout, docLayout);
}

export function setPageLayoutInCrdt(
  doc: Y.Doc,
  pageId: string,
  layout: Partial<PageLayout> | null,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return false;

  doc.transact(() => {
    if (layout === null) {
      pageMap.delete('layout');
    } else {
      const base = getPageLayoutFromCrdt(doc, pageId);
      pageMap.set('layout', normalizePageLayout(layout, base));
    }
    pageMap.set('lastEditedAt', new Date().toISOString());
  }, origin);

  return true;
}

function syncOrderIndices(doc: Y.Doc): void {
  const pageOrder = getPageOrderArray(doc);
  const pages = getPagesMap(doc);
  const ids = pageOrder.toArray();
  ids.forEach((id, index) => {
    const pageMap = pages.get(id);
    if (pageMap) {
      pageMap.set('order', index);
    }
  });
}

function ensureInitialPageInternal(
  doc: Y.Doc,
  defaultTitle = 'Page 1',
  origin: unknown = LOCAL_EDIT_ORIGIN,
  seedDocumentPageLayout = true,
): string {
  const pageOrder = getPageOrderArray(doc);
  const pages = getPagesMap(doc);

  const existingActive = pageOrder.toArray().find((id) => {
    const pageMap = pages.get(id);
    return pageMap && pageMap.get('status') !== 'soft_deleted';
  });
  if (existingActive) {
    return existingActive;
  }

  const isBrandNewDoc = pageOrder.length === 0 && pages.size === 0;
  return createPageInternal(doc, defaultTitle, origin, {
    seedDocumentPageLayout: seedDocumentPageLayout && isBrandNewDoc,
  });
}

export function ensureInitialPage(
  doc: Y.Doc,
  defaultTitle = 'Page 1',
  origin: unknown = LOCAL_EDIT_ORIGIN,
): string {
  return ensureInitialPageInternal(doc, defaultTitle, origin, true);
}

function createPageInternal(
  doc: Y.Doc,
  title?: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
  options?: CreatePageOptions & { seedDocumentPageLayout?: boolean },
): string {
  const pageId = generatePageId();
  const now = new Date().toISOString();

  doc.transact(() => {
    const meta = getMetaMap(doc);
    if (options?.seedDocumentPageLayout && !meta.has('pageLayout')) {
      meta.set('pageLayout', normalizePageLayout(DEFAULT_PAGE_LAYOUT));
    }

    const pageOrder = getPageOrderArray(doc);
    const pages = getPagesMap(doc);
    const activeCount = pageOrder
      .toArray()
      .filter((id) => pages.get(id)?.get('status') !== 'soft_deleted').length;

    const pageMap = new Y.Map<unknown>();
    pageMap.set('id', pageId);
    pageMap.set('title', title?.trim() || `Page ${activeCount + 1}`);
    pageMap.set('order', pageOrder.length);
    pageMap.set('status', 'active');
    pageMap.set('deletedAt', null);
    pageMap.set('deletedBy', null);
    pageMap.set('lastEditedAt', now);
    if (options?.layout) {
      pageMap.set(
        'layout',
        normalizePageLayout(options.layout, getDocumentPageLayoutFromCrdt(doc)),
      );
    }

    pages.set(pageId, pageMap);
    pageOrder.push([pageId]);
    // Touch the dedicated Y.XmlFragment so it exists in the doc structure
    getPageFragment(doc, pageId);
  }, origin);

  return pageId;
}

export function createPage(
  doc: Y.Doc,
  title?: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
  options?: CreatePageOptions,
): string {
  return createPageInternal(doc, title, origin, options);
}

export function renamePage(
  doc: Y.Doc,
  pageId: string,
  title: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): void {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return;

  doc.transact(() => {
    pageMap.set('title', title.trim() || 'Untitled Page');
    pageMap.set('lastEditedAt', new Date().toISOString());
  }, origin);
}

export function touchPageEdited(
  doc: Y.Doc,
  pageId: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): void {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return;

  doc.transact(() => {
    pageMap.set('lastEditedAt', new Date().toISOString());
  }, origin);
}

export function movePage(
  doc: Y.Doc,
  pageId: string,
  direction: 'up' | 'down',
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pageOrder = getPageOrderArray(doc);
  const pages = getPagesMap(doc);
  const allIds = pageOrder.toArray();
  const activeIds = allIds.filter((id) => pages.get(id)?.get('status') !== 'soft_deleted');

  const activeIdx = activeIds.indexOf(pageId);
  if (activeIdx === -1) return false;

  const swapActiveIdx = direction === 'up' ? activeIdx - 1 : activeIdx + 1;
  if (swapActiveIdx < 0 || swapActiveIdx >= activeIds.length) return false;

  const targetId = activeIds[swapActiveIdx]!;
  const fromAllIdx = allIds.indexOf(pageId);
  const toAllIdx = allIds.indexOf(targetId);
  if (fromAllIdx === -1 || toAllIdx === -1) return false;

  doc.transact(() => {
    const nextOrder = [...allIds];
    nextOrder[fromAllIdx] = targetId;
    nextOrder[toAllIdx] = pageId;
    pageOrder.delete(0, pageOrder.length);
    pageOrder.insert(0, nextOrder);
    syncOrderIndices(doc);
  }, origin);

  return true;
}

/**
 * DEC-001: Never hard-delete a page from Yjs on user delete.
 * Marks status='soft_deleted' with tombstone metadata so concurrent offline edits remain recoverable.
 */
export function softDeletePage(
  doc: Y.Doc,
  pageId: string,
  deletedBy: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pages = getPagesMap(doc);
  const pageOrder = getPageOrderArray(doc);
  const pageMap = pages.get(pageId);
  if (!pageMap) return false;

  const activeIds = pageOrder
    .toArray()
    .filter((id) => pages.get(id)?.get('status') !== 'soft_deleted');

  // Guard: keep at least one active page in the document
  if (activeIds.length <= 1 && activeIds.includes(pageId)) {
    return false;
  }

  doc.transact(() => {
    pageMap.set('status', 'soft_deleted');
    pageMap.set('deletedAt', new Date().toISOString());
    pageMap.set('deletedBy', deletedBy);
  }, origin);

  return true;
}

export function restorePage(
  doc: Y.Doc,
  pageId: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pages = getPagesMap(doc);
  const pageOrder = getPageOrderArray(doc);
  const pageMap = pages.get(pageId);
  if (!pageMap) return false;

  const now = new Date().toISOString();
  doc.transact(() => {
    pageMap.set('status', 'active');
    pageMap.set('deletedAt', null);
    pageMap.set('deletedBy', null);
    pageMap.set('conflictFlaggedAt', null);
    pageMap.set('conflictReason', null);
    pageMap.set('conflictResolvedAt', now);
    pageMap.set('lastEditedAt', now);
    if (!pageOrder.toArray().includes(pageId)) {
      pageOrder.push([pageId]);
    }
    syncOrderIndices(doc);
  }, origin);

  return true;
}

export function flagPageEditDeleteConflict(
  doc: Y.Doc,
  pageId: string,
  reason = 'Edited offline while deleted by another collaborator.',
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return false;

  const now = new Date().toISOString();
  doc.transact(() => {
    pageMap.set('conflictFlaggedAt', now);
    pageMap.set('conflictReason', reason);
    pageMap.set('conflictResolvedAt', null);
  }, origin);

  return true;
}

export function clearPageEditDeleteConflict(
  doc: Y.Doc,
  pageId: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): boolean {
  const pageMap = getPagesMap(doc).get(pageId);
  if (!pageMap) return false;

  const now = new Date().toISOString();
  doc.transact(() => {
    pageMap.set('conflictFlaggedAt', null);
    pageMap.set('conflictReason', null);
    pageMap.set('conflictResolvedAt', now);
  }, origin);

  return true;
}

function cloneXmlNode(node: Y.XmlElement | Y.XmlText): Y.XmlElement | Y.XmlText {
  if (node instanceof Y.XmlText) {
    const clonedText = new Y.XmlText();
    const delta = node.toDelta() as Array<{
      insert: string | Record<string, unknown>;
      attributes?: Record<string, unknown>;
    }>;
    if (delta.length > 0) {
      clonedText.applyDelta(delta);
    }
    return clonedText;
  }

  const clonedEl = new Y.XmlElement(node.nodeName);
  const attrs = node.getAttributes();
  for (const [key, val] of Object.entries(attrs)) {
    if (val !== undefined) {
      clonedEl.setAttribute(key, val);
    }
  }
  const childClones: Array<Y.XmlElement | Y.XmlText> = [];
  for (const child of node.toArray()) {
    if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
      childClones.push(cloneXmlNode(child));
    }
  }
  if (childClones.length > 0) {
    clonedEl.insert(0, childClones);
  }
  return clonedEl;
}

export function restorePageAsNew(
  doc: Y.Doc,
  sourcePageId: string,
  newTitle?: string,
  origin: unknown = LOCAL_EDIT_ORIGIN,
): string | null {
  const pages = getPagesMap(doc);
  const sourceMap = pages.get(sourcePageId);
  if (!sourceMap) return null;

  const rawTitle = sourceMap.get('title');
  const baseTitle =
    typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle.trim() : 'Untitled Page';
  const targetTitle = newTitle?.trim() || `${baseTitle} (Recovered)`;
  const newPageId = generatePageId();
  const now = new Date().toISOString();

  doc.transact(() => {
    const pageOrder = getPageOrderArray(doc);
    const pageMap = new Y.Map<unknown>();
    pageMap.set('id', newPageId);
    pageMap.set('title', targetTitle);
    pageMap.set('order', pageOrder.length);
    pageMap.set('status', 'active');
    pageMap.set('deletedAt', null);
    pageMap.set('deletedBy', null);
    pageMap.set('lastEditedAt', now);
    const sourceLayout = sourceMap.get('layout');
    if (sourceLayout !== undefined && sourceLayout !== null) {
      pageMap.set('layout', normalizePageLayout(sourceLayout, getDocumentPageLayoutFromCrdt(doc)));
    }

    pages.set(newPageId, pageMap);
    pageOrder.push([newPageId]);

    const sourceFragment = getPageFragment(doc, sourcePageId);
    const targetFragment = getPageFragment(doc, newPageId);
    const clonedChildren: Array<Y.XmlElement | Y.XmlText> = [];
    for (const child of sourceFragment.toArray()) {
      if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
        clonedChildren.push(cloneXmlNode(child));
      }
    }
    if (clonedChildren.length > 0) {
      targetFragment.insert(0, clonedChildren);
    }

    // Clear conflict on the original soft-deleted page while preserving its tombstone
    sourceMap.set('conflictFlaggedAt', null);
    sourceMap.set('conflictReason', null);
    sourceMap.set('conflictResolvedAt', now);
  }, origin);

  return newPageId;
}

export function detectEditDeleteConflicts(
  doc: Y.Doc,
  locallyEditedPageIds?: Iterable<string>,
): DocumentPageMeta[] {
  const localSet = locallyEditedPageIds ? new Set(locallyEditedPageIds) : new Set<string>();
  return listPagesSnapshot(doc).filter((page) => {
    if (page.status !== 'soft_deleted') return false;
    if (localSet.has(page.id)) return true;

    const flaggedAt = page.conflictFlaggedAt ?? null;
    const resolvedAt = page.conflictResolvedAt ?? null;
    if (flaggedAt && (!resolvedAt || flaggedAt > resolvedAt)) {
      return true;
    }

    if (page.deletedAt && page.lastEditedAt > page.deletedAt) {
      if (!resolvedAt || page.lastEditedAt > resolvedAt) {
        return true;
      }
    }

    return false;
  });
}

export function isStateVectorCovered(doc: Y.Doc, ackedStateVector: number[] | Uint8Array): boolean {
  const localSv = Y.decodeStateVector(Y.encodeStateVector(doc));
  const ackSv = Y.decodeStateVector(
    ackedStateVector instanceof Uint8Array ? ackedStateVector : new Uint8Array(ackedStateVector),
  );
  for (const [clientId, localClock] of localSv.entries()) {
    const ackClock = ackSv.get(clientId) ?? 0;
    if (localClock > ackClock) {
      return false;
    }
  }
  return true;
}

export function extractPagePlainText(doc: Y.Doc, pageId: string): string {
  const fragment = getPageFragment(doc, pageId);
  const parts: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText) => {
    if (node instanceof Y.XmlText) {
      const text = String(node.toString());
      if (text) parts.push(text);
      return;
    }
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText || child instanceof Y.XmlElement) {
        walk(child);
      }
    }
    if (node instanceof Y.XmlElement) {
      parts.push('\n');
    }
  };
  walk(fragment);
  return parts
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function listPagesSnapshot(doc: Y.Doc): DocumentPageMeta[] {
  const pageOrder = getPageOrderArray(doc);
  const pages = getPagesMap(doc);
  const docLayout = getDocumentPageLayoutFromCrdt(doc);
  const seen = new Set<string>();
  const result: DocumentPageMeta[] = [];

  const readPage = (id: string, fallbackOrder: number): DocumentPageMeta | null => {
    const pageMap = pages.get(id);
    if (!pageMap) return null;
    const rawStatus = pageMap.get('status');
    const status: PageStatus = rawStatus === 'soft_deleted' ? 'soft_deleted' : 'active';
    const rawOrder = pageMap.get('order');
    const rawTitle = pageMap.get('title');
    const rawDeletedAt = pageMap.get('deletedAt');
    const rawDeletedBy = pageMap.get('deletedBy');
    const rawLastEditedAt = pageMap.get('lastEditedAt');
    const rawConflictFlaggedAt = pageMap.get('conflictFlaggedAt');
    const rawConflictResolvedAt = pageMap.get('conflictResolvedAt');
    const rawConflictReason = pageMap.get('conflictReason');
    const rawLayout = pageMap.get('layout');

    return {
      id,
      title:
        typeof rawTitle === 'string' && rawTitle.trim().length > 0 ? rawTitle : 'Untitled Page',
      order: typeof rawOrder === 'number' ? rawOrder : fallbackOrder,
      status,
      deletedAt: typeof rawDeletedAt === 'string' ? rawDeletedAt : null,
      deletedBy: typeof rawDeletedBy === 'string' ? rawDeletedBy : null,
      lastEditedAt:
        typeof rawLastEditedAt === 'string' ? rawLastEditedAt : new Date(0).toISOString(),
      conflictFlaggedAt: typeof rawConflictFlaggedAt === 'string' ? rawConflictFlaggedAt : null,
      conflictResolvedAt: typeof rawConflictResolvedAt === 'string' ? rawConflictResolvedAt : null,
      conflictReason: typeof rawConflictReason === 'string' ? rawConflictReason : null,
      layout:
        rawLayout !== undefined && rawLayout !== null
          ? normalizePageLayout(rawLayout, docLayout)
          : null,
    };
  };

  pageOrder.toArray().forEach((id, idx) => {
    if (seen.has(id)) return;
    seen.add(id);
    const meta = readPage(id, idx);
    if (meta) result.push(meta);
  });

  // Include any pages present in Y.Map even if concurrent pageOrder sync hasn't added them yet
  pages.forEach((_val, id) => {
    if (seen.has(id)) return;
    seen.add(id);
    const meta = readPage(id, result.length);
    if (meta) result.push(meta);
  });

  return result;
}

function cloneMetaValue(val: unknown): unknown {
  if (val instanceof Y.AbstractType) {
    return val.toJSON();
  }
  if (typeof val === 'object' && val !== null) {
    if (typeof globalThis.structuredClone === 'function') {
      return globalThis.structuredClone(val);
    }
    return JSON.parse(JSON.stringify(val)) as unknown;
  }
  return val;
}

/**
 * Restores a live collaborative document Y.Doc to the exact state encoded in `targetSnapshot`
 * using forward CRDT mutations (never wiping client IDs or breaking live Yjs sync).
 */
export function restoreDocumentFromSnapshot(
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
      const targetMeta = getMetaMap(targetDoc);
      const liveMeta = getMetaMap(liveDoc);

      // Prune stale meta keys that are absent from the target snapshot
      for (const existingKey of Array.from(liveMeta.keys())) {
        if (
          existingKey !== 'title' &&
          existingKey !== 'updatedAt' &&
          !targetMeta.has(existingKey)
        ) {
          liveMeta.delete(existingKey);
        }
      }

      const targetTitle = getDocumentTitleFromCrdt(targetDoc);
      liveMeta.set('title', targetTitle);
      liveMeta.set('updatedAt', new Date().toISOString());
      // Copy any other meta keys from targetMeta
      targetMeta.forEach((val, key) => {
        if (key !== 'updatedAt' && key !== 'title') {
          liveMeta.set(key, cloneMetaValue(val));
        }
      });

      const targetOrder = getPageOrderArray(targetDoc).toArray();
      const liveOrder = getPageOrderArray(liveDoc);
      if (liveOrder.length > 0) {
        liveOrder.delete(0, liveOrder.length);
      }
      if (targetOrder.length > 0) {
        liveOrder.insert(0, targetOrder);
      }

      const targetPages = getPagesMap(targetDoc);
      const livePages = getPagesMap(liveDoc);

      // Remove pages not in target snapshot and clear their fragments
      const existingPageIds = Array.from(livePages.keys());
      for (const pageId of existingPageIds) {
        if (!targetPages.has(pageId)) {
          livePages.delete(pageId);
          const frag = getPageFragment(liveDoc, pageId);
          if (frag.length > 0) {
            frag.delete(0, frag.length);
          }
        }
      }

      // Sync each target page metadata & Y.XmlFragment content
      targetPages.forEach((targetPageMap, pageId) => {
        let livePageMap = livePages.get(pageId);
        if (!(livePageMap instanceof Y.Map)) {
          livePageMap = new Y.Map<unknown>();
          livePages.set(pageId, livePageMap);
        }

        for (const existingKey of Array.from(livePageMap.keys())) {
          if (!targetPageMap.has(existingKey)) {
            livePageMap.delete(existingKey);
          }
        }
        targetPageMap.forEach((value, key) => {
          livePageMap!.set(key, cloneMetaValue(value));
        });

        const targetFragment = getPageFragment(targetDoc, pageId);
        const liveFragment = getPageFragment(liveDoc, pageId);
        if (liveFragment.length > 0) {
          liveFragment.delete(0, liveFragment.length);
        }
        const clonedChildren: Array<Y.XmlElement | Y.XmlText> = [];
        for (const child of targetFragment.toArray()) {
          if (child instanceof Y.XmlElement || child instanceof Y.XmlText) {
            clonedChildren.push(cloneXmlNode(child));
          }
        }
        if (clonedChildren.length > 0) {
          liveFragment.insert(0, clonedChildren);
        }
      });

      ensureInitialPageInternal(liveDoc, 'Page 1', origin, false);
    }, origin);
  } finally {
    targetDoc.destroy();
  }
}
