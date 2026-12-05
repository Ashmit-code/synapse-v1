import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import {
  clearPageEditDeleteConflict,
  computePageDimensionsPx,
  createPage,
  DEFAULT_MARGINS_MM,
  DEFAULT_PAGE_LAYOUT,
  detectEditDeleteConflicts,
  ensureDocumentPageLayoutInCrdt,
  ensureInitialPage,
  extractPagePlainText,
  flagPageEditDeleteConflict,
  getDocumentPageLayoutFromCrdt,
  getDocumentTitleFromCrdt,
  getMetaMap,
  getPageDimensionsMm,
  getPageFragment,
  getPageLayoutFromCrdt,
  getPageLayoutOverrideFromCrdt,
  getPagesMap,
  isStateVectorCovered,
  listPagesSnapshot,
  mmToPx,
  mmToTwips,
  movePage,
  normalizePageLayout,
  normalizePageMarginsMm,
  normalizePageOrientation,
  normalizePaperSize,
  PAPER_SIZES_MM,
  parseCheckPersisted,
  parseServerPersistedAck,
  pxToMm,
  renamePage,
  restoreDocumentFromSnapshot,
  restorePage,
  restorePageAsNew,
  RESTORE_ORIGIN,
  setDocumentPageLayoutInCrdt,
  setDocumentTitleInCrdt,
  setPageLayoutInCrdt,
  softDeletePage,
  twipsToMm,
  type PageLayout,
  type PageMarginsMm,
  type PageOrientation,
  type PaperSize,
} from './index.js';

describe('Multi-Page Document CRDT Model (DEC-001)', () => {
  it('initializes first active page and document title', () => {
    const doc = new Y.Doc();
    setDocumentTitleInCrdt(doc, 'Architecture Spec');
    const firstId = ensureInitialPage(doc, 'Introduction');

    expect(getDocumentTitleFromCrdt(doc)).toBe('Architecture Spec');
    const pages = listPagesSnapshot(doc);
    expect(pages).toHaveLength(1);
    expect(pages[0]?.id).toBe(firstId);
    expect(pages[0]?.title).toBe('Introduction');
    expect(pages[0]?.status).toBe('active');
    expect(getPageFragment(doc, firstId)).toBeInstanceOf(Y.XmlFragment);
  });

  it('creates, renames, and reorders pages with stable pageIds', () => {
    const doc = new Y.Doc();
    const p1 = ensureInitialPage(doc, 'Page 1');
    const p2 = createPage(doc, 'Page 2');
    const p3 = createPage(doc, 'Page 3');

    renamePage(doc, p2, 'Design Notes');
    expect(movePage(doc, p3, 'up')).toBe(true);
    expect(movePage(doc, p1, 'up')).toBe(false); // already first

    const pages = listPagesSnapshot(doc);
    expect(pages.map((p) => [p.id, p.title])).toEqual([
      [p1, 'Page 1'],
      [p3, 'Page 3'],
      [p2, 'Design Notes'],
    ]);
  });

  it('soft-deletes pages as tombstones without deleting Y.XmlFragment content and allows restore', () => {
    const doc = new Y.Doc();
    const p1 = ensureInitialPage(doc, 'Overview');
    const p2 = createPage(doc, 'Appendix');

    const frag2 = getPageFragment(doc, p2);
    const pNode = new Y.XmlElement('paragraph');
    pNode.insert(0, [new Y.XmlText('Preserved appendix content')]);
    frag2.insert(0, [pNode]);

    // Cannot soft-delete when only 1 active page would remain? Here 2 active pages exist, so deleting p2 succeeds:
    expect(softDeletePage(doc, p2, 'user-1')).toBe(true);
    // Cannot soft-delete the last remaining active page
    expect(softDeletePage(doc, p1, 'user-1')).toBe(false);

    const afterDelete = listPagesSnapshot(doc);
    const deletedMeta = afterDelete.find((p) => p.id === p2);
    expect(deletedMeta?.status).toBe('soft_deleted');
    expect(deletedMeta?.deletedBy).toBe('user-1');
    expect(deletedMeta?.deletedAt).toBeTruthy();
    // Content is still intact in Yjs
    expect(getPageFragment(doc, p2).toString()).toContain('Preserved appendix content');

    // Restore tombstone
    expect(restorePage(doc, p2)).toBe(true);
    const afterRestore = listPagesSnapshot(doc);
    const restoredMeta = afterRestore.find((p) => p.id === p2);
    expect(restoredMeta?.status).toBe('active');
    expect(restoredMeta?.deletedAt).toBeNull();
    expect(getPageFragment(doc, p2).toString()).toContain('Preserved appendix content');
  });

  it('preserves concurrent edit-vs-delete content when two Y.Docs merge', () => {
    const docA = new Y.Doc();
    ensureInitialPage(docA, 'Main');
    const p2 = createPage(docA, 'Draft');

    const docB = new Y.Doc();
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    // User A edits p2 offline
    const fragA = getPageFragment(docA, p2);
    const el = new Y.XmlElement('paragraph');
    el.insert(0, [new Y.XmlText('Offline important edit')]);
    fragA.insert(0, [el]);

    // User B soft-deletes p2 online
    softDeletePage(docB, p2, 'owner-b');

    // Merge updates
    Y.applyUpdate(docA, Y.encodeStateAsUpdate(docB));
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));

    const metaB = listPagesSnapshot(docB).find((p) => p.id === p2);
    expect(metaB?.status).toBe('soft_deleted');
    expect(getPageFragment(docB, p2).toString()).toContain('Offline important edit');
  });

  it('detects edit-vs-delete conflicts and supports all 3 resolution paths', () => {
    const doc = new Y.Doc();
    ensureInitialPage(doc, 'Main');
    const p2 = createPage(doc, 'Notes');
    const frag = getPageFragment(doc, p2);
    const el = new Y.XmlElement('paragraph');
    el.setAttribute('data-test', 'preserved');
    el.insert(0, [new Y.XmlText('Recovered offline text')]);
    frag.insert(0, [el]);

    softDeletePage(doc, p2, 'owner-1');

    // Detect via locallyEditedPageIds
    expect(detectEditDeleteConflicts(doc, [p2]).map((p) => p.id)).toEqual([p2]);

    // Flag in CRDT so Owner sees it too
    flagPageEditDeleteConflict(doc, p2, 'Edited offline while deleted');
    expect(detectEditDeleteConflicts(doc).map((p) => p.id)).toEqual([p2]);
    expect(extractPagePlainText(doc, p2)).toBe('Recovered offline text');

    // Resolution 1: Restore as New Page
    const newPageId = restorePageAsNew(doc, p2);
    expect(newPageId).toBeTruthy();
    expect(detectEditDeleteConflicts(doc)).toHaveLength(0);
    expect(extractPagePlainText(doc, newPageId!)).toBe('Recovered offline text');
    const originalAfterNew = listPagesSnapshot(doc).find((p) => p.id === p2);
    expect(originalAfterNew?.status).toBe('soft_deleted');

    // Resolution 2: Keep Deleted & Save in History (clearPageEditDeleteConflict)
    flagPageEditDeleteConflict(doc, p2, 'Another edit');
    expect(detectEditDeleteConflicts(doc)).toHaveLength(1);
    clearPageEditDeleteConflict(doc, p2);
    expect(detectEditDeleteConflicts(doc)).toHaveLength(0);
    expect(listPagesSnapshot(doc).find((p) => p.id === p2)?.status).toBe('soft_deleted');

    // Resolution 3: Restore Page
    flagPageEditDeleteConflict(doc, p2, 'Restore me');
    restorePage(doc, p2);
    expect(detectEditDeleteConflicts(doc)).toHaveLength(0);
    expect(listPagesSnapshot(doc).find((p) => p.id === p2)?.status).toBe('active');
  });

  it('parses valid server_persisted stateless ack payloads and rejects malformed ones', () => {
    const valid = JSON.stringify({
      type: 'server_persisted',
      documentId: 'doc-123',
      sequenceId: 42,
      stateVector: [1, 2, 3],
      persistedAt: '2026-11-28T00:00:00.000Z',
    });
    const parsed = parseServerPersistedAck(valid);
    expect(parsed?.sequenceId).toBe(42);
    expect(parsed?.stateVector).toEqual([1, 2, 3]);

    expect(parseServerPersistedAck('not json')).toBeNull();
    expect(parseServerPersistedAck(JSON.stringify({ type: 'other' }))).toBeNull();
  });

  it('checks state vector coverage accurately across local edits and acks', () => {
    const docA = new Y.Doc();
    ensureInitialPage(docA, 'Page 1');
    const sv1 = Y.encodeStateVector(docA);
    expect(isStateVectorCovered(docA, sv1)).toBe(true);

    // Local edit advances clock -> no longer covered by sv1
    createPage(docA, 'Page 2');
    expect(isStateVectorCovered(docA, sv1)).toBe(false);

    // Ack after second edit covers docA again
    const sv2 = Y.encodeStateVector(docA);
    expect(isStateVectorCovered(docA, sv2)).toBe(true);

    // Remote doc with extra edits still covers docA
    const docB = new Y.Doc();
    Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
    createPage(docB, 'Page 3');
    expect(isStateVectorCovered(docA, Y.encodeStateVector(docB))).toBe(true);
  });

  it('parses valid check_persisted stateless payloads and rejects malformed ones', () => {
    const valid = JSON.stringify({ type: 'check_persisted', documentId: 'doc-123' });
    expect(parseCheckPersisted(valid)).toEqual({ type: 'check_persisted', documentId: 'doc-123' });
    expect(parseCheckPersisted('bad')).toBeNull();
    expect(parseCheckPersisted(JSON.stringify({ type: 'check_persisted' }))).toBeNull();
  });

  it('restores a live collaborative document from an immutable snapshot and propagates delta to peers', () => {
    const liveDoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    liveDoc.on('update', (update) => {
      Y.applyUpdate(peerDoc, update);
    });

    setDocumentTitleInCrdt(liveDoc, 'Draft v1');
    const p1 = ensureInitialPage(liveDoc, 'Intro');
    const frag1 = getPageFragment(liveDoc, p1);
    const para1 = new Y.XmlElement('paragraph');
    para1.insert(0, [new Y.XmlText('Original v1 text')]);
    frag1.insert(0, [para1]);

    const v1Snapshot = Y.encodeStateAsUpdate(liveDoc);

    // Mutate to v2: rename title, change page 1 text, add page 2
    setDocumentTitleInCrdt(liveDoc, 'Draft v2');
    frag1.delete(0, frag1.length);
    const para2 = new Y.XmlElement('paragraph');
    para2.insert(0, [new Y.XmlText('Modified v2 text')]);
    frag1.insert(0, [para2]);
    const p2 = createPage(liveDoc, 'Extra Page');
    expect(listPagesSnapshot(liveDoc)).toHaveLength(2);
    expect(listPagesSnapshot(peerDoc)).toHaveLength(2);

    let sawRestoreOrigin = false;
    liveDoc.on('update', (_u, origin) => {
      if (origin === RESTORE_ORIGIN) sawRestoreOrigin = true;
    });

    restoreDocumentFromSnapshot(liveDoc, v1Snapshot);
    expect(sawRestoreOrigin).toBe(true);

    expect(getDocumentTitleFromCrdt(liveDoc)).toBe('Draft v1');
    expect(getDocumentTitleFromCrdt(peerDoc)).toBe('Draft v1');

    const pagesAfter = listPagesSnapshot(liveDoc);
    expect(pagesAfter.map((p) => p.id)).toEqual([p1]);
    expect(pagesAfter.find((p) => p.id === p2)).toBeUndefined();
    expect(extractPagePlainText(liveDoc, p1)).toBe('Original v1 text');
    expect(extractPagePlainText(peerDoc, p1)).toBe('Original v1 text');
  });

  it('prunes stale meta keys when restoring a snapshot that lacks them', () => {
    const liveDoc = new Y.Doc();
    const peerDoc = new Y.Doc();
    liveDoc.on('update', (update) => {
      Y.applyUpdate(peerDoc, update);
    });

    setDocumentTitleInCrdt(liveDoc, 'Legacy v1');
    const p1 = ensureInitialPage(liveDoc, 'Page 1');
    // Simulate a pre-layout snapshot by deleting pageLayout before encoding v1
    getMetaMap(liveDoc).delete('pageLayout');
    const legacySnapshot = Y.encodeStateAsUpdate(liveDoc);

    // Later edits add pageLayout, custom meta keys, and a per-page layout override
    setDocumentPageLayoutInCrdt(liveDoc, {
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    });
    setPageLayoutInCrdt(liveDoc, p1, { orientation: 'portrait' });
    getMetaMap(liveDoc).set('staleFlag', true);
    getMetaMap(liveDoc).set('staleSummary', 'Should be pruned');

    expect(getMetaMap(liveDoc).has('staleFlag')).toBe(true);
    expect(getMetaMap(liveDoc).has('pageLayout')).toBe(true);

    restoreDocumentFromSnapshot(liveDoc, legacySnapshot);

    // Stale meta keys & pageLayout absent in snapshot must be pruned on both live and peer docs
    expect(getMetaMap(liveDoc).has('staleFlag')).toBe(false);
    expect(getMetaMap(liveDoc).has('staleSummary')).toBe(false);
    expect(getMetaMap(liveDoc).has('pageLayout')).toBe(false);
    expect(getMetaMap(peerDoc).has('staleFlag')).toBe(false);
    expect(getMetaMap(peerDoc).has('staleSummary')).toBe(false);
    expect(getMetaMap(peerDoc).has('pageLayout')).toBe(false);
    expect(getPageLayoutOverrideFromCrdt(liveDoc, p1)).toBeNull();
    expect(getDocumentPageLayoutFromCrdt(liveDoc)).toEqual(DEFAULT_PAGE_LAYOUT);

    // Restoring an empty-pages snapshot that lacks pageLayout also must not inject pageLayout
    const bareDoc = new Y.Doc();
    setDocumentTitleInCrdt(bareDoc, 'Bare v0');
    const bareSnapshot = Y.encodeStateAsUpdate(bareDoc);
    bareDoc.destroy();

    setDocumentPageLayoutInCrdt(liveDoc, { paperSize: 'LETTER' });
    getMetaMap(liveDoc).set('anotherStaleKey', 42);
    restoreDocumentFromSnapshot(liveDoc, bareSnapshot);

    expect(getDocumentTitleFromCrdt(liveDoc)).toBe('Bare v0');
    expect(getMetaMap(liveDoc).has('anotherStaleKey')).toBe(false);
    expect(getMetaMap(liveDoc).has('pageLayout')).toBe(false);
    expect(listPagesSnapshot(liveDoc)).toHaveLength(1);
  });

  it('preserves snapshot pageLayout while still pruning unrelated stale meta keys', () => {
    const liveDoc = new Y.Doc();
    setDocumentTitleInCrdt(liveDoc, 'Letter Doc');
    ensureInitialPage(liveDoc, 'Page 1');
    setDocumentPageLayoutInCrdt(liveDoc, {
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 20, right: 15, bottom: 20, left: 15 },
    });
    const letterSnapshot = Y.encodeStateAsUpdate(liveDoc);

    // Mutate to A4 and add stale meta key
    setDocumentPageLayoutInCrdt(liveDoc, {
      paperSize: 'A4',
      orientation: 'portrait',
      margins: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
    });
    getMetaMap(liveDoc).set('temporaryBanner', 'dismiss');

    restoreDocumentFromSnapshot(liveDoc, letterSnapshot);

    expect(getMetaMap(liveDoc).has('temporaryBanner')).toBe(false);
    expect(getDocumentPageLayoutFromCrdt(liveDoc)).toEqual({
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 20, right: 15, bottom: 20, left: 15 },
    });
  });
});

describe('Physical Page Geometry, Conversions & Layout CRDT Helpers (Stage 1)', () => {
  it('defines canonical A4 and Letter dimensions, default margins, and unit conversions', () => {
    expect(PAPER_SIZES_MM.A4).toEqual({ width: 210, height: 297 });
    expect(PAPER_SIZES_MM.LETTER).toEqual({ width: 215.9, height: 279.4 });
    expect(DEFAULT_MARGINS_MM).toEqual({ top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 });
    expect(DEFAULT_PAGE_LAYOUT).toEqual({
      paperSize: 'A4',
      orientation: 'portrait',
      margins: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
    });

    // CSS reference pixels (96 DPI, 25.4 mm = 1 inch)
    expect(mmToPx(25.4)).toBeCloseTo(96, 10);
    expect(mmToPx(210)).toBeCloseTo(793.700787, 5);
    expect(mmToPx(297)).toBeCloseTo(1122.519685, 5);
    expect(pxToMm(96)).toBeCloseTo(25.4, 10);
    expect(pxToMm(mmToPx(215.9))).toBeCloseTo(215.9, 10);

    // OOXML twips (1440 twips = 1 inch = 25.4 mm)
    expect(mmToTwips(25.4)).toBe(1440);
    expect(mmToTwips(12.7)).toBe(720);
    expect(mmToTwips(215.9)).toBe(12240);
    expect(mmToTwips(279.4)).toBe(15840);
    expect(mmToTwips(210)).toBe(11906);
    expect(mmToTwips(297)).toBe(16838);

    expect(twipsToMm(1440)).toBeCloseTo(25.4, 10);
    expect(twipsToMm(12240)).toBeCloseTo(215.9, 10);
    expect(twipsToMm(15840)).toBeCloseTo(279.4, 10);
    expect(twipsToMm(mmToTwips(210))).toBeCloseTo(210, 1);

    // Boundary & non-finite safety
    expect(mmToPx(0)).toBe(0);
    expect(mmToPx(-0)).toBe(0);
    expect(pxToMm(Number.NaN)).toBe(0);
    expect(mmToTwips(-0)).toBe(0);
    expect(mmToTwips(Number.POSITIVE_INFINITY)).toBe(0);
    expect(twipsToMm(Number.NaN)).toBe(0);
  });

  it('computes mm and px dimensions for A4 portrait/landscape, Letter, and custom margins', () => {
    const a4Portrait = getPageDimensionsMm();
    expect(a4Portrait).toEqual({
      widthMm: 210,
      heightMm: 297,
      marginTopMm: 25.4,
      marginRightMm: 25.4,
      marginBottomMm: 25.4,
      marginLeftMm: 25.4,
      contentWidthMm: 210 - 50.8,
      contentHeightMm: 297 - 50.8,
    });

    const a4Landscape = getPageDimensionsMm({
      paperSize: 'A4',
      orientation: 'landscape',
      margins: { top: 12.7, right: 15, bottom: 12.7, left: 20 },
    });
    expect(a4Landscape.widthMm).toBe(297);
    expect(a4Landscape.heightMm).toBe(210);
    expect(a4Landscape.contentWidthMm).toBeCloseTo(262, 10);
    expect(a4Landscape.contentHeightMm).toBeCloseTo(184.6, 10);

    const letterPortraitPx = computePageDimensionsPx({
      paperSize: 'LETTER',
      orientation: 'portrait',
      margins: { top: 10, right: 15, bottom: 20, left: 25 },
    });
    expect(letterPortraitPx.widthMm).toBe(215.9);
    expect(letterPortraitPx.heightMm).toBe(279.4);
    expect(letterPortraitPx.widthPx).toBeCloseTo(816, 4);
    expect(letterPortraitPx.heightPx).toBeCloseTo(1056, 4);
    expect(letterPortraitPx.marginTopPx).toBeCloseTo(mmToPx(10), 10);
    expect(letterPortraitPx.marginRightPx).toBeCloseTo(mmToPx(15), 10);
    expect(letterPortraitPx.marginBottomPx).toBeCloseTo(mmToPx(20), 10);
    expect(letterPortraitPx.marginLeftPx).toBeCloseTo(mmToPx(25), 10);
    expect(letterPortraitPx.contentWidthPx).toBeCloseTo(mmToPx(215.9 - 40), 10);
    expect(letterPortraitPx.contentHeightPx).toBeCloseTo(mmToPx(279.4 - 30), 10);

    const letterLandscape = getPageDimensionsMm({
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 0, right: 0, bottom: 0, left: 0 },
    });
    expect(letterLandscape.widthMm).toBe(279.4);
    expect(letterLandscape.heightMm).toBe(215.9);
    expect(letterLandscape.contentWidthMm).toBe(279.4);
    expect(letterLandscape.contentHeightMm).toBe(215.9);
  });

  it('normalizes paper sizes, orientations, margins, and Y.Map inputs defensively', () => {
    const sizeA4: PaperSize = normalizePaperSize('a4');
    const sizeLetter: PaperSize = normalizePaperSize('Letter');
    const orient: PageOrientation = normalizePageOrientation('LANDSCAPE');
    expect(sizeA4).toBe('A4');
    expect(sizeLetter).toBe('LETTER');
    expect(orient).toBe('landscape');
    expect(normalizePaperSize('unknown', 'LETTER')).toBe('LETTER');
    expect(normalizePageOrientation(123, 'portrait')).toBe('portrait');

    const margins: PageMarginsMm = normalizePageMarginsMm({
      top: -5,
      right: Number.NaN,
      bottom: 0,
      left: 18,
    });
    expect(margins).toEqual({
      top: 0,
      right: 25.4,
      bottom: 0,
      left: 18,
    });

    // Supports reading from Y.Map if an external writer stored a nested Y.Map
    const ydoc = new Y.Doc();
    const yLayout = new Y.Map<unknown>();
    const yMargins = new Y.Map<unknown>();
    yMargins.set('top', 10);
    yMargins.set('left', 12);
    yLayout.set('paperSize', 'Letter');
    yLayout.set('orientation', 'landscape');
    yLayout.set('margins', yMargins);
    ydoc.getMap('meta').set('pageLayout', yLayout);

    const parsed: PageLayout = normalizePageLayout(ydoc.getMap('meta').get('pageLayout'));
    expect(parsed).toEqual({
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 10, right: 25.4, bottom: 25.4, left: 12 },
    });
  });

  it('seeds default A4 portrait pageLayout for new documents and supports document/page CRDT helpers', () => {
    const doc = new Y.Doc();
    const p1 = ensureInitialPage(doc, 'Page 1');

    // New document gets canonical A4 portrait in meta.get('pageLayout')
    expect(getMetaMap(doc).get('pageLayout')).toEqual({
      paperSize: 'A4',
      orientation: 'portrait',
      margins: { top: 25.4, right: 25.4, bottom: 25.4, left: 25.4 },
    });
    expect(getDocumentPageLayoutFromCrdt(doc)).toEqual(DEFAULT_PAGE_LAYOUT);
    // Page 1 inherits document layout without a redundant per-page override
    expect(getPagesMap(doc).get(p1)?.get('layout')).toBeUndefined();
    expect(getPageLayoutOverrideFromCrdt(doc, p1)).toBeNull();
    expect(getPageLayoutFromCrdt(doc, p1)).toEqual(DEFAULT_PAGE_LAYOUT);

    // Update document-level pageLayout
    const updatedDocLayout = setDocumentPageLayoutInCrdt(doc, {
      paperSize: 'LETTER',
      margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    });
    expect(updatedDocLayout).toEqual({
      paperSize: 'LETTER',
      orientation: 'portrait',
      margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    });
    expect(getPageLayoutFromCrdt(doc, p1)).toEqual(updatedDocLayout);

    // Create page 2 with a per-page layout override in pageMap.get('layout')
    const p2 = createPage(doc, 'Landscape Appendix', undefined, {
      layout: { orientation: 'landscape' },
    });
    expect(getPagesMap(doc).get(p2)?.get('layout')).toEqual({
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    });
    expect(getPageLayoutOverrideFromCrdt(doc, p2)).toEqual({
      paperSize: 'LETTER',
      orientation: 'landscape',
      margins: { top: 12.7, right: 12.7, bottom: 12.7, left: 12.7 },
    });
    expect(getPageLayoutFromCrdt(doc, p2).orientation).toBe('landscape');

    // listPagesSnapshot exposes page-level layout override when present and null when inherited
    const snapshotPages = listPagesSnapshot(doc);
    expect(snapshotPages.find((p) => p.id === p1)?.layout).toBeNull();
    expect(snapshotPages.find((p) => p.id === p2)?.layout?.orientation).toBe('landscape');

    // Update and then clear page 2's override; unknown page returns false
    expect(setPageLayoutInCrdt(doc, 'nonexistent-page', { orientation: 'portrait' })).toBe(false);
    expect(
      setPageLayoutInCrdt(doc, p2, {
        paperSize: 'A4',
        margins: { top: 30, right: 20, bottom: 30, left: 20 },
      }),
    ).toBe(true);
    expect(getPageLayoutFromCrdt(doc, p2)).toEqual({
      paperSize: 'A4',
      orientation: 'landscape',
      margins: { top: 30, right: 20, bottom: 30, left: 20 },
    });

    // Clearing override falls back to document pageLayout
    expect(setPageLayoutInCrdt(doc, p2, null)).toBe(true);
    expect(getPageLayoutOverrideFromCrdt(doc, p2)).toBeNull();
    expect(getPageLayoutFromCrdt(doc, p2)).toEqual(updatedDocLayout);

    // ensureDocumentPageLayoutInCrdt does not overwrite existing layout
    const ensured = ensureDocumentPageLayoutInCrdt(doc, { paperSize: 'A4' });
    expect(ensured).toEqual(updatedDocLayout);
  });

  it('defaults existing documents without pageLayout metadata to A4 portrait without mutating Yjs on read', () => {
    // Case 1: Completely empty Y.Doc
    const emptyDoc = new Y.Doc();
    let emptyUpdates = 0;
    emptyDoc.on('update', () => {
      emptyUpdates += 1;
    });
    const emptySvBefore = Y.encodeStateVector(emptyDoc);
    const emptyStateBefore = Y.encodeStateAsUpdate(emptyDoc);

    expect(getDocumentPageLayoutFromCrdt(emptyDoc)).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(getPageLayoutFromCrdt(emptyDoc, 'missing-page')).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(getPageLayoutOverrideFromCrdt(emptyDoc, 'missing-page')).toBeNull();
    expect(emptyUpdates).toBe(0);
    expect(Y.encodeStateVector(emptyDoc)).toEqual(emptySvBefore);
    expect(Y.encodeStateAsUpdate(emptyDoc)).toEqual(emptyStateBefore);
    expect(getMetaMap(emptyDoc).has('pageLayout')).toBe(false);

    // Case 2: Legacy persisted document that has title and a page, but no meta.pageLayout or pageMap.layout
    const legacySeed = new Y.Doc();
    setDocumentTitleInCrdt(legacySeed, 'Pre-Pagination Spec');
    const legacyPageId = createPage(legacySeed, 'Legacy Page 1');
    const legacyBytes = Y.encodeStateAsUpdate(legacySeed);
    legacySeed.destroy();

    const legacyDoc = new Y.Doc();
    Y.applyUpdate(legacyDoc, legacyBytes);

    let legacyUpdates = 0;
    legacyDoc.on('update', () => {
      legacyUpdates += 1;
    });
    const svBefore = Y.encodeStateVector(legacyDoc);
    const stateBefore = Y.encodeStateAsUpdate(legacyDoc);

    expect(ensureInitialPage(legacyDoc)).toBe(legacyPageId);
    expect(getDocumentPageLayoutFromCrdt(legacyDoc)).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(getPageLayoutFromCrdt(legacyDoc, legacyPageId)).toEqual(DEFAULT_PAGE_LAYOUT);
    expect(getPageLayoutOverrideFromCrdt(legacyDoc, legacyPageId)).toBeNull();
    expect(listPagesSnapshot(legacyDoc)[0]?.layout).toBeNull();

    // Verify zero Yjs mutations occurred on any read / ensureInitialPage call
    expect(legacyUpdates).toBe(0);
    expect(Y.encodeStateVector(legacyDoc)).toEqual(svBefore);
    expect(Y.encodeStateAsUpdate(legacyDoc)).toEqual(stateBefore);
    expect(getMetaMap(legacyDoc).has('pageLayout')).toBe(false);
    expect(getPagesMap(legacyDoc).get(legacyPageId)?.has('layout')).toBe(false);
  });
});
