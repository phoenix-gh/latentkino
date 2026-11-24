const videoTypes = { mp4: 'video/mp4', mov: 'video/quicktime' };
const coverTypes = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp' };

function parsePublishInfo(text) {
  let info;
  try {
    info = JSON.parse(text);
  } catch {
    throw new Error('请先在 Studio 的「发布视频」页复制视频号发布 JSON。');
  }
  if (
    info?.source !== 'mk-video-studio' ||
    info.platform !== 'wechat-channels' ||
    info.version !== 1
  ) {
    throw new Error('剪贴板里的内容不是 Studio 的视频号发布 JSON（版本 1）。');
  }
  const textFields = ['shortTitle', 'description', 'videoPath', 'coverPath'];
  if (
    !textFields.every((key) => typeof info[key] === 'string') ||
    !Array.isArray(info.topics) ||
    !info.topics.every((topic) => typeof topic === 'string')
  ) {
    throw new Error('发布 JSON 的字段不完整，请在 Studio 重新复制。');
  }
  return info;
}

// 每一段路径独立编码，保留空格、中文、# 和 % 的文件名，只接受本机绝对路径。
function localMedia(path, types, label) {
  const normalized = path.replaceAll('\\', '/');
  const windows = /^[a-z]:\//i.test(normalized);
  if (!windows && (!normalized.startsWith('/') || normalized.startsWith('//'))) {
    throw new Error(label + '需要本机绝对路径。');
  }
  const segments = normalized.slice(windows ? 3 : 1).split('/');
  if (
    segments.some((part) => !part || part === '..' || part === '.' || /[:\x00-\x1f]/.test(part))
  ) {
    throw new Error(label + '路径无效，请从 Studio 重新复制。');
  }
  const name = segments.at(-1);
  const extension = name.split('.').at(-1).toLowerCase();
  if (!Object.hasOwn(types, extension)) throw new Error(label + '的文件类型不受支持。');
  const root = windows ? 'file:///' + normalized.slice(0, 3) : 'file:///';
  return { url: root + segments.map(encodeURIComponent).join('/'), name, type: types[extension] };
}

async function readMedia(path, types, label) {
  if (!path) return null;
  const media = localMedia(path, types, label);
  try {
    const response = await fetch(media.url);
    if (!response.ok) throw new Error();
    const blob = await response.blob();
    if (!blob.size) throw new Error();
    return new File([blob], media.name, { type: media.type });
  } catch {
    throw new Error('无法读取' + label + '「' + media.name + '」，请检查文件是否仍在原处。');
  }
}

async function prepare(text) {
  const info = parsePublishInfo(text);
  if ((info.videoPath || info.coverPath) && !(await chrome.extension.isAllowedFileSchemeAccess())) {
    throw new Error('请在扩展详情中开启「允许访问文件网址」，然后再点 MK 发布。');
  }
  // 先读取两份文件再改表单；结构化消息传递 File，视频不经过 Base64 或 JSON。
  const [video, cover] = await Promise.all([
    readMedia(info.videoPath, videoTypes, '成片'),
    readMedia(info.coverPath, coverTypes, '封面'),
  ]);
  return {
    shortTitle: info.shortTitle,
    description: info.description,
    topics: info.topics,
    video,
    cover,
  };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    sender.origin !== 'https://channels.weixin.qq.com' ||
    message?.type !== 'prepare-publish'
  )
    return;
  prepare(message.text).then(
    (payload) => respond({ payload }),
    (error) => respond({ error: error.message }),
  );
  return true;
});
