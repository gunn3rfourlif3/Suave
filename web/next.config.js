/** @type {import('next').NextConfig} */
module.exports = {
  reactStrictMode: true,
  // Self-contained server bundle (.next/standalone) for a lean Docker image.
  output: 'standalone',
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  experimental: {
    // Pinned so the standalone entrypoint lands at .next/standalone/server.js
    // rather than wherever Next infers from lockfiles elsewhere in the repo.
    // On Next 14 this key is only read from `experimental`; it moves to the top
    // level in Next 15, so an upgrade must move it, not copy it.
    outputFileTracingRoot: __dirname,
  },
};
