// Vercel's entrypoint for the API (vercel.json). It serves dist/vercel/api.js: the `nest build` (tsc) output bundled
// by scripts/bundle.mjs, not Vercel's own
// TypeScript compile: Nest needs tsc's decorator metadata and esModuleInterop. The build command builds dist/ first.
// One Nest app per function instance, created on its first request.
let handler;

function load() {
  try {
    const { createApp } = require('./dist/vercel/api.js');
    return createApp().then(async (app) => {
      await app.init();
      return app.getHttpAdapter().getInstance();
    });
  } catch (e) {
    return Promise.reject(e);
  }
}

module.exports = async function api(req, res) {
  handler ??= load().catch((e) => {
    handler = undefined;
    console.error('API failed to start (Node ' + process.version + '):', e && e.stack ? e.stack : e);
    throw e;
  });
  const express = await handler;
  return express(req, res);
};
