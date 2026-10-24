const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  cp = require('node:child_process');
const root = path.resolve(
    process.argv[2] || path.join(__dirname, '../out/MK Video Studio-win32-x64'),
  ),
  tools = path.join(root, 'resources/media-tools');
for (const file of ['mk-video-studio.exe', 'resources/app.asar'])
  if (!fs.existsSync(path.join(root, file))) throw Error('Missing ' + file);
const manifest = JSON.parse(fs.readFileSync(path.join(tools, 'manifest.json'), 'utf8'));
for (const tool of manifest.tools) {
  const file = path.join(tools, tool.file),
    hash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (hash !== tool.sha256) throw Error('Hash mismatch: ' + tool.file);
  const version = cp
    .execFileSync(file, ['-version'], {
      windowsHide: true,
      env: { ...process.env, PATH: '' },
      encoding: 'utf8',
    })
    .split('\n')[0];
  console.log(version);
}
for (const file of ['FFmpeg-LICENSE.txt', 'FFmpeg-README.txt', 'THIRD-PARTY-NOTICES.txt'])
  if (!fs.existsSync(path.join(tools, file))) throw Error('Missing notice ' + file);
console.log(
  'Packaged application, bundled media tools and notices verified. Desktop behavior is verified separately by Playwright.',
);
