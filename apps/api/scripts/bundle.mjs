// Vercel build step (vercel.json): bundles the `nest build` output (tsc JS, which keeps Nest's decorator metadata)
// and its dependencies into one file, dist/vercel/api.js, served by vercel-entry.js. One file means Vercel's file
// tracing only has to find the packages left outside the bundle, which it handles:
//   @prisma/client: native query engine; pdfmake: its fonts and fontkit's data files are read from disk; pdfjs-dist:
//   an ES module with a worker file; and Nest's optional packages,
//   which Nest loads only if installed (none are).
import { build } from 'esbuild';

await build({
  entryPoints: ['dist/main.js'],
  outfile: 'dist/vercel/api.js',
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  // Keep class and function names: Nest uses them for providers and logs.
  keepNames: true,
  logLevel: 'warning',
  external: [
    '@prisma/client',
    '.prisma/client',
    'pdfmake',
    'pdfmake/*',
    'pdfjs-dist',
    'pdfjs-dist/*',
    'pg-native',
    '@nestjs/microservices',
    '@nestjs/microservices/*',
    '@nestjs/websockets',
    '@nestjs/websockets/*',
    'class-transformer',
    'class-transformer/*',
    'class-validator',
    '@fastify/static',
    '@fastify/view',
    'cache-manager',
  ],
});
console.log('bundled dist/vercel/api.js');
