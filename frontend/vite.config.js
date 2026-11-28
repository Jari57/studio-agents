import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { visualizer } from 'rollup-plugin-visualizer'
import { PurgeCSS } from 'purgecss'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function swVersionPlugin() {
  return {
    name: 'sw-version',
    apply: 'build',
    writeBundle({ dir }, bundle) {
      const swPath = join(dir, 'sw.js');
      const content = readFileSync(swPath, 'utf8');
      const entry = readFileSync(join(dir, 'index.html'));
      if (!content.includes('__BUILD_VERSION__')) this.error('Service worker is missing its cache version placeholder');
      const assetNames = Object.keys(bundle).sort().join('\n');
      const version = createHash('sha256').update(content).update(entry).update(assetNames).digest('hex').slice(0, 16);
      writeFileSync(swPath, content.replaceAll('__BUILD_VERSION__', `studio-agents-${version}`), 'utf8');
    }
  };
}

// Custom PurgeCSS plugin - removes unused CSS classes from production build
function purgeCSSPlugin() {
  return {
    name: 'vite-plugin-purgecss-post',
    apply: 'build',
    enforce: 'post',
    async generateBundle(_, bundle) {
      const cssFiles = Object.entries(bundle).filter(([name]) => name.endsWith('.css'));
      const jsContent = Object.entries(bundle)
        .filter(([name]) => name.endsWith('.js'))
        .map(([_, asset]) => ({ raw: asset.code || String(asset.source || ''), extension: 'js' }));
      const htmlContent = Object.entries(bundle)
        .filter(([name]) => name.endsWith('.html'))
        .map(([_, asset]) => ({ raw: String(asset.source || ''), extension: 'html' }));

      for (const [name, asset] of cssFiles) {
        const original = String(asset.source);
        const purged = await new PurgeCSS().purge({
          content: [...jsContent, ...htmlContent],
          css: [{ raw: original }],
          safelist: {
            // Keep all dynamic class patterns
            standard: [
              /^agent-/, /^animate-/, /^glass-/, /^glow-/, /^gradient-/,
              /^modal/, /^btn-/, /^shimmer/, /^float$/, /^pulse/,
              /^text-/, /^overflow-/, /^touch-/, /^scroll-/,
              /^brand-/, /^strategy-/, /^checklist-/, /^dashboard-/,
              /^mobile-/, /^p-8/, /^text-center/,
              /^studio-/, 'light-theme', 'dark-theme',
              'body', 'html', 'modal-open'
            ],
            deep: [/:root/, /^@keyframes/, /^@media/, /^@font-face/],
            greedy: [/toast/, /Toaster/, /hot-toast/]
          },
          // Match class names including those with colons, slashes (responsive prefixes)
          defaultExtractor: content => content.match(/[\w-/:]+(?<!:)/g) || []
        });

        if (purged.length > 0 && purged[0].css) {
          const saved = original.length - purged[0].css.length;
          if (saved > 0) {
            console.log(`  [purgecss] ${name}: ${(original.length / 1024).toFixed(1)}KB → ${(purged[0].css.length / 1024).toFixed(1)}KB (saved ${(saved / 1024).toFixed(1)}KB)`);
            asset.source = purged[0].css;
          }
        }
      }
    }
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    swVersionPlugin(),
    process.env.STUDIO_ANALYZE === 'true' && visualizer({
      filename: 'bundle-stats.html',
      open: false,
      gzipSize: true,
      brotliSize: true
    }),
    purgeCSSPlugin()
  ],
  cacheDir: '.vite/cache',
  build: {
    chunkSizeWarningLimit: 1000,
    minify: 'terser',
    terserOptions: {
      compress: {
        drop_debugger: true,
        pure_funcs: ['console.log', 'console.info', 'console.debug']
      }
    },
    sourcemap: false,
    cssCodeSplit: true,
    rollupOptions: {
      treeshake: {
        moduleSideEffects: false,
        propertyReadSideEffects: false
      },
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('firebase')) return 'firebase';
            if (id.includes('lucide-react')) return 'icons';
            if (id.includes('react') || id.includes('react-dom')) return 'react-vendor';
            return 'vendor';
          }
          // Split app-level shared modules into their own chunks
          if (id.includes('/data/projectTemplates')) return 'project-templates';
          if (id.includes('/constants')) return 'constants';
        }
      }
    }
  },
  server: {
    host: 'localhost',
    port: 5173,
    strictPort: false
  }
})
