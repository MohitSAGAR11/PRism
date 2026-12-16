# Vendored components

`LatticeLoader`, `GradientASCII` and `MetallicPaint` come from React Bits
(https://reactbits.dev), JavaScript + CSS variant, copied unchanged apart from
dropping the `'use client'` directive (Next.js only; Vite warns on it). The
`.d.ts` files beside them type their props for the TypeScript app. Keep edits
out of the `.jsx`/`.css` sources so they can be refreshed from upstream.
