import { Extension, Node, mergeAttributes } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import {
  cacheDocumentAssetBlobOffline,
  getCachedDocumentAssetBlobOffline,
} from '../../../lib/offlineStore';

export const PaginatedTable = Table.extend({
  renderHTML({ HTMLAttributes }) {
    return ['table', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), ['tbody', 0]];
  },
}).configure({
  resizable: false,
  renderWrapper: false,
  HTMLAttributes: {
    class: 'synapse-table',
  },
});

export const PaginatedTableRow = TableRow;
export const PaginatedTableCell = TableCell;
export const PaginatedTableHeader = TableHeader;

const DOCUMENT_ASSET_URL_RE = /\/api\/workspaces\/([^/]+)\/documents\/[^/]+\/assets\/[^/?#]+$/i;

export const PaginatedImage = Image.extend({
  addNodeView() {
    return ({ node }) => {
      const img = document.createElement('img');
      img.className = 'synapse-image';
      let currentObjectUrl: string | null = null;
      let cancelled = false;

      const revokeCurrent = () => {
        if (currentObjectUrl) {
          URL.revokeObjectURL(currentObjectUrl);
          currentObjectUrl = null;
        }
      };

      const applyAttrs = (attrs: Record<string, unknown>) => {
        const src = typeof attrs.src === 'string' ? attrs.src : '';
        const alt = typeof attrs.alt === 'string' ? attrs.alt : '';
        const title = typeof attrs.title === 'string' ? attrs.title : '';

        if (alt) img.alt = alt;
        else img.removeAttribute('alt');
        if (title) img.title = title;
        else img.removeAttribute('title');

        const assetMatch = DOCUMENT_ASSET_URL_RE.exec(src);
        if (!assetMatch) {
          revokeCurrent();
          img.src = src;
          return;
        }

        const workspaceId = assetMatch[1] ?? 'unknown';
        void (async () => {
          try {
            const cached = await getCachedDocumentAssetBlobOffline(src);
            if (cancelled) return;
            if (cached) {
              revokeCurrent();
              currentObjectUrl = URL.createObjectURL(cached);
              img.src = currentObjectUrl;
              return;
            }
            const response = await fetch(src, { credentials: 'include' });
            if (cancelled) return;
            if (response.ok) {
              const blob = await response.blob();
              if (cancelled) return;
              await cacheDocumentAssetBlobOffline(src, workspaceId, blob.type, blob);
              if (cancelled) return;
              revokeCurrent();
              currentObjectUrl = URL.createObjectURL(blob);
              img.src = currentObjectUrl;
              return;
            }
          } catch {
            // Fall back to direct URL if offline or cache lookup fails
          }
          if (!cancelled) {
            img.src = src;
          }
        })();
      };

      applyAttrs(node.attrs);

      return {
        dom: img,
        update(updatedNode) {
          if (updatedNode.type.name !== 'image') return false;
          if (
            updatedNode.attrs.src !== node.attrs.src ||
            updatedNode.attrs.alt !== node.attrs.alt ||
            updatedNode.attrs.title !== node.attrs.title
          ) {
            node = updatedNode;
            applyAttrs(updatedNode.attrs);
          }
          return true;
        },
        destroy() {
          cancelled = true;
          revokeCurrent();
        },
      };
    };
  },
}).configure({
  inline: false,
  allowBase64: true,
  HTMLAttributes: {
    class: 'synapse-image',
  },
});

export const PageBreakNode = Node.create({
  name: 'pageBreak',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  parseHTML() {
    return [{ tag: 'div[data-explicit-page-break="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-explicit-page-break': 'true',
        class: 'synapse-page-break',
      }),
      ['span', { class: 'synapse-page-break-label' }, 'Page Break'],
    ];
  },

  addKeyboardShortcuts() {
    return {
      'Mod-Enter': () =>
        this.editor
          .chain()
          .focus()
          .insertContent([{ type: 'pageBreak' }, { type: 'paragraph' }])
          .run(),
    };
  },
});

export const SectionBreakNode = Node.create({
  name: 'sectionBreak',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  parseHTML() {
    return [{ tag: 'div[data-section-break="true"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'div',
      mergeAttributes(HTMLAttributes, {
        'data-section-break': 'true',
        class: 'synapse-section-break',
      }),
      ['span', { class: 'synapse-section-break-label' }, 'Section Break'],
    ];
  },
});

export const PageBreakBeforeExtension = Extension.create({
  name: 'pageBreakBefore',

  addGlobalAttributes() {
    return [
      {
        types: [
          'heading',
          'paragraph',
          'blockquote',
          'codeBlock',
          'table',
          'bulletList',
          'orderedList',
          'taskList',
        ],
        attributes: {
          pageBreakBefore: {
            default: false,
            parseHTML: (element) => element.getAttribute('data-page-break-before') === 'true',
            renderHTML: (attributes) => {
              if (!attributes.pageBreakBefore) {
                return {};
              }
              return { 'data-page-break-before': 'true' };
            },
          },
        },
      },
    ];
  },
});
