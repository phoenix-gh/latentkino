// 浮动按钮只在发表页显示。网页内部切换路由时也要更新，避免在其他内容管理页面填表。
(() => {
  const isPublishPage = () => location.pathname.replace(/\/$/, '') === '/platform/post/create';
  const host = document.createElement('div');
  const shadow = host.attachShadow({ mode: 'open' });
  const style = document.createElement('style');
  style.textContent = `
    :host {
      all: initial;
      position: fixed;
      right: 20px;
      bottom: 72px;
      z-index: 2147483646;
      color: #183328;
      font: 14px system-ui, sans-serif;
    }
    section {
      display: grid;
      justify-items: end;
      gap: 8px;
    }
    button {
      border: 0;
      border-radius: 22px;
      padding: 10px 18px;
      color: white;
      background: #146843;
      box-shadow: 0 2px 8px #0003;
      font: 600 14px system-ui, sans-serif;
      cursor: pointer;
    }
    button:focus-visible {
      outline: 3px solid #5bc997;
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.75;
      cursor: wait;
    }
    [role=status] {
      max-width: min(330px, 75vw);
      padding: 9px 12px;
      border: 1px solid #c9ded2;
      border-radius: 8px;
      background: white;
      box-shadow: 0 2px 8px #0002;
      line-height: 1.5;
    }
    [role=status]:empty {
      display: none;
    }
  `;
  const panel = document.createElement('section');
  const button = document.createElement('button');
  const status = document.createElement('div');
  button.type = 'button';
  button.textContent = 'MK 发布';
  button.title = '读取 Studio 剪贴板，填写视频号发表页';
  status.setAttribute('role', 'status');
  panel.append(status, button);
  shadow.append(style, panel);
  let dismissTimer;
  let generation = 0;
  let lastVideo;

  function syncPage() {
    if (isPublishPage()) {
      if (!host.isConnected) document.documentElement.append(host);
    } else {
      generation++;
      lastVideo = undefined;
      host.remove();
      status.textContent = '';
      button.disabled = false;
    }
  }

  function showStatus(message, timeout = 0) {
    clearTimeout(dismissTimer);
    status.textContent = message;
    if (timeout)
      dismissTimer = setTimeout(() => {
        status.textContent = '';
      }, timeout);
  }

  // 视频号助手的无界子应用在 wujie-app 的 Shadow DOM 中绘制；有些版本使用同源 iframe。
  function formRoots(root = document) {
    const roots = [root];
    for (const app of root.querySelectorAll('wujie-app')) {
      if (app.shadowRoot) roots.push(...formRoots(app.shadowRoot));
    }
    for (const frame of root.querySelectorAll('iframe')) {
      if (frame.contentDocument) roots.push(...formRoots(frame.contentDocument));
    }
    return roots;
  }

  function find(selector) {
    for (const root of formRoots()) {
      const element = root.querySelector(selector);
      if (element) return element;
    }
    return null;
  }

  function visible(element) {
    const bounds = element?.getBoundingClientRect();
    return (
      bounds?.width > 0 && bounds.height > 0 && getComputedStyle(element).visibility !== 'hidden'
    );
  }

  function videoInput() {
    return find(
      'input[type=file][accept*="video" i],input[type=file][accept*=".mp4" i],.video-uploader-wrap input[type=file]',
    );
  }

  function firstVisible(selector, matches = () => true) {
    for (const root of formRoots()) {
      const match = Array.from(root.querySelectorAll(selector)).find(
        (element) => visible(element) && matches(element),
      );
      if (match) return match;
    }
    return null;
  }

  function coverDialog(titles) {
    return firstVisible('.weui-desktop-dialog,[role=dialog]', (dialog) =>
      titles.includes(
        dialog.querySelector('.weui-desktop-dialog__title,h2,h3')?.textContent.trim(),
      ),
    );
  }

  const editorTitles = [
    '编辑个人主页卡片',
    '编辑分享卡片',
    '编辑视频号动态封面',
    '编辑动态封面',
    '编辑封面',
  ];
  const cropTitles = ['裁剪封面图', '裁剪封面'];

  function confirmCover(dialog) {
    const confirm = Array.from(dialog.querySelectorAll('.weui-desktop-dialog__ft button')).find(
      (control) =>
        visible(control) &&
        control.closest('.weui-desktop-dialog,[role=dialog]') === dialog &&
        !control.disabled &&
        ['确定', '确认', '完成'].includes(control.textContent.trim()),
    );
    confirm?.click();
    return Boolean(confirm);
  }

  async function applyCover(cardSelector, file, run) {
    // 上传过程中卡片会先出现占位，随后换成可编辑的预览。每次重新定位实际可用的卡片。
    let nextClick = 0;
    const editor = await waitFor(
      () => {
        const dialog = coverDialog(editorTitles);
        if (dialog) return dialog;
        const directEdit = firstVisible(
          '.img-recommend-wrap .btn-directly-edit button',
          (control) => control.textContent.trim() === '直接编辑',
        );
        if (directEdit) {
          directEdit.click();
          nextClick = Date.now() + 1800;
          return null;
        }
        const card = firstVisible(cardSelector);
        if (card && Date.now() >= nextClick) {
          nextClick = Date.now() + 1800;
          (card.querySelector('.edit-btn,button') ?? card).click();
        }
        return null;
      },
      run,
      45000,
    );
    const input = editor?.querySelector('.single-cover-uploader-wrap input[type=file]');
    if (!input) throw new Error('未找到可用的封面编辑器，请等视频上传完成后重试。');
    const thumbnail = () => editor.querySelector('.single-cover-uploader-wrap img');
    const previous = thumbnail()?.getAttribute('src');
    // 两种卡片可能复用同一张已上传的图；此时预览地址可以不变。
    let sameImage = false;
    if (previous?.startsWith('data:')) {
      const reader = new FileReader();
      const original = new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
      });
      reader.readAsDataURL(file);
      sameImage = (await original) === previous;
    }
    selectFile(input, file);
    // 微信会预建隐藏的上传框。只确认已打开的封面编辑器，且等本次图片成功解码后再应用。
    const loaded = () => {
      const image = thumbnail();
      return (
        image?.complete &&
        image.naturalWidth > 0 &&
        (sameImage || image.getAttribute('src') !== previous)
      );
    };
    const ready = await waitFor(() => coverDialog(cropTitles) ?? loaded(), run);
    if (!ready) throw new Error('封面已交给微信，未检测到新预览。请检查封面编辑器。');
    if (ready !== true && (!confirmCover(ready) || !(await waitFor(loaded, run))))
      throw new Error('请在微信封面编辑器中确认裁切。');
    // 竖屏共用一个编辑器。原图解码之后，微信还会异步生成两处裁切预览，此时确认会被忽略。
    // 只有裁切遮罩消失才确认。如果点击后微信又生成了新版预览，可对新版确认一次。
    let confirmedPreview;
    return Boolean(
      await waitFor(
        () => {
          if (!visible(editor)) return true;
          const masks = editor.querySelectorAll('.setting-cover-mask,.croppie-overlay-mask');
          if (Array.from(masks).some(visible)) return false;
          const previews = Array.from(editor.querySelectorAll('.preview-image')).filter(visible);
          if (previews.some((image) => !image.complete || !image.naturalWidth)) return false;
          const sources = previews.map((image) => image.currentSrc);
          const changed =
            !confirmedPreview ||
            sources.length !== confirmedPreview.length ||
            sources.some((source, index) => source !== confirmedPreview[index]);
          if (changed && confirmCover(editor)) confirmedPreview = sources;
          return false;
        },
        run,
        30000,
      ),
    );
  }

  async function fillCovers(file, run) {
    const portrait = '.vertical-cover-wrap';
    const landscape = '.horizon-cover-wrap,.horizontal-cover-wrap';
    const direct = 'input[type=file][aria-label*="封面"]';
    const first = await waitFor(
      () => firstVisible(portrait) ?? firstVisible(landscape) ?? find(direct),
      run,
      30000,
    );
    if (!first) return false;
    if (first.tagName === 'INPUT') {
      selectFile(first, file);
      return true;
    }
    const personalCard = first.matches(portrait);
    if (!(await applyCover(personalCard ? portrait : landscape, file, run))) return false;
    return !personalCard || !firstVisible(landscape) || (await applyCover(landscape, file, run));
  }

  const titleInput = () => find('input[placeholder*="短标题"],input[aria-label*="短标题"]');
  const descriptionInput = () =>
    find(
      '[contenteditable]:not([contenteditable=false])[data-placeholder*="描述"],[contenteditable]:not([contenteditable=false])[aria-label*="描述"],.post-desc-box [contenteditable]:not([contenteditable=false]),textarea[placeholder*="描述"],textarea[aria-label*="描述"]',
    );

  async function waitFor(locate, run, timeout = 12000) {
    const until = Date.now() + timeout;
    do {
      if (run !== generation || !isPublishPage()) throw new Error('已离开发表页。');
      const target = locate();
      if (target) return target;
      await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < until);
    return null;
  }

  function selectFile(input, file) {
    const current = input.files?.[0];
    if (current?.name === file.name && current.size === file.size) return;
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function setText(field, value) {
    field.focus();
    if (field.isContentEditable) {
      // 富文本框走浏览器编辑事件，让页面同步话题、字数和内部的表单值。
      const doc = field.ownerDocument;
      const range = doc.createRange();
      range.selectNodeContents(field);
      const selection = doc.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      if (!doc.execCommand('insertText', false, value)) {
        field.textContent = value;
        field.dispatchEvent(
          new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }),
        );
      }
    } else {
      const prototype =
        field.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(prototype, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    field.blur();
  }

  function caption(info) {
    const included = new Set(
      Array.from(
        info.description.matchAll(/(?:^|\s)#([\p{L}\p{M}\p{N}_]+)/gu),
        (match) => match[1],
      ),
    );
    const extra = new Set(
      info.topics
        .map((topic) => topic.trim().replace(/^#/, ''))
        .filter((topic) => topic && !included.has(topic)),
    );
    const tags = Array.from(extra, (topic) => '#' + topic).join(' ');
    return [info.description, tags].filter(Boolean).join('\n');
  }

  function wechatShortTitle(title) {
    // 微信按 16 个全角字校验，ASCII 占半个字。仅在超限时缩短，并优先保留完整的首句。
    let prefix = '';
    let units = 0;
    let phrase = '';
    for (const { segment } of new Intl.Segmenter('zh').segment(title)) {
      for (const character of segment) units += character.codePointAt(0) < 128 ? 1 : 2;
      if (units > 32) return phrase || prefix.trimEnd();
      prefix += segment;
      if (/[？?。！!…｜|]/u.test(segment)) {
        const candidate = (
          /[？?]/u.test(segment) ? prefix : prefix.slice(0, -segment.length)
        ).trim();
        if (candidate.length >= 6 && !phrase) phrase = candidate;
      }
    }
    return title;
  }

  async function fillForm(info, run) {
    const pending = [];
    const description = caption(info);
    if (info.video) {
      const upload = videoInput();
      const preview = firstVisible('video', (video) => Boolean(video.currentSrc));
      const alreadySelected =
        lastVideo?.name === info.video.name &&
        lastVideo?.size === info.video.size &&
        lastVideo.document === (upload?.ownerDocument ?? titleInput()?.ownerDocument) &&
        (upload?.files?.length || preview);
      if (!alreadySelected) {
        const target = upload ?? (await waitFor(videoInput, run));
        if (!target) throw new Error('未找到成片上传框。请打开空白的「发表视频」页面后重试。');
        selectFile(target, info.video);
        lastVideo = {
          name: info.video.name,
          size: info.video.size,
          document: target.ownerDocument,
        };
      }
    } else pending.push('成片路径为空');

    showStatus('正在填写短标题和描述…');
    const [title, body] = await Promise.all([
      info.shortTitle ? waitFor(titleInput, run) : null,
      description ? waitFor(descriptionInput, run) : null,
    ]);
    if (title) {
      const shortTitle = wechatShortTitle(info.shortTitle);
      setText(title, shortTitle);
      if (shortTitle !== info.shortTitle) pending.push('短标题已缩短，请核对');
      if (
        title.value !== shortTitle ||
        (title.maxLength > 0 && shortTitle.length > title.maxLength)
      )
        pending.push('请核对短标题长度');
    } else if (info.shortTitle) pending.push('未找到短标题输入框');
    if (body) setText(body, description);
    else if (description) pending.push('未找到描述输入框');

    if (info.cover) {
      showStatus('正在选择封面…');
      if (!(await fillCovers(info.cover, run))) pending.push('请在微信的封面编辑器核对并确认封面');
    } else pending.push('封面路径为空');
    const summary = pending.length ? pending.join('；') + '。' : '';
    showStatus(
      summary + '请核对表单、上传结果和封面裁切，再点微信的「发表」。',
      pending.length ? 15000 : 8000,
    );
  }

  button.addEventListener('click', async (event) => {
    if (!event.isTrusted || button.disabled || !isPublishPage()) return;
    const run = ++generation;
    button.disabled = true;
    try {
      showStatus('正在读取 Studio 发布信息…');
      const text = await navigator.clipboard.readText();
      const result = await chrome.runtime.sendMessage({ type: 'prepare-publish', text });
      if (run !== generation) return;
      if (!result?.payload) throw new Error(result?.error ?? '扩展连接已中断，请刷新页面重试。');
      await fillForm(result.payload, run);
    } catch (error) {
      if (run === generation)
        showStatus(
          error.name === 'NotAllowedError' ? '请允许扩展读取剪贴板，然后重试。' : error.message,
          15000,
        );
    } finally {
      if (run === generation) button.disabled = false;
    }
  });
  window.navigation?.addEventListener('currententrychange', syncPage);
  window.addEventListener('pageshow', syncPage);
  syncPage();
})();
