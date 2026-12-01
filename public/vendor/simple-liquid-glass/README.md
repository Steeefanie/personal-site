# WebKit material adapter

Upstream: https://github.com/lucaperullo/simple-liquid-glass
Version: 5.6.0; npm SHA-512 integrity verified. MIT and third-party notices retained.

This IIFE bundles createSceneCapture, createWebGLEngine, buildNativeMap and
resolveLensOptions, without React or runtime CDN requests. Upstream optics are
unchanged. capture-sections.patch adds an optional tile selector to avoid
flattening a whole long document into a single downsampled capture.

src/scripts/webgl-glass.ts enables this material for WebKit. Chromium retains
Hyalite; other engines use CSS without refraction. Development can force WebGL
with ?webgl-glass=1. The previous local checkpoint is preserved separately.

Background capture includes main content (article title, deck, tags, body) and
footer, with a 24 MiB cache budget and fontEmbedCSS disabled so WebKit does not
fetch and inline all 216 subset webfonts into every tile. Interactive floating
chrome and selection sliders carry data-liquid-glass-ignore so hover/drag motion
never invalidates backdrop tiles. Each active surface uses a Hyalite-matched
squircle Snell displacement map from src/lib/glass-map.ts (bevel 37, thickness
59, slope 2.7, nGlass 1.5, neutralPoint 128/255, capped at 131,072 pixels with a
64-entry LRU cache) instead of upstream buildNativeMap, eliminating 8-bit edge
clipping seams without modifying simple-liquid-glass-5.6.0.js. Surfaces render
directly to their own WebGL canvas (capped with shared-canvas fallback) to avoid
cross-context 2D copies and shared backing-store resize thrashing. Captures stay
local and are never uploaded. Cross-origin media may fail to capture; CSS
remains the complete fallback. iPhone performance depends on content/GPU and
still requires real-device testing.

Refraction uses fixed-pixel additive dispersion (dispersion 1.6,
additiveDispersion true). Target CSS blur is 2px for icons and compact controls
and 3px for menus, overlay TOC panels, search, and dialogs; webglBlur(cssBlur,
dpr) in src/lib/glass-map.ts calibrates the engine's 6-pass half-resolution
Gaussian blur to the current devicePixelRatio (capped at 3) so WebKit matches
Chromium Hyalite blur density. The canvas owns refraction/blur; a single overlay
owns tint/highlights/shadow. Static buttons on uniform backgrounds and docked
TOC surfaces (both toggle and panel) are excluded by src/lib/glass-policy.ts and
do not attach WebGL or use backdrop blur.

The source patch uses zero-context hunks; apply it with git apply --unidiff-zero.
