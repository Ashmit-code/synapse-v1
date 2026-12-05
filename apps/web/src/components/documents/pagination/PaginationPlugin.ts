import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import type { PageDimensionsPx } from '@synapse/shared';

export interface PaginationBreak {
  pageIndex: number;
  pos: number;
  kind:
    | 'block'
    | 'paragraph-line'
    | 'table-row'
    | 'list-item'
    | 'explicit'
    | 'section'
    | 'page-break-before';
  spacerPx: number;
}

export interface PaginationState {
  decorations: DecorationSet;
  pageCount: number;
  breaks: PaginationBreak[];
  lastMeasureMs: number;
}

export const paginationPluginKey = new PluginKey<PaginationState>('synapse-pagination');

interface VisualLine {
  top: number;
  bottom: number;
  left: number;
}

function createSpacerElement(heightPx: number, kind: string): HTMLElement {
  const el = document.createElement('span');
  el.className = 'pm-page-spacer';
  el.setAttribute('data-page-spacer', kind);
  el.setAttribute('aria-hidden', 'true');
  el.contentEditable = 'false';
  el.style.display = 'block';
  el.style.width = '100%';
  el.style.height = `${Math.max(0, heightPx).toFixed(2)}px`;
  el.style.pointerEvents = 'none';
  el.style.userSelect = 'none';
  return el;
}

function collectVisualLines(dom: HTMLElement): VisualLine[] {
  const rects: DOMRect[] = [];
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
  let textNode = walker.nextNode();
  while (textNode) {
    if (textNode.textContent && textNode.textContent.length > 0) {
      const range = document.createRange();
      range.selectNodeContents(textNode);
      const clientRects = range.getClientRects();
      for (let i = 0; i < clientRects.length; i += 1) {
        const r = clientRects[i];
        if (r && r.width > 0 && r.height > 0) {
          rects.push(r);
        }
      }
    }
    textNode = walker.nextNode();
  }

  if (rects.length === 0) {
    const fallback = dom.getBoundingClientRect();
    return fallback.height > 0
      ? [{ top: fallback.top, bottom: fallback.bottom, left: fallback.left }]
      : [];
  }

  rects.sort((a, b) => a.top - b.top);
  const lines: VisualLine[] = [];
  for (const r of rects) {
    const last = lines[lines.length - 1];
    if (!last || Math.abs(r.top - last.top) > 4) {
      lines.push({ top: r.top, bottom: r.bottom, left: r.left });
    } else {
      last.top = Math.min(last.top, r.top);
      last.bottom = Math.max(last.bottom, r.bottom);
      last.left = Math.min(last.left, r.left);
    }
  }
  return lines;
}

function findPosAtLineStart(
  view: EditorView,
  line: VisualLine,
  minPos: number,
  maxPos: number,
): number | null {
  const midY = (line.top + line.bottom) / 2;
  for (const offsetX of [2, 8]) {
    const coords = view.posAtCoords({
      left: line.left + offsetX,
      top: midY,
    });
    if (coords && coords.pos > minPos && coords.pos < maxPos) {
      return coords.pos;
    }
  }
  return null;
}

function breaksEqual(a: PaginationBreak[], b: PaginationBreak[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ba = a[i]!;
    const bb = b[i]!;
    if (
      ba.pageIndex !== bb.pageIndex ||
      ba.pos !== bb.pos ||
      ba.kind !== bb.kind ||
      Math.abs(ba.spacerPx - bb.spacerPx) > 0.25
    ) {
      return false;
    }
  }
  return true;
}

export function createPaginationPlugin(
  initialDimensions: PageDimensionsPx,
  onStateChange?: (state: PaginationState) => void,
): {
  plugin: Plugin<PaginationState>;
  recompute: (view: EditorView) => void;
  setDimensions: (dims: PageDimensionsPx) => void;
  setScrollWrapper: (el: HTMLElement | null) => void;
} {
  let currentDimensions = initialDimensions;
  let scrollWrapper: HTMLElement | null = null;
  let rafId: number | null = null;
  let isMeasuring = false;

  const computeAndApply = (view: EditorView) => {
    if (view.isDestroyed || !view.dom.isConnected || isMeasuring) return;
    isMeasuring = true;

    const t0 = performance.now();
    const dims = currentDimensions;
    const wrapper = scrollWrapper;
    const prevWrapperMinHeight = wrapper ? wrapper.style.minHeight : '';

    if (wrapper) {
      wrapper.style.minHeight = `${wrapper.offsetHeight}px`;
    }

    view.dom.classList.add('pm-measuring');

    const decorations: Decoration[] = [];
    const breaks: PaginationBreak[] = [];

    try {
      const editorRect = view.dom.getBoundingClientRect();
      const editorTop = editorRect.top;
      const pagePitch = dims.heightPx + dims.pageGapPx;

      const contentTop = (pageIdx: number) => pageIdx * pagePitch;
      const contentBottom = (pageIdx: number) => pageIdx * pagePitch + dims.contentHeightPx;

      let currentPage = 0;
      let shiftY = 0;

      const { doc } = view.state;
      let blockPos = 0;

      for (let i = 0; i < doc.childCount; i += 1) {
        const node = doc.child(i);
        const nodeSize = node.nodeSize;
        const dom = view.nodeDOM(blockPos);

        if (!(dom instanceof HTMLElement)) {
          blockPos += nodeSize;
          continue;
        }

        const rect = dom.getBoundingClientRect();
        const naturalTop = rect.top - editorTop;
        const naturalBottom = rect.bottom - editorTop;
        let curTop = naturalTop + shiftY;
        let curBottom = naturalBottom + shiftY;

        // Explicit pageBreak or sectionBreak node
        if (node.type.name === 'pageBreak' || node.type.name === 'sectionBreak') {
          const breakKind = node.type.name === 'sectionBreak' ? 'section' : 'explicit';
          if (curBottom > contentBottom(currentPage) + 0.5) {
            currentPage += 1;
            const preSpacer = Math.max(0, contentTop(currentPage) - curTop);
            if (preSpacer > 0.5) {
              decorations.push(
                Decoration.widget(blockPos, () => createSpacerElement(preSpacer, 'block'), {
                  side: -1,
                  key: `pb-pre-${blockPos}-${currentPage}`,
                }),
              );
              breaks.push({
                pageIndex: currentPage,
                pos: blockPos,
                kind: 'block',
                spacerPx: preSpacer,
              });
              shiftY += preSpacer;
              curTop += preSpacer;
              curBottom += preSpacer;
            }
          }
          currentPage += 1;
          const targetTop = contentTop(currentPage);
          const spacer = Math.max(0, targetTop - curBottom);
          if (spacer > 0.5) {
            decorations.push(
              Decoration.widget(blockPos + nodeSize, () => createSpacerElement(spacer, breakKind), {
                side: -1,
                key: `${breakKind}-${blockPos}-${currentPage}`,
              }),
            );
            breaks.push({
              pageIndex: currentPage,
              pos: blockPos + nodeSize,
              kind: breakKind,
              spacerPx: spacer,
            });
            shiftY += spacer;
          }
          blockPos += nodeSize;
          continue;
        }

        // pageBreakBefore attribute support (forces block onto next page if not already at page top)
        if (node.attrs?.pageBreakBefore === true && i > 0) {
          const marginTop = Number.parseFloat(window.getComputedStyle(dom).marginTop) || 0;
          if (curTop - marginTop > contentTop(currentPage) + 1) {
            currentPage += 1;
            const spacer = Math.max(0, contentTop(currentPage) - curTop);
            if (spacer > 0.5) {
              decorations.push(
                Decoration.widget(
                  blockPos,
                  () => createSpacerElement(spacer, 'page-break-before'),
                  { side: -1, key: `pbb-${blockPos}-${currentPage}` },
                ),
              );
              breaks.push({
                pageIndex: currentPage,
                pos: blockPos,
                kind: 'page-break-before',
                spacerPx: spacer,
              });
              shiftY += spacer;
              curTop += spacer;
              curBottom += spacer;
            }
          }
        }

        // Heading keep-with-next-paragraph check
        if (
          node.type.name === 'heading' &&
          curBottom <= contentBottom(currentPage) + 0.5 &&
          i + 1 < doc.childCount
        ) {
          const nextDom = view.nodeDOM(blockPos + nodeSize);
          if (nextDom instanceof HTMLElement) {
            const nextRect = nextDom.getBoundingClientRect();
            const nextCurTop = nextRect.top - editorTop + shiftY;
            const minKeepPx = Math.min(nextRect.height, 44);
            if (nextCurTop + minKeepPx > contentBottom(currentPage) + 0.5) {
              currentPage += 1;
              const spacer = Math.max(0, contentTop(currentPage) - curTop);
              if (spacer > 0.5) {
                decorations.push(
                  Decoration.widget(blockPos, () => createSpacerElement(spacer, 'keep-with-next'), {
                    side: -1,
                    key: `kwn-${blockPos}-${currentPage}`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: blockPos,
                  kind: 'block',
                  spacerPx: spacer,
                });
                shiftY += spacer;
                curTop += spacer;
                curBottom += spacer;
              }
            }
          }
        }

        // Check if block fits on current page
        if (curBottom <= contentBottom(currentPage) + 0.5) {
          blockPos += nodeSize;
          continue;
        }

        // Paragraph line-level splitting with widow/orphan control
        if (node.type.name === 'paragraph') {
          const lines = collectVisualLines(dom);
          const minOrphanLines = 2;
          const minWidowLines = 2;

          let splitStartIndex = 0;
          let handledBySplit = false;

          while (splitStartIndex < lines.length) {
            const pageBot = contentBottom(currentPage);
            const remainingLines = lines.slice(splitStartIndex);
            const fittingCount = remainingLines.filter(
              (l) => l.bottom - editorTop + shiftY <= pageBot + 0.5,
            ).length;

            if (fittingCount === remainingLines.length) {
              break;
            }

            let splitCount = fittingCount;
            if (
              remainingLines.length >= minOrphanLines + minWidowLines &&
              fittingCount > remainingLines.length - minWidowLines
            ) {
              splitCount = remainingLines.length - minWidowLines;
            }

            if (
              splitCount >= minOrphanLines &&
              remainingLines.length - splitCount >= minWidowLines
            ) {
              const lastFit = remainingLines[splitCount - 1];
              const firstNext = remainingLines[splitCount];
              const splitPos =
                lastFit && firstNext
                  ? findPosAtLineStart(view, firstNext, blockPos + 1, blockPos + nodeSize - 1)
                  : null;

              if (splitPos !== null && lastFit) {
                currentPage += 1;
                const lastFitCurBottom = lastFit.bottom - editorTop + shiftY;
                const spacer = Math.max(0, contentTop(currentPage) - lastFitCurBottom);
                decorations.push(
                  Decoration.widget(splitPos, () => createSpacerElement(spacer, 'paragraph-line'), {
                    side: -1,
                    key: `pline-${splitPos}-${currentPage}`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: splitPos,
                  kind: 'paragraph-line',
                  spacerPx: spacer,
                });
                shiftY += spacer;
                splitStartIndex += splitCount;
                handledBySplit = true;
                continue;
              }
            }

            // Cannot split cleanly -> push entire remaining paragraph or remaining lines to next page
            currentPage += 1;
            const firstRem = remainingLines[0];
            const targetAnchorTop =
              splitStartIndex === 0 || !firstRem ? curTop : firstRem.top - editorTop + shiftY;
            const spacer = Math.max(0, contentTop(currentPage) - targetAnchorTop);

            if (splitStartIndex === 0 && spacer > 0.5) {
              decorations.push(
                Decoration.widget(blockPos, () => createSpacerElement(spacer, 'block'), {
                  side: -1,
                  key: `blk-${blockPos}-${currentPage}`,
                }),
              );
              breaks.push({
                pageIndex: currentPage,
                pos: blockPos,
                kind: 'block',
                spacerPx: spacer,
              });
              shiftY += spacer;
              handledBySplit = true;
            } else if (splitStartIndex > 0 && firstRem && spacer > 0.5) {
              const remPos = findPosAtLineStart(
                view,
                firstRem,
                blockPos + 1,
                blockPos + nodeSize - 1,
              );
              if (remPos !== null) {
                decorations.push(
                  Decoration.widget(remPos, () => createSpacerElement(spacer, 'paragraph-line'), {
                    side: -1,
                    key: `pline-rem-${remPos}-${currentPage}`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: remPos,
                  kind: 'paragraph-line',
                  spacerPx: spacer,
                });
                shiftY += spacer;
                handledBySplit = true;
              }
            }
            const lastRem = remainingLines[remainingLines.length - 1];
            if (lastRem) {
              const remEndBottom = lastRem.bottom - editorTop + shiftY;
              while (remEndBottom > contentBottom(currentPage) + 0.5) {
                currentPage += 1;
              }
            }
            break;
          }

          if (handledBySplit) {
            blockPos += nodeSize;
            continue;
          }
        }

        // Table row-level pagination without corrupting ProseMirror table DOM
        if (node.type.name === 'table') {
          let rowPos = blockPos + 1;
          let pushedWholeTable = false;

          for (let r = 0; r < node.childCount; r += 1) {
            const rowNode = node.child(r);
            const rowDom = view.nodeDOM(rowPos);
            if (!(rowDom instanceof HTMLElement)) {
              rowPos += rowNode.nodeSize;
              continue;
            }

            const rowRect = rowDom.getBoundingClientRect();
            const rowCurTop = rowRect.top - editorTop + shiftY;
            const rowCurBottom = rowRect.bottom - editorTop + shiftY;

            if (rowCurBottom > contentBottom(currentPage) + 0.5) {
              currentPage += 1;
              const spacer = Math.max(0, contentTop(currentPage) - rowCurTop);

              if (r === 0 && !pushedWholeTable) {
                pushedWholeTable = true;
                decorations.push(
                  Decoration.widget(blockPos, () => createSpacerElement(spacer, 'table-block'), {
                    side: -1,
                    key: `tbl-${blockPos}-${currentPage}`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: blockPos,
                  kind: 'block',
                  spacerPx: spacer,
                });
                shiftY += spacer;
              } else if (spacer > 0.5) {
                let cellPos = rowPos + 1;
                for (let c = 0; c < rowNode.childCount; c += 1) {
                  const cellNode = rowNode.child(c);
                  decorations.push(
                    Decoration.node(cellPos, cellPos + cellNode.nodeSize, {
                      'data-pm-row-break': 'true',
                      style: `border-top: ${spacer.toFixed(2)}px solid transparent; background-clip: padding-box;`,
                    }),
                  );
                  cellPos += cellNode.nodeSize;
                }
                breaks.push({
                  pageIndex: currentPage,
                  pos: rowPos,
                  kind: 'table-row',
                  spacerPx: spacer,
                });
                shiftY += spacer;
              }

              const rowEndAfter = rowRect.bottom - editorTop + shiftY;
              while (rowEndAfter > contentBottom(currentPage) + 0.5) {
                currentPage += 1;
              }
            }

            rowPos += rowNode.nodeSize;
          }

          blockPos += nodeSize;
          continue;
        }

        // List item-level pagination (bulletList, orderedList, taskList)
        if (
          node.type.name === 'bulletList' ||
          node.type.name === 'orderedList' ||
          node.type.name === 'taskList'
        ) {
          let itemPos = blockPos + 1;
          let pushedWholeList = false;

          for (let li = 0; li < node.childCount; li += 1) {
            const itemNode = node.child(li);
            const itemDom = view.nodeDOM(itemPos);
            if (!(itemDom instanceof HTMLElement)) {
              itemPos += itemNode.nodeSize;
              continue;
            }

            const itemRect = itemDom.getBoundingClientRect();
            const itemCurTop = itemRect.top - editorTop + shiftY;
            const itemCurBottom = itemRect.bottom - editorTop + shiftY;

            if (itemCurBottom > contentBottom(currentPage) + 0.5) {
              currentPage += 1;
              const spacer = Math.max(0, contentTop(currentPage) - itemCurTop);

              if (li === 0 && !pushedWholeList) {
                pushedWholeList = true;
                decorations.push(
                  Decoration.widget(blockPos, () => createSpacerElement(spacer, 'list-block'), {
                    side: -1,
                    key: `lst-${blockPos}-${currentPage}`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: blockPos,
                  kind: 'block',
                  spacerPx: spacer,
                });
                shiftY += spacer;
              } else if (spacer > 0.5) {
                decorations.push(
                  Decoration.node(itemPos, itemPos + itemNode.nodeSize, {
                    'data-pm-item-break': 'true',
                    style: `border-top: ${spacer.toFixed(2)}px solid transparent; background-clip: padding-box;`,
                  }),
                );
                breaks.push({
                  pageIndex: currentPage,
                  pos: itemPos,
                  kind: 'list-item',
                  spacerPx: spacer,
                });
                shiftY += spacer;
              }

              const itemEndAfter = itemRect.bottom - editorTop + shiftY;
              while (itemEndAfter > contentBottom(currentPage) + 0.5) {
                currentPage += 1;
              }
            }

            itemPos += itemNode.nodeSize;
          }

          blockPos += nodeSize;
          continue;
        }

        // Default whole-block push to next page
        currentPage += 1;
        const spacer = Math.max(0, contentTop(currentPage) - curTop);
        if (spacer > 0.5) {
          decorations.push(
            Decoration.widget(blockPos, () => createSpacerElement(spacer, 'block'), {
              side: -1,
              key: `blk-${blockPos}-${currentPage}`,
            }),
          );
          breaks.push({
            pageIndex: currentPage,
            pos: blockPos,
            kind: 'block',
            spacerPx: spacer,
          });
          shiftY += spacer;
        }
        const finalBottom = curBottom + spacer;
        while (finalBottom > contentBottom(currentPage) + 0.5) {
          currentPage += 1;
        }
        blockPos += nodeSize;
      }

      const pageCount = Math.max(1, currentPage + 1);
      const lastMeasureMs = Math.round((performance.now() - t0) * 100) / 100;
      const prevPluginState = paginationPluginKey.getState(view.state);

      if (
        prevPluginState &&
        prevPluginState.pageCount === pageCount &&
        breaksEqual(prevPluginState.breaks, breaks)
      ) {
        return;
      }

      const nextDecoSet = DecorationSet.create(doc, decorations);

      const nextState: PaginationState = {
        decorations: nextDecoSet,
        pageCount,
        breaks,
        lastMeasureMs,
      };

      const tr = view.state.tr
        .setMeta(paginationPluginKey, nextState)
        .setMeta('addToHistory', false);
      view.dispatch(tr);
      onStateChange?.(nextState);
    } finally {
      view.dom.classList.remove('pm-measuring');
      if (wrapper) {
        wrapper.style.minHeight = prevWrapperMinHeight;
      }
      isMeasuring = false;
    }
  };

  const scheduleRecompute = (view: EditorView) => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
    }
    rafId = requestAnimationFrame(() => {
      rafId = null;
      computeAndApply(view);
    });
  };

  const plugin = new Plugin<PaginationState>({
    key: paginationPluginKey,
    state: {
      init(): PaginationState {
        return {
          decorations: DecorationSet.empty,
          pageCount: 1,
          breaks: [],
          lastMeasureMs: 0,
        };
      },
      apply(tr, value): PaginationState {
        const meta = tr.getMeta(paginationPluginKey) as PaginationState | undefined;
        if (meta) {
          return meta;
        }
        if (tr.docChanged) {
          return {
            ...value,
            decorations: value.decorations.map(tr.mapping, tr.doc),
          };
        }
        return value;
      },
    },
    props: {
      decorations(state) {
        return paginationPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
      },
    },
    view(editorView) {
      scheduleRecompute(editorView);

      let lastObservedWidth = editorView.dom.getBoundingClientRect().width;
      const resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0];
        const nextWidth = entry?.contentRect.width ?? editorView.dom.getBoundingClientRect().width;
        if (Math.abs(nextWidth - lastObservedWidth) > 0.5) {
          lastObservedWidth = nextWidth;
          scheduleRecompute(editorView);
        }
      });
      resizeObserver.observe(editorView.dom);

      const handleImageLoad = (event: Event) => {
        if (event.target instanceof HTMLImageElement) {
          scheduleRecompute(editorView);
        }
      };
      editorView.dom.addEventListener('load', handleImageLoad, true);

      let cancelled = false;
      if (typeof document !== 'undefined' && document.fonts?.ready) {
        void document.fonts.ready.then(() => {
          if (!cancelled && !editorView.isDestroyed) {
            scheduleRecompute(editorView);
          }
        });
      }

      return {
        update(view, prevState) {
          if (!view.state.doc.eq(prevState.doc)) {
            scheduleRecompute(view);
          }
        },
        destroy() {
          cancelled = true;
          if (rafId !== null) cancelAnimationFrame(rafId);
          resizeObserver.disconnect();
          editorView.dom.removeEventListener('load', handleImageLoad, true);
        },
      };
    },
  });

  return {
    plugin,
    recompute: computeAndApply,
    setDimensions: (nextDims: PageDimensionsPx) => {
      currentDimensions = nextDims;
    },
    setScrollWrapper: (el: HTMLElement | null) => {
      scrollWrapper = el;
    },
  };
}
