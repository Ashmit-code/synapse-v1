import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import StarterKit from '@tiptap/starter-kit';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { computePageDimensionsPx, DEFAULT_PAGE_LAYOUT, type PageLayout } from '@synapse/shared';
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
} from '../components/documents/pagination';

describe('Stage 2 — Production Pagination Components & Extensions', () => {
  afterEach(() => {
    cleanup();
  });
  it('renders PageChromeOverlay with exact A4 portrait, A4 landscape, and Letter dimensions', () => {
    const a4Portrait = computePageDimensionsPx(DEFAULT_PAGE_LAYOUT);
    const { rerender } = render(
      <PageChromeOverlay dims={a4Portrait} pageCount={3}>
        <div>Content</div>
      </PageChromeOverlay>,
    );

    const sheet1 = screen.getByTestId('page-sheet-1');
    expect(Number.parseFloat(sheet1.style.width)).toBeCloseTo(793.7, 1);
    expect(Number.parseFloat(sheet1.style.height)).toBeCloseTo(1122.5, 1);
    expect(screen.getByTestId('page-footer-1')).toHaveTextContent('Page 1 of 3');
    expect(screen.getByTestId('page-footer-3')).toHaveTextContent('Page 3 of 3');

    const a4Landscape = computePageDimensionsPx({
      ...DEFAULT_PAGE_LAYOUT,
      orientation: 'landscape',
    });
    rerender(
      <PageChromeOverlay dims={a4Landscape} pageCount={1}>
        <div>Content</div>
      </PageChromeOverlay>,
    );
    expect(Number.parseFloat(screen.getByTestId('page-sheet-1').style.width)).toBeCloseTo(
      1122.5,
      1,
    );
    expect(Number.parseFloat(screen.getByTestId('page-sheet-1').style.height)).toBeCloseTo(
      793.7,
      1,
    );

    const letterDims = computePageDimensionsPx({
      ...DEFAULT_PAGE_LAYOUT,
      paperSize: 'LETTER',
    });
    rerender(
      <PageChromeOverlay dims={letterDims} pageCount={1}>
        <div>Content</div>
      </PageChromeOverlay>,
    );
    expect(Number.parseFloat(screen.getByTestId('page-sheet-1').style.width)).toBeCloseTo(816, 1);
    expect(Number.parseFloat(screen.getByTestId('page-sheet-1').style.height)).toBeCloseTo(1056, 1);
  });

  it('configures paper size, orientation, margins, and scope in PageSetupModal', () => {
    const onApplyDocumentLayout = vi.fn();
    const onApplyPageLayout = vi.fn();
    const onResetPageLayout = vi.fn();
    const onClose = vi.fn();

    render(
      <PageSetupModal
        open={true}
        currentLayout={DEFAULT_PAGE_LAYOUT}
        hasPageOverride={true}
        pageTitle="Page 1"
        onClose={onClose}
        onApplyDocumentLayout={onApplyDocumentLayout}
        onApplyPageLayout={onApplyPageLayout}
        onResetPageLayout={onResetPageLayout}
      />,
    );

    fireEvent.change(screen.getByLabelText('Paper size'), { target: { value: 'LETTER' } });
    fireEvent.click(screen.getByTestId('page-setup-landscape'));
    fireEvent.click(screen.getByTestId('margin-preset-narrow'));
    fireEvent.change(screen.getByLabelText('Top (mm)'), { target: { value: '18.5' } });
    fireEvent.change(screen.getByLabelText('Apply to'), { target: { value: 'document' } });
    fireEvent.click(screen.getByTestId('page-setup-apply-btn'));

    expect(onApplyDocumentLayout).toHaveBeenCalledTimes(1);
    const applied: PageLayout = onApplyDocumentLayout.mock.calls[0]![0];
    expect(applied.paperSize).toBe('LETTER');
    expect(applied.orientation).toBe('landscape');
    expect(applied.margins).toEqual({ top: 18.5, right: 12.7, bottom: 12.7, left: 12.7 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('supports per-page layout overrides and resetting to document default in PageSetupModal', () => {
    const onApplyDocumentLayout = vi.fn();
    const onApplyPageLayout = vi.fn();
    const onResetPageLayout = vi.fn();
    const onClose = vi.fn();

    const { rerender } = render(
      <PageSetupModal
        open={true}
        currentLayout={DEFAULT_PAGE_LAYOUT}
        hasPageOverride={false}
        pageTitle="Page 1"
        onClose={onClose}
        onApplyDocumentLayout={onApplyDocumentLayout}
        onApplyPageLayout={onApplyPageLayout}
        onResetPageLayout={onResetPageLayout}
      />,
    );

    expect(screen.queryByText('Use document default')).toBeNull();
    fireEvent.change(screen.getByLabelText('Apply to'), { target: { value: 'page' } });
    fireEvent.click(screen.getByTestId('page-setup-landscape'));
    fireEvent.click(screen.getByTestId('page-setup-apply-btn'));

    expect(onApplyPageLayout).toHaveBeenCalledTimes(1);
    expect(onApplyPageLayout.mock.calls[0]![0].orientation).toBe('landscape');
    expect(onApplyDocumentLayout).not.toHaveBeenCalled();

    rerender(
      <PageSetupModal
        open={true}
        currentLayout={{ ...DEFAULT_PAGE_LAYOUT, orientation: 'landscape' }}
        hasPageOverride={true}
        pageTitle="Page 1"
        onClose={onClose}
        onApplyDocumentLayout={onApplyDocumentLayout}
        onApplyPageLayout={onApplyPageLayout}
        onResetPageLayout={onResetPageLayout}
      />,
    );

    fireEvent.click(screen.getByText('Use document default'));
    expect(onResetPageLayout).toHaveBeenCalledTimes(1);
  });

  it('supports pure <tbody> tables, PageBreak, SectionBreak, Image, and pageBreakBefore without mutating Y.Doc on reflow', () => {
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment('page:test');
    const dims = computePageDimensionsPx(DEFAULT_PAGE_LAYOUT);
    const paginationHandle = createPaginationPlugin(dims);

    const editor = new Editor({
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        TaskList,
        TaskItem.configure({ nested: true }),
        PaginatedTable,
        PaginatedTableRow,
        PaginatedTableCell,
        PaginatedTableHeader,
        PaginatedImage,
        PageBreakNode,
        SectionBreakNode,
        PageBreakBeforeExtension,
        Collaboration.configure({ fragment }),
      ],
    });

    editor.commands.setContent({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1, pageBreakBefore: true },
          content: [{ type: 'text', text: 'Chapter 1' }],
        },
        {
          type: 'table',
          content: [
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableHeader',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Col A' }] }],
                },
              ],
            },
            {
              type: 'tableRow',
              content: [
                {
                  type: 'tableCell',
                  content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Val 1' }] }],
                },
              ],
            },
          ],
        },
        { type: 'pageBreak' },
        { type: 'sectionBreak' },
        {
          type: 'image',
          attrs: { src: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=', alt: 'Tiny' },
        },
      ],
    });

    const html = editor.getHTML();
    expect(html).toContain('<table class="synapse-table"><tbody>');
    expect(html).not.toContain('<colgroup>');
    expect(html).toContain('data-page-break-before="true"');
    expect(html).toContain('data-explicit-page-break="true"');
    expect(html).toContain('data-section-break="true"');
    expect(html).toContain('class="synapse-image"');

    // Invariant: recomputing pagination never emits Y.Doc updates
    let yUpdates = 0;
    ydoc.on('update', () => {
      yUpdates += 1;
    });
    paginationHandle.setDimensions(
      computePageDimensionsPx({ ...DEFAULT_PAGE_LAYOUT, orientation: 'landscape' }),
    );
    paginationHandle.recompute(editor.view);
    expect(yUpdates).toBe(0);

    // Verify insertContent works for sectionBreak and pageBreak after an image
    editor.commands.insertContent({ type: 'sectionBreak' });
    expect(editor.getHTML()).toContain('data-section-break="true"');

    editor.destroy();
    ydoc.destroy();
  });
});
