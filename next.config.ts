import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  // The HEIC decoder is one large generated file plus WebAssembly. Loaded from
  // node_modules at run time rather than pushed through the bundler.
  serverExternalPackages: ["heic-convert", "heic-decode", "libheif-js"],
  partialPrefetching: true,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
