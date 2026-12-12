# Folio — Beautiful PDF Reader

A serene, minimalistic PDF reader crafted to make reading pages a genuine pleasure—both in **distraction-free Fullscreen** and in **WebXR Spatial Reading**.

**[Open Live Reader on GitHub Pages →](https://richardanaya.github.io/folio/)**

---

## Philosophy

Most browser PDF viewers surround your document with cramped toolbars and harsh chrome. **Folio** strips everything away until only light, paper, and proportion remain:

- **Effortless opening**: Drag and drop a PDF anywhere onto the window, or click the centerpiece folio card to pick a file from your device. Everything runs **100% locally in your browser** with zero uploads.
- **Distraction-free Fullscreen**: Floating glass controls stay hidden until you hover the top or bottom edge, leaving only your pages and a whisper-thin reading progress hairline.
- **Single Page & Book Spreads**: Read one focused page at a time or open a two-page book spread with a subtle center spine shadow and optional solo cover alignment.
- **Eye-Comfort Room Atmospheres**: Switch rooms between *Nocturne*, *Sepia*, and *Ivory* for calm, glare-free reading.
- **WebXR Spatial Sanctuary**: Float your document in a tranquil curved spatial pavilion in **Immersive VR**, **Passthrough AR** (on supported headsets like Meta Quest, Apple Vision Pro, or Android XR), or **3D Desktop Preview**.
- **Quietly thoughtful details**: HiDPI flicker-free rendering, predictive next/previous page prefetching, clickable pages with 3D book page turns, cursor-anchored wheel zoom, touch swipes, interactive scrubber, lazy-rendered thumbnail overview grid, PDF Table of Contents, and zero stored book history.

## Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Next / Previous page | `→` / `←` · `Space` / `Shift+Space` · `J` / `K` |
| First / Last page | `Home` / `End` |
| Toggle Fullscreen | `F` |
| Single Page / Book Spread | `S` |
| Pages Grid & Contents | `G` |
| Atmosphere & Layout Settings | `T` |
| WebXR Spatial Mode | `X` |
| Zoom In / Out / Fit | `+` / `-` / `0` (or double-click page) |
| Open another PDF | `O` |
| Shortcuts help | `?` |

## WebXR Controls (Headset & 3D Preview)

- **Point & Trigger / Pinch**: Click floating dock buttons or tap the left/right edges of the page to turn pages.
- **Thumbstick Left / Right**: Flip pages effortlessly without aiming.
- **Thumbstick Up / Down**: Glide the folio closer or farther.
- **Grip / Squeeze**: Recenter the floating folio directly in front of your gaze.
- **3D Desktop Preview**: Drag to orbit gently, scroll to adjust distance, and click page edges or floating 3D controls.

## Development

```bash
bun install
bun run dev
```

Build for production:

```bash
bun run build
```

## License

MIT
