/* SPDX-License-Identifier: MPL-2.0 */
import crypto from 'node:crypto';
import { defineConfig, type PluginOption } from 'vite';
import preact from '@preact/preset-vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

const DEV_CSP =
  "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; base-uri 'self'; form-action 'none'";

const CSP_META_RE =
  /(<meta\b[^>]*http-equiv\s*=\s*["']?Content-Security-Policy["']?[^>]*\bcontent\s*=\s*)(?:"[^"]*"|'[^']*')([^>]*>)/i;

function sha256SourceToken(body: string): string {
  const digest = crypto.createHash('sha256').update(body, 'utf8').digest('base64');
  return `'sha256-${digest}'`;
}

function collectTagHashes(html: string, tagName: 'script' | 'style'): string[] {
  const re = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, 'gi');
  const hashes: string[] = [];
  for (const match of html.matchAll(re)) {
    const attrs = match[1] ?? '';
    const body = match[2] ?? '';
    if (tagName === 'script' && /\bsrc\s*=/i.test(attrs)) {
      continue;
    }
    const token = sha256SourceToken(body);
    if (!hashes.includes(token)) {
      hashes.push(token);
    }
  }
  return hashes;
}

function replaceCspMeta(html: string, cspContent: string): string {
  if (!CSP_META_RE.test(html)) {
    throw new Error('Could not find Content-Security-Policy <meta> tag in HTML');
  }
  return html.replace(CSP_META_RE, (_full, prefix: string, suffix: string) => `${prefix}"${cspContent}"${suffix}`);
}

export function loopnotchCspPlugin(): PluginOption {
  return [
    {
      name: 'loopnotch-csp-serve',
      apply: 'serve',
      transformIndexHtml(html) {
        return replaceCspMeta(html, DEV_CSP);
      },
    },
    {
      name: 'loopnotch-csp-build',
      apply: 'build',
      enforce: 'post',
      generateBundle: {
        order: 'post',
        handler(_options, bundle) {
          for (const [fileName, chunk] of Object.entries(bundle)) {
            if (chunk.type !== 'asset' || !fileName.endsWith('.html')) continue;
            let html =
              typeof chunk.source === 'string'
                ? chunk.source
                : Buffer.from(chunk.source).toString('utf8');

            html = html.replace(
              /<(script|style)([^>]*?)\s+crossorigin(?:=(?:"[^"]*"|'[^']*'|[^\s>]*))?([^>]*)>/gi,
              '<$1$2$3>'
            );

            const scriptHashes = collectTagHashes(html, 'script');
            const styleHashes = collectTagHashes(html, 'style');
            const scriptSrc = scriptHashes.length > 0 ? scriptHashes.join(' ') : "'none'";
            const styleSrc = styleHashes.length > 0 ? styleHashes.join(' ') : "'none'";

            const strictCsp = `default-src 'none'; script-src ${scriptSrc}; style-src ${styleSrc}; img-src data:; base-uri 'none'; form-action 'none'; connect-src 'none'`;
            chunk.source = replaceCspMeta(html, strictCsp);
          }
        },
      },
    },
  ];
}

export default defineConfig({
  plugins: [
    preact(),
    viteSingleFile({ removeViteModuleLoader: true }),
    loopnotchCspPlugin(),
  ],
  build: {
    target: 'es2020',
    assetsInlineLimit: 100000000,
    cssCodeSplit: false,
    outDir: 'dist',
    emptyOutDir: true,
  },
});
