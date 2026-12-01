import { defineConfig } from 'tsup';

export default defineConfig((options) => ({
  entry: ['src/index.ts', 'src/money.ts', 'src/enums.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: !options.watch,
  sourcemap: true,
  // decimal.js must stay external so every package shares one Decimal class.
  external: ['decimal.js', 'zod'],
}));
