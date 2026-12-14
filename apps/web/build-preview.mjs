import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const outputFile = process.argv[2];
if (!outputFile) throw new Error('Pass the destination HTML filename');

const root = fileURLToPath(new URL('./', import.meta.url));
const bundle = await build({
  root,
  configFile: false,
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  publicDir: false,
  build: {
    write: false,
    lib: {
      entry: resolve(root, 'src/preview.tsx'),
      formats: ['iife'],
      name: 'YapesaPreview',
    },
  },
});
const entries = Array.isArray(bundle) ? bundle[0]?.output : undefined;
const script = entries?.find((file) => file.type === 'chunk' && file.isEntry);
const stylesheet = entries?.find(
  (file) => file.type === 'asset' && file.fileName.endsWith('.css'),
);
if (
  entries?.length !== 2 ||
  !script ||
  typeof stylesheet?.source !== 'string'
) {
  throw new Error(
    'The offline preview must contain one script and one stylesheet',
  );
}

const css = stylesheet.source.replace(
  /@import\s+(?:url\()?["']?https:\/\/fonts\.googleapis\.com\/[^)"']+["']?\)?\s*;/g,
  '',
);
if (/@import|url\(/i.test(css))
  throw new Error('Unexpected external stylesheet resource');

const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
  <title>Yapesa Groups Preview</title>
  <style>${css}</style>
</head>
<body>
  <div id="root"></div>
  <script>${script.code.replace(/<\/script/gi, '<\\/script')}</script>
</body>
</html>
`;
const destination = resolve(outputFile);
await mkdir(dirname(destination), { recursive: true });
await writeFile(destination, html);
