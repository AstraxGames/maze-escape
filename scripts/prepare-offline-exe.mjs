/**
 * Maze Escape — Windows EXE offline asset preparation.
 * Run ONCE on a connected development PC before electron-builder.
 * Versions are kept identical to the CDN resources used by v2.0.1.
 * No external network resources are needed for rendering the offline campaign
 * after preparation and packaging.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import process from 'node:process';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const projectFlagIndex = args.indexOf('--project');
const root = path.resolve(projectFlagIndex >= 0 ? args[projectFlagIndex + 1] : process.cwd());
const indexFile = path.join(root, 'index.html');
const cssFile = path.join(root, 'maze-tailwind.css');
const manifest = [
  ['https://cdnjs.cloudflare.com/ajax/libs/three.js/r128/three.min.js', 'vendor/three/three.min.js', 100000],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/loaders/GLTFLoader.js', 'vendor/three/loaders/GLTFLoader.js', 3000],
  ['https://cdnjs.cloudflare.com/ajax/libs/tone/14.8.49/Tone.js', 'vendor/tone/Tone.js', 100000],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/CopyShader.js', 'vendor/three/shaders/CopyShader.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/LuminosityHighPassShader.js', 'vendor/three/shaders/LuminosityHighPassShader.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/shaders/GammaCorrectionShader.js', 'vendor/three/shaders/GammaCorrectionShader.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/Pass.js', 'vendor/three/postprocessing/Pass.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/ShaderPass.js', 'vendor/three/postprocessing/ShaderPass.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/EffectComposer.js', 'vendor/three/postprocessing/EffectComposer.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/RenderPass.js', 'vendor/three/postprocessing/RenderPass.js', 100],
  ['https://cdn.jsdelivr.net/npm/three@0.128.0/examples/js/postprocessing/UnrealBloomPass.js', 'vendor/three/postprocessing/UnrealBloomPass.js', 100],
];

function download(url, hops = 0) {
  if (hops > 5) return Promise.reject(new Error(`Too many redirects: ${url}`));
  return new Promise((resolve, reject) => {
    const request = https.get(url, { timeout: 20000, headers: {'User-Agent':'MazeEscapeOfflineBuilder/1.0'} }, response => {
      if ([301,302,303,307,308].includes(response.statusCode) && response.headers.location) {
        response.resume();
        return resolve(download(new URL(response.headers.location, url).href, hops+1));
      }
      if (response.statusCode !== 200) {
        response.resume();
        return reject(new Error(`HTTP ${response.statusCode} from ${url}`));
      }
      const buffers=[];
      let size=0;
      response.on('data', part => {size += part.length; if (size > 8000000){request.destroy(new Error('File too large'));return;} buffers.push(part);});
      response.on('end', () => resolve(Buffer.concat(buffers)));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`Timeout: ${url}`)));
    request.on('error', reject);
  });
}

function ensure(description, test) {if (!test) throw new Error(description);}
let html=await fs.readFile(indexFile, 'utf8');
ensure('This does not appear to be the Maze Escape page.',html.includes('Maze Escape'));
console.log(`[Maze Escape] Preparing offline EXE assets in ${root}`);
let rewritten=html;
for (const [url, rel, minimumBytes] of manifest) {
  const target=path.join(root, rel);
  if (!dryRun) {
    let saved=false;
    try { const stat=await fs.stat(target); saved = stat.size >= minimumBytes; } catch {}
    if (!saved) {
      console.log(`Downloading ${rel}`);
      const bytes=await download(url);
      ensure(`Received an incomplete or unexpected file: ${url}`,bytes.length >= minimumBytes);
      ensure(`Received HTML instead of JS: ${url}`, !/^\s*<(!doctype|html)/i.test(bytes.toString('utf8',0,150)));
      await fs.mkdir(path.dirname(target),{recursive:true});
      await fs.writeFile(target+'.part',bytes);
      await fs.rename(target+'.part',target);
    } else console.log(`Already bundled: ${rel}`);
  } else console.log(`Would bundle ${rel}`);
  rewritten=rewritten.replaceAll(url, './'+rel.replaceAll('\\','/'));
}
// Tailwind's runtime CDN needs the network even for the game's offline menu.
const tailwindTag=/<script\s+src=["']https:\/\/cdn\.tailwindcss\.com\/?["']\s*><\/script>/i;
if (tailwindTag.test(rewritten)) {
  try {ensure('maze-tailwind.css must contain compiled CSS', (await fs.stat(cssFile)).size > 10000);}
  catch {throw new Error('Missing maze-tailwind.css. Copy it from this ZIP next to index.html first.');}
  rewritten=rewritten.replace(tailwindTag,'<link rel="stylesheet" href="./maze-tailwind.css">');
}
// Never attempt to register an HTTPS service worker in the Electron file:// EXE.
// Existing website registration guard already handles that, so don't change it.
// For Windows EXE only, enter local single-player mode when auth is unavailable.
if (!rewritten.includes('window.__mazeExeOfflineAutoStart')) {
  const target='window.showOfflinePrompt = function() {';
  ensure('Cannot locate offline mode hook. The game source has changed; aborting safely.', rewritten.includes(target));
  rewritten=rewritten.replace(target, `window.showOfflinePrompt = function() {\n        // EXE: local single-player is available without an internet connection.\n        if (window.location.protocol === 'file:' && !isOfflineMode && !window.__mazeExeOfflineAutoStart) {\n            window.__mazeExeOfflineAutoStart = true;\n            const label = document.getElementById('loader-text');\n            if (label) label.innerText = 'STARTING OFFLINE CAMPAIGN...';\n            setTimeout(() => { Promise.resolve(window.playOffline()).catch(err => console.error('[Maze Escape] Offline startup:', err)); }, 0);\n            return;\n        }`);
}
// Fail if a rendering CDN remains; Firebase and optional cloud features may remain networked.
for (const [url] of manifest) ensure('A rendering library still references its CDN: '+url, !rewritten.includes(url));
ensure('Tailwind still loads remotely.',!tailwindTag.test(rewritten));
if (!dryRun && rewritten !== html) {
  const backup=indexFile+'.before-offline-exe.bak';
  try {await fs.stat(backup);} catch {await fs.copyFile(indexFile,backup);}
  await fs.writeFile(indexFile,rewritten,'utf8');
}
console.log(dryRun ? '[DRY RUN] Source inspected; nothing modified.' : '[SUCCESS] Offline renderer bundled. Build with npm run build and test in airplane mode.');
console.log('Firebase/cloud features require internet. Offline campaign saves locally in Electron storage.');
