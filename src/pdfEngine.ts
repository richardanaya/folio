import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from 'pdfjs-dist/types/src/display/api';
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
  private meta: DocumentMeta | null = null;
  private pageCache = new Map<number, PDFPageProxy>();
  private renderCache = new Map<string, CachedBitmap>();
  private activeTasks = new Map<HTMLCanvasElement, RenderTask>();
  private maxCacheEntries = 14;

  public async loadFromArrayBuffer(
    data: Uint8Array,
    fileName: string
  ): Promise<DocumentMeta> {
    await this.dispose();

    // Clone buffer because PDF.js transfers ownership to its worker
    const copy = new Uint8Array(data.byteLength);
    copy.set(data);

    const loadingTask = pdfjsLib.getDocument({
      data: copy,
      useSystemFonts: true,
    });

    const doc = await loadingTask.promise;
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
    for (const task of this.activeTasks.values()) {
      try {
        task.cancel();
      } catch {
        // Ignore cancellation errors
      }
    }
    this.activeTasks.clear();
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
      // Pages 2-3, 4-5, 6-7...
      const left = p % 2 === 0 ? p : p - 1;
      const right = left + 1;
      return right <= total ? [left, right] : [left];
    } else {
      // Pages 1-2, 3-4, 5-6...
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

    const cacheKey = `${pageNumber}@${pixelWidth}x${pixelHeight}`;
    const hit = this.renderCache.get(cacheKey);
    if (hit) {
      this.renderCache.delete(cacheKey);
      this.renderCache.set(cacheKey, hit);
      return { canvas: hit.canvas, cssWidth, cssHeight };
    }

    const offscreen = document.createElement('canvas');
    offscreen.width = pixelWidth;
    offscreen.height = pixelHeight;
    const ctx = offscreen.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not obtain 2D canvas context');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);

    const renderViewport = page.getViewport({ scale: cssScale * dpr });
    await page.render({
      canvasContext: ctx,
      viewport: renderViewport,
      canvas: offscreen,
    }).promise;

    this.storeInCache(cacheKey, {
      canvas: offscreen,
      width: pixelWidth,
      height: pixelHeight,
      key: cacheKey,
    });

    return { canvas: offscreen, cssWidth, cssHeight };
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
   * Renders a single page crisply onto a target canvas using an offscreen buffer
   * so the visible canvas never flickers blank during page turns or zooms.
   */
  public async renderPageToCanvas(
    pageNumber: number,
    targetCanvas: HTMLCanvasElement,
    maxCssWidth: number,
    maxCssHeight: number,
    zoom = 1
  ): Promise<{ cssWidth: number; cssHeight: number }> {
    const page = await this.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });

    // Fit cleanly inside available stage dimensions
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

    const cacheKey = `${pageNumber}@${pixelWidth}x${pixelHeight}`;
    const hit = this.renderCache.get(cacheKey);
    if (hit) {
      // Refresh LRU ordering
      this.renderCache.delete(cacheKey);
      this.renderCache.set(cacheKey, hit);
      this.blitCanvas(hit.canvas, targetCanvas, cssWidth, cssHeight);
      return { cssWidth, cssHeight };
    }

    // Cancel any previous in-flight render for this canvas
    const existing = this.activeTasks.get(targetCanvas);
    if (existing) {
      try {
        existing.cancel();
      } catch {
        // Ignore
      }
      this.activeTasks.delete(targetCanvas);
    }

    const offscreen = document.createElement('canvas');
    offscreen.width = pixelWidth;
    offscreen.height = pixelHeight;
    const ctx = offscreen.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Could not obtain 2D canvas context');

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);

    const renderViewport = page.getViewport({ scale: cssScale * dpr });
    const renderTask = page.render({
      canvasContext: ctx,
      viewport: renderViewport,
      canvas: offscreen,
    });

    this.activeTasks.set(targetCanvas, renderTask);

    try {
      await renderTask.promise;
    } catch (err: unknown) {
      const name = (err as { name?: string })?.name;
      if (name === 'RenderingCancelledException') {
        return { cssWidth, cssHeight };
      }
      throw err;
    } finally {
      if (this.activeTasks.get(targetCanvas) === renderTask) {
        this.activeTasks.delete(targetCanvas);
      }
    }

    this.storeInCache(cacheKey, {
      canvas: offscreen,
      width: pixelWidth,
      height: pixelHeight,
      key: cacheKey,
    });

    this.blitCanvas(offscreen, targetCanvas, cssWidth, cssHeight);
    return { cssWidth, cssHeight };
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

    const cacheKey = `${pageNumber}@${pixelWidth}x${pixelHeight}`;
    if (this.renderCache.has(cacheKey)) return;

    const offscreen = document.createElement('canvas');
    offscreen.width = pixelWidth;
    offscreen.height = pixelHeight;
    const ctx = offscreen.getContext('2d', { alpha: false });
    if (!ctx) return;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pixelWidth, pixelHeight);

    const renderViewport = page.getViewport({ scale: cssScale * dpr });
    try {
      await page.render({
        canvasContext: ctx,
        viewport: renderViewport,
        canvas: offscreen,
      }).promise;

      this.storeInCache(cacheKey, {
        canvas: offscreen,
        width: pixelWidth,
        height: pixelHeight,
        key: cacheKey,
      });
    } catch {
      // Ignore background prefetch errors
    }
  }

  /**
   * Renders a small thumbnail canvas for the page overview grid.
   */
  public async renderThumbnail(pageNumber: number, targetWidth = 220): Promise<HTMLCanvasElement> {
    const page = await this.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = targetWidth / base.width;
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) return canvas;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
      canvas,
    }).promise;

    return canvas;
  }

  /**
   * Renders a single high-resolution page canvas with paper finish applied,
   * used for individual leaves during 3D WebXR page turns.
   */
  public async renderSingleSpatialPage(
    pageNumber: number,
    paperFinish: PaperFinish,
    maxPageHeightPx = 1536
  ): Promise<{ canvas: HTMLCanvasElement; aspect: number }> {
    const page = await this.getPage(pageNumber);
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(maxPageHeightPx / base.height, 2.5);
    const vp = page.getViewport({ scale });

    const raw = document.createElement('canvas');
    raw.width = Math.max(1, Math.round(vp.width));
    raw.height = Math.max(1, Math.round(vp.height));
    const rctx = raw.getContext('2d', { alpha: false });
    if (rctx) {
      rctx.fillStyle = '#ffffff';
      rctx.fillRect(0, 0, raw.width, raw.height);
      await page.render({ canvasContext: rctx, viewport: vp, canvas: raw }).promise;
    }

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
   * Renders a high-resolution composite canvas (single page or open two-page book spread
   * with subtle center spine shadow and paper finish) for WebXR spatial textures.
   */
  public async renderSpatialTextureCanvas(
    pages: number[],
    paperFinish: PaperFinish,
    maxPageHeightPx = 1920
  ): Promise<{ canvas: HTMLCanvasElement; aspect: number }> {
    const renderedPages: HTMLCanvasElement[] = [];

    for (const pageNum of pages) {
      const page = await this.getPage(pageNum);
      const base = page.getViewport({ scale: 1 });
      const scale = Math.min(maxPageHeightPx / base.height, 2.8);
      const vp = page.getViewport({ scale });

      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(vp.width));
      c.height = Math.max(1, Math.round(vp.height));
      const ctx = c.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, c.width, c.height);
        await page.render({ canvasContext: ctx, viewport: vp, canvas: c }).promise;
      }
      renderedPages.push(c);
    }

    const composite = document.createElement('canvas');
    const cctx = composite.getContext('2d', { alpha: false });
    if (!cctx || renderedPages.length === 0) {
      composite.width = 512;
      composite.height = 512;
      return { canvas: composite, aspect: 1 };
    }

    if (renderedPages.length === 1) {
      const p = renderedPages[0];
      composite.width = p.width;
      composite.height = p.height;
      this.applyCanvasFilter(cctx, paperFinish);
      cctx.drawImage(p, 0, 0);
      cctx.filter = 'none';
    } else {
      const left = renderedPages[0];
      const right = renderedPages[1];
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
