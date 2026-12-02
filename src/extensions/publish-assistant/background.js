const videoTypes = { mp4: 'video/mp4', mov: 'video/quicktime' };
const coverTypes = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg', webp: 'image/webp' };
const originPlatforms = {
  'https://channels.weixin.qq.com': 'wechat-channels',
  'https://member.bilibili.com': 'bilibili',
  'https://studio.youtube.com': 'youtube',
  'https://creator.douyin.com': 'douyin',
};

function parsePublishInfo(text, expectedPlatform) {
  const isBilibili = expectedPlatform === 'bilibili';
  const isYoutube = expectedPlatform === 'youtube';
  const isDouyin = expectedPlatform === 'douyin';
  let info;
  try {
    info = JSON.parse(text);
  } catch {
    throw new Error(
      isYoutube
        ? '请先在 Studio 的「封面与发布」页切换到 YouTube 并复制 YouTube 发布 JSON。'
        : isBilibili
          ? '请先在 Studio 的「封面与发布」页切换到 B 站并复制 B 站发布 JSON。'
          : isDouyin
            ? '请先在 Studio 的「封面与发布」页切换到抖音并复制抖音发布 JSON。'
            : '请先在 Studio 的「发布视频」页复制视频号发布 JSON。',
    );
  }
  if (
    info?.source !== 'mk-video-studio' ||
    info.platform !== expectedPlatform ||
    info.version !== 1
  ) {
    throw new Error(
      isYoutube
        ? '剪贴板里的内容不是 Studio 的 YouTube 发布 JSON（版本 1）。'
        : isBilibili
          ? '剪贴板里的内容不是 Studio 的 B 站发布 JSON（版本 1）。'
          : isDouyin
            ? '剪贴板里的内容不是 Studio 的抖音发布 JSON（版本 1）。'
            : '剪贴板里的内容不是 Studio 的视频号发布 JSON（版本 1）。',
    );
  }
  if (isYoutube) {
    const textFields = ['title', 'description', 'videoPath', 'coverPath'];
    if (!textFields.every((key) => typeof info[key] === 'string')) {
      throw new Error('发布 JSON 的字段不完整，请在 Studio 重新复制。');
    }
    return info;
  }
  if (isDouyin) {
    const textFields = ['title', 'description', 'videoPath', 'coverPath'];
    if (
      !textFields.every((key) => typeof info[key] === 'string') ||
      (info.coverPath4x3 !== undefined && typeof info.coverPath4x3 !== 'string') ||
      !Array.isArray(info.topics) ||
      !info.topics.every((topic) => typeof topic === 'string')
    ) {
      throw new Error('发布 JSON 的字段不完整，请在 Studio 重新复制。');
    }
    return info;
  }
  if (isBilibili) {
    const textFields = ['title', 'description', 'videoPath', 'coverPath'];
    if (
      !textFields.every((key) => typeof info[key] === 'string') ||
      (info.coverPath4x3 !== undefined && typeof info.coverPath4x3 !== 'string') ||
      !Array.isArray(info.tags) ||
      !info.tags.every((tag) => typeof tag === 'string')
    ) {
      throw new Error('发布 JSON 的字段不完整，请在 Studio 重新复制。');
    }
    return info;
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

async function prepare(text, expectedPlatform) {
  const info = parsePublishInfo(text, expectedPlatform);
  const coverPath4x3 =
    expectedPlatform === 'bilibili' || expectedPlatform === 'douyin'
      ? (info.coverPath4x3 ?? '')
      : '';
  if (
    (info.videoPath || info.coverPath || coverPath4x3) &&
    !(await chrome.extension.isAllowedFileSchemeAccess())
  ) {
    throw new Error('请在扩展详情中开启「允许访问文件网址」，然后再点 MK 发布。');
  }
  // 先读取文件再改表单；结构化消息传递 File，视频不经过 Base64 或 JSON。
  const [video, cover, cover4x3] = await Promise.all([
    readMedia(info.videoPath, videoTypes, '成片'),
    readMedia(info.coverPath, coverTypes, '封面'),
    readMedia(coverPath4x3, coverTypes, '4:3 封面'),
  ]);
  if (expectedPlatform === 'douyin') {
    return {
      title: info.title,
      description: info.description,
      topics: info.topics,
      video,
      cover,
      cover4x3,
    };
  }
  if (expectedPlatform === 'youtube') {
    return {
      title: info.title,
      description: info.description,
      video,
      cover,
    };
  }
  if (expectedPlatform === 'bilibili') {
    return {
      title: info.title,
      description: info.description,
      tags: info.tags,
      video,
      cover,
      cover4x3,
    };
  }
  return {
    shortTitle: info.shortTitle,
    description: info.description,
    topics: info.topics,
    video,
    cover,
  };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const expectedPlatform = originPlatforms[sender.origin];
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !expectedPlatform ||
    message?.type !== 'prepare-publish'
  )
    return;
  (async () => {
    try {
      const payload = await prepare(message.text, expectedPlatform);
      respond({ payload });
    } catch (error) {
      respond({ error: error.message });
    }
  })();
  return true;
});
