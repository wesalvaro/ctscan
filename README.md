# CT Volume Viewer

A portable, 100% offline, single-file static website for exploring DICOM (`.dcm`) CT scans in interactive 3D and slicing through any anatomical plane — directly in the browser with no local server, no uploads, and no architecture-dependent binaries.

**Live viewer (client-side only, zero uploads):** https://wesalvaro.github.io/ctscan/

## Features

- **Installable Offline App (PWA)**: Visit https://wesalvaro.github.io/ctscan/ and click **Install App** (or Safari *File → Add to Dock…* / *Add to Home Screen*) to run in a standalone window with full offline Service Worker caching and `.dcm` OS file handling.
- **Portable Single-File Offline HTML (`dist/ct-volume-viewer.html`)**: Click **Download Offline HTML** from the web app (or run `just build`) to get a single ~488 KB self-contained HTML file with strict `connect-src 'none'` CSP that opens directly via `file://` with zero server or installation.
- **Broad DICOM Compatibility**: Drag-and-drop or pick a folder, multiple `.dcm` files, extensionless hospital CD images, or `.zip` archives. Supports:
  - Uncompressed Implicit/Explicit VR Little & Big Endian, Deflated Explicit VR
  - RLE Lossless, JPEG Baseline/Extended, JPEG Lossless, and JPEG 2000 (inline WASM, zero `fetch()`)
  - Automatic multi-series grouping, spatial sorting along slice normal, Hounsfield Unit rescaling, and true anatomical LPS orientation across Axial, Coronal, Sagittal, and oblique scans.
- **Interactive 3D Volume Rendering & Slicing (WebGL2)**:
  - 16-bit half-float (`R16F`) 3D texture raymarching with isotropic world-space gradient shading
  - Presets: **Bone**, **Skin + Bone**, **Skin**, **Soft Tissue**, **Sinus**, **MIP**, and **X-Ray (DRR)**
  - **6-sided anatomical box slicing** (Axial, Coronal, Sagittal dual-handle slab sliders) + **oblique angled cut plane**
  - **Diagnostic CT Cross-Section Cap** fused directly onto active cut faces while leaving hollow air cavities/sinuses transparent
  - Synchronized **2D Axial / Coronal / Sagittal** slice views with live Hounsfield Unit cursor probe and Window/Level controls

## Build

Enter the Nix development shell and build with `just`:

```bash
nix develop
just install   # once, to install JS DICOM codec dependencies
just check     # typecheck + build dist/index.html
just open      # open dist/index.html directly in your browser (file://)
```

Or run in one line:

```bash
nix develop --command just check
```

## Keyboard Shortcuts

- `1`–`7`: Switch rendering preset (`Bone`, `Skin + Bone`, `Skin`, `Soft Tissue`, `Sinus`, `MIP`, `X-Ray`)
- `R`: Reset 3D camera
- `0`: Reset all cuts
- `C`: Toggle CT cross-section cap on cut faces
- `G`: Toggle 3D slice plane guides
- `M`: Cycle layout (`3D + Slices` → `3D Only` → `Quad`)
