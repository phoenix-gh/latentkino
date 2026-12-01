// 在 YouTube Studio 页面显示浮动按钮，读取 Studio 剪贴板后自动打开上传弹窗、上传成片与缩略图并填写标题简介。
(() => {
  const MAX_TITLE_LENGTH = 100;
  const MAX_DESCRIPTION_LENGTH = 5000;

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
      color: #2b1818;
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
      background: #cc0000;
      box-shadow: 0 2px 8px #0003;
      font: 600 14px system-ui, sans-serif;
      cursor: pointer;
    }
    button:focus-visible {
      outline: 3px solid #ff8a8a;
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.75;
      cursor: wait;
    }
    [role=status] {
      max-width: min(350px, 75vw);
      padding: 9px 12px;
      border: 1px solid #f0c2c2;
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
  button.title = '读取 Studio 剪贴板，在 YouTube Studio 上传并填写视频资料';
  status.setAttribute('role', 'status');
  panel.append(status, button);
  shadow.append(style, panel);
  let dismissTimer;
  let generation = 0;
  let lastVideo;

  function syncPage() {
    if (location.origin === 'https://studio.youtube.com') {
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

  function visible(element) {
    const bounds = element?.getBoundingClientRect();
    return (
      bounds?.width > 0 && bounds.height > 0 && getComputedStyle(element).visibility !== 'hidden'
    );
  }

  function firstVisible(selector, matches = () => true, root = document) {
    const match = Array.from(root.querySelectorAll(selector)).find(
      (element) => visible(element) && matches(element),
    );
    return match ?? null;
  }

  function uploadDialog() {
    return (
      firstVisible('ytcp-uploads-dialog tp-yt-paper-dialog#dialog') ??
      firstVisible('ytcp-uploads-dialog')
    );
  }

  function videoInput() {
    const dialog = uploadDialog() ?? document;
    return (
      dialog.querySelector('ytcp-uploads-file-picker input[type=file]') ??
      dialog.querySelector('input[type=file][name="Filedata"]') ??
      dialog.querySelector('input[type=file][accept*="video" i]') ??
      dialog.querySelector('input[type=file]')
    );
  }

  function titleInput() {
    const root = uploadDialog() ?? document;
    return firstVisible(
      'ytcp-social-suggestions-textbox#title-textarea #textbox[contenteditable=true],#title-textarea #textbox[contenteditable=true],#title-textarea [contenteditable=true],[contenteditable=true][aria-label*="Add a title" i],[contenteditable=true][aria-label*="添加标题"]',
      () => true,
      root,
    );
  }

  function descriptionInput() {
    const root = uploadDialog() ?? document;
    return firstVisible(
      'ytcp-social-suggestions-textbox#description-textarea #textbox[contenteditable=true],#description-textarea #textbox[contenteditable=true],#description-textarea [contenteditable=true],[contenteditable=true][aria-label*="Tell viewers about your video" i],[contenteditable=true][aria-label*="向观众介绍你的视频"]',
      () => true,
      root,
    );
  }

  function thumbnailInput() {
    const root = uploadDialog() ?? document;
    return (
      root.querySelector('ytcp-video-thumbnail-editor input#file-loader[type=file]') ??
      root.querySelector('ytcp-video-thumbnail-editor input[type=file]') ??
      root.querySelector('input#file-loader[type=file]') ??
      root.querySelector('input[type=file][accept*="image" i]')
    );
  }

  async function waitFor(locate, run, timeout = 15000) {
    const until = Date.now() + timeout;
    do {
      if (run !== generation) throw new Error('操作已取消。');
      const target = locate();
      if (target) return target;
      await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < until);
    return null;
  }

  function selectFile(input, file, force = false) {
    const current = input.files?.[0];
    if (!force && current?.name === file.name && current.size === file.size) return;
    if (force) input.value = '';
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function dropFile(target, file) {
    const transfer = new DataTransfer();
    transfer.items.add(file);
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(
        new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }),
      );
    }
  }

  function setText(field, value) {
    field.focus();
    if (field.isContentEditable) {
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

  function clipChars(text, limit) {
    const chars = Array.from(text);
    return chars.length > limit ? chars.slice(0, limit).join('') : text;
  }

  async function ensureUploadDialog(run) {
    if (uploadDialog() || titleInput()) return true;
    // 优先使用仪表盘上的快捷上传图标，其次使用顶栏「Create / 创建 → Upload videos / 上传视频」。
    const quickUpload = firstVisible('ytcp-icon-button#upload-icon');
    if (quickUpload) {
      quickUpload.click();
      const opened = await waitFor(uploadDialog, run, 8000);
      if (opened) return true;
    }
    const createButton =
      firstVisible('ytcp-button.ytcpAppHeaderCreateIcon button') ??
      firstVisible('ytcp-button.ytcpAppHeaderCreateIcon') ??
      firstVisible('button', (element) => ['Create', '创建'].includes(element.textContent.trim()));
    if (!createButton) return false;
    createButton.click();
    const uploadItem = await waitFor(
      () =>
        firstVisible('tp-yt-paper-item#text-item-0') ??
        firstVisible('[role=menuitem],tp-yt-paper-item', (element) => {
          const text = element.textContent?.trim() ?? '';
          return text === 'Upload videos' || text === '上传视频';
        }),
      run,
      6000,
    );
    if (!uploadItem) return false;
    uploadItem.click();
    return Boolean(await waitFor(uploadDialog, run, 10000));
  }

  async function fillForm(info, run) {
    const pending = [];
    if (info.video) {
      const alreadyOnDetails = Boolean(titleInput());
      const alreadySelected =
        lastVideo?.name === info.video.name &&
        lastVideo?.size === info.video.size &&
        alreadyOnDetails;
      if (!alreadySelected) {
        showStatus('正在打开 YouTube 上传窗口…');
        const opened = await ensureUploadDialog(run);
        if (!opened) throw new Error('未能自动打开 YouTube 上传窗口，请先点「上传视频」后重试。');
        const picker = firstVisible('ytcp-uploads-file-picker');
        const target = await waitFor(videoInput, run, 6000);
        if (target) {
          selectFile(target, info.video);
        } else if (picker) {
          dropFile(picker, info.video);
        } else {
          throw new Error('未找到视频上传控件，请确认上传窗口已打开后重试。');
        }
        lastVideo = { name: info.video.name, size: info.video.size };
      }
    } else {
      pending.push('成片路径为空');
    }

    showStatus('正在等待详情页并填写标题与简介…');
    const [titleField, descField] = await Promise.all([
      info.title ? waitFor(titleInput, run, 25000) : null,
      info.description ? waitFor(descriptionInput, run, 25000) : null,
    ]);

    if (titleField) {
      const nextTitle = clipChars(info.title, MAX_TITLE_LENGTH);
      setText(titleField, nextTitle);
      if (nextTitle !== info.title) pending.push('标题超过 100 字符已截断，请核对');
    } else if (info.title) {
      pending.push('未找到标题输入框');
    }

    if (descField) {
      const nextDescription = clipChars(info.description, MAX_DESCRIPTION_LENGTH);
      setText(descField, nextDescription);
      if (nextDescription !== info.description) pending.push('简介超过 5000 字符已截断，请核对');
    } else if (info.description) {
      pending.push('未找到简介输入框');
    }

    if (info.cover) {
      showStatus('正在上传缩略图…');
      const thumbField = await waitFor(thumbnailInput, run, 12000);
      if (thumbField) {
        selectFile(thumbField, info.cover, true);
      } else {
        pending.push('未找到自定义缩略图上传框，请手动上传封面');
      }
    } else {
      pending.push('封面路径为空');
    }

    const summary = pending.length ? pending.join('；') + '。' : '';
    showStatus(
      summary + '请核对标题、简介、缩略图、观众设置和可见性，再在 YouTube Studio 中继续发布。',
      pending.length ? 15000 : 8000,
    );
  }

  button.addEventListener('click', async (event) => {
    if (!event.isTrusted || button.disabled) return;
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
