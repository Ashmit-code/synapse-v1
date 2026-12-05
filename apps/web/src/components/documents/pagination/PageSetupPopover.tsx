import { useState } from 'react';
import {
  DEFAULT_MARGINS_MM,
  normalizePageLayout,
  type PageLayout,
  type PageOrientation,
  type PaperSize,
} from '@synapse/shared';
import { Button } from '../../ui/Button';

export interface PageSetupModalProps {
  open: boolean;
  currentLayout: PageLayout;
  hasPageOverride: boolean;
  pageTitle: string;
  onClose: () => void;
  onApplyDocumentLayout: (layout: PageLayout) => void;
  onApplyPageLayout: (layout: PageLayout) => void;
  onResetPageLayout: () => void;
}

const MARGIN_PRESETS: Array<{ id: string; label: string; value: number }> = [
  { id: 'default', label: 'Normal (25.4 mm)', value: DEFAULT_MARGINS_MM.top },
  { id: 'narrow', label: 'Narrow (12.7 mm)', value: 12.7 },
  { id: 'wide', label: 'Wide (35 mm)', value: 35 },
];

export function PageSetupModal(props: PageSetupModalProps) {
  if (!props.open) return null;
  return <PageSetupDialog {...props} />;
}

function PageSetupDialog({
  currentLayout,
  hasPageOverride,
  pageTitle,
  onClose,
  onApplyDocumentLayout,
  onApplyPageLayout,
  onResetPageLayout,
}: PageSetupModalProps) {
  const [paperSize, setPaperSize] = useState<PaperSize>(currentLayout.paperSize);
  const [orientation, setOrientation] = useState<PageOrientation>(currentLayout.orientation);
  const [topMm, setTopMm] = useState(String(currentLayout.margins.top));
  const [rightMm, setRightMm] = useState(String(currentLayout.margins.right));
  const [bottomMm, setBottomMm] = useState(String(currentLayout.margins.bottom));
  const [leftMm, setLeftMm] = useState(String(currentLayout.margins.left));
  const [scope, setScope] = useState<'document' | 'page'>(hasPageOverride ? 'page' : 'document');

  const parseMargin = (raw: string, fallback: number): number => {
    const parsed = Number.parseFloat(raw);
    if (!Number.isFinite(parsed) || parsed < 0) return fallback;
    return Math.min(80, Math.round(parsed * 10) / 10);
  };

  const applyPreset = (val: number) => {
    const str = String(val);
    setTopMm(str);
    setRightMm(str);
    setBottomMm(str);
    setLeftMm(str);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const nextLayout = normalizePageLayout({
      paperSize,
      orientation,
      margins: {
        top: parseMargin(topMm, currentLayout.margins.top),
        right: parseMargin(rightMm, currentLayout.margins.right),
        bottom: parseMargin(bottomMm, currentLayout.margins.bottom),
        left: parseMargin(leftMm, currentLayout.margins.left),
      },
    });
    if (scope === 'page') {
      onApplyPageLayout(nextLayout);
    } else {
      onApplyDocumentLayout(nextLayout);
    }
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="page-setup-title"
        data-testid="page-setup-dialog"
        className="w-full max-w-[440px] rounded-[8px] border border-border-subtle bg-paper p-6 shadow-lg"
      >
        <h2 id="page-setup-title" className="font-display text-[22px] font-medium text-ink">
          Page Setup
        </h2>
        <p className="mt-1 text-[13px] text-ink-secondary">
          Configure physical paper size, orientation, and margins.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label
                htmlFor="page-setup-paper"
                className="mb-1.5 block text-[12px] font-semibold text-ink-secondary"
              >
                Paper size
              </label>
              <select
                id="page-setup-paper"
                value={paperSize}
                onChange={(e) => setPaperSize(e.target.value as PaperSize)}
                className="w-full rounded-[6px] border border-border-subtle bg-paper px-2.5 py-2 text-[13px] text-ink focus:border-cherry focus:outline-none"
              >
                <option value="A4">A4 (210 × 297 mm)</option>
                <option value="LETTER">Letter (215.9 × 279.4 mm)</option>
              </select>
            </div>

            <div>
              <span className="mb-1.5 block text-[12px] font-semibold text-ink-secondary">
                Orientation
              </span>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  data-testid="page-setup-portrait"
                  onClick={() => setOrientation('portrait')}
                  className={[
                    'rounded-[6px] border px-2.5 py-2 text-[12px] font-medium cursor-pointer transition-colors',
                    orientation === 'portrait'
                      ? 'border-cherry bg-cherry-tint text-cherry'
                      : 'border-border-subtle bg-paper text-ink-secondary hover:bg-stone',
                  ].join(' ')}
                >
                  Portrait
                </button>
                <button
                  type="button"
                  data-testid="page-setup-landscape"
                  onClick={() => setOrientation('landscape')}
                  className={[
                    'rounded-[6px] border px-2.5 py-2 text-[12px] font-medium cursor-pointer transition-colors',
                    orientation === 'landscape'
                      ? 'border-cherry bg-cherry-tint text-cherry'
                      : 'border-border-subtle bg-paper text-ink-secondary hover:bg-stone',
                  ].join(' ')}
                >
                  Landscape
                </button>
              </div>
            </div>
          </div>

          <div>
            <span className="mb-1.5 block text-[12px] font-semibold text-ink-secondary">
              Margin presets
            </span>
            <div className="flex flex-wrap gap-1.5">
              {MARGIN_PRESETS.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  data-testid={`margin-preset-${preset.id}`}
                  onClick={() => applyPreset(preset.value)}
                  className="rounded-[6px] border border-border-subtle bg-alabaster px-2.5 py-1 text-[12px] font-medium text-ink-secondary hover:border-cherry hover:text-cherry cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2">
            <div>
              <label
                htmlFor="margin-top-mm"
                className="mb-1 block text-[11px] font-medium text-ink-muted"
              >
                Top (mm)
              </label>
              <input
                id="margin-top-mm"
                type="number"
                step="0.1"
                min="0"
                max="80"
                value={topMm}
                onChange={(e) => setTopMm(e.target.value)}
                className="w-full rounded-[6px] border border-border-subtle bg-paper px-2 py-1.5 font-mono text-[12px] text-ink focus:border-cherry focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="margin-right-mm"
                className="mb-1 block text-[11px] font-medium text-ink-muted"
              >
                Right (mm)
              </label>
              <input
                id="margin-right-mm"
                type="number"
                step="0.1"
                min="0"
                max="80"
                value={rightMm}
                onChange={(e) => setRightMm(e.target.value)}
                className="w-full rounded-[6px] border border-border-subtle bg-paper px-2 py-1.5 font-mono text-[12px] text-ink focus:border-cherry focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="margin-bottom-mm"
                className="mb-1 block text-[11px] font-medium text-ink-muted"
              >
                Bottom (mm)
              </label>
              <input
                id="margin-bottom-mm"
                type="number"
                step="0.1"
                min="0"
                max="80"
                value={bottomMm}
                onChange={(e) => setBottomMm(e.target.value)}
                className="w-full rounded-[6px] border border-border-subtle bg-paper px-2 py-1.5 font-mono text-[12px] text-ink focus:border-cherry focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="margin-left-mm"
                className="mb-1 block text-[11px] font-medium text-ink-muted"
              >
                Left (mm)
              </label>
              <input
                id="margin-left-mm"
                type="number"
                step="0.1"
                min="0"
                max="80"
                value={leftMm}
                onChange={(e) => setLeftMm(e.target.value)}
                className="w-full rounded-[6px] border border-border-subtle bg-paper px-2 py-1.5 font-mono text-[12px] text-ink focus:border-cherry focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="page-setup-scope"
              className="mb-1.5 block text-[12px] font-semibold text-ink-secondary"
            >
              Apply to
            </label>
            <select
              id="page-setup-scope"
              value={scope}
              onChange={(e) => setScope(e.target.value as 'document' | 'page')}
              className="w-full rounded-[6px] border border-border-subtle bg-paper px-2.5 py-2 text-[13px] text-ink focus:border-cherry focus:outline-none"
            >
              <option value="document">Entire document</option>
              <option value="page">This page only ({pageTitle})</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
            {hasPageOverride ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  onResetPageLayout();
                  onClose();
                }}
              >
                Use document default
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" size="sm" data-testid="page-setup-apply-btn">
                Apply
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
