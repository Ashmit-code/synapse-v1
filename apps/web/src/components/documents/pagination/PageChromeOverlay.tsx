import type { CSSProperties, ReactNode, RefObject } from 'react';
import type { PageDimensionsPx } from '@synapse/shared';

export interface PageChromeOverlayProps {
  dims: PageDimensionsPx;
  pageCount: number;
  stageRef?: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}

export function PageChromeOverlay({ dims, pageCount, stageRef, children }: PageChromeOverlayProps) {
  const safePageCount = Math.max(1, pageCount);
  const pagePitch = dims.heightPx + dims.pageGapPx;
  const totalStageHeight =
    safePageCount * dims.heightPx + Math.max(0, safePageCount - 1) * dims.pageGapPx;

  return (
    <div className="synapse-page-viewport" data-testid="paginated-viewport">
      <div
        ref={stageRef}
        className="synapse-page-stage"
        data-testid="paginated-stage"
        data-page-count={safePageCount}
        style={{
          width: `${dims.widthPx}px`,
          height: `${totalStageHeight}px`,
        }}
      >
        {/* Physical #FAFBF5 paper sheets separated by #F3F3E7 Alabaster gaps */}
        <div
          className="synapse-page-sheets"
          style={{ gap: `${dims.pageGapPx}px` }}
          aria-hidden="true"
        >
          {Array.from({ length: safePageCount }, (_, index) => (
            <div
              key={index}
              className="synapse-page-sheet"
              data-testid={`page-sheet-${index + 1}`}
              style={{
                width: `${dims.widthPx}px`,
                height: `${dims.heightPx}px`,
              }}
            >
              <div className="synapse-page-footer" data-testid={`page-footer-${index + 1}`}>
                Page {index + 1} of {safePageCount}
              </div>
            </div>
          ))}
        </div>

        {/* Continuous ProseMirror / Tiptap Editor Layer */}
        <div
          className="synapse-editor-layer"
          style={
            {
              top: `${dims.marginTopPx}px`,
              left: `${dims.marginLeftPx}px`,
              width: `${dims.contentWidthPx}px`,
              '--synapse-page-content-height': `${dims.contentHeightPx}px`,
            } as CSSProperties
          }
        >
          {children}
        </div>

        {/* Inter-page Alabaster gap masks (z-index: 3, pointer-events: none) to prevent table/row-break bleed */}
        {safePageCount > 1 ? (
          <div className="synapse-page-masks" aria-hidden="true">
            {Array.from({ length: safePageCount - 1 }, (_, index) => {
              const gapTop = index * pagePitch + dims.heightPx;
              return (
                <div
                  key={index}
                  className="synapse-page-gap-mask"
                  style={{
                    top: `${gapTop}px`,
                    height: `${dims.pageGapPx}px`,
                  }}
                />
              );
            })}
          </div>
        ) : null}
      </div>
    </div>
  );
}
