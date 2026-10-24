const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '../resources/media-tools');
fs.mkdirSync(root, { recursive: true });
const tools = [];
for (const name of ['ffmpeg', 'ffprobe']) {
  const exe = name + '.exe';
  const source = (process.env.PATH || '')
    .split(path.delimiter)
    .map((dir) => path.join(dir.replace(/^"|"$/g, ''), exe))
    .find((file) => fs.existsSync(file));
  if (!source) throw new Error(name + ' not found on PATH');
  const dest = path.join(root, exe);
  if (source !== dest) fs.copyFileSync(source, dest);
  const buffer = fs.readFileSync(dest);
  tools.push({
    name,
    file: exe,
    sha256: crypto.createHash('sha256').update(buffer).digest('hex'),
    sizeBytes: buffer.length,
    source: 'FFmpeg 8.1.1 full build by Gyan.dev; locally installed via WinGet',
  });
}
fs.writeFileSync(
  path.join(root, 'manifest.json'),
  JSON.stringify({ version: '8.1.1', preparedAt: new Date().toISOString(), tools }, null, 2),
);
console.log(
  'Prepared pinned FFmpeg tools:',
  tools.map((t) => t.name + ' ' + (t.sizeBytes / 1048576).toFixed(1) + ' MiB').join(', '),
);
