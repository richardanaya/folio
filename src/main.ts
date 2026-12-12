import './styles.css';
import { PdfEngine } from './pdfEngine';
import { generateSamplePdf } from './samplePdf';
import { SpatialXrReader } from './xrReader';
import type { Atmosphere, DocumentMeta, LayoutMode, OutlineNode, PaperFinish, ReaderSettings } from './types';

const SETTINGS_KEY = 'folio.settings.v2';
const POSITIONS_KEY = 'folio.positions.v1';

class FolioApp {
  private engine = new PdfEngine();
  private xrReader: SpatialXrReader | null = null;

  private meta: DocumentMeta | null = null;
  private currentPage = 1;
  private lastRenderedVisible: number[] = [];
  private hasPaintedCurrentDoc = false;
  private isLoadingSpread = false;
  private slowRenderTimer: number | null = null;
  private prefetchTimer: number | null = null;
  private zoomCommitTimer: number | null = null;
  private zoom = 1;
  private renderedZoom = 1;
  private panX = 0;
  private panY = 0;
  private isXrOpen = false;

  private settings: ReaderSettings = {
    atmosphere: 'nocturne',
    paperFinish: 'original',
    layout: 'spread',
    separateCover: false,
  };

  // DOM references
  private fileInput = document.getElementById('file-input') as HTMLInputElement;
  private landing = document.getElementById('landing') as HTMLElement;
  private dropFolio = document.getElementById('drop-folio') as HTMLButtonElement;
  private btnSample = document.getElementById('btn-sample') as HTMLButtonElement;
  private dragOverlay = document.getElementById('drag-overlay') as HTMLElement;

  private reader = document.getElementById('reader') as HTMLElement;
  private hudTop = document.getElementById('hud-top') as HTMLElement;
  private hudBottom = document.getElementById('hud-bottom') as HTMLElement;
  private stageViewport = document.getElementById('stage-viewport') as HTMLElement;
  private pageSpread = document.getElementById('page-spread') as HTMLElement;
  private sheetLeft = document.getElementById('sheet-left') as HTMLElement;
  private sheetRight = document.getElementById('sheet-right') as HTMLElement;
  private spineShadow = document.getElementById('spine-shadow') as HTMLElement;
  private canvasLeft = document.getElementById('canvas-left') as HTMLCanvasElement;
  private canvasRight = document.getElementById('canvas-right') as HTMLCanvasElement;
  private flipLayer = document.getElementById('flip-layer') as HTMLElement;
  private flipUnderShadow = document.getElementById('flip-under-shadow') as HTMLElement;
  private flipLeaf = document.getElementById('flip-leaf') as HTMLElement;
  private flipCanvasFront = document.getElementById('flip-canvas-front') as HTMLCanvasElement;
  private flipCanvasBack = document.getElementById('flip-canvas-back') as HTMLCanvasElement;

  private docTitle = document.getElementById('doc-title') as HTMLElement;
  private btnCloseDoc = document.getElementById('btn-close-doc') as HTMLButtonElement;
  private btnDrawer = document.getElementById('btn-drawer') as HTMLButtonElement;
  private btnAppearance = document.getElementById('btn-appearance') as HTMLButtonElement;
  private btnEnterXr = document.getElementById('btn-enter-xr') as HTMLButtonElement;
  private btnFullscreen = document.getElementById('btn-fullscreen') as HTMLButtonElement;
  private btnShortcuts = document.getElementById('btn-shortcuts') as HTMLButtonElement;

  private navZonePrev = document.getElementById('nav-zone-prev') as HTMLButtonElement;
  private navZoneNext = document.getElementById('nav-zone-next') as HTMLButtonElement;
  private btnPrev = document.getElementById('btn-prev') as HTMLButtonElement;
  private btnNext = document.getElementById('btn-next') as HTMLButtonElement;
  private btnSpread = document.getElementById('btn-spread') as HTMLButtonElement;
  private btnZoomOut = document.getElementById('btn-zoom-out') as HTMLButtonElement;
  private btnZoomReset = document.getElementById('btn-zoom-reset') as HTMLButtonElement;
  private btnZoomIn = document.getElementById('btn-zoom-in') as HTMLButtonElement;

  private btnPageJump = document.getElementById('btn-page-jump') as HTMLButtonElement;
  private pageLabel = document.getElementById('page-label') as HTMLElement;
  private pageTotal = document.getElementById('page-total') as HTMLElement;
  private pageJumpInput = document.getElementById('page-jump-input') as HTMLInputElement;

  private scrubber = document.getElementById('scrubber') as HTMLElement;
  private scrubberFill = document.getElementById('scrubber-fill') as HTMLElement;
  private scrubberTooltip = document.getElementById('scrubber-tooltip') as HTMLElement;
  private progressHairlineFill = document.getElementById('progress-hairline-fill') as HTMLElement;

  private appearancePopover = document.getElementById('appearance-popover') as HTMLElement;
  private chkSeparateCover = document.getElementById('chk-separate-cover') as HTMLInputElement;

  private drawerBackdrop = document.getElementById('drawer-backdrop') as HTMLElement;
  private overviewDrawer = document.getElementById('overview-drawer') as HTMLElement;
  private btnCloseDrawer = document.getElementById('btn-close-drawer') as HTMLButtonElement;
  private tabPages = document.getElementById('tab-pages') as HTMLButtonElement;
  private tabOutline = document.getElementById('tab-outline') as HTMLButtonElement;
  private drawerPages = document.getElementById('drawer-pages') as HTMLElement;
  private drawerOutline = document.getElementById('drawer-outline') as HTMLElement;

  private xrStage = document.getElementById('xr-stage') as HTMLElement;
  private xrCanvasHost = document.getElementById('xr-canvas-host') as HTMLElement;
  private xrStatusText = document.getElementById('xr-status-text') as HTMLElement;
  private xrHintText = document.getElementById('xr-hint-text') as HTMLElement;
  private btnXrVr = document.getElementById('btn-xr-vr') as HTMLButtonElement;
  private btnXrAr = document.getElementById('btn-xr-ar') as HTMLButtonElement;
  private btnXrExit = document.getElementById('btn-xr-exit') as HTMLButtonElement;

  private shortcutsModal = document.getElementById('shortcuts-modal') as HTMLElement;
  private btnCloseShortcuts = document.getElementById('btn-close-shortcuts') as HTMLButtonElement;
  private loadingOverlay = document.getElementById('loading-overlay') as HTMLElement;
  private toastEl = document.getElementById('toast') as HTMLElement;

  // Interaction timers & state
  private dragDepth = 0;
  private hudTimer: number | null = null;
  private toastTimer: number | null = null;
  private resizeTimer: number | null = null;
  private renderVersion = 0;
  private isHudHovered = false;
  private isScrubbing = false;
  private thumbObserver: IntersectionObserver | null = null;
  private thumbnailsBuiltForDocId: string | null = null;

  // Panning & flip state
  private isPanning = false;
  private panMoved = false;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginX = 0;
  private panOriginY = 0;
  private finishFlipCallback: (() => void) | null = null;
  private flipTimer: number | null = null;

  // Touch swipe state
  private touchStartX = 0;
  private touchStartY = 0;

  constructor() {
    this.loadSettings();
    this.applyAppearance();
    this.bindEvents();
  }

  // ---------------------------------------------------------------------------
  // Settings & Position Persistence
  // ---------------------------------------------------------------------------

  private loadSettings(): void {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Partial<ReaderSettings>;
      if (parsed.atmosphere === 'nocturne' || parsed.atmosphere === 'sepia' || parsed.atmosphere === 'ivory') {
        this.settings.atmosphere = parsed.atmosphere;
      }
      if (parsed.paperFinish === 'original' || parsed.paperFinish === 'warm' || parsed.paperFinish === 'midnight') {
        this.settings.paperFinish = parsed.paperFinish;
      }
      if (parsed.layout === 'single' || parsed.layout === 'spread') {
        this.settings.layout = parsed.layout;
      }
      if (typeof parsed.separateCover === 'boolean') {
        this.settings.separateCover = parsed.separateCover;
      }
    } catch {
      // Ignore storage errors
    }
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      // Ignore
    }
  }

  private getSavedPage(docId: string): number {
    try {
      const raw = localStorage.getItem(POSITIONS_KEY);
      if (!raw) return 1;
      const map = JSON.parse(raw) as Record<string, number>;
      const saved = map[docId];
      return typeof saved === 'number' && saved >= 1 ? saved : 1;
    } catch {
      return 1;
    }
  }

  private savePagePosition(docId: string, page: number): void {
    try {
      const raw = localStorage.getItem(POSITIONS_KEY);
      const map: Record<string, number> = raw ? (JSON.parse(raw) as Record<string, number>) : {};
      map[docId] = page;
      const keys = Object.keys(map);
      if (keys.length > 40) {
        delete map[keys[0]];
      }
      localStorage.setItem(POSITIONS_KEY, JSON.stringify(map));
    } catch {
      // Ignore
    }
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------

  private bindEvents(): void {
    // Center folio click & file input
    this.dropFolio.addEventListener('click', () => {
      this.fileInput.value = '';
      this.fileInput.click();
    });

    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      if (file) void this.openFile(file);
    });

    this.btnSample.addEventListener('click', () => {
      void this.openSampleMonograph();
    });

    // Whole-page drag & drop anywhere
    window.addEventListener('dragenter', (e) => {
      if (!this.hasFileDrag(e)) return;
      e.preventDefault();
      this.dragDepth++;
      this.dragOverlay.classList.remove('hidden');
    });

    window.addEventListener('dragover', (e) => {
      if (!this.hasFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    window.addEventListener('dragleave', (e) => {
      if (!this.hasFileDrag(e)) return;
      e.preventDefault();
      this.dragDepth = Math.max(0, this.dragDepth - 1);
      if (this.dragDepth === 0) {
        this.dragOverlay.classList.add('hidden');
      }
    });

    window.addEventListener('drop', (e) => {
      e.preventDefault();
      this.dragDepth = 0;
      this.dragOverlay.classList.add('hidden');
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void this.openFile(file);
      }
    });

    // Top HUD controls
    this.btnCloseDoc.addEventListener('click', () => this.returnToLanding());
    this.btnDrawer.addEventListener('click', () => this.toggleDrawer());
    this.btnAppearance.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleAppearancePopover();
    });
    this.btnEnterXr.addEventListener('click', () => void this.openXrMode());
    this.btnFullscreen.addEventListener('click', () => void this.toggleFullscreen());
    this.btnShortcuts.addEventListener('click', () => this.toggleShortcutsModal(true));

    // Page navigation
    this.navZonePrev.addEventListener('click', () => void this.prevPage());
    this.navZoneNext.addEventListener('click', () => void this.nextPage());
    this.btnPrev.addEventListener('click', () => void this.prevPage());
    this.btnNext.addEventListener('click', () => void this.nextPage());
    this.btnSpread.addEventListener('click', () => void this.toggleSpread());

    // Zoom
    this.btnZoomIn.addEventListener('click', () => void this.setZoom(this.zoom + 0.2));
    this.btnZoomOut.addEventListener('click', () => void this.setZoom(this.zoom - 0.2));
    this.btnZoomReset.addEventListener('click', () => void this.setZoom(1));

    // Direct click on pages to flip like a real open book (at default zoom)
    this.sheetLeft.addEventListener('click', (e) => {
      if (this.panMoved || !this.meta || this.zoom > 1.02) return;
      if (this.lastRenderedVisible.length === 2) {
        void this.prevPage();
      } else {
        // Single page or solo cover: right half opens/advances, left half turns back
        const rect = this.sheetLeft.getBoundingClientRect();
        const relX = (e.clientX - rect.left) / Math.max(1, rect.width);
        if (this.currentPage === 1 || relX >= 0.42) {
          void this.nextPage();
        } else {
          void this.prevPage();
        }
      }
    });

    this.sheetRight.addEventListener('click', () => {
      if (this.panMoved || !this.meta || this.zoom > 1.02) return;
      void this.nextPage();
    });

    // Click-and-drag panning when zoomed in
    this.stageViewport.addEventListener('pointerdown', (e) => {
      this.panMoved = false;
      if (this.zoom <= 1.02) return;
      if ((e.target as HTMLElement).closest('button')) return;
      this.isPanning = true;
      this.panStartX = e.clientX;
      this.panStartY = e.clientY;
      this.panOriginX = this.panX;
      this.panOriginY = this.panY;
      this.stageViewport.classList.add('is-panning');
    });

    window.addEventListener('pointermove', (e) => {
      if (this.meta && !this.isXrOpen) {
        this.wakeHud();
      }
      if (!this.isPanning) return;
      const dx = e.clientX - this.panStartX;
      const dy = e.clientY - this.panStartY;
      if (Math.hypot(dx, dy) > 5) this.panMoved = true;
      this.panX = this.panOriginX + dx;
      this.panY = this.panOriginY + dy;
      this.clampPan();
      this.applyPanTransform();
    });

    window.addEventListener('pointerup', () => {
      if (this.isPanning) {
        this.isPanning = false;
        this.stageViewport.classList.remove('is-panning');
      }
      this.isScrubbing = false;
    });

    // Touch swipe page turning
    this.stageViewport.addEventListener(
      'touchstart',
      (e) => {
        if (e.touches.length !== 1) return;
        this.touchStartX = e.touches[0].clientX;
        this.touchStartY = e.touches[0].clientY;
        this.wakeHud();
      },
      { passive: true }
    );

    this.stageViewport.addEventListener(
      'touchend',
      (e) => {
        if (this.zoom > 1.05 || e.changedTouches.length !== 1) return;
        const dx = e.changedTouches[0].clientX - this.touchStartX;
        const dy = e.changedTouches[0].clientY - this.touchStartY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          if (dx < 0) void this.nextPage();
          else void this.prevPage();
        }
      },
      { passive: true }
    );

    // Mouse wheel zooms smoothly in/out around the mouse cursor (never below default 100%)
    this.stageViewport.addEventListener(
      'wheel',
      (e) => {
        if (!this.meta || this.isXrOpen || !this.hasPaintedCurrentDoc) return;
        e.preventDefault();

        // Normalize wheel delta across mouse wheels (line/page mode) and smooth trackpads
        let deltaY = e.deltaY;
        if (e.deltaMode === 1) deltaY *= 18;
        else if (e.deltaMode === 2) deltaY *= 240;
        if (Math.abs(deltaY) < 0.01) return;

        // Exponential factor feels equally responsive at 100% and 300%
        const sensitivity = e.ctrlKey || e.metaKey ? 0.0085 : 0.0018;
        const clampedDelta = Math.max(-280, Math.min(280, deltaY));
        const nextZoom = this.zoom * Math.exp(-clampedDelta * sensitivity);

        this.zoomAtPoint(nextZoom, e.clientX, e.clientY);
      },
      { passive: false }
    );

    // Keep HUD visible while hovering HUD bars
    for (const hudEl of document.querySelectorAll('.hud')) {
      hudEl.addEventListener('pointerenter', () => {
        this.isHudHovered = true;
        this.clearHudTimer();
        this.reader.classList.remove('hud-hidden');
      });
      hudEl.addEventListener('pointerleave', () => {
        this.isHudHovered = false;
        this.scheduleHudHide();
      });
    }

    // Page jump input
    this.btnPageJump.addEventListener('click', () => {
      if (!this.meta) return;
      this.btnPageJump.classList.add('hidden');
      this.pageJumpInput.classList.remove('hidden');
      this.hudBottom.classList.add('hud-pinned');
      this.pageJumpInput.max = String(this.meta.pageCount);
      this.pageJumpInput.value = String(this.currentPage);
      this.pageJumpInput.focus();
      this.pageJumpInput.select();
    });

    const commitPageJump = () => {
      const val = parseInt(this.pageJumpInput.value, 10);
      this.pageJumpInput.classList.add('hidden');
      this.btnPageJump.classList.remove('hidden');
      this.hudBottom.classList.remove('hud-pinned');
      if (!Number.isNaN(val) && this.meta) {
        const clamped = Math.max(1, Math.min(this.meta.pageCount, val));
        if (clamped !== this.currentPage) {
          void this.goToPage(clamped, clamped > this.currentPage ? 'next' : 'prev');
        }
      }
    };

    this.pageJumpInput.addEventListener('blur', commitPageJump);
    this.pageJumpInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        this.pageJumpInput.blur();
      } else if (e.key === 'Escape') {
        this.pageJumpInput.classList.add('hidden');
        this.btnPageJump.classList.remove('hidden');
        this.hudBottom.classList.remove('hud-pinned');
      }
    });

    // Scrubber interactions
    const pageFromScrubberEvent = (clientX: number): { page: number; ratio: number } => {
      const rect = this.scrubber.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      const total = this.meta?.pageCount ?? 1;
      const page = Math.max(1, Math.min(total, Math.round(ratio * (total - 1)) + 1));
      return { page, ratio };
    };

    this.scrubber.addEventListener('pointerdown', (e) => {
      if (!this.meta) return;
      this.isScrubbing = true;
      const { page } = pageFromScrubberEvent(e.clientX);
      void this.goToPage(page);
    });

    this.scrubber.addEventListener('pointermove', (e) => {
      if (!this.meta) return;
      const { page, ratio } = pageFromScrubberEvent(e.clientX);
      this.scrubberTooltip.textContent = `Page ${page}`;
      this.scrubberTooltip.style.left = `${ratio * 100}%`;
      this.scrubberTooltip.classList.remove('hidden');
      if (this.isScrubbing && page !== this.currentPage) {
        void this.goToPage(page);
      }
    });

    this.scrubber.addEventListener('pointerleave', () => {
      this.scrubberTooltip.classList.add('hidden');
    });

    // Atmosphere & Paper Finish buttons (both landing dots and popover buttons)
    document.querySelectorAll<HTMLElement>('[data-set-atmosphere]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const atmo = btn.dataset.setAtmosphere as Atmosphere;
        this.settings.atmosphere = atmo;
        this.applyAppearance();
        this.saveSettings();
      });
    });

    document.querySelectorAll<HTMLElement>('[data-set-paper]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const paper = btn.dataset.setPaper as PaperFinish;
        this.settings.paperFinish = paper;
        this.applyAppearance();
        this.saveSettings();
        if (this.isXrOpen && this.xrReader) {
          void this.xrReader.refreshDocumentTexture();
        }
      });
    });

    document.querySelectorAll<HTMLElement>('[data-set-layout]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const layout = btn.dataset.setLayout as LayoutMode;
        if (this.settings.layout !== layout) {
          this.settings.layout = layout;
          this.applyAppearance();
          this.saveSettings();
          void this.renderCurrentView();
        }
      });
    });

    this.chkSeparateCover.addEventListener('change', () => {
      this.settings.separateCover = this.chkSeparateCover.checked;
      this.saveSettings();
      void this.renderCurrentView();
    });

    // Close popover when clicking outside
    document.addEventListener('click', (e) => {
      if (
        !this.appearancePopover.classList.contains('hidden') &&
        !this.appearancePopover.contains(e.target as Node) &&
        e.target !== this.btnAppearance
      ) {
        this.appearancePopover.classList.add('hidden');
        this.btnAppearance.classList.remove('active');
        this.syncHudPins();
      }
    });

    // Overview Drawer
    this.btnCloseDrawer.addEventListener('click', () => this.closeDrawer());
    this.drawerBackdrop.addEventListener('click', () => this.closeDrawer());
    this.tabPages.addEventListener('click', () => this.switchDrawerTab('pages'));
    this.tabOutline.addEventListener('click', () => this.switchDrawerTab('outline'));

    // Shortcuts modal
    this.btnCloseShortcuts.addEventListener('click', () => this.toggleShortcutsModal(false));
    this.shortcutsModal.addEventListener('click', (e) => {
      if (e.target === this.shortcutsModal) this.toggleShortcutsModal(false);
    });

    // WebXR controls
    this.btnXrExit.addEventListener('click', () => void this.closeXrMode());
    this.btnXrVr.addEventListener('click', () => {
      void this.xrReader?.enterImmersiveSession('immersive-vr');
    });
    this.btnXrAr.addEventListener('click', () => {
      void this.xrReader?.enterImmersiveSession('immersive-ar');
    });

    // Fullscreen icon sync & hover-only HUD behavior in fullscreen
    document.addEventListener('fullscreenchange', () => {
      const isFs = Boolean(document.fullscreenElement);
      this.reader.classList.toggle('is-fullscreen', isFs);
      this.reader.classList.remove('cursor-idle');
      if (isFs) {
        this.reader.classList.remove('hud-hidden');
        this.scheduleHudHide();
      } else {
        this.wakeHud();
      }
      this.btnFullscreen.querySelector('.icon-fs-enter')?.classList.toggle('hidden', isFs);
      this.btnFullscreen.querySelector('.icon-fs-exit')?.classList.toggle('hidden', !isFs);
      if (this.meta && !this.isXrOpen) {
        window.setTimeout(() => void this.renderCurrentView(), 80);
      }
    });

    // Finish 3D flip cleanly on exact CSS animationend frame
    this.flipLeaf.addEventListener('animationend', (e) => {
      if (e.target === this.flipLeaf) {
        this.finishActiveFlip();
      }
    });

    // Window resize
    window.addEventListener('resize', () => {
      if (!this.meta || this.isXrOpen) return;
      if (this.resizeTimer) window.clearTimeout(this.resizeTimer);
      this.resizeTimer = window.setTimeout(() => {
        void this.renderCurrentView();
      }, 120);
    });

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => this.handleKeyDown(e));
  }

  private hasFileDrag(e: DragEvent): boolean {
    return Array.from(e.dataTransfer?.types ?? []).includes('Files');
  }

  private handleKeyDown(e: KeyboardEvent): void {
    const activeTag = (document.activeElement?.tagName ?? '').toLowerCase();
    if (activeTag === 'input' || activeTag === 'textarea') return;

    if (e.key === 'Escape') {
      if (!this.shortcutsModal.classList.contains('hidden')) {
        this.toggleShortcutsModal(false);
        return;
      }
      if (!this.overviewDrawer.classList.contains('hidden')) {
        this.closeDrawer();
        return;
      }
      if (!this.appearancePopover.classList.contains('hidden')) {
        this.appearancePopover.classList.add('hidden');
        this.btnAppearance.classList.remove('active');
        this.syncHudPins();
        return;
      }
      if (this.isXrOpen) {
        void this.closeXrMode();
        return;
      }
    }

    if (!this.meta) return;

    switch (e.key) {
      case 'ArrowRight':
      case 'PageDown':
      case 'j':
      case 'J':
        e.preventDefault();
        void this.nextPage();
        break;
      case ' ':
        e.preventDefault();
        if (e.shiftKey) void this.prevPage();
        else void this.nextPage();
        break;
      case 'ArrowLeft':
      case 'PageUp':
      case 'k':
      case 'K':
        e.preventDefault();
        void this.prevPage();
        break;
      case 'Home':
        e.preventDefault();
        void this.goToPage(1, 'prev');
        break;
      case 'End':
        e.preventDefault();
        void this.goToPage(this.meta.pageCount, 'next');
        break;
      case 'f':
      case 'F':
        e.preventDefault();
        void this.toggleFullscreen();
        break;
      case 's':
      case 'S':
        e.preventDefault();
        void this.toggleSpread();
        break;
      case 'g':
      case 'G':
        e.preventDefault();
        if (!this.isXrOpen) this.toggleDrawer();
        break;
      case 't':
      case 'T':
        e.preventDefault();
        if (this.isXrOpen) {
          void this.cyclePaperFinish();
        } else {
          this.toggleAppearancePopover();
        }
        break;
      case 'x':
      case 'X':
        e.preventDefault();
        if (this.isXrOpen) void this.closeXrMode();
        else void this.openXrMode();
        break;
      case 'o':
      case 'O':
        e.preventDefault();
        this.fileInput.value = '';
        this.fileInput.click();
        break;
      case '+':
      case '=':
        e.preventDefault();
        if (!this.isXrOpen) void this.setZoom(this.zoom + 0.2);
        break;
      case '-':
      case '_':
        e.preventDefault();
        if (!this.isXrOpen) void this.setZoom(this.zoom - 0.2);
        break;
      case '0':
        e.preventDefault();
        if (!this.isXrOpen) void this.setZoom(1);
        break;
      case '?':
        e.preventDefault();
        this.toggleShortcutsModal(this.shortcutsModal.classList.contains('hidden'));
        break;
    }
  }

  // ---------------------------------------------------------------------------
  // Document Loading
  // ---------------------------------------------------------------------------

  private clearCanvases(): void {
    for (const c of [this.canvasLeft, this.canvasRight, this.flipCanvasFront, this.flipCanvasBack]) {
      c.width = 0;
      c.height = 0;
      c.style.width = '';
      c.style.height = '';
    }
  }

  private scheduleSlowSpinner(): void {
    if (this.slowRenderTimer !== null) {
      window.clearTimeout(this.slowRenderTimer);
      this.slowRenderTimer = null;
    }
    // If spinner is already visible (e.g. user clicked forward again while still loading), keep it smoothly visible
    if (!this.loadingOverlay.classList.contains('hidden')) return;
    this.slowRenderTimer = window.setTimeout(() => {
      this.slowRenderTimer = null;
      if (this.hasPaintedCurrentDoc) {
        this.loadingOverlay.classList.add('is-transparent');
        this.loadingOverlay.classList.remove('hidden');
      }
    }, 140);
  }

  private cancelSlowSpinner(): void {
    if (this.slowRenderTimer !== null) {
      window.clearTimeout(this.slowRenderTimer);
      this.slowRenderTimer = null;
    }
    if (this.hasPaintedCurrentDoc) {
      this.loadingOverlay.classList.add('hidden');
      this.reader.classList.remove('is-loading');
    }
  }

  private setLoading(loading: boolean, transparent = false): void {
    this.loadingOverlay.classList.toggle('is-transparent', transparent);
    this.loadingOverlay.classList.toggle('hidden', !loading);
    if (loading) {
      this.reader.classList.add('is-loading');
    } else {
      this.reader.classList.remove('is-loading');
    }
  }

  private async openFile(file: File): Promise<void> {
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      this.showToast('Please choose a PDF document');
      return;
    }

    this.setLoading(true);
    try {
      const buffer = await file.arrayBuffer();
      await this.loadPdfBytes(new Uint8Array(buffer), file.name);
    } catch (err) {
      console.error('Failed to open PDF:', err);
      this.setLoading(false);
      this.showToast('Could not open that PDF — it may be corrupted or encrypted.');
    }
  }

  private async openSampleMonograph(): Promise<void> {
    this.setLoading(true);
    try {
      const bytes = generateSamplePdf();
      await this.loadPdfBytes(bytes, 'On Quiet Reading.pdf');
    } catch (err) {
      console.error('Failed to open sample PDF:', err);
      this.setLoading(false);
      this.showToast('Unable to open sample document.');
    }
  }

  private async loadPdfBytes(bytes: Uint8Array, fileName: string): Promise<void> {
    if (this.isXrOpen) {
      await this.closeXrMode();
    }

    this.setLoading(true);
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    this.hasPaintedCurrentDoc = false;
    this.isLoadingSpread = false;
    this.zoom = 1;
    this.renderedZoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.clearCanvases();
    const meta = await this.engine.loadFromArrayBuffer(bytes, fileName);
    this.finishActiveFlip();
    this.meta = meta;
    this.lastRenderedVisible = [];
    this.zoom = 1;
    this.renderedZoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.thumbnailsBuiltForDocId = null;

    const savedPage = this.getSavedPage(meta.id);
    this.currentPage = Math.max(1, Math.min(meta.pageCount, savedPage));

    this.docTitle.textContent = meta.title;
    this.pageTotal.textContent = String(meta.pageCount);
    document.title = `${meta.title} — Folio`;

    this.landing.classList.add('hidden');
    this.reader.classList.remove('hidden');
    this.closeDrawer();
    this.appearancePopover.classList.add('hidden');
    this.btnAppearance.classList.remove('active');

    this.buildOutlineList(meta.outline);
    await this.renderCurrentView();
    this.wakeHud();

    if (savedPage > 1) {
      this.showToast(`Resumed at page ${savedPage}`);
    }
  }

  private returnToLanding(): void {
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    }
    this.finishActiveFlip();
    this.cancelSlowSpinner();
    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    this.hasPaintedCurrentDoc = false;
    this.isLoadingSpread = false;
    this.zoom = 1;
    this.renderedZoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.clearCanvases();
    this.setLoading(false);
    this.closeDrawer();
    this.appearancePopover.classList.add('hidden');
    this.btnAppearance.classList.remove('active');
    this.reader.classList.add('hidden');
    this.landing.classList.remove('hidden');
    document.title = 'Folio — Beautiful PDF Reader';
    this.clearHudTimer();
  }

  // ---------------------------------------------------------------------------
  // Rendering & Navigation
  // ---------------------------------------------------------------------------

  private finishActiveFlip(): void {
    if (this.flipTimer !== null) {
      window.clearTimeout(this.flipTimer);
      this.flipTimer = null;
    }
    if (this.finishFlipCallback) {
      const cb = this.finishFlipCallback;
      this.finishFlipCallback = null;
      cb();
    }
    this.flipLayer.classList.add('hidden');
    this.flipLeaf.className = 'flip-leaf';
    this.flipUnderShadow.className = 'flip-under-shadow';
  }

  private cloneCanvasTo(source: HTMLCanvasElement, target: HTMLCanvasElement): void {
    target.width = source.width;
    target.height = source.height;
    const ctx = target.getContext('2d', { alpha: false });
    if (ctx && source.width > 0 && source.height > 0) {
      ctx.drawImage(source, 0, 0);
    }
  }

  private async renderCurrentView(direction?: 'next' | 'prev', targetPage?: number): Promise<void> {
    if (!this.meta) return;
    this.finishActiveFlip();
    if (this.prefetchTimer !== null) {
      window.clearTimeout(this.prefetchTimer);
      this.prefetchTimer = null;
    }
    const version = ++this.renderVersion;
    const requestedPage = targetPage ?? this.currentPage;

    const prevVisible = [...this.lastRenderedVisible];
    const visible = this.engine.getVisiblePages(
      requestedPage,
      this.settings.layout,
      this.settings.separateCover
    );
    if (visible.length === 0) return;

    this.isLoadingSpread = true;

    // When WebXR is active, skip redundant 2D canvas work and update spatial texture directly
    if (this.isXrOpen && this.xrReader) {
      this.currentPage = visible[0];
      this.savePagePosition(this.meta.id, this.currentPage);
      this.updateChromeState(visible);
      this.lastRenderedVisible = visible;
      this.scheduleSlowSpinner();
      try {
        await this.xrReader.refreshDocumentTexture(direction);
      } finally {
        if (version === this.renderVersion) {
          this.isLoadingSpread = false;
          this.cancelSlowSpinner();
        }
      }
      return;
    }

    const isTwoPage = visible.length === 2;
    const vpWidth = Math.max(240, this.stageViewport.clientWidth - (document.fullscreenElement ? 36 : 84));
    const vpHeight = Math.max(260, this.stageViewport.clientHeight - (document.fullscreenElement ? 28 : 76));
    const maxPageW = isTwoPage ? Math.floor(vpWidth / 2) : vpWidth;

    if (this.hasPaintedCurrentDoc) {
      this.scheduleSlowSpinner();
    }

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isDifferentSpread = prevVisible.length === 0 || prevVisible[0] !== visible[0];
    const canAnimateSpreadFlip =
      Boolean(direction) &&
      isDifferentSpread &&
      !reducedMotion &&
      this.zoom <= 1.02 &&
      prevVisible.length === 2 &&
      visible.length === 2 &&
      this.canvasLeft.width > 0 &&
      this.canvasRight.width > 0;

    const canAnimateSingleFlip =
      Boolean(direction) &&
      isDifferentSpread &&
      !reducedMotion &&
      this.zoom <= 1.02 &&
      prevVisible.length === 1 &&
      visible.length === 1 &&
      this.canvasLeft.width > 0;

    try {
      if (canAnimateSpreadFlip && direction) {
        // Pre-render the destination spread offscreen BEFORE mutating displayed page state
        const [nextLeft, nextRight] = await Promise.all([
          this.engine.renderPageOffscreen(visible[0], maxPageW, vpHeight, this.zoom),
          this.engine.renderPageOffscreen(visible[1], maxPageW, vpHeight, this.zoom),
        ]);
        if (version !== this.renderVersion) return;

        this.currentPage = visible[0];
        this.savePagePosition(this.meta.id, this.currentPage);
        this.updateChromeState(visible);
        this.cancelSlowSpinner();

        this.pageSpread.dataset.layout = 'spread';
        this.sheetRight.classList.remove('hidden');
        this.spineShadow.classList.add('hidden');

        if (direction === 'next') {
          // Right leaf (oldRight) lifts and turns to the left, showing newLeft on its back, revealing newRight underneath
          this.cloneCanvasTo(this.canvasRight, this.flipCanvasFront);
          this.cloneCanvasTo(nextLeft.canvas, this.flipCanvasBack);

          // Reveal newRight underneath immediately while oldLeft stays on left until leaf lands
          this.engine.blitToCanvas(nextRight.canvas, this.canvasRight, nextRight.cssWidth, nextRight.cssHeight);

          const rightLeft = this.sheetRight.offsetLeft;
          const rightW = this.sheetRight.offsetWidth;
          this.flipLeaf.style.left = `${rightLeft}px`;
          this.flipLeaf.style.width = `${rightW}px`;
          this.flipUnderShadow.style.left = `${rightLeft}px`;
          this.flipUnderShadow.style.width = `${rightW}px`;

          this.flipLeaf.className = 'flip-leaf hinge-left';
          this.flipUnderShadow.className = 'flip-under-shadow side-right';
          this.flipLayer.classList.remove('hidden');
          void this.flipLeaf.offsetWidth; // Force reflow so animation starts cleanly
          this.flipLeaf.classList.add('anim-next');
          this.flipUnderShadow.classList.add('anim-shadow');

          this.finishFlipCallback = () => {
            this.engine.blitToCanvas(nextLeft.canvas, this.canvasLeft, nextLeft.cssWidth, nextLeft.cssHeight);
            this.engine.blitToCanvas(nextRight.canvas, this.canvasRight, nextRight.cssWidth, nextRight.cssHeight);
          };
        } else {
          // Left leaf (oldLeft) lifts and turns to the right, showing newRight on its back, revealing newLeft underneath
          this.cloneCanvasTo(this.canvasLeft, this.flipCanvasFront);
          this.cloneCanvasTo(nextRight.canvas, this.flipCanvasBack);

          // Reveal newLeft underneath immediately while oldRight stays on right until leaf lands
          this.engine.blitToCanvas(nextLeft.canvas, this.canvasLeft, nextLeft.cssWidth, nextLeft.cssHeight);

          const leftOffset = this.sheetLeft.offsetLeft;
          const leftW = this.sheetLeft.offsetWidth;
          this.flipLeaf.style.left = `${leftOffset}px`;
          this.flipLeaf.style.width = `${leftW}px`;
          this.flipUnderShadow.style.left = `${leftOffset}px`;
          this.flipUnderShadow.style.width = `${leftW}px`;

          this.flipLeaf.className = 'flip-leaf hinge-right';
          this.flipUnderShadow.className = 'flip-under-shadow side-left';
          this.flipLayer.classList.remove('hidden');
          void this.flipLeaf.offsetWidth;
          this.flipLeaf.classList.add('anim-prev');
          this.flipUnderShadow.classList.add('anim-shadow');

          this.finishFlipCallback = () => {
            this.engine.blitToCanvas(nextLeft.canvas, this.canvasLeft, nextLeft.cssWidth, nextLeft.cssHeight);
            this.engine.blitToCanvas(nextRight.canvas, this.canvasRight, nextRight.cssWidth, nextRight.cssHeight);
          };
        }

        this.flipTimer = window.setTimeout(() => {
          this.finishActiveFlip();
        }, 640);
      } else if (canAnimateSingleFlip && direction) {
        const nextSingle = await this.engine.renderPageOffscreen(visible[0], maxPageW, vpHeight, this.zoom);
        if (version !== this.renderVersion) return;

        this.currentPage = visible[0];
        this.savePagePosition(this.meta.id, this.currentPage);
        this.updateChromeState(visible);
        this.cancelSlowSpinner();

        this.pageSpread.dataset.layout = 'single';
        this.sheetRight.classList.add('hidden');
        this.spineShadow.classList.add('hidden');

        const singleW = this.sheetLeft.offsetWidth;
        this.flipLeaf.style.left = '0px';
        this.flipLeaf.style.width = `${singleW}px`;
        this.flipUnderShadow.style.left = '0px';
        this.flipUnderShadow.style.width = `${singleW}px`;

        if (direction === 'next') {
          this.cloneCanvasTo(this.canvasLeft, this.flipCanvasFront);
          this.cloneCanvasTo(nextSingle.canvas, this.flipCanvasBack);
          this.engine.blitToCanvas(nextSingle.canvas, this.canvasLeft, nextSingle.cssWidth, nextSingle.cssHeight);

          this.flipLeaf.className = 'flip-leaf hinge-single';
          this.flipUnderShadow.className = 'flip-under-shadow side-full';
          this.flipLayer.classList.remove('hidden');
          void this.flipLeaf.offsetWidth;
          this.flipLeaf.classList.add('anim-single-next');
          this.flipUnderShadow.classList.add('anim-shadow');
        } else {
          this.cloneCanvasTo(nextSingle.canvas, this.flipCanvasFront);
          this.cloneCanvasTo(this.canvasLeft, this.flipCanvasBack);

          this.flipLeaf.className = 'flip-leaf hinge-single';
          this.flipUnderShadow.className = 'flip-under-shadow side-full';
          this.flipLayer.classList.remove('hidden');
          void this.flipLeaf.offsetWidth;
          this.flipLeaf.classList.add('anim-single-prev');
          this.flipUnderShadow.classList.add('anim-shadow');

          this.finishFlipCallback = () => {
            this.engine.blitToCanvas(nextSingle.canvas, this.canvasLeft, nextSingle.cssWidth, nextSingle.cssHeight);
          };
        }

        this.flipTimer = window.setTimeout(() => {
          this.finishActiveFlip();
        }, 520);
      } else {
        // Standard render: render offscreen first, then swap DOM sheets & canvases in a single frame (zero blank flash)
        const leftTask = this.engine.renderPageOffscreen(visible[0], maxPageW, vpHeight, this.zoom);
        const rightTask = isTwoPage
          ? this.engine.renderPageOffscreen(visible[1], maxPageW, vpHeight, this.zoom)
          : Promise.resolve(null);

        const [leftRes, rightRes] = await Promise.all([leftTask, rightTask]);
        if (version !== this.renderVersion) return;

        this.currentPage = visible[0];
        this.savePagePosition(this.meta.id, this.currentPage);
        this.updateChromeState(visible);

        this.pageSpread.dataset.layout = isTwoPage ? 'spread' : 'single';
        this.sheetRight.classList.toggle('hidden', !isTwoPage);
        this.spineShadow.classList.add('hidden');

        this.engine.blitToCanvas(leftRes.canvas, this.canvasLeft, leftRes.cssWidth, leftRes.cssHeight);
        if (isTwoPage && rightRes) {
          this.engine.blitToCanvas(rightRes.canvas, this.canvasRight, rightRes.cssWidth, rightRes.cssHeight);
        }

        if (direction && !reducedMotion && prevVisible.length !== visible.length) {
          this.pageSpread.classList.remove('opening-cover');
          void this.pageSpread.offsetWidth;
          this.pageSpread.classList.add('opening-cover');
        }
      }

      this.lastRenderedVisible = visible;
      this.renderedZoom = this.zoom;
      this.clampPan();
      this.applyPanTransform();

      if (!this.hasPaintedCurrentDoc) {
        this.hasPaintedCurrentDoc = true;
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        this.setLoading(false);
      } else {
        this.cancelSlowSpinner();
      }
    } catch (err) {
      if (version === this.renderVersion) {
        console.error('Failed to render spread:', err);
        this.setLoading(false);
        this.cancelSlowSpinner();
      }
      return;
    } finally {
      if (version === this.renderVersion) {
        this.isLoadingSpread = false;
      }
    }

    // Quietly pre-render next 2 spreads and previous spread sequentially so forward reading stays instant
    const next1 = this.engine.getNextAnchorPage(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );
    const next2 = this.engine.getNextAnchorPage(
      next1,
      this.settings.layout,
      this.settings.separateCover
    );
    const prev1 = this.engine.getPrevAnchorPage(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );

    const prefetchOrder: number[] = [];
    const seen = new Set<number>(visible);
    for (const anchor of [next1, prev1, next2]) {
      for (const p of this.engine.getVisiblePages(
        anchor,
        this.settings.layout,
        this.settings.separateCover
      )) {
        if (!seen.has(p)) {
          seen.add(p);
          prefetchOrder.push(p);
        }
      }
    }

    this.prefetchTimer = window.setTimeout(() => {
      void (async () => {
        for (const p of prefetchOrder) {
          if (version !== this.renderVersion || this.isXrOpen) return;
          await this.engine.prefetchPage(p, maxPageW, vpHeight, this.zoom);
        }
      })();
    }, 100);
  }

  private updateChromeState(visible: number[]): void {
    const total = this.meta?.pageCount ?? 1;
    const first = visible[0] ?? 1;
    const last = visible[visible.length - 1] ?? first;

    this.pageLabel.textContent = visible.length === 2 ? `${first}–${last}` : String(first);
    this.pageTotal.textContent = String(total);

    const progress = total <= 1 ? 100 : ((last - 1) / (total - 1)) * 100;
    this.scrubberFill.style.width = `${progress}%`;
    this.progressHairlineFill.style.width = `${progress}%`;

    const atStart = first <= 1;
    const atEnd = last >= total;
    this.btnPrev.disabled = atStart;
    this.navZonePrev.disabled = atStart;
    this.btnNext.disabled = atEnd;
    this.navZoneNext.disabled = atEnd;

    // Indicate clickable page-turn affordance directly on the book sheets
    this.sheetLeft.classList.toggle('clickable-turn', visible.length === 2 ? !atStart : total > 1);
    this.sheetRight.classList.toggle('clickable-turn', visible.length === 2 && !atEnd);

    this.zoomReadoutSync();
    this.highlightActiveThumbnails(visible);
  }

  private zoomReadoutSync(): void {
    this.btnZoomReset.textContent = `${Math.round(this.zoom * 100)}%`;
    this.btnZoomOut.disabled = this.zoom <= 1.005;
    this.btnZoomIn.disabled = this.zoom >= 3.495;
    this.stageViewport.classList.toggle('is-zoomed', this.zoom > 1.02);
  }

  private clampPan(): void {
    if (this.zoom <= 1.005) {
      this.panX = 0;
      this.panY = 0;
      return;
    }
    const vpRect = this.stageViewport.getBoundingClientRect();
    const visualScale = this.zoom / Math.max(0.01, this.renderedZoom);
    const spreadW = this.pageSpread.offsetWidth * visualScale;
    const spreadH = this.pageSpread.offsetHeight * visualScale;

    // Allow panning freely to inspect every edge/corner while keeping the book comfortably on screen
    const maxPanX = Math.max(0, (spreadW - vpRect.width) / 2) + vpRect.width * 0.35;
    const maxPanY = Math.max(0, (spreadH - vpRect.height) / 2) + vpRect.height * 0.35;

    this.panX = Math.max(-maxPanX, Math.min(maxPanX, this.panX));
    this.panY = Math.max(-maxPanY, Math.min(maxPanY, this.panY));
  }

  private applyPanTransform(): void {
    const visualScale = this.zoom / Math.max(0.01, this.renderedZoom);
    if (this.zoom <= 1.005 && Math.abs(visualScale - 1) < 0.002) {
      this.panX = 0;
      this.panY = 0;
      this.pageSpread.style.transform = '';
      return;
    }
    if (Math.abs(visualScale - 1) < 0.001) {
      this.pageSpread.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0)`;
    } else {
      this.pageSpread.style.transform = `translate3d(${this.panX}px, ${this.panY}px, 0) scale(${visualScale})`;
    }
  }

  private zoomAtPoint(nextZoom: number, clientX: number, clientY: number): void {
    const clamped = Math.max(1.0, Math.min(3.5, Math.round(nextZoom * 1000) / 1000));
    // Snap cleanly to 1.0 when very close so default view feels crisp
    const targetZoom = clamped < 1.012 ? 1.0 : clamped;
    const oldZoom = this.zoom;
    if (Math.abs(targetZoom - oldZoom) < 0.0005) return;

    this.finishActiveFlip();

    const vpRect = this.stageViewport.getBoundingClientRect();
    const cx = vpRect.left + vpRect.width / 2;
    const cy = vpRect.top + vpRect.height / 2;

    if (targetZoom <= 1.005) {
      this.zoom = 1.0;
      this.panX = 0;
      this.panY = 0;
    } else {
      const k = targetZoom / oldZoom;
      const dx = clientX - (cx + this.panX);
      const dy = clientY - (cy + this.panY);
      this.zoom = targetZoom;
      this.panX += dx * (1 - k);
      this.panY += dy * (1 - k);
      this.clampPan();
    }

    this.zoomReadoutSync();
    this.applyPanTransform();

    // Debounce crisp HiDPI re-rasterization so wheel zooming stays 60fps silky smooth
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
    }
    this.zoomCommitTimer = window.setTimeout(() => {
      this.zoomCommitTimer = null;
      if (!this.meta || this.isXrOpen) return;
      if (Math.abs(this.zoom - this.renderedZoom) >= 0.01) {
        void this.renderCurrentView();
      }
    }, 150);
  }

  private async nextPage(): Promise<void> {
    if (!this.meta || !this.hasPaintedCurrentDoc || this.isLoadingSpread) return;
    const next = this.engine.getNextAnchorPage(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );
    const currentVisible = this.engine.getVisiblePages(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );
    if (next === this.currentPage || currentVisible[currentVisible.length - 1] >= this.meta.pageCount) {
      return;
    }
    await this.renderCurrentView('next', next);
  }

  private async prevPage(): Promise<void> {
    if (!this.meta || !this.hasPaintedCurrentDoc || this.isLoadingSpread) return;
    const prev = this.engine.getPrevAnchorPage(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );
    if (prev === this.currentPage && this.currentPage === 1) return;
    await this.renderCurrentView('prev', prev);
  }

  private async goToPage(page: number, direction?: 'next' | 'prev'): Promise<void> {
    if (!this.meta || !this.hasPaintedCurrentDoc) return;
    const clamped = Math.max(1, Math.min(this.meta.pageCount, page));
    await this.renderCurrentView(direction, clamped);
  }

  private async setZoom(nextZoom: number): Promise<void> {
    if (this.zoomCommitTimer !== null) {
      window.clearTimeout(this.zoomCommitTimer);
      this.zoomCommitTimer = null;
    }
    const clamped = Math.round(Math.max(1.0, Math.min(3.5, nextZoom)) * 100) / 100;
    if (Math.abs(clamped - this.zoom) < 0.005 && Math.abs(clamped - this.renderedZoom) < 0.005) return;
    const oldZoom = this.zoom;
    this.zoom = clamped;
    if (this.zoom <= 1.005) {
      this.panX = 0;
      this.panY = 0;
    } else {
      const k = this.zoom / oldZoom;
      this.panX *= k;
      this.panY *= k;
      this.clampPan();
    }
    this.zoomReadoutSync();
    this.applyPanTransform();
    await this.renderCurrentView();
  }

  private async toggleSpread(): Promise<void> {
    this.settings.layout = this.settings.layout === 'single' ? 'spread' : 'single';
    this.applyAppearance();
    this.saveSettings();
    await this.renderCurrentView();
    this.showToast(this.settings.layout === 'spread' ? 'Book spread' : 'Single page');
  }

  private async cyclePaperFinish(): Promise<void> {
    const order: PaperFinish[] = ['original', 'warm', 'midnight'];
    const idx = order.indexOf(this.settings.paperFinish);
    this.settings.paperFinish = order[(idx + 1) % order.length];
    this.applyAppearance();
    this.saveSettings();
    if (this.isXrOpen && this.xrReader) {
      await this.xrReader.refreshDocumentTexture();
    }
  }

  // ---------------------------------------------------------------------------
  // Appearance, HUD, Fullscreen, Drawer
  // ---------------------------------------------------------------------------

  private applyAppearance(): void {
    document.documentElement.dataset.atmosphere = this.settings.atmosphere;
    document.documentElement.dataset.paper = this.settings.paperFinish;

    const themeColor =
      this.settings.atmosphere === 'ivory'
        ? '#f4f0e8'
        : this.settings.atmosphere === 'sepia'
          ? '#221c16'
          : '#100f0e';
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor);

    document.querySelectorAll<HTMLElement>('[data-set-atmosphere]').forEach((el) => {
      el.classList.toggle('active', el.dataset.setAtmosphere === this.settings.atmosphere);
    });
    document.querySelectorAll<HTMLElement>('[data-set-paper]').forEach((el) => {
      el.classList.toggle('active', el.dataset.setPaper === this.settings.paperFinish);
    });
    document.querySelectorAll<HTMLElement>('[data-set-layout]').forEach((el) => {
      el.classList.toggle('active', el.dataset.setLayout === this.settings.layout);
    });

    this.chkSeparateCover.checked = this.settings.separateCover;
    this.btnSpread.classList.toggle('active', this.settings.layout === 'spread');
  }

  private toggleAppearancePopover(): void {
    const isNowHidden = this.appearancePopover.classList.toggle('hidden');
    this.btnAppearance.classList.toggle('active', !isNowHidden);
    this.syncHudPins();
    if (!isNowHidden) {
      this.clearHudTimer();
      this.reader.classList.remove('hud-hidden');
    } else {
      this.scheduleHudHide();
    }
  }

  private syncHudPins(): void {
    const topPinned =
      !this.appearancePopover.classList.contains('hidden') ||
      !this.overviewDrawer.classList.contains('hidden') ||
      !this.shortcutsModal.classList.contains('hidden');
    this.hudTop.classList.toggle('hud-pinned', topPinned);
  }

  private wakeHud(): void {
    if (document.fullscreenElement) {
      // In fullscreen, keep HUD hidden until its edge is hovered; only restore idle cursor
      this.reader.classList.remove('cursor-idle');
      this.scheduleHudHide();
      return;
    }
    this.reader.classList.remove('hud-hidden');
    this.scheduleHudHide();
  }

  private scheduleHudHide(): void {
    this.clearHudTimer();
    if (
      this.isHudHovered ||
      !this.appearancePopover.classList.contains('hidden') ||
      !this.overviewDrawer.classList.contains('hidden') ||
      !this.shortcutsModal.classList.contains('hidden')
    ) {
      return;
    }
    if (document.fullscreenElement) {
      this.hudTimer = window.setTimeout(() => {
        if (!this.meta || this.isXrOpen || !document.fullscreenElement) return;
        this.reader.classList.add('cursor-idle');
      }, 1800);
      return;
    }
    this.hudTimer = window.setTimeout(() => {
      if (!this.meta || this.isXrOpen) return;
      this.reader.classList.add('hud-hidden');
    }, 2400);
  }

  private clearHudTimer(): void {
    if (this.hudTimer !== null) {
      window.clearTimeout(this.hudTimer);
      this.hudTimer = null;
    }
  }

  private async toggleFullscreen(): Promise<void> {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      this.showToast('Fullscreen is not available in this browser');
    }
  }

  private toggleDrawer(): void {
    if (this.overviewDrawer.classList.contains('hidden')) {
      this.openDrawer();
    } else {
      this.closeDrawer();
    }
  }

  private openDrawer(): void {
    this.appearancePopover.classList.add('hidden');
    this.btnAppearance.classList.remove('active');
    this.drawerBackdrop.classList.remove('hidden');
    this.overviewDrawer.classList.remove('hidden');
    this.btnDrawer.classList.add('active');
    this.syncHudPins();
    this.clearHudTimer();

    if (this.meta && this.thumbnailsBuiltForDocId !== this.meta.id) {
      this.buildThumbnailGrid(this.meta);
    }
    const visible = this.engine.getVisiblePages(
      this.currentPage,
      this.settings.layout,
      this.settings.separateCover
    );
    this.highlightActiveThumbnails(visible);
  }

  private closeDrawer(): void {
    this.drawerBackdrop.classList.add('hidden');
    this.overviewDrawer.classList.add('hidden');
    this.btnDrawer.classList.remove('active');
    this.syncHudPins();
    this.scheduleHudHide();
  }

  private switchDrawerTab(tab: 'pages' | 'outline'): void {
    const isPages = tab === 'pages';
    this.tabPages.classList.toggle('active', isPages);
    this.tabPages.setAttribute('aria-selected', String(isPages));
    this.tabOutline.classList.toggle('active', !isPages);
    this.tabOutline.setAttribute('aria-selected', String(!isPages));
    this.drawerPages.classList.toggle('hidden', !isPages);
    this.drawerOutline.classList.toggle('hidden', isPages);
  }

  private buildThumbnailGrid(meta: DocumentMeta): void {
    this.thumbnailsBuiltForDocId = meta.id;
    this.drawerPages.innerHTML = '';
    if (this.thumbObserver) this.thumbObserver.disconnect();

    this.thumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const card = entry.target as HTMLElement;
          if (card.dataset.rendered === '1') continue;
          card.dataset.rendered = '1';
          const pageNum = Number(card.dataset.page);
          const frame = card.querySelector('.thumb-frame');
          if (!frame) continue;
          void this.engine.renderThumbnail(pageNum, 220).then((canvas) => {
            if (this.meta?.id !== meta.id) return;
            frame.innerHTML = '';
            frame.appendChild(canvas);
          });
        }
      },
      { root: this.drawerPages, rootMargin: '160px' }
    );

    const frag = document.createDocumentFragment();
    for (let p = 1; p <= meta.pageCount; p++) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'thumb-card';
      card.dataset.page = String(p);
      card.innerHTML = `<div class="thumb-frame"></div><span class="thumb-num">${p}</span>`;
      card.addEventListener('click', () => {
        void this.goToPage(p);
        this.closeDrawer();
      });
      this.thumbObserver.observe(card);
      frag.appendChild(card);
    }
    this.drawerPages.appendChild(frag);
  }

  private highlightActiveThumbnails(visible: number[]): void {
    const set = new Set(visible);
    this.drawerPages.querySelectorAll<HTMLElement>('.thumb-card').forEach((card) => {
      card.classList.toggle('active', set.has(Number(card.dataset.page)));
    });
  }

  private buildOutlineList(nodes: OutlineNode[]): void {
    this.drawerOutline.innerHTML = '';
    if (!nodes || nodes.length === 0) {
      this.drawerOutline.innerHTML =
        '<div class="outline-empty">This document has no embedded table of contents.</div>';
      return;
    }

    const frag = document.createDocumentFragment();
    const walk = (items: OutlineNode[], depth: number) => {
      for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'outline-item';
        btn.style.paddingLeft = `${10 + depth * 14}px`;

        const titleSpan = document.createElement('span');
        titleSpan.textContent = item.title;
        btn.appendChild(titleSpan);

        if (item.pageNumber !== null) {
          const pageSpan = document.createElement('span');
          pageSpan.className = 'outline-page';
          pageSpan.textContent = String(item.pageNumber);
          btn.appendChild(pageSpan);

          btn.addEventListener('click', () => {
            if (item.pageNumber !== null) {
              void this.goToPage(item.pageNumber);
              this.closeDrawer();
            }
          });
        } else {
          btn.disabled = true;
          btn.style.opacity = '0.5';
        }

        frag.appendChild(btn);
        if (item.children.length > 0) walk(item.children, depth + 1);
      }
    };

    walk(nodes, 0);
    this.drawerOutline.appendChild(frag);
  }

  // ---------------------------------------------------------------------------
  // WebXR Spatial Reading Sanctuary
  // ---------------------------------------------------------------------------

  private async openXrMode(): Promise<void> {
    if (!this.meta) return;

    this.closeDrawer();
    this.appearancePopover.classList.add('hidden');
    this.btnAppearance.classList.remove('active');

    if (!this.xrReader) {
      this.xrReader = new SpatialXrReader(this.xrCanvasHost, this.engine, {
        onNextPage: () => this.nextPage(),
        onPrevPage: () => this.prevPage(),
        onToggleSpread: () => this.toggleSpread(),
        onCyclePaperFinish: () => this.cyclePaperFinish(),
        onExit: () => void this.closeXrMode(),
        getState: () => ({
          visiblePages: this.engine.getVisiblePages(
            this.currentPage,
            this.settings.layout,
            this.settings.separateCover
          ),
          pageCount: this.meta?.pageCount ?? 1,
          layout: this.settings.layout,
          paperFinish: this.settings.paperFinish,
        }),
      });
    }

    this.isXrOpen = true;
    this.xrStage.classList.remove('hidden');

    const support = await this.xrReader.detectXrSupport();
    this.btnXrVr.classList.toggle('hidden', !support.vr);
    this.btnXrAr.classList.toggle('hidden', !support.ar);

    if (support.vr || support.ar) {
      this.xrStatusText.textContent = 'WebXR Ready';
      this.xrHintText.textContent =
        'Enter VR or AR above · In headset: point & pinch to click, flick thumbstick to turn pages, grip to recenter';
    } else {
      this.xrStatusText.textContent = 'Spatial Sanctuary · 3D Preview';
      this.xrHintText.textContent =
        'Drag to look around · Click page edges or floating controls · Open on a WebXR headset for immersive VR/AR';
    }

    this.xrReader.start();
    this.setLoading(true, true);
    try {
      await this.xrReader.refreshDocumentTexture();
    } finally {
      this.setLoading(false);
    }
  }

  private async closeXrMode(): Promise<void> {
    if (!this.isXrOpen) return;
    this.isXrOpen = false;
    if (this.xrReader) {
      await this.xrReader.stop();
    }
    this.xrStage.classList.add('hidden');
    await this.renderCurrentView();
    this.wakeHud();
  }

  // ---------------------------------------------------------------------------
  // Modals & Toasts
  // ---------------------------------------------------------------------------

  private toggleShortcutsModal(show: boolean): void {
    this.shortcutsModal.classList.toggle('hidden', !show);
    this.syncHudPins();
    if (show) {
      this.clearHudTimer();
    } else {
      this.scheduleHudHide();
    }
  }

  private showToast(message: string): void {
    this.toastEl.textContent = message;
    this.toastEl.classList.remove('hidden');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.add('hidden');
    }, 2400);
  }
}

new FolioApp();
