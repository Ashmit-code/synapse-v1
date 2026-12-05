import crypto from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import {
  AlignmentType,
  Document as DocxDocument,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  PageBreak,
  PageOrientation,
  Paragraph,
  SectionType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ISectionOptions,
} from 'docx';
import JSZip from 'jszip';
import * as Y from 'yjs';
import {
  createPage,
  DEFAULT_MARGINS_MM,
  DEFAULT_PAGE_LAYOUT,
  getDocumentTitleFromCrdt,
  getPageFragment,
  getPageLayoutFromCrdt,
  HYDRATION_ORIGIN,
  listPagesSnapshot,
  mmToTwips,
  PAPER_SIZES_MM,
  setDocumentPageLayoutInCrdt,
  setDocumentTitleInCrdt,
  twipsToMm,
  type PageLayout,
  type PageOrientation as SynapsePageOrientation,
  type PaperSize,
} from '@synapse/shared';
import type { FileStorageAdapter } from './fileStorage.js';
import { validateImageAsset } from './fileValidation.js';

interface InlineSegment {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string;
}

interface TableCellBlock {
  isHeader: boolean;
  colspan: number;
  rowspan: number;
  blocks: BlockNode[];
}

interface TableRowBlock {
  cells: TableCellBlock[];
}

interface TaskItemBlock {
  checked: boolean;
  segments: InlineSegment[];
}

type BlockNode =
  | { kind: 'heading'; level: 1 | 2 | 3; segments: InlineSegment[]; pageBreakBefore?: boolean }
  | { kind: 'paragraph'; segments: InlineSegment[]; pageBreakBefore?: boolean }
  | { kind: 'blockquote'; segments: InlineSegment[]; pageBreakBefore?: boolean }
  | { kind: 'codeBlock'; code: string; pageBreakBefore?: boolean }
  | { kind: 'bulletList'; items: InlineSegment[][]; pageBreakBefore?: boolean }
  | { kind: 'orderedList'; items: InlineSegment[][]; pageBreakBefore?: boolean }
  | { kind: 'taskList'; items: TaskItemBlock[]; pageBreakBefore?: boolean }
  | { kind: 'pageBreak' }
  | { kind: 'sectionBreak' }
  | { kind: 'image'; src: string; alt?: string; title?: string }
  | { kind: 'table'; rows: TableRowBlock[]; pageBreakBefore?: boolean };

export interface ImportAssetContext {
  workspaceId: string;
  documentId: string;
  storage: FileStorageAdapter;
}

export type ExportAssetContext = ImportAssetContext;

// --- XML DOM Helpers ---

type XmlElement = {
  nodeType: number;
  nodeName: string;
  localName: string | null;
  textContent: string | null;
  childNodes: { length: number; item(index: number): XmlNode | null };
  attributes: {
    length: number;
    item(index: number): { nodeName: string; localName: string | null; value: string } | null;
  };
  getAttribute(name: string): string | null;
};

type XmlNode = {
  nodeType: number;
  nodeName: string;
  localName: string | null;
  textContent: string | null;
};

function getLocalName(node: XmlNode): string {
  if (node.localName) return node.localName;
  const parts = node.nodeName.split(':');
  return parts[parts.length - 1] ?? node.nodeName;
}

function getChildElements(parent: XmlElement, localName?: string): XmlElement[] {
  const result: XmlElement[] = [];
  const len = parent.childNodes?.length ?? 0;
  for (let i = 0; i < len; i += 1) {
    const child = parent.childNodes.item(i);
    if (child && child.nodeType === 1) {
      const el = child as unknown as XmlElement;
      if (!localName || getLocalName(el) === localName) {
        result.push(el);
      }
    }
  }
  return result;
}

function findFirstChild(parent: XmlElement, localName: string): XmlElement | null {
  const len = parent.childNodes?.length ?? 0;
  for (let i = 0; i < len; i += 1) {
    const child = parent.childNodes.item(i);
    if (child && child.nodeType === 1) {
      const el = child as unknown as XmlElement;
      if (getLocalName(el) === localName) {
        return el;
      }
    }
  }
  return null;
}

function findFirstDescendant(parent: XmlElement, localName: string): XmlElement | null {
  const len = parent.childNodes?.length ?? 0;
  for (let i = 0; i < len; i += 1) {
    const child = parent.childNodes.item(i);
    if (child && child.nodeType === 1) {
      const el = child as unknown as XmlElement;
      if (getLocalName(el) === localName) {
        return el;
      }
      const nested = findFirstDescendant(el, localName);
      if (nested) return nested;
    }
  }
  return null;
}

function getAttr(el: XmlElement, localName: string): string | null {
  const direct = el.getAttribute(localName);
  if (direct !== null && direct !== '') return direct;
  const wPrefixed = el.getAttribute(`w:${localName}`);
  if (wPrefixed !== null && wPrefixed !== '') return wPrefixed;
  const rPrefixed = el.getAttribute(`r:${localName}`);
  if (rPrefixed !== null && rPrefixed !== '') return rPrefixed;
  const len = el.attributes?.length ?? 0;
  for (let i = 0; i < len; i += 1) {
    const attr = el.attributes.item(i);
    if (attr) {
      const attrLocal = attr.localName || attr.nodeName.split(':').pop();
      if (attrLocal === localName) {
        return attr.value;
      }
    }
  }
  return null;
}

function isToggleEnabled(el: XmlElement | null): boolean {
  if (!el) return false;
  const val = getAttr(el, 'val');
  if (val === null) return true;
  const lower = val.trim().toLowerCase();
  return lower !== '0' && lower !== 'false' && lower !== 'off';
}

// --- OOXML Parsing ---

interface RelationshipEntry {
  id: string;
  type: string;
  target: string;
  targetMode: string | null;
}

interface StyleEntry {
  styleId: string;
  name: string;
  basedOn: string | null;
  outlineLvl: number | null;
}

function parseRelationshipsXml(xmlText: string): Map<string, RelationshipEntry> {
  const map = new Map<string, RelationshipEntry>();
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement as unknown as XmlElement | null;
  if (!root) return map;

  for (const relEl of getChildElements(root, 'Relationship')) {
    const id = getAttr(relEl, 'Id');
    const target = getAttr(relEl, 'Target');
    const type = getAttr(relEl, 'Type') ?? '';
    const targetMode = getAttr(relEl, 'TargetMode');
    if (id && target) {
      map.set(id, { id, type, target, targetMode });
    }
  }
  return map;
}

function parseStylesXml(xmlText: string): Map<string, StyleEntry> {
  const map = new Map<string, StyleEntry>();
  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement as unknown as XmlElement | null;
  if (!root) return map;

  for (const styleEl of getChildElements(root, 'style')) {
    const styleId = getAttr(styleEl, 'styleId');
    if (!styleId) continue;
    const nameEl = findFirstChild(styleEl, 'name');
    const basedOnEl = findFirstChild(styleEl, 'basedOn');
    const pPr = findFirstChild(styleEl, 'pPr');
    const outlineEl = pPr ? findFirstChild(pPr, 'outlineLvl') : null;
    const outlineRaw = outlineEl ? getAttr(outlineEl, 'val') : null;
    const outlineLvl =
      outlineRaw !== null && Number.isFinite(Number(outlineRaw)) ? Number(outlineRaw) : null;

    map.set(styleId, {
      styleId,
      name: (nameEl ? getAttr(nameEl, 'val') : null) ?? styleId,
      basedOn: basedOnEl ? getAttr(basedOnEl, 'val') : null,
      outlineLvl,
    });
  }
  return map;
}

function parseNumberingXml(xmlText: string): Map<string, Map<number, string>> {
  // Returns numId -> (ilvl -> numFmt)
  const abstractMap = new Map<string, Map<number, string>>();
  const numToAbstract = new Map<string, string>();
  const result = new Map<string, Map<number, string>>();

  const doc = new DOMParser().parseFromString(xmlText, 'application/xml');
  const root = doc.documentElement as unknown as XmlElement | null;
  if (!root) return result;

  for (const absEl of getChildElements(root, 'abstractNum')) {
    const absId = getAttr(absEl, 'abstractNumId');
    if (!absId) continue;
    const lvlMap = new Map<number, string>();
    for (const lvlEl of getChildElements(absEl, 'lvl')) {
      const ilvlRaw = getAttr(lvlEl, 'ilvl') ?? '0';
      const ilvl = Number.parseInt(ilvlRaw, 10) || 0;
      const fmtEl = findFirstChild(lvlEl, 'numFmt');
      const fmt = (fmtEl ? getAttr(fmtEl, 'val') : null) ?? 'bullet';
      lvlMap.set(ilvl, fmt);
    }
    abstractMap.set(absId, lvlMap);
  }

  for (const numEl of getChildElements(root, 'num')) {
    const numId = getAttr(numEl, 'numId');
    const absRef = findFirstChild(numEl, 'abstractNumId');
    const absId = absRef ? getAttr(absRef, 'val') : null;
    if (numId && absId) {
      numToAbstract.set(numId, absId);
      const lvlMap = abstractMap.get(absId);
      if (lvlMap) {
        result.set(numId, lvlMap);
      }
    }
  }

  return result;
}

function resolveHeadingLevel(
  styleId: string | null,
  styles: Map<string, StyleEntry>,
): 1 | 2 | 3 | null {
  if (!styleId) return null;
  const visited = new Set<string>();
  let curId: string | null = styleId;

  while (curId && !visited.has(curId)) {
    visited.add(curId);
    const entry = styles.get(curId);
    const candidateNames = [curId, entry?.name ?? ''];

    for (const name of candidateNames) {
      const headingMatch = /^heading\s*([1-6])$/i.exec(name.trim());
      if (headingMatch) {
        const raw = Number.parseInt(headingMatch[1]!, 10);
        return (raw <= 1 ? 1 : raw === 2 ? 2 : 3) as 1 | 2 | 3;
      }
      if (name.trim().toLowerCase() === 'title') {
        return 1;
      }
    }

    if (entry?.outlineLvl !== null && entry?.outlineLvl !== undefined) {
      if (entry.outlineLvl <= 0) return 1;
      if (entry.outlineLvl === 1) return 2;
      if (entry.outlineLvl >= 2 && entry.outlineLvl <= 5) return 3;
    }

    curId = entry?.basedOn ?? null;
  }

  return null;
}

function isQuoteStyle(styleId: string | null, styles: Map<string, StyleEntry>): boolean {
  if (!styleId) return false;
  const entry = styles.get(styleId);
  const names = [styleId, entry?.name ?? ''].map((s) => s.trim().toLowerCase());
  return names.some(
    (n) =>
      n === 'quote' ||
      n === 'intensequote' ||
      n === 'intense quote' ||
      n === 'blocktext' ||
      n === 'block text',
  );
}

function parseSectPrToLayout(sectPr: XmlElement | null): {
  layout: PageLayout;
  breakType: string;
} {
  if (!sectPr) {
    return {
      layout: {
        paperSize: DEFAULT_PAGE_LAYOUT.paperSize,
        orientation: DEFAULT_PAGE_LAYOUT.orientation,
        margins: { ...DEFAULT_MARGINS_MM },
      },
      breakType: 'nextPage',
    };
  }

  const typeEl = findFirstChild(sectPr, 'type');
  const breakType = (typeEl ? getAttr(typeEl, 'val') : null) ?? 'nextPage';

  const pgSzEl = findFirstChild(sectPr, 'pgSz');
  let paperSize: PaperSize = DEFAULT_PAGE_LAYOUT.paperSize;
  let orientation: SynapsePageOrientation = DEFAULT_PAGE_LAYOUT.orientation;

  if (pgSzEl) {
    const wRaw = Number(getAttr(pgSzEl, 'w'));
    const hRaw = Number(getAttr(pgSzEl, 'h'));
    const orientRaw = getAttr(pgSzEl, 'orient');

    if (orientRaw?.toLowerCase() === 'landscape') {
      orientation = 'landscape';
    } else if (Number.isFinite(wRaw) && Number.isFinite(hRaw) && wRaw > hRaw) {
      orientation = 'landscape';
    } else {
      orientation = 'portrait';
    }

    if (Number.isFinite(wRaw) && Number.isFinite(hRaw) && wRaw > 0 && hRaw > 0) {
      const wMm = twipsToMm(wRaw);
      const hMm = twipsToMm(hRaw);
      const shortMm = Math.min(wMm, hMm);
      const longMm = Math.max(wMm, hMm);
      const distA4 = Math.abs(shortMm - 210) + Math.abs(longMm - 297);
      const distLetter = Math.abs(shortMm - 215.9) + Math.abs(longMm - 279.4);
      paperSize = distLetter < distA4 ? 'LETTER' : 'A4';
    }
  }

  const pgMarEl = findFirstChild(sectPr, 'pgMar');
  const margins = { ...DEFAULT_MARGINS_MM };
  if (pgMarEl) {
    const parseMargin = (attrName: string, fallback: number): number => {
      const raw = getAttr(pgMarEl, attrName);
      if (raw === null) return fallback;
      const twips = Number(raw);
      if (!Number.isFinite(twips) || twips < 0) return fallback;
      return Math.round(twipsToMm(twips) * 100) / 100;
    };
    margins.top = parseMargin('top', DEFAULT_MARGINS_MM.top);
    margins.right = parseMargin('right', DEFAULT_MARGINS_MM.right);
    margins.bottom = parseMargin('bottom', DEFAULT_MARGINS_MM.bottom);
    margins.left = parseMargin('left', DEFAULT_MARGINS_MM.left);
  }

  return {
    layout: { paperSize, orientation, margins },
    breakType,
  };
}

function areLayoutsEqual(a: PageLayout, b: PageLayout): boolean {
  if (a.paperSize !== b.paperSize || a.orientation !== b.orientation) {
    return false;
  }
  const eps = 0.2;
  return (
    Math.abs(a.margins.top - b.margins.top) <= eps &&
    Math.abs(a.margins.right - b.margins.right) <= eps &&
    Math.abs(a.margins.bottom - b.margins.bottom) <= eps &&
    Math.abs(a.margins.left - b.margins.left) <= eps
  );
}

function resolveMediaZipPath(target: string): string {
  const cleaned = target.replace(/^\/+/, '');
  if (cleaned.startsWith('word/')) return cleaned;
  if (cleaned.startsWith('../')) {
    return cleaned.replace(/^(\.\.\/)+/, '');
  }
  return `word/${cleaned}`;
}

interface DocxParseContext {
  zip: JSZip;
  rels: Map<string, RelationshipEntry>;
  styles: Map<string, StyleEntry>;
  numbering: Map<string, Map<number, string>>;
  assetContext?: ImportAssetContext;
  warnings: string[];
}

async function resolveDrawingImageBlock(
  drawingEl: XmlElement,
  ctx: DocxParseContext,
): Promise<BlockNode | null> {
  const blip = findFirstDescendant(drawingEl, 'blip');
  const imagedata = blip ? null : findFirstDescendant(drawingEl, 'imagedata');
  const relId = blip
    ? (getAttr(blip, 'embed') ?? getAttr(blip, 'link'))
    : imagedata
      ? getAttr(imagedata, 'id')
      : null;

  if (!relId) return null;
  const rel = ctx.rels.get(relId);
  if (!rel || rel.targetMode === 'External') {
    ctx.warnings.push(`Skipped external or missing image relationship (${relId}).`);
    return null;
  }

  const zipPath = resolveMediaZipPath(rel.target);
  const zipFile =
    ctx.zip.file(zipPath) ??
    ctx.zip.file(new RegExp(`^${zipPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'))[0] ??
    null;
  if (!zipFile) {
    ctx.warnings.push(`Embedded image "${zipPath}" was not found in DOCX archive.`);
    return null;
  }

  const buffer = await zipFile.async('nodebuffer');
  const filename = zipPath.split('/').pop() ?? 'image.png';

  try {
    const validated = validateImageAsset({
      originalname: filename,
      buffer,
    });

    const docPr = findFirstDescendant(drawingEl, 'docPr');
    const alt = (docPr ? (getAttr(docPr, 'descr') ?? getAttr(docPr, 'name')) : null) ?? undefined;

    if (ctx.assetContext) {
      const assetId = `${crypto.randomUUID()}.${validated.ext}`;
      const storageKey = `doc-assets/${ctx.assetContext.workspaceId}/${ctx.assetContext.documentId}/${assetId}`;
      await ctx.assetContext.storage.putObject(storageKey, validated.buffer, validated.mimeType);
      const url = `/api/workspaces/${ctx.assetContext.workspaceId}/documents/${ctx.assetContext.documentId}/assets/${assetId}`;
      return { kind: 'image', src: url, alt };
    }

    const base64 = validated.buffer.toString('base64');
    return { kind: 'image', src: `data:${validated.mimeType};base64,${base64}`, alt };
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Unsupported image format.';
    ctx.warnings.push(`Skipped embedded image "${filename}": ${reason}`);
    return null;
  }
}

async function parseParagraphElement(
  pEl: XmlElement,
  ctx: DocxParseContext,
): Promise<{
  blocks: BlockNode[];
  listKind: 'bulletList' | 'orderedList' | null;
  sectionBreakAfter: { layout: PageLayout; breakType: string } | null;
}> {
  const pPr = findFirstChild(pEl, 'pPr');
  const pStyleEl = pPr ? findFirstChild(pPr, 'pStyle') : null;
  const styleId = pStyleEl ? getAttr(pStyleEl, 'val') : null;
  const pageBreakBeforeEl = pPr ? findFirstChild(pPr, 'pageBreakBefore') : null;
  const pageBreakBefore = isToggleEnabled(pageBreakBeforeEl);
  const sectPrEl = pPr ? findFirstChild(pPr, 'sectPr') : null;
  const sectionBreakAfter = sectPrEl ? parseSectPrToLayout(sectPrEl) : null;

  let listKind: 'bulletList' | 'orderedList' | null = null;
  const numPr = pPr ? findFirstChild(pPr, 'numPr') : null;
  if (numPr) {
    const numIdEl = findFirstChild(numPr, 'numId');
    const ilvlEl = findFirstChild(numPr, 'ilvl');
    const numId = numIdEl ? getAttr(numIdEl, 'val') : null;
    const ilvl = Number.parseInt((ilvlEl ? getAttr(ilvlEl, 'val') : null) ?? '0', 10) || 0;
    if (numId && numId !== '0') {
      const fmt = ctx.numbering.get(numId)?.get(ilvl) ?? 'bullet';
      listKind = fmt === 'bullet' ? 'bulletList' : 'orderedList';
    }
  } else if (styleId) {
    const lowerStyle = styleId.toLowerCase();
    if (lowerStyle.includes('listbullet')) listKind = 'bulletList';
    else if (lowerStyle.includes('listnumber')) listKind = 'orderedList';
  }

  const headingLevel = resolveHeadingLevel(styleId, ctx.styles);
  const isQuote = isQuoteStyle(styleId, ctx.styles);

  const emittedBlocks: BlockNode[] = [];
  let currentSegments: InlineSegment[] = [];
  let appliedPageBreakBefore = false;

  const flushParagraphSegments = () => {
    if (currentSegments.length === 0) return;
    const hasText = currentSegments.some((s) => s.text.length > 0);
    if (!hasText) {
      currentSegments = [];
      return;
    }

    const pbb = pageBreakBefore && !appliedPageBreakBefore ? true : undefined;
    appliedPageBreakBefore = true;

    if (headingLevel) {
      emittedBlocks.push({
        kind: 'heading',
        level: headingLevel,
        segments: currentSegments,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (listKind) {
      emittedBlocks.push({
        kind: listKind,
        items: [currentSegments],
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (isQuote) {
      emittedBlocks.push({
        kind: 'blockquote',
        segments: currentSegments,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else {
      emittedBlocks.push({
        kind: 'paragraph',
        segments: currentSegments,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    }
    currentSegments = [];
  };

  const processRun = async (rEl: XmlElement, linkHref?: string) => {
    const rPr = findFirstChild(rEl, 'rPr');
    const bold = rPr ? isToggleEnabled(findFirstChild(rPr, 'b')) : false;
    const italic = rPr ? isToggleEnabled(findFirstChild(rPr, 'i')) : false;
    const strike = rPr
      ? isToggleEnabled(findFirstChild(rPr, 'strike')) ||
        isToggleEnabled(findFirstChild(rPr, 'dstrike'))
      : false;
    const rStyleEl = rPr ? findFirstChild(rPr, 'rStyle') : null;
    const rStyleVal = (rStyleEl ? getAttr(rStyleEl, 'val') : null)?.toLowerCase() ?? '';
    const rFontsEl = rPr ? findFirstChild(rPr, 'rFonts') : null;
    const fontAscii = (rFontsEl ? getAttr(rFontsEl, 'ascii') : null)?.toLowerCase() ?? '';
    const code =
      rStyleVal.includes('code') ||
      fontAscii.includes('courier') ||
      fontAscii.includes('consolas') ||
      fontAscii.includes('monospace') ||
      fontAscii.includes('menlo');

    const processRunChild = async (child: XmlElement): Promise<void> => {
      const name = getLocalName(child);
      if (name === 't' || name === 'delText') {
        const text = child.textContent ?? '';
        if (text.length > 0) {
          currentSegments.push({
            text,
            bold: bold || undefined,
            italic: italic || undefined,
            strike: strike || undefined,
            code: code || undefined,
            link: linkHref || undefined,
          });
        }
      } else if (name === 'tab') {
        currentSegments.push({ text: '\t' });
      } else if (name === 'cr') {
        currentSegments.push({ text: '\n' });
      } else if (name === 'br') {
        const brType = getAttr(child, 'type');
        if (brType === 'page') {
          flushParagraphSegments();
          emittedBlocks.push({ kind: 'pageBreak' });
        } else {
          currentSegments.push({ text: '\n' });
        }
      } else if (name === 'drawing' || name === 'pict') {
        flushParagraphSegments();
        const imgBlock = await resolveDrawingImageBlock(child, ctx);
        if (imgBlock) {
          emittedBlocks.push(imgBlock);
        }
      } else if (name === 'AlternateContent') {
        const choice = findFirstChild(child, 'Choice') ?? findFirstChild(child, 'Fallback');
        if (choice) {
          for (const nested of getChildElements(choice)) {
            await processRunChild(nested);
          }
        }
      }
    };

    for (const child of getChildElements(rEl)) {
      await processRunChild(child);
    }
  };

  const walkParagraphChildren = async (container: XmlElement, linkHref?: string) => {
    for (const child of getChildElements(container)) {
      const name = getLocalName(child);
      if (name === 'pPr') continue;
      if (name === 'r') {
        await processRun(child, linkHref);
      } else if (name === 'hyperlink') {
        const rId = getAttr(child, 'id');
        const anchor = getAttr(child, 'anchor');
        let href = linkHref;
        if (rId) {
          const rel = ctx.rels.get(rId);
          if (rel?.target) href = rel.target;
        } else if (anchor) {
          href = `#${anchor}`;
        }
        await walkParagraphChildren(child, href);
      } else if (name === 'ins' || name === 'smartTag') {
        await walkParagraphChildren(child, linkHref);
      } else if (name === 'sdt') {
        const sdtContent = findFirstChild(child, 'sdtContent');
        if (sdtContent) {
          await walkParagraphChildren(sdtContent, linkHref);
        }
      }
    }
  };

  await walkParagraphChildren(pEl);
  flushParagraphSegments();

  if (emittedBlocks.length === 0 && pageBreakBefore) {
    emittedBlocks.push({
      kind: 'paragraph',
      segments: [],
      pageBreakBefore: true,
    });
  }

  return {
    blocks: emittedBlocks,
    listKind: emittedBlocks.some((b) => b.kind === 'bulletList' || b.kind === 'orderedList')
      ? listKind
      : null,
    sectionBreakAfter,
  };
}

async function parseTableElement(tblEl: XmlElement, ctx: DocxParseContext): Promise<BlockNode> {
  const rows: TableRowBlock[] = [];
  const trElements = getChildElements(tblEl, 'tr');

  for (const trEl of trElements) {
    const trPr = findFirstChild(trEl, 'trPr');
    const isHeaderRow = trPr ? isToggleEnabled(findFirstChild(trPr, 'tblHeader')) : false;
    const cells: TableCellBlock[] = [];

    for (const tcEl of getChildElements(trEl, 'tc')) {
      const tcPr = findFirstChild(tcEl, 'tcPr');
      const gridSpanEl = tcPr ? findFirstChild(tcPr, 'gridSpan') : null;
      const colspanRaw = gridSpanEl ? Number.parseInt(getAttr(gridSpanEl, 'val') ?? '1', 10) : 1;
      const colspan = Number.isFinite(colspanRaw) && colspanRaw > 1 ? colspanRaw : 1;

      const cellBlocks: BlockNode[] = [];
      for (const child of getChildElements(tcEl)) {
        const name = getLocalName(child);
        if (name === 'p') {
          const parsed = await parseParagraphElement(child, ctx);
          cellBlocks.push(...parsed.blocks);
        } else if (name === 'tbl') {
          cellBlocks.push(await parseTableElement(child, ctx));
        }
      }

      if (cellBlocks.length === 0) {
        cellBlocks.push({ kind: 'paragraph', segments: [] });
      }

      cells.push({
        isHeader: isHeaderRow,
        colspan,
        rowspan: 1,
        blocks: mergeAdjacentListBlocks(cellBlocks),
      });
    }

    if (cells.length > 0) {
      rows.push({ cells });
    }
  }

  return { kind: 'table', rows };
}

function mergeAdjacentListBlocks(blocks: BlockNode[]): BlockNode[] {
  const merged: BlockNode[] = [];
  for (const block of blocks) {
    const prev = merged[merged.length - 1];
    const hasPageBreakBefore = 'pageBreakBefore' in block && Boolean(block.pageBreakBefore);
    if (
      prev &&
      !hasPageBreakBefore &&
      ((prev.kind === 'bulletList' && block.kind === 'bulletList') ||
        (prev.kind === 'orderedList' && block.kind === 'orderedList'))
    ) {
      prev.items.push(...block.items);
    } else {
      merged.push(block);
    }
  }
  return merged;
}

interface ParsedDocxSection {
  blocks: BlockNode[];
  layout: PageLayout;
  breakType: string;
}

async function parseDocxBuffer(
  buffer: Buffer,
  warnings: string[],
  assetContext?: ImportAssetContext,
): Promise<ParsedDocxSection[]> {
  const zip = await JSZip.loadAsync(buffer);
  const docXmlFile = zip.file('word/document.xml');
  if (!docXmlFile) {
    warnings.push('DOCX archive is missing word/document.xml.');
    return [{ blocks: [], layout: DEFAULT_PAGE_LAYOUT, breakType: 'nextPage' }];
  }

  const docXmlText = await docXmlFile.async('string');
  const relsFile = zip.file('word/_rels/document.xml.rels');
  const rels = relsFile ? parseRelationshipsXml(await relsFile.async('string')) : new Map();

  const stylesFile = zip.file('word/styles.xml');
  const styles = stylesFile ? parseStylesXml(await stylesFile.async('string')) : new Map();

  const numberingFile = zip.file('word/numbering.xml');
  const numbering = numberingFile
    ? parseNumberingXml(await numberingFile.async('string'))
    : new Map();

  const ctx: DocxParseContext = {
    zip,
    rels,
    styles,
    numbering,
    assetContext,
    warnings,
  };

  const doc = new DOMParser().parseFromString(docXmlText, 'application/xml');
  const root = doc.documentElement as unknown as XmlElement | null;
  const body = root ? findFirstChild(root, 'body') : null;

  if (!body) {
    warnings.push('DOCX word/document.xml has no <w:body> element.');
    return [{ blocks: [], layout: DEFAULT_PAGE_LAYOUT, breakType: 'nextPage' }];
  }

  const sections: ParsedDocxSection[] = [];
  let currentBlocks: BlockNode[] = [];
  let docLevelSectPr: XmlElement | null = null;

  const processBodyChild = async (child: XmlElement) => {
    const name = getLocalName(child);
    if (name === 'p') {
      const parsed = await parseParagraphElement(child, ctx);
      currentBlocks.push(...parsed.blocks);
      if (parsed.sectionBreakAfter) {
        sections.push({
          blocks: mergeAdjacentListBlocks(currentBlocks),
          layout: parsed.sectionBreakAfter.layout,
          breakType: parsed.sectionBreakAfter.breakType,
        });
        currentBlocks = [];
      }
    } else if (name === 'tbl') {
      currentBlocks.push(await parseTableElement(child, ctx));
    } else if (name === 'sdt') {
      const sdtContent = findFirstChild(child, 'sdtContent');
      if (sdtContent) {
        for (const nested of getChildElements(sdtContent)) {
          await processBodyChild(nested);
        }
      }
    } else if (name === 'sectPr') {
      docLevelSectPr = child;
    }
  };

  for (const child of getChildElements(body)) {
    await processBodyChild(child);
  }

  const finalSect = parseSectPrToLayout(docLevelSectPr);
  if (currentBlocks.length > 0 || sections.length === 0) {
    sections.push({
      blocks: mergeAdjacentListBlocks(currentBlocks),
      layout: finalSect.layout,
      breakType: finalSect.breakType,
    });
  } else {
    // Trailing paragraph already closed a section, but doc-level sectPr governs the final section
    // if there is no trailing content; keep existing sections.
  }

  return sections;
}

// --- Markdown & Plain Text Parsers ---

function parseInlineMarkdown(line: string): InlineSegment[] {
  const segments: InlineSegment[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*]+\*|~~[^~]+~~|`[^`]+`|\[([^\]]+)\]\(([^)]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      segments.push({ text: line.slice(lastIndex, match.index) });
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      segments.push({ text: token.slice(2, -2), bold: true });
    } else if (token.startsWith('*') && token.endsWith('*')) {
      segments.push({ text: token.slice(1, -1), italic: true });
    } else if (token.startsWith('~~') && token.endsWith('~~')) {
      segments.push({ text: token.slice(2, -2), strike: true });
    } else if (token.startsWith('`') && token.endsWith('`')) {
      segments.push({ text: token.slice(1, -1), code: true });
    } else if (match[2] && match[3]) {
      segments.push({ text: match[2], link: match[3] });
    } else {
      segments.push({ text: token });
    }
    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    segments.push({ text: line.slice(lastIndex) });
  }

  return segments.length > 0 ? segments : [{ text: line }];
}

function parseMarkdownToBlocks(markdown: string): BlockNode[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: BlockNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trim().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      i += 1; // skip closing fence
      blocks.push({ kind: 'codeBlock', code: codeLines.join('\n') });
      continue;
    }

    // Heading (H1-H6, clamped to H1-H3 for V1 editor)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, headingMatch[1]!.length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, segments: parseInlineMarkdown(headingMatch[2]!) });
      i += 1;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('> ')) {
        quoteLines.push((lines[i] ?? '').trim().slice(2));
        i += 1;
      }
      blocks.push({
        kind: 'blockquote',
        segments: parseInlineMarkdown(quoteLines.join(' ')),
      });
      continue;
    }

    // Bullet list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: InlineSegment[][] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? '').trim())) {
        const itemText = (lines[i] ?? '').trim().replace(/^[-*+]\s+/, '');
        items.push(parseInlineMarkdown(itemText));
        i += 1;
      }
      blocks.push({ kind: 'bulletList', items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: InlineSegment[][] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trim())) {
        const itemText = (lines[i] ?? '').trim().replace(/^\d+\.\s+/, '');
        items.push(parseInlineMarkdown(itemText));
        i += 1;
      }
      blocks.push({ kind: 'orderedList', items });
      continue;
    }

    // Paragraph (collect consecutive non-empty non-special lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = (lines[i] ?? '').trim();
      if (
        !cur ||
        cur.startsWith('```') ||
        /^#{1,6}\s+/.test(cur) ||
        cur.startsWith('> ') ||
        /^[-*+]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', segments: parseInlineMarkdown(paraLines.join(' ')) });
  }

  return blocks;
}

function parsePlainTextToBlocks(text: string): BlockNode[] {
  const normalized = text.replace(/\r\n/g, '\n');
  const paragraphs = normalized
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);

  if (paragraphs.length === 0) {
    return [];
  }

  return paragraphs.map((chunk) => ({
    kind: 'paragraph',
    segments: [{ text: chunk.replace(/\n/g, ' ') }],
  }));
}

// --- Yjs Population ---

function buildXmlTextFromSegments(segments: InlineSegment[]): Y.XmlText {
  const xmlText = new Y.XmlText();
  let offset = 0;

  for (const seg of segments) {
    if (!seg.text) continue;
    const attrs: Record<string, unknown> = {
      bold: seg.bold ? {} : null,
      italic: seg.italic ? {} : null,
      strike: seg.strike ? {} : null,
      code: seg.code ? {} : null,
      link: seg.link ? { href: seg.link } : null,
    };

    xmlText.insert(offset, seg.text, attrs);
    offset += seg.text.length;
  }

  return xmlText;
}

function buildXmlElementsFromBlocks(blocks: BlockNode[]): Y.XmlElement[] {
  const elements: Y.XmlElement[] = [];

  for (const block of blocks) {
    if (block.kind === 'heading') {
      const el = new Y.XmlElement('heading');
      el.setAttribute('level', block.level as unknown as string);
      if (block.pageBreakBefore) {
        el.setAttribute('pageBreakBefore', true as unknown as string);
      }
      el.insert(0, [buildXmlTextFromSegments(block.segments)]);
      elements.push(el);
    } else if (block.kind === 'paragraph') {
      const el = new Y.XmlElement('paragraph');
      if (block.pageBreakBefore) {
        el.setAttribute('pageBreakBefore', true as unknown as string);
      }
      if (block.segments.length > 0) {
        el.insert(0, [buildXmlTextFromSegments(block.segments)]);
      }
      elements.push(el);
    } else if (block.kind === 'blockquote') {
      const quoteEl = new Y.XmlElement('blockquote');
      if (block.pageBreakBefore) {
        quoteEl.setAttribute('pageBreakBefore', true as unknown as string);
      }
      const p = new Y.XmlElement('paragraph');
      p.insert(0, [buildXmlTextFromSegments(block.segments)]);
      quoteEl.insert(0, [p]);
      elements.push(quoteEl);
    } else if (block.kind === 'codeBlock') {
      const codeEl = new Y.XmlElement('codeBlock');
      if (block.pageBreakBefore) {
        codeEl.setAttribute('pageBreakBefore', true as unknown as string);
      }
      const text = new Y.XmlText();
      text.insert(0, block.code);
      codeEl.insert(0, [text]);
      elements.push(codeEl);
    } else if (block.kind === 'bulletList' || block.kind === 'orderedList') {
      const listEl = new Y.XmlElement(block.kind);
      if (block.pageBreakBefore) {
        listEl.setAttribute('pageBreakBefore', true as unknown as string);
      }
      const listItems = block.items.map((segs) => {
        const li = new Y.XmlElement('listItem');
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [buildXmlTextFromSegments(segs)]);
        li.insert(0, [p]);
        return li;
      });
      listEl.insert(0, listItems);
      elements.push(listEl);
    } else if (block.kind === 'taskList') {
      const listEl = new Y.XmlElement('taskList');
      if (block.pageBreakBefore) {
        listEl.setAttribute('pageBreakBefore', true as unknown as string);
      }
      const listItems = block.items.map((item) => {
        const li = new Y.XmlElement('taskItem');
        li.setAttribute('checked', Boolean(item.checked) as unknown as string);
        const p = new Y.XmlElement('paragraph');
        p.insert(0, [buildXmlTextFromSegments(item.segments)]);
        li.insert(0, [p]);
        return li;
      });
      listEl.insert(0, listItems);
      elements.push(listEl);
    } else if (block.kind === 'pageBreak') {
      elements.push(new Y.XmlElement('pageBreak'));
    } else if (block.kind === 'sectionBreak') {
      elements.push(new Y.XmlElement('sectionBreak'));
    } else if (block.kind === 'image') {
      const imgEl = new Y.XmlElement('image');
      imgEl.setAttribute('src', block.src);
      if (block.alt) imgEl.setAttribute('alt', block.alt);
      if (block.title) imgEl.setAttribute('title', block.title);
      elements.push(imgEl);
    } else if (block.kind === 'table') {
      const tableEl = new Y.XmlElement('table');
      if (block.pageBreakBefore) {
        tableEl.setAttribute('pageBreakBefore', true as unknown as string);
      }
      const rowEls: Y.XmlElement[] = [];
      for (const row of block.rows) {
        const rowEl = new Y.XmlElement('tableRow');
        const cellEls: Y.XmlElement[] = [];
        for (const cell of row.cells) {
          const cellEl = new Y.XmlElement(cell.isHeader ? 'tableHeader' : 'tableCell');
          cellEl.setAttribute('colspan', cell.colspan as unknown as string);
          cellEl.setAttribute('rowspan', cell.rowspan as unknown as string);
          const innerEls = buildXmlElementsFromBlocks(cell.blocks);
          if (innerEls.length === 0) {
            innerEls.push(new Y.XmlElement('paragraph'));
          }
          cellEl.insert(0, innerEls);
          cellEls.push(cellEl);
        }
        rowEl.insert(0, cellEls);
        rowEls.push(rowEl);
      }
      tableEl.insert(0, rowEls);
      elements.push(tableEl);
    }
  }

  return elements;
}

function populateFragmentFromBlocks(fragment: Y.XmlFragment, blocks: BlockNode[]): void {
  const elements = buildXmlElementsFromBlocks(blocks);
  if (elements.length === 0) {
    elements.push(new Y.XmlElement('paragraph'));
  }
  fragment.insert(0, elements);
}

export async function importFileBufferToYDoc(input: {
  format: 'docx' | 'md' | 'txt';
  buffer: Buffer;
  title: string;
  assetContext?: ImportAssetContext;
}): Promise<{ ydoc: Y.Doc; warnings: string[] }> {
  const warnings: string[] = [];
  const ydoc = new Y.Doc();
  setDocumentTitleInCrdt(ydoc, input.title, HYDRATION_ORIGIN);

  if (input.format === 'docx') {
    const sections = await parseDocxBuffer(input.buffer, warnings, input.assetContext);
    const firstSection = sections[0] ?? {
      blocks: [],
      layout: DEFAULT_PAGE_LAYOUT,
      breakType: 'nextPage',
    };

    setDocumentPageLayoutInCrdt(ydoc, firstSection.layout, HYDRATION_ORIGIN);

    let currentPageId = createPage(ydoc, 'Page 1', HYDRATION_ORIGIN);
    let currentLayout = firstSection.layout;
    let currentPageBlocks: BlockNode[] = [...firstSection.blocks];
    let pageCounter = 1;

    for (let i = 1; i < sections.length; i += 1) {
      const nextSec = sections[i]!;
      const prevSec = sections[i - 1]!;
      if (!areLayoutsEqual(currentLayout, nextSec.layout)) {
        // Flush current logical page and create a new logical page with differing geometry
        ydoc.transact(() => {
          populateFragmentFromBlocks(getPageFragment(ydoc, currentPageId), currentPageBlocks);
        }, HYDRATION_ORIGIN);
        pageCounter += 1;
        currentPageId = createPage(ydoc, `Page ${pageCounter}`, HYDRATION_ORIGIN, {
          layout: nextSec.layout,
        });
        currentLayout = nextSec.layout;
        currentPageBlocks = [...nextSec.blocks];
      } else {
        if (prevSec.breakType !== 'continuous') {
          currentPageBlocks.push({ kind: 'sectionBreak' });
        }
        currentPageBlocks.push(...nextSec.blocks);
      }
    }

    ydoc.transact(() => {
      populateFragmentFromBlocks(getPageFragment(ydoc, currentPageId), currentPageBlocks);
    }, HYDRATION_ORIGIN);

    return { ydoc, warnings };
  }

  let blocks: BlockNode[] = [];
  if (input.format === 'md') {
    const text = input.buffer.toString('utf-8');
    blocks = parseMarkdownToBlocks(text);
  } else {
    const text = input.buffer.toString('utf-8');
    blocks = parsePlainTextToBlocks(text);
  }

  const pageId = createPage(ydoc, 'Page 1', HYDRATION_ORIGIN);
  ydoc.transact(() => {
    const fragment = getPageFragment(ydoc, pageId);
    populateFragmentFromBlocks(fragment, blocks);
  }, HYDRATION_ORIGIN);

  return { ydoc, warnings };
}

// --- Export Helpers ---

function readXmlTextSegments(xmlText: Y.XmlText): InlineSegment[] {
  const delta = xmlText.toDelta() as Array<{
    insert?: unknown;
    attributes?: Record<string, unknown>;
  }>;
  const segments: InlineSegment[] = [];
  for (const op of delta) {
    if (typeof op.insert !== 'string') continue;
    const attrs = op.attributes ?? {};
    const linkAttr = attrs.link as { href?: string } | undefined;
    segments.push({
      text: op.insert,
      bold: Boolean(attrs.bold),
      italic: Boolean(attrs.italic),
      strike: Boolean(attrs.strike),
      code: Boolean(attrs.code),
      link: typeof linkAttr?.href === 'string' ? linkAttr.href : undefined,
    });
  }
  return segments;
}

function collectSegmentsFromElement(el: Y.XmlElement): InlineSegment[] {
  const segments: InlineSegment[] = [];
  for (const child of el.toArray()) {
    if (child instanceof Y.XmlText) {
      segments.push(...readXmlTextSegments(child));
    } else if (child instanceof Y.XmlElement) {
      segments.push(...collectSegmentsFromElement(child));
    }
  }
  return segments;
}

function readPageBreakBeforeAttr(el: Y.XmlElement): boolean {
  const raw = el.getAttribute('pageBreakBefore') as unknown;
  return raw === true || raw === 'true';
}

function extractBlocksFromFragment(fragment: Y.XmlFragment | Y.XmlElement): BlockNode[] {
  const blocks: BlockNode[] = [];

  for (const node of fragment.toArray()) {
    if (node instanceof Y.XmlText) {
      const segs = readXmlTextSegments(node);
      if (segs.some((s) => s.text.trim().length > 0)) {
        blocks.push({ kind: 'paragraph', segments: segs });
      }
      continue;
    }

    if (!(node instanceof Y.XmlElement)) continue;
    const name = node.nodeName;
    const pbb = readPageBreakBeforeAttr(node);

    if (name === 'heading') {
      const rawLevel = Number(node.getAttribute('level') ?? 1);
      const level = (rawLevel <= 1 ? 1 : rawLevel === 2 ? 2 : 3) as 1 | 2 | 3;
      blocks.push({
        kind: 'heading',
        level,
        segments: collectSegmentsFromElement(node),
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'paragraph') {
      blocks.push({
        kind: 'paragraph',
        segments: collectSegmentsFromElement(node),
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'blockquote') {
      blocks.push({
        kind: 'blockquote',
        segments: collectSegmentsFromElement(node),
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'codeBlock') {
      const code = collectSegmentsFromElement(node)
        .map((s) => s.text)
        .join('');
      blocks.push({
        kind: 'codeBlock',
        code,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'bulletList' || name === 'orderedList') {
      const items: InlineSegment[][] = [];
      for (const child of node.toArray()) {
        if (child instanceof Y.XmlElement) {
          items.push(collectSegmentsFromElement(child));
        }
      }
      blocks.push({
        kind: name,
        items,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'taskList') {
      const items: TaskItemBlock[] = [];
      for (const child of node.toArray()) {
        if (child instanceof Y.XmlElement) {
          const checkedRaw = child.getAttribute('checked') as unknown;
          const checked = checkedRaw === true || checkedRaw === 'true';
          items.push({
            checked,
            segments: collectSegmentsFromElement(child),
          });
        }
      }
      blocks.push({
        kind: 'taskList',
        items,
        ...(pbb ? { pageBreakBefore: true } : {}),
      });
    } else if (name === 'pageBreak') {
      blocks.push({ kind: 'pageBreak' });
    } else if (name === 'sectionBreak') {
      blocks.push({ kind: 'sectionBreak' });
    } else if (name === 'image') {
      const src = String(node.getAttribute('src') ?? '');
      const alt = node.getAttribute('alt') ? String(node.getAttribute('alt')) : undefined;
      const title = node.getAttribute('title') ? String(node.getAttribute('title')) : undefined;
      if (src) {
        blocks.push({ kind: 'image', src, alt, title });
      }
    } else if (name === 'table') {
      const rows: TableRowBlock[] = [];
      for (const rowNode of node.toArray()) {
        if (!(rowNode instanceof Y.XmlElement) || rowNode.nodeName !== 'tableRow') continue;
        const cells: TableCellBlock[] = [];
        for (const cellNode of rowNode.toArray()) {
          if (!(cellNode instanceof Y.XmlElement)) continue;
          const isHeader = cellNode.nodeName === 'tableHeader';
          const colspan = Number(cellNode.getAttribute('colspan') ?? 1) || 1;
          const rowspan = Number(cellNode.getAttribute('rowspan') ?? 1) || 1;
          const innerBlocks = extractBlocksFromFragment(cellNode);
          cells.push({
            isHeader,
            colspan,
            rowspan,
            blocks:
              innerBlocks.length > 0
                ? innerBlocks
                : [{ kind: 'paragraph', segments: collectSegmentsFromElement(cellNode) }],
          });
        }
        if (cells.length > 0) rows.push({ cells });
      }
      if (rows.length > 0) {
        blocks.push({
          kind: 'table',
          rows,
          ...(pbb ? { pageBreakBefore: true } : {}),
        });
      }
    } else {
      const segs = collectSegmentsFromElement(node);
      if (segs.length > 0) {
        blocks.push({ kind: 'paragraph', segments: segs });
      }
    }
  }

  return blocks;
}

function formatSegmentsAsMarkdown(segments: InlineSegment[]): string {
  return segments
    .map((seg) => {
      let out = seg.text;
      if (!out) return '';
      if (seg.code) out = `\`${out}\``;
      if (seg.bold) out = `**${out}**`;
      if (seg.italic) out = `*${out}*`;
      if (seg.strike) out = `~~${out}~~`;
      if (seg.link) out = `[${out}](${seg.link})`;
      return out;
    })
    .join('');
}

function formatSegmentsAsPlainText(segments: InlineSegment[]): string {
  return segments.map((seg) => seg.text).join('');
}

export function exportYDocToMarkdown(ydoc: Y.Doc, fallbackTitle: string): string {
  const title = getDocumentTitleFromCrdt(ydoc) || fallbackTitle;
  const activePages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
  const lines: string[] = [`# ${title}`, ''];

  activePages.forEach((page, idx) => {
    if (activePages.length > 1 || page.title !== 'Page 1') {
      if (idx > 0) lines.push('---', '');
      lines.push(`## ${page.title}`, '');
    }

    const blocks = extractBlocksFromFragment(getPageFragment(ydoc, page.id));
    for (const block of blocks) {
      if (block.kind === 'heading') {
        lines.push(`${'#'.repeat(block.level)} ${formatSegmentsAsMarkdown(block.segments)}`, '');
      } else if (block.kind === 'paragraph') {
        const txt = formatSegmentsAsMarkdown(block.segments);
        if (txt.trim().length > 0) lines.push(txt, '');
      } else if (block.kind === 'blockquote') {
        lines.push(`> ${formatSegmentsAsMarkdown(block.segments)}`, '');
      } else if (block.kind === 'codeBlock') {
        lines.push('```', block.code, '```', '');
      } else if (block.kind === 'bulletList') {
        for (const item of block.items) {
          lines.push(`- ${formatSegmentsAsMarkdown(item)}`);
        }
        lines.push('');
      } else if (block.kind === 'orderedList') {
        block.items.forEach((item, itemIdx) => {
          lines.push(`${itemIdx + 1}. ${formatSegmentsAsMarkdown(item)}`);
        });
        lines.push('');
      } else if (block.kind === 'taskList') {
        for (const item of block.items) {
          lines.push(`- [${item.checked ? 'x' : ' '}] ${formatSegmentsAsMarkdown(item.segments)}`);
        }
        lines.push('');
      } else if (block.kind === 'pageBreak' || block.kind === 'sectionBreak') {
        lines.push('---', '');
      } else if (block.kind === 'image') {
        lines.push(`![${block.alt ?? 'image'}](${block.src})`, '');
      } else if (block.kind === 'table') {
        block.rows.forEach((row, rIdx) => {
          const rowText = row.cells
            .map((cell) =>
              cell.blocks
                .map((b) => ('segments' in b ? formatSegmentsAsMarkdown(b.segments) : ''))
                .join(' ')
                .trim(),
            )
            .join(' | ');
          lines.push(`| ${rowText} |`);
          if (rIdx === 0) {
            lines.push(`| ${row.cells.map(() => '---').join(' | ')} |`);
          }
        });
        lines.push('');
      }
    }
  });

  return lines.join('\n').trimEnd() + '\n';
}

export function exportYDocToPlainText(ydoc: Y.Doc, fallbackTitle: string): string {
  const title = getDocumentTitleFromCrdt(ydoc) || fallbackTitle;
  const activePages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
  const lines: string[] = [title, '='.repeat(Math.min(title.length, 60)), ''];

  activePages.forEach((page, idx) => {
    if (activePages.length > 1 || page.title !== 'Page 1') {
      if (idx > 0) lines.push('');
      lines.push(`[${page.title}]`, '');
    }

    const blocks = extractBlocksFromFragment(getPageFragment(ydoc, page.id));
    for (const block of blocks) {
      if (block.kind === 'heading' || block.kind === 'paragraph' || block.kind === 'blockquote') {
        const txt = formatSegmentsAsPlainText(block.segments);
        if (txt.trim().length > 0) lines.push(txt, '');
      } else if (block.kind === 'codeBlock') {
        lines.push(block.code, '');
      } else if (block.kind === 'bulletList') {
        for (const item of block.items) {
          lines.push(`* ${formatSegmentsAsPlainText(item)}`);
        }
        lines.push('');
      } else if (block.kind === 'orderedList') {
        block.items.forEach((item, itemIdx) => {
          lines.push(`${itemIdx + 1}. ${formatSegmentsAsPlainText(item)}`);
        });
        lines.push('');
      } else if (block.kind === 'taskList') {
        for (const item of block.items) {
          lines.push(`[${item.checked ? 'x' : ' '}] ${formatSegmentsAsPlainText(item.segments)}`);
        }
        lines.push('');
      } else if (block.kind === 'pageBreak' || block.kind === 'sectionBreak') {
        lines.push('---', '');
      } else if (block.kind === 'image') {
        lines.push(`[Image: ${block.alt ?? 'image'}]`, '');
      } else if (block.kind === 'table') {
        for (const row of block.rows) {
          const rowText = row.cells
            .map((cell) =>
              cell.blocks
                .map((b) => ('segments' in b ? formatSegmentsAsPlainText(b.segments) : ''))
                .join(' ')
                .trim(),
            )
            .join('\t');
          lines.push(rowText);
        }
        lines.push('');
      }
    }
  });

  return lines.join('\n').trimEnd() + '\n';
}

function buildDocxChildrenFromSegments(
  segments: InlineSegment[],
): Array<TextRun | ExternalHyperlink> {
  const children: Array<TextRun | ExternalHyperlink> = [];
  for (const seg of segments) {
    if (!seg.text) continue;
    const run = new TextRun({
      text: seg.text,
      bold: seg.bold,
      italics: seg.italic,
      strike: seg.strike,
      font: seg.code ? 'Courier New' : undefined,
      style: seg.link ? 'Hyperlink' : undefined,
    });
    if (seg.link) {
      children.push(
        new ExternalHyperlink({
          link: seg.link,
          children: [run],
        }),
      );
    } else {
      children.push(run);
    }
  }
  return children.length > 0 ? children : [new TextRun('')];
}

const DOC_ASSET_SRC_RE =
  /^\/api\/workspaces\/([0-9a-f-]+)\/documents\/([0-9a-f-]+)\/assets\/([0-9a-f-]+\.(png|jpe?g|webp|gif))$/i;

const DATA_URI_IMAGE_RE = /^data:image\/(png|jpe?g|gif|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

function getImagePixelDimensions(
  buffer: Buffer,
  ext: 'png' | 'jpeg' | 'gif',
): { width: number; height: number } | null {
  try {
    if (ext === 'png' && buffer.length >= 24) {
      if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
        const width = buffer.readUInt32BE(16);
        const height = buffer.readUInt32BE(20);
        if (width > 0 && height > 0) return { width, height };
      }
    } else if (ext === 'gif' && buffer.length >= 10) {
      if (buffer.subarray(0, 3).toString('ascii') === 'GIF') {
        const width = buffer.readUInt16LE(6);
        const height = buffer.readUInt16LE(8);
        if (width > 0 && height > 0) return { width, height };
      }
    } else if (ext === 'jpeg' && buffer.length >= 4) {
      let pos = 2;
      while (pos + 4 < buffer.length) {
        if (buffer[pos] !== 0xff) break;
        const marker = buffer[pos + 1]!;
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x00 || marker === 0x01) {
          pos += 2;
          continue;
        }
        if (marker >= 0xd0 && marker <= 0xd7) {
          pos += 2;
          continue;
        }
        const segLen = buffer.readUInt16BE(pos + 2);
        if (segLen < 2 || pos + 2 + segLen > buffer.length) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && pos + 9 <= buffer.length) {
          const height = buffer.readUInt16BE(pos + 5);
          const width = buffer.readUInt16BE(pos + 7);
          if (width > 0 && height > 0) return { width, height };
          break;
        }
        pos += 2 + segLen;
      }
    }
  } catch {
    return null;
  }
  return null;
}

function clampImageTransformation(
  rawDims: { width: number; height: number } | null,
  maxWidthPx = 560,
  maxHeightPx = 720,
): { width: number; height: number } {
  if (!rawDims || rawDims.width <= 0 || rawDims.height <= 0) {
    return { width: 320, height: 200 };
  }
  const scale = Math.min(1, maxWidthPx / rawDims.width, maxHeightPx / rawDims.height);
  return {
    width: Math.max(1, Math.round(rawDims.width * scale)),
    height: Math.max(1, Math.round(rawDims.height * scale)),
  };
}

async function resolveExportImageParagraph(
  block: Extract<BlockNode, { kind: 'image' }>,
  assetContext?: ExportAssetContext,
): Promise<Paragraph> {
  let rawBuffer: Buffer | null = null;
  let filename = 'image.png';

  const assetMatch = DOC_ASSET_SRC_RE.exec(block.src);
  if (assetMatch) {
    const [, urlWsId, urlDocId, assetId] = assetMatch;
    if (
      assetContext &&
      urlWsId === assetContext.workspaceId &&
      urlDocId === assetContext.documentId &&
      assetId
    ) {
      try {
        rawBuffer = await assetContext.storage.getObject(
          `doc-assets/${assetContext.workspaceId}/${assetContext.documentId}/${assetId}`,
        );
        filename = assetId;
      } catch {
        rawBuffer = null;
      }
    }
  } else {
    const dataMatch = DATA_URI_IMAGE_RE.exec(block.src);
    if (dataMatch) {
      const extHint = dataMatch[1]!.toLowerCase();
      const base64Body = dataMatch[2]!.replace(/\s+/g, '');
      rawBuffer = Buffer.from(base64Body, 'base64');
      filename = `embedded.${extHint === 'jpeg' ? 'jpg' : extHint}`;
    }
  }

  if (rawBuffer && rawBuffer.length > 0) {
    try {
      const validated = validateImageAsset({
        originalname: filename,
        buffer: rawBuffer,
      });
      if (validated.ext === 'png' || validated.ext === 'jpeg' || validated.ext === 'gif') {
        const docxType: 'png' | 'jpg' | 'gif' = validated.ext === 'jpeg' ? 'jpg' : validated.ext;
        const dims = clampImageTransformation(
          getImagePixelDimensions(validated.buffer, validated.ext),
        );
        return new Paragraph({
          children: [
            new ImageRun({
              type: docxType,
              data: validated.buffer,
              transformation: dims,
              ...(block.alt
                ? {
                    altText: {
                      title: block.alt,
                      description: block.alt,
                      name: block.alt,
                    },
                  }
                : {}),
            }),
          ],
        });
      }
    } catch {
      // Fall through to safe placeholder text if asset fails validation
    }
  }

  return new Paragraph({
    children: [new TextRun(`[Image: ${block.alt ?? 'embedded image'}]`)],
  });
}

function buildDocxParagraphsForSimpleBlock(
  block: BlockNode,
  forcePageBreakBefore = false,
): Paragraph[] {
  const pbb =
    forcePageBreakBefore || ('pageBreakBefore' in block && Boolean(block.pageBreakBefore));

  if (block.kind === 'heading') {
    const heading =
      block.level === 1
        ? HeadingLevel.HEADING_1
        : block.level === 2
          ? HeadingLevel.HEADING_2
          : HeadingLevel.HEADING_3;
    return [
      new Paragraph({
        heading,
        ...(pbb ? { pageBreakBefore: true } : {}),
        children: buildDocxChildrenFromSegments(block.segments),
      }),
    ];
  }

  if (block.kind === 'paragraph') {
    return [
      new Paragraph({
        ...(pbb ? { pageBreakBefore: true } : {}),
        children: buildDocxChildrenFromSegments(block.segments),
      }),
    ];
  }

  if (block.kind === 'blockquote') {
    return [
      new Paragraph({
        indent: { left: 720 },
        ...(pbb ? { pageBreakBefore: true } : {}),
        children: buildDocxChildrenFromSegments(block.segments),
      }),
    ];
  }

  if (block.kind === 'codeBlock') {
    const lines = block.code.split('\n');
    return lines.map(
      (codeLine, idx) =>
        new Paragraph({
          indent: { left: 360 },
          ...(pbb && idx === 0 ? { pageBreakBefore: true } : {}),
          children: [new TextRun({ text: codeLine, font: 'Courier New' })],
        }),
    );
  }

  if (block.kind === 'bulletList') {
    return block.items.map(
      (item, idx) =>
        new Paragraph({
          bullet: { level: 0 },
          ...(pbb && idx === 0 ? { pageBreakBefore: true } : {}),
          children: buildDocxChildrenFromSegments(item),
        }),
    );
  }

  if (block.kind === 'orderedList') {
    return block.items.map(
      (item, idx) =>
        new Paragraph({
          numbering: { reference: 'synapse-ordered-list', level: 0 },
          ...(pbb && idx === 0 ? { pageBreakBefore: true } : {}),
          children: buildDocxChildrenFromSegments(item),
        }),
    );
  }

  if (block.kind === 'taskList') {
    return block.items.map(
      (item, idx) =>
        new Paragraph({
          bullet: { level: 0 },
          ...(pbb && idx === 0 ? { pageBreakBefore: true } : {}),
          children: [
            new TextRun(item.checked ? '☑ ' : '☐ '),
            ...buildDocxChildrenFromSegments(item.segments),
          ],
        }),
    );
  }

  if (block.kind === 'pageBreak') {
    return [
      new Paragraph({
        children: [new PageBreak()],
      }),
    ];
  }

  return [];
}

function buildSectionPageProperties(
  layout: PageLayout,
  sectionType?: (typeof SectionType)[keyof typeof SectionType],
): ISectionOptions['properties'] {
  const baseSize = PAPER_SIZES_MM[layout.paperSize];
  return {
    ...(sectionType ? { type: sectionType } : {}),
    page: {
      size: {
        width: mmToTwips(baseSize.width),
        height: mmToTwips(baseSize.height),
        orientation:
          layout.orientation === 'landscape' ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT,
      },
      margin: {
        top: mmToTwips(layout.margins.top),
        right: mmToTwips(layout.margins.right),
        bottom: mmToTwips(layout.margins.bottom),
        left: mmToTwips(layout.margins.left),
      },
    },
  };
}

export async function exportYDocToDocxBuffer(
  ydoc: Y.Doc,
  _fallbackTitle: string,
  assetContext?: ExportAssetContext,
): Promise<Buffer> {
  const activePages = listPagesSnapshot(ydoc).filter((p) => p.status === 'active');
  const sections: ISectionOptions[] = [];

  for (const page of activePages) {
    const pageLayout = getPageLayoutFromCrdt(ydoc, page.id);
    const blocks = extractBlocksFromFragment(getPageFragment(ydoc, page.id));
    let currentChildren: Array<Paragraph | Table> = [];

    const flushSection = () => {
      const isFirstSection = sections.length === 0;
      sections.push({
        properties: buildSectionPageProperties(
          pageLayout,
          isFirstSection ? undefined : SectionType.NEXT_PAGE,
        ),
        children: currentChildren.length > 0 ? currentChildren : [new Paragraph('')],
      });
      currentChildren = [];
    };

    for (const block of blocks) {
      if (block.kind === 'sectionBreak') {
        flushSection();
        continue;
      }

      if (block.kind === 'image') {
        currentChildren.push(await resolveExportImageParagraph(block, assetContext));
        continue;
      }

      if (block.kind === 'table') {
        const tableRows: TableRow[] = [];
        for (let rIdx = 0; rIdx < block.rows.length; rIdx += 1) {
          const row = block.rows[rIdx]!;
          const isHeaderRow = row.cells.length > 0 && row.cells.every((c) => c.isHeader);
          const tableCells: TableCell[] = [];

          for (let cIdx = 0; cIdx < row.cells.length; cIdx += 1) {
            const cell = row.cells[cIdx]!;
            const cellChildren: Paragraph[] = [];
            for (let bIdx = 0; bIdx < cell.blocks.length; bIdx += 1) {
              const innerBlock = cell.blocks[bIdx]!;
              const applyTablePbb =
                Boolean(block.pageBreakBefore) && rIdx === 0 && cIdx === 0 && bIdx === 0;
              if (innerBlock.kind === 'image') {
                cellChildren.push(await resolveExportImageParagraph(innerBlock, assetContext));
              } else {
                cellChildren.push(...buildDocxParagraphsForSimpleBlock(innerBlock, applyTablePbb));
              }
            }
            tableCells.push(
              new TableCell({
                columnSpan: cell.colspan > 1 ? cell.colspan : undefined,
                rowSpan: cell.rowspan > 1 ? cell.rowspan : undefined,
                children: cellChildren.length > 0 ? cellChildren : [new Paragraph('')],
              }),
            );
          }

          tableRows.push(
            new TableRow({
              ...(isHeaderRow ? { tableHeader: true } : {}),
              children: tableCells,
            }),
          );
        }

        currentChildren.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: tableRows,
          }),
        );
        continue;
      }

      currentChildren.push(...buildDocxParagraphsForSimpleBlock(block));
    }

    flushSection();
  }

  if (sections.length === 0) {
    sections.push({
      properties: buildSectionPageProperties(DEFAULT_PAGE_LAYOUT),
      children: [new Paragraph('')],
    });
  }

  const doc = new DocxDocument({
    numbering: {
      config: [
        {
          reference: 'synapse-ordered-list',
          levels: [
            {
              level: 0,
              format: LevelFormat.DECIMAL,
              text: '%1.',
              alignment: AlignmentType.START,
            },
          ],
        },
      ],
    },
    sections,
  });

  return Buffer.from(await Packer.toBuffer(doc));
}
