import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api';
import type { DocumentMeta, LayoutMode, OutlineNode, PaperFinish } from './types';

// Configure bundled worker so it works reliably both locally and on GitHub Pages
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url
).toString();

interface CachedBitmap {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  key: string;
}

export class PdfEngine {
  private doc: PDFDocumentProxy | null = null;
  private docSessionId = 0;
  private meta: DocumentMeta | null = null;
  private pageCache = new Map<number, PDFPageProxy>();
  private renderCache = new Map<string, CachedBitmap>();
  private inFlightRenders = new Map<string, Promise<CachedBitmap>>();
  private pageQueues = new Map<number, Promise<void>>();
  private maxCacheEntries = 24;

  public async loadFromArrayBuffer(
    data: Uint8Array,
    fileName: string
  ): Promise<DocumentMeta> {
    await this.dispose();
    const session = ++this.docSessionId;

    // Clone buffer because PDF.js transfers ownership to its worker
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);

    const loadingTask = pdfjsLib.getDocument({
      data: copy,
      useSystemFonts: true,
    });

    const doc = await loadingTask.promise;
    if (session !== this.docSessionId) {
      await doc.destroy();
      throw new Error('Superseded document load');
    }
    this.doc = doc;

    let title = fileName.replace(/\.pdf$/i, '').trim() || 'Untitled Document';
    try {
      const metadata = await doc.getMetadata();
      const info = metadata?.info as Record<string, unknown> | undefined;
      if (info && typeof info.Title === 'string' && info.Title.trim().length > 0) {
        title = info.Title.trim();
      }
    } catch {
      // Fall back to filename
    }

    const outline = await this.extractOutline(doc);
    const id = `${fileName}::${data.byteLength}::${doc.numPages}`;

    this.meta = {
      id,
      title,
      fileName,
      pageCount: doc.numPages,
      outline,
    };

    return this.meta;
  }

  public getMeta(): DocumentMeta | null {
    return this.meta;
  }

  public getPageCount(): number {
    return this.doc?.numPages ?? 0;
  }

  public async dispose(): Promise<void> {
    this.docSessionId++;
    this.inFlightRenders.clear();
    this.pageQueues.clear();
    this.renderCache.clear();
    for (const page of this.pageCache.values()) {
      try {
        page.cleanup();
      } catch {
        // Ignore
      }
    }
    this.pageCache.clear();
    if (this.doc) {
      try {
        await this.doc.destroy();
      } catch {
        // Ignore
      }
      this.doc = null;
    }
    this.meta = null;
  }

  public async getPage(pageNumber: number): Promise<PDFPageProxy> {
    if (!this.doc) {
      throw new Error('No PDF document loaded');
    }
    const clamped = Math.max(1, Math.min(this.doc.numPages, pageNumber));
    const cached = this.pageCache.get(clamped);
    if (cached) return cached;

    const page = await this.doc.getPage(clamped);
    this.pageCache.set(clamped, page);
    return page;
  }

  /**
   * Computes which page numbers (1-indexed) appear together for a given anchor page
   * and spread configuration.
   */
  public getVisiblePages(
    currentPage: number,
    layout: LayoutMode,
    separateCover: boolean
  ): number[] {
    const total = this.getPageCount();
    if (total === 0) return [];
    const p = Math.max(1, Math.min(total, currentPage));

    if (layout === 'single' || total === 1) {
      return [p];
    }

    if (separateCover) {
      if (p === 1) return [1];
      const left = p % 2 === 0 ? p : p - 1;
      const right = left + 1;
      return right <= total ? [left, right] : [left];
    } else {
      const left = p % 2 === 1 ? p : p - 1;
      const right = left + 1;
      return right <= total ? [left, right] : [left];
    }
  }

  public getNextAnchorPage(
    currentPage: number,
    layout: LayoutMode,
    separateCover: boolean
  ): number {
    const total = this.getPageCount();
    const visible = this.getVisiblePages(currentPage, layout, separateCover);
    if (visible.length === 0) return 1;
    const lastVisible = visible[visible.length - 1];
    return Math.min(total, lastVisible + 1);
  }

  public getPrevAnchorPage(
    currentPage: number,
    layout: LayoutMode,
    separateCover: boolean
  ): number {
    const visible = this.getVisiblePages(currentPage, layout, separateCover);
    if (visible.length === 0) return 1;
    const firstVisible = visible[0];
    if (firstVisible <= 1) return 1;
    const target = firstVisible - 1;
    const prevSpread = this.getVisiblePages(target, layout, separateCover);
    return prevSpread[0] ?? 1;
  }

  /**
   * Serializes per-page PDF.js renders and deduplicates identical resolution requests
   * so prefetch, main view, thumbnails, and WebXR never race or corrupt the same page.
   */
  private async renderPageBitmap(
    pageNumber: number,
    pixelWidth: number,
    pixelHeight: number,
    scale: number
  ): Promise<CachedBitmap> {
    const session = this.docSessionId;
    const cacheKey = `${session}:${pageNumber}@${pixelWidth}x${pixelHeight}`;

    const hit = this.renderCache.get(cacheKey);
    if (hit) {
      this.renderCache.delete(cacheKey);
      this.renderCache.set(cacheKey, hit);
      return hit;
    }

    const inFlight = this.inFlightRenders.get(cacheKey);
    if (inFlight) {
      return inFlight;
    }

    const prevQueue = this.pageQueues.get(pageNumber) ?? Promise.resolve();

    let releaseQueue!: () => void;
    const nextQueue = new Promise<void>((resolve) => {
      releaseQueue = resolve;
    });
    this.pageQueues.set(pageNumber, prevQueue.then(() => nextQueue));

    const promise = (async (): Promise<CachedBitmap> => {
      try {
        await prevQueue;
        if (session !== this.docSessionId) {
          throw new Error('Document changed');
        }

        const cachedAfterWait = this.renderCache.get(cacheKey);
        if (cachedAfterWait) return cachedAfterWait;

        const page = await this.getPage(pageNumber);
        const offscreen = document.createElement('canvas');
        offscreen.width = pixelWidth;
        offscreen.height = pixelHeight;
        const ctx = offscreen.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('Could not obtain 2D canvas context');

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, pixelWidth, pixelHeight);

        const renderViewport = page.getViewport({ scale });
        await page.render({
          canvasContext: ctx,
          viewport: renderViewport,
          canvas: offscreen,
        }).promise;

        const entry: CachedBitmap = {
          canvas: offscreen,
          width: pixelWidth,
          height: pixelHeight,
          key: cacheKey,
        };
        if (session === this.docSessionId) {
          this.storeInCache(cacheKey, entry);
        }
        return entry;
      } finally {
        this.inFlightRenders.delete(cacheKey);
        releaseQueue();
      }
    })();

    this.inFlightRenders.set(cacheKey, promise);
    return promise;
  }

  /**
   * Renders a single page crisply to a cached offscreen canvas (HiDPI) without
   * touching any visible DOM canvas yet—ideal for double-buffered 3D page turns.
   */
  public async renderPageOffscreen(
    pageNumber: number,
    maxCssWidth: number,
    maxCssHeight: number,
    zoom = 1
  ): Promise<{ canvas: HTMLCanvasElement; cssWidth: number; cssHeight: number }> {
    const page = await this.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });

    const fitScale = Math.min(
      maxCssWidth / baseViewport.width,
      maxCssHeight / baseViewport.height
    );
    const cssScale = Math.max(0.15, fitScale * zoom);
    const cssWidth = Math.round(baseViewport.width * cssScale);
    const cssHeight = Math.round(baseViewport.height * cssScale);

    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const pixelWidth = Math.max(1, Math.round(cssWidth * dpr));
    const pixelHeight = Math.max(1, Math.round(cssHeight * dpr));

    const entry = await this.renderPageBitmap(
      pageNumber,
      pixelWidth,
      pixelHeight,
      cssScale * dpr
    );

    return { canvas: entry.canvas, cssWidth, cssHeight };
  }

  public blitToCanvas(
    source: HTMLCanvasElement,
    target: HTMLCanvasElement,
    cssWidth: number,
    cssHeight: number
  ): void {
    this.blitCanvas(source, target, cssWidth, cssHeight);
  }

  /**
   * Pre-renders a page quietly into the offscreen cache for instant page turns.
   */
  public async prefetchPage(
    pageNumber: number,
    maxCssWidth: number,
    maxCssHeight: number,
    zoom = 1
  ): Promise<void> {
    const total = this.getPageCount();
    if (pageNumber < 1 || pageNumber > total) return;

    try {
      await this.renderPageOffscreen(pageNumber, maxCssWidth, maxCssHeight, zoom);
    } catch {
      // Ignore background prefetch errors
    }
  }

  /**
   * Renders a small thumbnail canvas for the page overview grid (serialized per page).
   */
  public async renderThumbnail(pageNumber: number, targetWidth = 220): Promise<HTMLCanvasElement> {
    const page = await this.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = targetWidth / base.width;
    const w = Math.max(1, Math.round(base.width * scale));
    const h = Math.max(1, Math.round(base.height * scale));

    const entry = await this.renderPageBitmap(pageNumber, w, h, scale);
    const copy = document.createElement('canvas');
    copy.width = entry.width;
    copy.height = entry.height;
    copy.getContext('2d', { alpha: false })?.drawImage(entry.canvas, 0, 0);
    return copy;
  }

  /**
   * Renders a single high-resolution page canvas with paper finish applied,
   * backed by the deduplicated per-page cache so WebXR never re-renders the same page twice.
   */
  public async renderSingleSpatialPage(
    pageNumber: number,
    paperFinish: PaperFinish,
    maxPageHeightPx = 1800
  ): Promise<{ canvas: HTMLCanvasElement; aspect: number }> {
    const page = await this.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(maxPageHeightPx / base.height, 2.5);
    const w = Math.max(1, Math.round(base.width * scale));
    const h = Math.max(1, Math.round(base.height * scale));

    const entry = await this.renderPageBitmap(pageNumber, w, h, scale);
    const raw = entry.canvas;

    if (paperFinish === 'original') {
      return { canvas: raw, aspect: raw.width / raw.height };
    }

    const styled = document.createElement('canvas');
    styled.width = raw.width;
    styled.height = raw.height;
    const sctx = styled.getContext('2d', { alpha: false });
    if (sctx) {
      this.applyCanvasFilter(sctx, paperFinish);
      sctx.drawImage(raw, 0, 0);
      sctx.filter = 'none';
    }
    return { canvas: styled, aspect: styled.width / styled.height };
  }

  /**
   * Composes a high-resolution spatial texture canvas (single page or open two-page book spread
   * with subtle center spine shadow and paper finish) from deduplicated single-page renders.
   */
  public async renderSpatialTextureCanvas(
    pages: number[],
    paperFinish: PaperFinish,
    maxPageHeightPx = 1800
  ): Promise<{ canvas: HTMLCanvasElement; aspect: number }> {
    const renderedPages = await Promise.all(
      pages.map((pageNum) => this.renderSingleSpatialPage(pageNum, 'original', maxPageHeightPx))
    );

    const composite = document.createElement('canvas');
    const cctx = composite.getContext('2d', { alpha: false });
    if (!cctx || renderedPages.length === 0) {
      composite.width = 512;
      composite.height = 512;
      return { canvas: composite, aspect: 1 };
    }

    if (renderedPages.length === 1) {
      const p = renderedPages[0].canvas;
      composite.width = p.width;
      composite.height = p.height;
      this.applyCanvasFilter(cctx, paperFinish);
      cctx.drawImage(p, 0, 0);
      cctx.filter = 'none';
    } else {
      const left = renderedPages[0].canvas;
      const right = renderedPages[1].canvas;
      const h = Math.max(left.height, right.height);
      const wLeft = Math.round((left.width * h) / left.height);
      const wRight = Math.round((right.width * h) / right.height);

      composite.width = wLeft + wRight;
      composite.height = h;

      cctx.fillStyle = paperFinish === 'midnight' ? '#171513' : '#f7f3eb';
      cctx.fillRect(0, 0, composite.width, composite.height);

      this.applyCanvasFilter(cctx, paperFinish);
      cctx.drawImage(left, 0, 0, wLeft, h);
      cctx.drawImage(right, wLeft, 0, wRight, h);
      cctx.filter = 'none';

      // Subtle tactile book spine crease shadow down the middle
      const spineW = Math.max(24, Math.round(composite.width * 0.032));
      const grad = cctx.createLinearGradient(wLeft - spineW, 0, wLeft + spineW, 0);
      const shadowAlpha = paperFinish === 'midnight' ? 0.55 : 0.19;
      grad.addColorStop(0, 'rgba(15, 12, 10, 0)');
      grad.addColorStop(0.45, `rgba(15, 12, 10, ${shadowAlpha * 0.7})`);
      grad.addColorStop(0.5, `rgba(10, 8, 6, ${shadowAlpha})`);
      grad.addColorStop(0.55, `rgba(15, 12, 10, ${shadowAlpha * 0.7})`);
      grad.addColorStop(1, 'rgba(15, 12, 10, 0)');
      cctx.fillStyle = grad;
      cctx.fillRect(wLeft - spineW, 0, spineW * 2, h);
    }

    return {
      canvas: composite,
      aspect: composite.width / composite.height,
    };
  }

  private applyCanvasFilter(ctx: CanvasRenderingContext2D, finish: PaperFinish): void {
    if (finish === 'warm') {
      ctx.filter = 'sepia(16%) brightness(97%) contrast(98%)';
    } else if (finish === 'midnight') {
      ctx.filter = 'invert(90%) hue-rotate(180deg) sepia(12%) brightness(95%) contrast(96%)';
    } else {
      ctx.filter = 'none';
    }
  }

  private blitCanvas(
    source: HTMLCanvasElement,
    target: HTMLCanvasElement,
    cssWidth: number,
    cssHeight: number
  ): void {
    target.width = source.width;
    target.height = source.height;
    target.style.width = `${cssWidth}px`;
    target.style.height = `${cssHeight}px`;
    const ctx = target.getContext('2d', { alpha: false });
    if (!ctx) return;
    ctx.drawImage(source, 0, 0);
  }

  private storeInCache(key: string, entry: CachedBitmap): void {
    this.renderCache.set(key, entry);
    if (this.renderCache.size > this.maxCacheEntries) {
      const oldestKey = this.renderCache.keys().next().value;
      if (oldestKey) this.renderCache.delete(oldestKey);
    }
  }

  private async extractOutline(doc: PDFDocumentProxy): Promise<OutlineNode[]> {
    try {
      const raw = await doc.getOutline();
      if (!raw || raw.length === 0) return [];

      const resolveNode = async (item: (typeof raw)[number]): Promise<OutlineNode> => {
        let pageNumber: number | null = null;
        try {
          let dest = item.dest;
          if (typeof dest === 'string') {
            dest = await doc.getDestination(dest);
          }
          if (Array.isArray(dest) && dest[0]) {
            const pageIndex = await doc.getPageIndex(dest[0]);
            pageNumber = pageIndex + 1;
          }
        } catch {
          pageNumber = null;
        }

        const children = item.items
          ? await Promise.all(item.items.map((child) => resolveNode(child)))
          : [];

        return {
          title: item.title || 'Untitled Section',
          pageNumber,
          children,
        };
      };

      return await Promise.all(raw.map((item) => resolveNode(item)));
    } catch {
      return [];
    }
  }
}
