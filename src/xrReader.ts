import * as THREE from 'three';
import type { PdfEngine } from './pdfEngine';
import type { LayoutMode, PaperFinish } from './types';

export interface XrCallbacks {
  onNextPage: () => Promise<void>;
  onPrevPage: () => Promise<void>;
  onToggleSpread: () => Promise<void>;
  onCyclePaperFinish: () => Promise<void>;
  onExit: () => void;
  getState: () => {
    visiblePages: number[];
    pageCount: number;
    layout: LayoutMode;
    paperFinish: PaperFinish;
  };
}

interface SpatialButton {
  id: string;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  canvas: HTMLCanvasElement;
  baseZ: number;
  label: string;
  active?: boolean;
  onClick: () => void;
}

export class SpatialXrReader {
  private host: HTMLElement;
  private engine: PdfEngine;
  private callbacks: XrCallbacks;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private resizeObserver: ResizeObserver;

  // Sanctuary environment (hidden during AR passthrough)
  private environmentGroup = new THREE.Group();
  private dustPoints: THREE.Points | null = null;

  // Floating folio + spatial dock rig
  private folioRig = new THREE.Group();
  private pageMesh: THREE.Mesh;
  private pageMaterial: THREE.MeshBasicMaterial;
  private backingMesh: THREE.Mesh;
  private pageTexture: THREE.CanvasTexture | null = null;
  private lastSpatialPages: number[] = [];

  // 3D physical turning leaf for WebXR page flips
  private flipPivot = new THREE.Group();
  private flipFrontMesh: THREE.Mesh | null = null;
  private flipBackMesh: THREE.Mesh | null = null;
  private flipFrontTex: THREE.CanvasTexture | null = null;
  private flipBackTex: THREE.CanvasTexture | null = null;
  private flipAnim: {
    direction: 'next' | 'prev';
    halfW: number;
    fullW: number;
    elapsed: number;
    duration: number;
    onComplete: () => void;
  } | null = null;

  private dockGroup = new THREE.Group();
  private dockBarMesh: THREE.Mesh | null = null;
  private dockBarMaterial: THREE.MeshBasicMaterial | null = null;
  private dockHoverZone: THREE.Mesh | null = null;
  private dockBaseY = -0.66;
  private dockVisibility = 0;
  private dockKeepVisibleFor = 0;
  private buttons: SpatialButton[] = [];
  private pageReadoutBtn: SpatialButton | null = null;
  private hoveredButton: SpatialButton | null = null;

  // Spatial parameters
  private isCurved = true;
  private distance = 1.55; // meters
  private folioHeight = 1.12; // meters
  private currentAspect = 0.707;
  private isActive = false;
  private isArSession = false;

  // Desktop preview orbit state
  private orbitYaw = 0;
  private orbitPitch = 0.02;
  private isDragging = false;
  private dragStartX = 0;
  private dragStartY = 0;
  private dragMoved = false;

  // Raycasting & XR Controllers
  private raycaster = new THREE.Raycaster();
  private pointerNDC = new THREE.Vector2(-10, -10);
  private controllers: THREE.XRTargetRaySpace[] = [];
  private reticle: THREE.Mesh;
  private thumbstickCooldown = 0;
  private clock = new THREE.Clock();
  private renderToken = 0;

  // Support flags
  public vrSupported = false;
  public arSupported = false;

  constructor(host: HTMLElement, engine: PdfEngine, callbacks: XrCallbacks) {
    this.host = host;
    this.engine = engine;
    this.callbacks = callbacks;

    this.scene = new THREE.Scene();

    this.camera = new THREE.PerspectiveCamera(
      52,
      Math.max(1, host.clientWidth) / Math.max(1, host.clientHeight),
      0.05,
      60
    );
    this.camera.position.set(0, 1.48, 0);

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(host.clientWidth || window.innerWidth, host.clientHeight || window.innerHeight);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.xr.enabled = true;
    this.renderer.setClearColor(0x0c0b0a, 1);
    host.appendChild(this.renderer.domElement);

    // Build Sanctuary Environment
    this.buildSanctuaryEnvironment();
    this.scene.add(this.environmentGroup);

    // Build Floating Folio Rig positioned at eye height
    this.folioRig.position.set(0, 1.48, -this.distance);
    this.scene.add(this.folioRig);

    this.pageMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.FrontSide,
    });
    this.pageMesh = new THREE.Mesh(this.createPageGeometry(this.currentAspect, this.isCurved), this.pageMaterial);
    this.pageMesh.name = 'pdf-page-surface';
    this.pageMesh.visible = false;
    this.folioRig.add(this.pageMesh);

    // Soft dark gallery backing & subtle warm edge halo behind the folio
    const backingMat = new THREE.MeshBasicMaterial({
      color: 0x161310,
      transparent: true,
      opacity: 0.92,
      side: THREE.DoubleSide,
    });
    this.backingMesh = new THREE.Mesh(
      this.createPageGeometry(this.currentAspect, this.isCurved, 0.024, -0.008),
      backingMat
    );
    this.backingMesh.visible = false;
    this.folioRig.add(this.backingMesh);

    // 3D hinged turning leaf sitting at the center book spine
    this.flipPivot.visible = false;
    this.folioRig.add(this.flipPivot);

    // Build Floating Ergonomic Spatial Control Dock below the page
    this.buildSpatialDock();
    this.folioRig.add(this.dockGroup);

    // Laser intersection reticle
    const reticleGeo = new THREE.RingGeometry(0.004, 0.0085, 24);
    const reticleMat = new THREE.MeshBasicMaterial({
      color: 0xecd2a6,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    this.reticle = new THREE.Mesh(reticleGeo, reticleMat);
    this.reticle.visible = false;
    this.scene.add(this.reticle);

    // Set up WebXR Controllers
    this.setupXrControllers();

    // Desktop pointer controls for 3D Spatial Preview
    this.bindDesktopInteractions();

    // Handle XR session start/end
    this.renderer.xr.addEventListener('sessionstart', () => {
      this.recenterInFrontOfUser();
      this.updateDockVisuals();
    });

    this.renderer.xr.addEventListener('sessionend', () => {
      this.isArSession = false;
      this.environmentGroup.visible = true;
      this.renderer.setClearColor(0x0c0b0a, 1);
      this.folioRig.position.set(0, 1.48, -this.distance);
      this.folioRig.rotation.set(0, 0, 0);
      this.camera.position.set(0, 1.48, 0);
      this.orbitYaw = 0;
      this.orbitPitch = 0.02;
    });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(host);
  }

  public async detectXrSupport(): Promise<{ vr: boolean; ar: boolean }> {
    const nav = navigator as Navigator & {
      xr?: { isSessionSupported: (mode: string) => Promise<boolean> };
    };
    if (!nav.xr) {
      this.vrSupported = false;
      this.arSupported = false;
      return { vr: false, ar: false };
    }
    try {
      this.vrSupported = await nav.xr.isSessionSupported('immersive-vr');
    } catch {
      this.vrSupported = false;
    }
    try {
      this.arSupported = await nav.xr.isSessionSupported('immersive-ar');
    } catch {
      this.arSupported = false;
    }
    return { vr: this.vrSupported, ar: this.arSupported };
  }

  public start(): void {
    this.isActive = true;
    this.handleResize();
    this.orbitYaw = 0;
    this.orbitPitch = 0.02;
    this.dockVisibility = 0;
    this.dockKeepVisibleFor = 0;
    this.applyDockVisibility();
    this.folioRig.position.set(0, 1.48, -this.distance);
    this.folioRig.rotation.set(0, 0, 0);
    this.renderer.setAnimationLoop(() => this.tick());
  }

  public async stop(): Promise<void> {
    this.isActive = false;
    const session = this.renderer.xr.getSession();
    if (session) {
      try {
        await session.end();
      } catch {
        // Ignore
      }
    }
    this.renderer.setAnimationLoop(null);
  }

  public async enterImmersiveSession(mode: 'immersive-vr' | 'immersive-ar'): Promise<void> {
    const nav = navigator as Navigator & {
      xr?: {
        requestSession: (
          m: string,
          init?: Record<string, unknown>
        ) => Promise<XRSession>;
      };
    };
    if (!nav.xr) return;

    const existing = this.renderer.xr.getSession();
    if (existing) {
      await existing.end();
    }

    const session = await nav.xr.requestSession(mode, {
      optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
    });

    this.isArSession = mode === 'immersive-ar';
    this.environmentGroup.visible = !this.isArSession;
    this.renderer.setClearColor(0x0c0b0a, this.isArSession ? 0 : 1);

    await this.renderer.xr.setSession(session);
  }

  public async refreshDocumentTexture(direction?: 'next' | 'prev'): Promise<void> {
    // Finalize any in-progress 3D flip BEFORE bumping renderToken so its final spread always lands cleanly
    this.completeFlipAnimation();

    const token = ++this.renderToken;
    const state = this.callbacks.getState();
    if (state.visiblePages.length === 0) return;

    const prevPages = [...this.lastSpatialPages];
    const canFlip3D =
      Boolean(direction) &&
      prevPages.length === 2 &&
      state.visiblePages.length === 2 &&
      prevPages[0] !== state.visiblePages[0];

    if (canFlip3D && direction) {
      // Render composite for under-book + individual textures for the 3D turning leaf
      const frontPageNum = direction === 'next' ? prevPages[1] : prevPages[0];
      const backPageNum = direction === 'next' ? state.visiblePages[0] : state.visiblePages[1];
      const underPages =
        direction === 'next'
          ? [prevPages[0], state.visiblePages[1]]
          : [state.visiblePages[0], prevPages[1]];

      const [underComp, finalComp, frontLeaf, backLeaf] = await Promise.all([
        this.engine.renderSpatialTextureCanvas(underPages, state.paperFinish, 1800),
        this.engine.renderSpatialTextureCanvas(state.visiblePages, state.paperFinish, 1800),
        this.engine.renderSingleSpatialPage(frontPageNum, state.paperFinish, 1800),
        this.engine.renderSingleSpatialPage(backPageNum, state.paperFinish, 1800),
      ]);

      if (token !== this.renderToken) return;

      this.applyCompositeCanvas(underComp.canvas, underComp.aspect);
      const targetPages = [...state.visiblePages];
      this.startFlipLeafAnimation(
        direction,
        frontLeaf.canvas,
        backLeaf.canvas,
        () => {
          this.applyCompositeCanvas(finalComp.canvas, finalComp.aspect);
          this.lastSpatialPages = targetPages;
        }
      );

      this.lastSpatialPages = targetPages;
      this.updateDockVisuals();
      return;
    }

    const { canvas, aspect } = await this.engine.renderSpatialTextureCanvas(
      state.visiblePages,
      state.paperFinish,
      1800
    );

    if (token !== this.renderToken) return;

    this.applyCompositeCanvas(canvas, aspect);
    this.lastSpatialPages = [...state.visiblePages];
    this.updateDockVisuals();
  }

  private applyCompositeCanvas(canvas: HTMLCanvasElement, aspect: number): void {
    const newTexture = new THREE.CanvasTexture(canvas);
    newTexture.colorSpace = THREE.SRGBColorSpace;
    newTexture.anisotropy = Math.min(16, this.renderer.capabilities.getMaxAnisotropy());
    newTexture.minFilter = THREE.LinearMipmapLinearFilter;
    newTexture.magFilter = THREE.LinearFilter;
    newTexture.needsUpdate = true;

    const oldTexture = this.pageTexture;
    this.pageTexture = newTexture;
    this.pageMaterial.map = newTexture;
    this.pageMaterial.needsUpdate = true;
    this.pageMesh.visible = true;
    this.backingMesh.visible = true;
    if (oldTexture) oldTexture.dispose();

    if (Math.abs(aspect - this.currentAspect) > 0.01) {
      this.currentAspect = aspect;
      this.rebuildPageGeometry();
    }
  }

  private startFlipLeafAnimation(
    direction: 'next' | 'prev',
    frontCanvas: HTMLCanvasElement,
    backCanvas: HTMLCanvasElement,
    onComplete: () => void
  ): void {
    this.clearFlipLeafMeshes();

    const height = this.currentAspect > 1.15 ? this.folioHeight * 0.88 : this.folioHeight;
    const fullW = height * this.currentAspect;
    const halfW = fullW / 2;

    const frontTex = new THREE.CanvasTexture(frontCanvas);
    frontTex.colorSpace = THREE.SRGBColorSpace;
    frontTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.flipFrontTex = frontTex;

    const backTex = new THREE.CanvasTexture(backCanvas);
    backTex.colorSpace = THREE.SRGBColorSpace;
    backTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    this.flipBackTex = backTex;

    // 20 horizontal segments so the turning leaf smoothly hugs the book's curvature
    // with zero clipping or z-fighting at the spine or outer edges
    const segsX = 20;
    const frontGeo = new THREE.PlaneGeometry(1, height, segsX, 1);
    const backGeo = new THREE.PlaneGeometry(1, height, segsX, 1);

    // Map normalized spine distance s in [0, 1] so right-side faces map u:0->1 from spine->right
    // and left-side faces map u:0->1 from left->spine (un-mirrored & outward FrontSide winding!)
    const frontPos = frontGeo.attributes.position;
    const frontS = new Float32Array(frontPos.count);
    for (let i = 0; i < frontPos.count; i++) {
      const x = frontPos.getX(i); // [-0.5, 0.5]
      frontS[i] = direction === 'next' ? x + 0.5 : 0.5 - x;
    }
    frontGeo.userData.spineS = frontS;

    const backPos = backGeo.attributes.position;
    const backS = new Float32Array(backPos.count);
    for (let i = 0; i < backPos.count; i++) {
      const x = backPos.getX(i); // [-0.5, 0.5]
      backS[i] = direction === 'next' ? 0.5 - x : x + 0.5;
    }
    backGeo.userData.spineS = backS;

    const frontMat = new THREE.MeshBasicMaterial({ map: frontTex, side: THREE.FrontSide });
    const backMat = new THREE.MeshBasicMaterial({ map: backTex, side: THREE.FrontSide });

    this.flipFrontMesh = new THREE.Mesh(frontGeo, frontMat);
    this.flipBackMesh = new THREE.Mesh(backGeo, backMat);

    this.flipPivot.clear();
    this.flipPivot.add(this.flipFrontMesh, this.flipBackMesh);
    this.flipPivot.position.set(0, 0, 0);
    this.flipPivot.rotation.set(0, 0, 0);
    this.flipPivot.visible = true;

    this.flipAnim = {
      direction,
      halfW,
      fullW,
      elapsed: 0,
      duration: 0.56,
      onComplete,
    };

    this.updateFlipLeafGeometry(0);
  }

  private updateFlipLeafGeometry(eased: number): void {
    if (!this.flipAnim || !this.flipFrontMesh || !this.flipBackMesh) return;
    const { direction, halfW, fullW } = this.flipAnim;
    const radius = Math.max(2.35, fullW * 1.65);

    const psi = direction === 'next' ? eased * Math.PI : (1 - eased) * Math.PI;
    const cosP = Math.cos(psi);
    const sinP = Math.sin(psi);

    // Outward normal of the front face so front & back stay cleanly separated (zero z-fighting)
    const nX = direction === 'next' ? -sinP : sinP;
    const nZ = direction === 'next' ? cosP : -cosP;
    const sep = 0.0012;

    const deform = (mesh: THREE.Mesh, normalSign: number) => {
      const geo = mesh.geometry;
      const pos = geo.attributes.position;
      const sArr = geo.userData.spineS as Float32Array;
      for (let i = 0; i < pos.count; i++) {
        const s = sArr[i];
        const r = s * halfW;
        const restX = this.isCurved ? Math.sin(r / radius) * radius : r;
        const restZ = this.isCurved ? radius - Math.cos(r / radius) * radius : 0;

        // Smoothly lifts off the curved right/left page through forward half-space (always in front of pageMesh)
        const baseX = cosP * (restX * (1 - sinP) + r * sinP);
        const baseZ = restZ * (1 - sinP) + r * sinP + 0.006;

        pos.setX(i, baseX + nX * sep * normalSign);
        pos.setZ(i, baseZ + nZ * sep * normalSign);
      }
      pos.needsUpdate = true;
    };

    deform(this.flipFrontMesh, 1);
    deform(this.flipBackMesh, -1);
  }

  private clearFlipLeafMeshes(): void {
    if (this.flipFrontMesh) {
      this.flipFrontMesh.geometry.dispose();
      (this.flipFrontMesh.material as THREE.Material).dispose();
      this.flipFrontMesh = null;
    }
    if (this.flipBackMesh) {
      this.flipBackMesh.geometry.dispose();
      (this.flipBackMesh.material as THREE.Material).dispose();
      this.flipBackMesh = null;
    }
    if (this.flipFrontTex) {
      this.flipFrontTex.dispose();
      this.flipFrontTex = null;
    }
    if (this.flipBackTex) {
      this.flipBackTex.dispose();
      this.flipBackTex = null;
    }
    this.flipPivot.clear();
    this.flipPivot.visible = false;
  }

  private completeFlipAnimation(): void {
    if (!this.flipAnim) return;
    const cb = this.flipAnim.onComplete;
    this.flipAnim = null;
    this.clearFlipLeafMeshes();
    cb();
  }

  public dispose(): void {
    this.resizeObserver.disconnect();
    this.renderer.setAnimationLoop(null);
    if (this.pageTexture) this.pageTexture.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  // ---------------------------------------------------------------------------
  // Scene Construction
  // ---------------------------------------------------------------------------

  private buildSanctuaryEnvironment(): void {
    // 1. Warm nocturnal gradient horizon dome
    const domeGeo = new THREE.SphereGeometry(28, 32, 24);
    const domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color('#09080b') },
        uHorizon: { value: new THREE.Color('#211b15') },
        uBottom: { value: new THREE.Color('#0c0a09') },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uHorizon;
        uniform vec3 uBottom;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = h >= 0.0
            ? mix(uHorizon, uTop, pow(h, 0.55))
            : mix(uHorizon, uBottom, pow(-h, 0.45));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    this.environmentGroup.add(new THREE.Mesh(domeGeo, domeMat));

    // 2. Subtle radial sanctuary floor with delicate gold hairline rings
    const floorGeo = new THREE.CircleGeometry(10, 64);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uInner: { value: new THREE.Color('#221c16') },
        uOuter: { value: new THREE.Color('#0c0a09') },
        uGold: { value: new THREE.Color('#dfc59c') },
      },
      vertexShader: `
        varying vec2 vPos;
        void main() {
          vPos = position.xz;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uInner;
        uniform vec3 uOuter;
        uniform vec3 uGold;
        varying vec2 vPos;
        void main() {
          float d = length(vPos);
          float fade = smoothstep(8.5, 0.4, d);
          vec3 base = mix(uOuter, uInner, smoothstep(5.5, 0.0, d));
          float ring1 = smoothstep(0.015, 0.0, abs(d - 1.85)) * 0.18;
          float ring2 = smoothstep(0.018, 0.0, abs(d - 3.4)) * 0.10;
          vec3 col = base + uGold * (ring1 + ring2);
          gl_FragColor = vec4(col, fade * 0.85);
        }
      `,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.position.y = 0;
    this.environmentGroup.add(floor);

    // 3. Calm floating warm dust motes with soft circular bokeh sprite
    const moteCanvas = document.createElement('canvas');
    moteCanvas.width = 64;
    moteCanvas.height = 64;
    const mctx = moteCanvas.getContext('2d');
    if (mctx) {
      const grad = mctx.createRadialGradient(32, 32, 0, 32, 32, 32);
      grad.addColorStop(0, 'rgba(245, 224, 186, 1)');
      grad.addColorStop(0.35, 'rgba(230, 202, 156, 0.55)');
      grad.addColorStop(1, 'rgba(230, 202, 156, 0)');
      mctx.fillStyle = grad;
      mctx.fillRect(0, 0, 64, 64);
    }
    const moteTexture = new THREE.CanvasTexture(moteCanvas);

    const count = 90;
    const positions = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const r = 1.6 + Math.random() * 5.2;
      const theta = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(theta) * r;
      positions[i * 3 + 1] = 0.4 + Math.random() * 3.2;
      positions[i * 3 + 2] = Math.sin(theta) * r;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const dustMat = new THREE.PointsMaterial({
      color: 0xe6cda6,
      map: moteTexture,
      size: 0.042,
      transparent: true,
      opacity: 0.45,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    this.dustPoints = new THREE.Points(dustGeo, dustMat);
    this.environmentGroup.add(this.dustPoints);
  }

  private createPageGeometry(
    aspect: number,
    curved: boolean,
    padding = 0,
    zOffset = 0
  ): THREE.BufferGeometry {
    // Keep spreads comfortable so they never feel overwhelmingly wide
    const height = aspect > 1.15 ? this.folioHeight * 0.88 : this.folioHeight;
    const width = height * aspect + padding * 2;
    const fullH = height + padding * 2;

    if (!curved) {
      const plane = new THREE.PlaneGeometry(width, fullH, 1, 1);
      if (zOffset !== 0) plane.translate(0, 0, zOffset);
      return plane;
    }

    // Gentle ergonomic cylindrical curve facing the reader
    const segsX = 36;
    const geo = new THREE.PlaneGeometry(width, fullH, segsX, 1);
    const radius = Math.max(2.35, width * 1.65);
    const pos = geo.attributes.position;

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const theta = x / radius;
      const nx = Math.sin(theta) * radius;
      const nz = radius - Math.cos(theta) * radius + zOffset;
      pos.setXYZ(i, nx, y, nz);
    }
    geo.computeVertexNormals();
    return geo;
  }

  private rebuildPageGeometry(): void {
    this.pageMesh.geometry.dispose();
    this.backingMesh.geometry.dispose();
    this.pageMesh.geometry = this.createPageGeometry(this.currentAspect, this.isCurved);
    this.backingMesh.geometry = this.createPageGeometry(
      this.currentAspect,
      this.isCurved,
      0.024,
      -0.008
    );

    const h = this.currentAspect > 1.15 ? this.folioHeight * 0.88 : this.folioHeight;
    this.dockBaseY = -(h / 2) - 0.105;
    this.dockGroup.position.set(0, this.dockBaseY - (1 - this.dockVisibility) * 0.024, 0.08);
  }

  private buildSpatialDock(): void {
    const h = this.currentAspect > 1.15 ? this.folioHeight * 0.88 : this.folioHeight;
    this.dockBaseY = -(h / 2) - 0.105;
    this.dockGroup.position.set(0, this.dockBaseY - 0.024, 0.08);
    this.dockGroup.rotation.x = -0.18;

    // Generous invisible hover-detection strip below the folio to reveal dock on hover
    const hoverGeo = new THREE.PlaneGeometry(1.38, 0.24);
    const hoverMat = new THREE.MeshBasicMaterial({
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.dockHoverZone = new THREE.Mesh(hoverGeo, hoverMat);
    this.dockHoverZone.position.set(0, -0.01, -0.006);
    this.dockHoverZone.name = 'dock-hover-zone';
    this.dockGroup.add(this.dockHoverZone);

    // Translucent dark-glass pill backing
    const barGeo = new THREE.PlaneGeometry(1.18, 0.115);
    this.dockBarMaterial = new THREE.MeshBasicMaterial({
      color: 0x161412,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.dockBarMesh = new THREE.Mesh(barGeo, this.dockBarMaterial);
    this.dockBarMesh.position.z = -0.004;
    this.dockBarMesh.visible = false;
    this.dockGroup.add(this.dockBarMesh);

    const defs: Array<{
      id: string;
      label: string;
      width: number;
      onClick: () => void;
    }> = [
      { id: 'prev', label: '‹ Prev', width: 0.13, onClick: () => void this.callbacks.onPrevPage() },
      { id: 'page', label: '1 / 1', width: 0.13, onClick: () => {} },
      { id: 'next', label: 'Next ›', width: 0.13, onClick: () => void this.callbacks.onNextPage() },
      {
        id: 'spread',
        label: 'Spread',
        width: 0.14,
        onClick: () => void this.callbacks.onToggleSpread(),
      },
      {
        id: 'curve',
        label: 'Curved',
        width: 0.14,
        onClick: () => {
          this.isCurved = !this.isCurved;
          this.rebuildPageGeometry();
          this.updateDockVisuals();
        },
      },
      {
        id: 'paper',
        label: 'Paper',
        width: 0.14,
        onClick: () => void this.callbacks.onCyclePaperFinish(),
      },
      {
        id: 'closer',
        label: 'Closer',
        width: 0.13,
        onClick: () => this.adjustDistance(-0.18),
      },
      {
        id: 'exit',
        label: 'Exit',
        width: 0.12,
        onClick: () => this.callbacks.onExit(),
      },
    ];

    const gap = 0.015;
    const totalW = defs.reduce((acc, d) => acc + d.width, 0) + gap * (defs.length - 1);
    let cursorX = -totalW / 2;

    for (const def of defs) {
      const canvas = document.createElement('canvas');
      canvas.width = 256;
      canvas.height = 112;

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const geo = new THREE.PlaneGeometry(def.width, 0.078);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cursorX + def.width / 2, 0, 0.004);
      mesh.visible = false;
      mesh.userData.spatialButtonId = def.id;
      this.dockGroup.add(mesh);

      const btn: SpatialButton = {
        id: def.id,
        mesh,
        material: mat,
        canvas,
        baseZ: 0.004,
        label: def.label,
        onClick: def.onClick,
      };
      this.buttons.push(btn);
      if (def.id === 'page') this.pageReadoutBtn = btn;

      cursorX += def.width + gap;
    }

    this.updateDockVisuals();
  }

  private drawButtonCanvas(btn: SpatialButton, hovered: boolean): void {
    const ctx = btn.canvas.getContext('2d');
    if (!ctx) return;
    const { width: w, height: h } = btn.canvas;

    ctx.clearRect(0, 0, w, h);

    // Rounded pill fill
    const r = 24;
    ctx.beginPath();
    ctx.roundRect(6, 6, w - 12, h - 12, r);

    if (btn.id === 'page') {
      ctx.fillStyle = 'rgba(235, 224, 208, 0.06)';
      ctx.fill();
    } else if (hovered) {
      ctx.fillStyle = 'rgba(223, 197, 156, 0.30)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(223, 197, 156, 0.85)';
      ctx.lineWidth = 3;
      ctx.stroke();
    } else if (btn.active) {
      ctx.fillStyle = 'rgba(223, 197, 156, 0.18)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(223, 197, 156, 0.45)';
      ctx.lineWidth = 2;
      ctx.stroke();
    } else {
      ctx.fillStyle = 'rgba(255, 250, 242, 0.07)';
      ctx.fill();
      ctx.strokeStyle = 'rgba(235, 224, 208, 0.18)';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    ctx.fillStyle = hovered || btn.active ? '#f7ebd5' : '#e6ddd0';
    ctx.font = '500 32px Inter, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(btn.label, w / 2, h / 2 + 2);

    if (btn.material.map) {
      btn.material.map.needsUpdate = true;
    }
  }

  private updateDockVisuals(): void {
    const state = this.callbacks.getState();
    const pageStr =
      state.visiblePages.length === 2
        ? `${state.visiblePages[0]}–${state.visiblePages[1]} / ${state.pageCount}`
        : `${state.visiblePages[0] ?? 1} / ${state.pageCount}`;

    for (const btn of this.buttons) {
      if (btn.id === 'page') btn.label = pageStr;
      if (btn.id === 'spread') {
        btn.label = state.layout === 'spread' ? 'Spread' : 'Single';
        btn.active = state.layout === 'spread';
      }
      if (btn.id === 'curve') {
        btn.label = this.isCurved ? 'Curved' : 'Flat';
        btn.active = this.isCurved;
      }
      if (btn.id === 'paper') {
        btn.label =
          state.paperFinish === 'warm'
            ? 'Warm'
            : state.paperFinish === 'midnight'
              ? 'Night'
              : 'Crisp';
        btn.active = state.paperFinish !== 'original';
      }
      if (btn.id === 'closer') {
        btn.label = this.distance < 1.25 ? 'Reset' : 'Closer';
      }
      this.drawButtonCanvas(btn, this.hoveredButton === btn);
    }
  }

  private adjustDistance(delta: number): void {
    if (delta < 0 && this.distance <= 1.2) {
      this.distance = 1.65;
    } else {
      this.distance = Math.max(0.95, Math.min(2.6, this.distance + delta));
    }

    if (this.renderer.xr.isPresenting) {
      this.recenterInFrontOfUser();
    } else {
      this.folioRig.position.set(0, 1.48, -this.distance);
    }
    this.updateDockVisuals();
  }

  private recenterInFrontOfUser(): void {
    const xrCam = this.renderer.xr.getCamera();
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(xrCam.quaternion);
    forward.y = Math.max(-0.25, Math.min(0.25, forward.y));
    forward.normalize();

    const pos = new THREE.Vector3().copy(xrCam.position).addScaledVector(forward, this.distance);
    this.folioRig.position.copy(pos);
    this.folioRig.lookAt(xrCam.position);
  }

  // ---------------------------------------------------------------------------
  // WebXR Controllers & Desktop Interactions
  // ---------------------------------------------------------------------------

  private setupXrControllers(): void {
    const lineGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -3.5),
    ]);
    const lineMat = new THREE.LineBasicMaterial({
      color: 0xe6cda6,
      transparent: true,
      opacity: 0.45,
    });

    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const laser = new THREE.Line(lineGeo, lineMat);
      controller.add(laser);

      controller.addEventListener('selectstart', () => {
        this.handleControllerSelect(controller);
      });

      controller.addEventListener('squeezestart', () => {
        this.recenterInFrontOfUser();
      });

      this.scene.add(controller);
      this.controllers.push(controller);
    }
  }

  private handleControllerSelect(controller: THREE.XRTargetRaySpace): void {
    const tempMatrix = new THREE.Matrix4().identity().extractRotation(controller.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);
    this.triggerRaycastClick();
  }

  private bindDesktopInteractions(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      if (this.renderer.xr.isPresenting) return;
      this.isDragging = true;
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragMoved = false;
    });

    window.addEventListener('pointermove', (e) => {
      if (!this.isActive || this.renderer.xr.isPresenting) return;
      const rect = dom.getBoundingClientRect();
      this.pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      if (this.isDragging) {
        const dx = e.clientX - this.dragStartX;
        const dy = e.clientY - this.dragStartY;
        if (Math.hypot(dx, dy) > 4) this.dragMoved = true;
        this.orbitYaw = Math.max(-0.9, Math.min(0.9, this.orbitYaw - dx * 0.004));
        this.orbitPitch = Math.max(-0.42, Math.min(0.42, this.orbitPitch - dy * 0.0035));
        this.dragStartX = e.clientX;
        this.dragStartY = e.clientY;
      }
    });

    window.addEventListener('pointerup', () => {
      if (!this.isActive || this.renderer.xr.isPresenting) return;
      if (this.isDragging && !this.dragMoved) {
        this.raycaster.setFromCamera(this.pointerNDC, this.camera);
        this.triggerRaycastClick();
      }
      this.isDragging = false;
    });

    dom.addEventListener('pointerleave', () => {
      this.pointerNDC.set(-10, -10);
    });

    dom.addEventListener(
      'wheel',
      (e) => {
        if (!this.isActive || this.renderer.xr.isPresenting) return;
        e.preventDefault();
        this.distance = Math.max(0.95, Math.min(2.6, this.distance + e.deltaY * 0.0012));
        this.folioRig.position.set(0, 1.48, -this.distance);
      },
      { passive: false }
    );
  }

  private applyDockVisibility(): void {
    const v = this.dockVisibility;
    const shown = v > 0.01;
    this.dockGroup.position.y = this.dockBaseY - (1 - v) * 0.024;
    if (this.dockBarMesh && this.dockBarMaterial) {
      this.dockBarMesh.visible = shown;
      this.dockBarMaterial.opacity = 0.84 * v;
    }
    for (const btn of this.buttons) {
      btn.mesh.visible = shown;
      btn.material.opacity = v;
    }
  }

  private triggerRaycastClick(): void {
    const targets: THREE.Object3D[] = [
      ...(this.dockVisibility > 0.25 ? this.buttons.map((b) => b.mesh) : []),
      this.pageMesh,
    ];
    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return;

    const first = hits[0];
    const btnId = first.object.userData.spatialButtonId as string | undefined;
    if (btnId) {
      const btn = this.buttons.find((b) => b.id === btnId);
      if (btn) btn.onClick();
      return;
    }

    // Clicking left or right half of the floating book turns pages directly!
    if (first.object === this.pageMesh && first.uv) {
      if (first.uv.x < 0.5) {
        void this.callbacks.onPrevPage();
      } else {
        void this.callbacks.onNextPage();
      }
    }
  }

  private pollXrThumbsticks(dt: number): void {
    const session = this.renderer.xr.getSession();
    if (!session) return;

    if (this.thumbstickCooldown > 0) {
      this.thumbstickCooldown -= dt;
    }

    for (const source of session.inputSources) {
      const gp = source.gamepad;
      if (!gp || gp.axes.length < 4) continue;

      const x = gp.axes[2] ?? 0;
      const y = gp.axes[3] ?? 0;

      // Left / right thumbstick flick turns pages
      if (Math.abs(x) > 0.65 && this.thumbstickCooldown <= 0) {
        this.thumbstickCooldown = 0.38;
        if (x > 0) {
          void this.callbacks.onNextPage();
        } else {
          void this.callbacks.onPrevPage();
        }
      }

      // Up / down smoothly glides reading distance
      if (Math.abs(y) > 0.25) {
        this.distance = Math.max(0.95, Math.min(2.6, this.distance + y * dt * 0.85));
        this.recenterInFrontOfUser();
      }
    }
  }

  private updateHoverState(dt: number): void {
    const targets: THREE.Object3D[] = [
      ...this.buttons.map((b) => b.mesh),
      ...(this.dockHoverZone ? [this.dockHoverZone] : []),
      this.pageMesh,
    ];

    let hits: THREE.Intersection[] = [];

    if (this.renderer.xr.isPresenting) {
      for (const controller of this.controllers) {
        const tempMatrix = new THREE.Matrix4().identity().extractRotation(controller.matrixWorld);
        this.raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
        this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(tempMatrix);
        const cHits = this.raycaster.intersectObjects(targets, false);
        if (cHits.length > 0) {
          hits = cHits;
          break;
        }
      }
    } else {
      this.raycaster.setFromCamera(this.pointerNDC, this.camera);
      hits = this.raycaster.intersectObjects(targets, false);
    }

    let nextHovered: SpatialButton | null = null;
    let hoveringDockArea = false;

    if (hits.length > 0) {
      const hit = hits[0];
      const btnId = hit.object.userData.spatialButtonId as string | undefined;
      if (btnId) {
        hoveringDockArea = true;
        if (btnId !== 'page') {
          nextHovered = this.buttons.find((b) => b.id === btnId) ?? null;
        }
      } else if (hit.object === this.dockHoverZone) {
        hoveringDockArea = true;
      }

      if (this.renderer.xr.isPresenting) {
        this.reticle.visible = true;
        this.reticle.position.copy(hit.point);
        this.reticle.lookAt(this.renderer.xr.getCamera().position);
      } else {
        this.reticle.visible = false;
        this.renderer.domElement.style.cursor =
          nextHovered || hit.object === this.pageMesh
            ? 'pointer'
            : this.isDragging
              ? 'grabbing'
              : 'grab';
      }
    } else {
      this.reticle.visible = false;
      if (!this.renderer.xr.isPresenting) {
        this.renderer.domElement.style.cursor = this.isDragging ? 'grabbing' : 'grab';
      }
    }

    // Smoothly reveal the 3D spatial dock only when hovered over
    if (hoveringDockArea) {
      this.dockKeepVisibleFor = 0.42;
    } else if (this.dockKeepVisibleFor > 0) {
      this.dockKeepVisibleFor = Math.max(0, this.dockKeepVisibleFor - dt);
    }

    const targetVis = this.dockKeepVisibleFor > 0 ? 1 : 0;
    const nextVis = this.dockVisibility + (targetVis - this.dockVisibility) * Math.min(1, dt * 11);
    if (Math.abs(nextVis - this.dockVisibility) > 0.001) {
      this.dockVisibility = Math.abs(nextVis - targetVis) < 0.004 ? targetVis : nextVis;
      this.applyDockVisibility();
    }

    if (nextHovered !== this.hoveredButton) {
      const prev = this.hoveredButton;
      this.hoveredButton = nextHovered;
      if (prev) {
        prev.mesh.position.z = prev.baseZ;
        this.drawButtonCanvas(prev, false);
      }
      if (nextHovered) {
        nextHovered.mesh.position.z = nextHovered.baseZ + 0.012;
        this.drawButtonCanvas(nextHovered, true);
      }
    }
  }

  private tick(): void {
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;

    // Gentle living sanctuary motes
    if (this.dustPoints && this.environmentGroup.visible) {
      this.dustPoints.rotation.y = t * 0.016;
      this.dustPoints.position.y = Math.sin(t * 0.35) * 0.05;
    }

    // Animate 3D physical turning leaf when flipping pages in WebXR
    if (this.flipAnim) {
      this.flipAnim.elapsed += dt;
      const rawT = Math.min(1, this.flipAnim.elapsed / this.flipAnim.duration);
      // Smooth editorial ease-in-out
      const eased =
        rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;
      this.updateFlipLeafGeometry(eased);

      if (rawT >= 1) {
        this.completeFlipAnimation();
      }
    }

    if (this.renderer.xr.isPresenting) {
      this.pollXrThumbsticks(dt);
    } else {
      // Smoothly position desktop preview camera looking slightly below folio center so dock has generous bottom breathing room
      const target = new THREE.Vector3(0, 1.38, -this.distance);
      const r = this.distance;
      this.camera.position.set(
        Math.sin(this.orbitYaw) * Math.cos(this.orbitPitch) * r,
        1.38 + Math.sin(this.orbitPitch) * r,
        -this.distance + Math.cos(this.orbitYaw) * Math.cos(this.orbitPitch) * r
      );
      this.camera.lookAt(target);
    }

    this.updateHoverState(dt);
    this.renderer.render(this.scene, this.camera);
  }

  private handleResize(): void {
    if (this.renderer.xr.isPresenting) return;
    const w = this.host.clientWidth || window.innerWidth;
    const h = this.host.clientHeight || window.innerHeight;
    this.camera.aspect = w / Math.max(1, h);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }
}
