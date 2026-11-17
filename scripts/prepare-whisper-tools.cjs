// 从官方发行包解压目录准备本地工具；全部文件校验通过后才复制，避免混用不同版本 DLL。
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const destination = path.resolve(__dirname, '../resources/speech/whisper');
const manifest = JSON.parse(fs.readFileSync(path.join(destination, 'manifest.json'), 'utf8'));
const sourceDirectory = path.resolve(process.argv[2] || destination);
const verifiedFiles = Object.entries(manifest.files).map(([name, expectedHash]) => {
  const source = path.join(sourceDirectory, name);
  const content = fs.readFileSync(source);
  const hash = crypto.createHash('sha256').update(content).digest('hex');
  if (hash !== expectedHash) throw new Error('Whisper 工具 SHA-256 不匹配：' + name);
  return { name, source };
});

for (const file of verifiedFiles) {
  const target = path.join(destination, file.name);
  if (file.source !== target) fs.copyFileSync(file.source, target);
}
console.log(`Whisper ${manifest.version}：${verifiedFiles.length} 个工具文件已校验并准备完成。`);
