import fs from 'node:fs';
import path from 'node:path';

describe('Stage 2C: Frontend Code Splitting & Resource Cleanup Verification', () => {
  const distDir = path.resolve(process.cwd(), 'frontend', 'dist');
  const assetsDir = path.join(distDir, 'assets');

  test('production build splits entry, vendor-three, vendor-motion, and lazy page chunks', () => {
    expect(fs.existsSync(path.join(distDir, 'index.html'))).toBe(true);
    const indexHtml = fs.readFileSync(path.join(distDir, 'index.html'), 'utf8');
    const assetFiles = fs.readdirSync(assetsDir);

    const jsFiles = assetFiles.filter((f) => f.endsWith('.js'));
    expect(jsFiles.some((f) => f.startsWith('vendor-three-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('vendor-react-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('vendor-motion-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('LiveOrderBookPage-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('MarketOverviewPage-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('PerformanceAnalyticsPage-'))).toBe(true);
    expect(jsFiles.some((f) => f.startsWith('SecurityIntegrityPage-'))).toBe(true);

    // Initial HTML must NOT eagerly preload vendor-three or heavy lazy pages
    expect(indexHtml).not.toContain('vendor-three-');
    expect(indexHtml).not.toContain('LiveOrderBookPage-');
    expect(indexHtml).not.toContain('PerformanceAnalyticsPage-');

    // Entry index-*.js chunk must stay lightweight (< 50 kB uncompressed)
    const entryChunk = jsFiles.find((f) => f.startsWith('index-'));
    expect(entryChunk).toBeDefined();
    const entryBytes = fs.statSync(path.join(assetsDir, entryChunk!)).size;
    expect(entryBytes).toBeLessThan(50 * 1024);
  });

  test('LiquidityLandscape3D and PerformanceAnalyticsPage clean up WebGL/Lenis resources on unmount', () => {
    const threeSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend', 'src', 'three', 'LiquidityLandscape3D.tsx'),
      'utf8',
    );
    expect(threeSrc).toContain('cancelAnimationFrame(frameId)');
    expect(threeSrc).toContain('item.dispose()');
    expect(threeSrc).toContain('renderer.dispose()');
    expect(threeSrc).toContain('removeEventListener');

    const lenisSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'frontend', 'src', 'pages', 'PerformanceAnalyticsPage.tsx'),
      'utf8',
    );
    expect(lenisSrc).toContain('lenis.destroy()');
  });
});
