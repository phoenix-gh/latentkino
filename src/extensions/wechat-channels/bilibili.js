// 浮动按钮只在 B 站视频投稿页显示。网页内部切换路由时也要更新，避免在其他管理页面填表。
(() => {
  const PUBLISH_PATH = /^\/(?:platform\/upload\/video(?:\/(?:frame|oldframe))?|video\/up)$/;
  const isPublishPage = () => PUBLISH_PATH.test(location.pathname.replace(/\/$/, ''));
  const MAX_TITLE_LENGTH = 80;
  const MAX_DESCRIPTION_LENGTH = 2000;
  const MAX_TAGS = 10;
  const MAX_TAG_LENGTH = 20;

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
      color: #2f1d25;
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
      background: #fb7299;
      box-shadow: 0 2px 8px #0003;
      font: 600 14px system-ui, sans-serif;
      cursor: pointer;
    }
    button:focus-visible {
      outline: 3px solid #ffa8c0;
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.75;
      cursor: wait;
    }
    [role=status] {
      max-width: min(340px, 75vw);
      padding: 9px 12px;
      border: 1px solid #f4c6d4;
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
  button.title = '读取 Studio 剪贴板，填写 B 站视频投稿页';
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

  // B 站投稿页常在同源 iframe 内渲染表单，递归收集所有同源文档与 ShadowRoot。
  function formRoots(root = document) {
    const roots = [root];
    for (const frame of root.querySelectorAll('iframe')) {
      try {
        if (frame.contentDocument) roots.push(...formRoots(frame.contentDocument));
      } catch {
        // 忽略跨域 iframe。
      }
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

  function firstVisible(selector, matches = () => true) {
    for (const root of formRoots()) {
      const match = Array.from(root.querySelectorAll(selector)).find(
        (element) => visible(element) && matches(element),
      );
      if (match) return match;
    }
    return null;
  }

  function videoInput() {
    for (const root of formRoots()) {
      const candidates = root.querySelectorAll(
        '.bcc-upload-wrapper input[type=file],.upload-area input[type=file],input[type=file][accept*="video" i],input[type=file][accept*=".mp4" i]',
      );
      for (const input of candidates) {
        if (input.closest('.cover-editor')) continue;
        return input;
      }
    }
    return null;
  }

  function titleInput() {
    return firstVisible(
      'input[placeholder*="标题"],input[aria-label*="标题"],.video-title-content input[type=text],input[maxlength="80"]',
    );
  }

  function descriptionInput() {
    return firstVisible(
      '.desc-text-content [contenteditable]:not([contenteditable=false]),.ql-editor[contenteditable]:not([contenteditable=false]),[contenteditable]:not([contenteditable=false])[data-placeholder*="简介"],textarea[placeholder*="简介"],textarea[aria-label*="简介"]',
    );
  }

  function tagInput() {
    return firstVisible(
      '.tag-input-wrp input,input[placeholder*="按回车键Enter创建标签" i],input[placeholder*="Enter" i],input[placeholder*="标签"]',
    );
  }

  function coverFileInput(dialog) {
    if (!dialog) return null;
    const inputs = Array.from(dialog.querySelectorAll('input[type=file]'));
    return (
      inputs.find((input) => {
        const accept = (input.getAttribute('accept') ?? '').toLowerCase();
        const aria = input.getAttribute('aria-label') ?? '';
        return (
          accept.includes('image') ||
          accept.includes('.png') ||
          accept.includes('.jpg') ||
          accept.includes('.jpeg') ||
          aria.includes('封面') ||
          Boolean(input.closest('.bcc-upload-wrapper,.cover-upload,.upload-area'))
        );
      }) ??
      inputs[0] ??
      null
    );
  }

  function coverDialog() {
    return firstVisible(
      '.cover-editor .bcc-dialog,.cover-editor,.bcc-dialog,.cover-cut-modal,.cover-editor-modal,[role=dialog]',
      (dialog) => {
        const text = dialog.textContent ?? '';
        return (
          text.includes('封面制作') ||
          text.includes('封面设置') ||
          text.includes('上传封面') ||
          Boolean(dialog.querySelector('.cover-editor-button,.cover-upload'))
        );
      },
    );
  }

  function coverTrigger() {
    return (
      firstVisible('.cover .cover-empty,.cover-empty') ??
      firstVisible('.cover button,.cover [role=button],.cover .cover-change,.cover .change-btn') ??
      firstVisible('button,div,span', (element) => {
        if (element.closest('.cover-editor,.bcc-dialog')) return false;
        const text = element.textContent?.trim() ?? '';
        return ['添加封面', '更改封面', '修改封面', '上传封面', '封面设置'].includes(text);
      }) ??
      firstVisible('.cover-preview')
    );
  }

  function confirmCoverDialog(dialog) {
    const confirmButton =
      firstVisible('.cover-editor-button .button.submit', (control) => dialog.contains(control)) ??
      Array.from(dialog.querySelectorAll('.cover-editor-button .button,button,[role=button]')).find(
        (control) =>
          visible(control) &&
          !control.disabled &&
          !control.classList.contains('disabled') &&
          ['完成', '确定', '确认', '保存'].includes(control.textContent.trim()),
      );
    confirmButton?.click();
    return Boolean(confirmButton);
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

  async function waitFor(locate, run, timeout = 15000) {
    const until = Date.now() + timeout;
    do {
      if (run !== generation || !isPublishPage()) throw new Error('已离开投稿页。');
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

  function existingTagSet(input) {
    const container =
      input.closest('.tag-container,.tag-wrp,.tag-input-wrp')?.parentElement ?? input.ownerDocument;
    const chips = container.querySelectorAll('.label-item-v2-2-container,.tag-item,.tag-chip');
    return new Set(
      Array.from(chips, (chip) => chip.textContent?.replace(/[×x✕]/g, '').trim()).filter(Boolean),
    );
  }

  async function fillTags(tags, run) {
    const cleaned = Array.from(
      new Set(
        tags
          .map((tag) => Array.from(tag.trim().replace(/^#/, '')).slice(0, MAX_TAG_LENGTH).join(''))
          .filter(Boolean),
      ),
    ).slice(0, MAX_TAGS);
    if (!cleaned.length) return true;
    const input = await waitFor(tagInput, run, 8000);
    if (!input) return false;
    const existing = existingTagSet(input);
    for (const tag of cleaned) {
      if (run !== generation || !isPublishPage()) throw new Error('已离开投稿页。');
      if (existing.has(tag)) continue;
      setText(input, tag);
      input.focus();
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
      );
      input.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }),
      );
      existing.add(tag);
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    input.blur();
    return true;
  }

  function findRatioTitle(dialog, ratioLabel) {
    return Array.from(dialog.querySelectorAll('.cover-editor-panel-canvas-title span.text')).find(
      (element) => visible(element) && (element.textContent ?? '').includes(ratioLabel),
    );
  }

  function findRatioCard(dialog, ratioKey) {
    const label = ratioKey === '4_3' ? '4:3' : '16:9';
    const title = findRatioTitle(dialog, label);
    return (
      title?.closest('.active,.inactive,.ratio-card') ??
      title?.closest('.cover-editor-panel-canvas-title')?.parentElement ??
      null
    );
  }

  function isRatioActive(dialog, ratioKey) {
    if (dialog.querySelector(`.sync.ratio_${ratioKey}.sync-checkbox-wrapper`)) return true;
    const label = ratioKey === '4_3' ? '4:3' : '16:9';
    const title = findRatioTitle(dialog, label);
    return Boolean(title?.closest('.active'));
  }

  async function selectRatioCard(dialog, ratioKey, run) {
    const label = ratioKey === '4_3' ? '4:3' : '16:9';
    if (isRatioActive(dialog, ratioKey)) return true;
    const title = findRatioTitle(dialog, label);
    if (!title) return false;
    title.click();
    return Boolean(await waitFor(() => (isRatioActive(dialog, ratioKey) ? true : null), run, 5000));
  }

  async function uploadCoverInDialog(dialog, file, run, ratioKey) {
    // 某比例尚未上传封面时，卡片内部会出现专属的 .cover-editor-panel-canvas-empty 上传区；
    // 优先向该空上传区投递，否则回退到底部共享的 .bcc-upload-wrapper（包裹 .cover-upload）。
    const card = ratioKey ? findRatioCard(dialog, ratioKey) : null;
    const emptySlot =
      card?.querySelector('.cover-editor-panel-canvas-empty') ??
      dialog.querySelector('.active .cover-editor-panel-canvas-empty');
    const bottomUploadWrapper =
      dialog.querySelector('.cover-upload')?.closest('.bcc-upload-wrapper') ??
      dialog.querySelector('.cover-upload .bcc-upload-wrapper,.cover-upload,.upload-area');
    const targetHost =
      emptySlot?.querySelector('.bcc-upload-wrapper') ?? emptySlot ?? bottomUploadWrapper ?? dialog;
    const input =
      coverFileInput(targetHost) ?? (await waitFor(() => coverFileInput(targetHost), run, 1500));
    if (input) {
      selectFile(input, file, true);
    } else {
      dropFile(targetHost, file);
    }
    if (emptySlot) {
      await waitFor(
        () => (!emptySlot.isConnected || !visible(emptySlot) ? true : null),
        run,
        10000,
      );
    }
    // 给封面画布一点解码与渲染时间，避免紧接着切卡片或点完成时前一次上传尚未落地。
    await new Promise((resolve) => setTimeout(resolve, 600));
  }

  async function fillCover(cover16x9, cover4x3, run) {
    // B 站封面编辑在 .cover-editor 弹窗内进行；页面底部存在无关 file input，必须先打开弹窗再在其内部操作。
    let dialog = coverDialog();
    if (!dialog) {
      let nextClick = 0;
      dialog = await waitFor(
        () => {
          const open = coverDialog();
          if (open) return open;
          const trigger = coverTrigger();
          if (trigger && Date.now() >= nextClick) {
            nextClick = Date.now() + 1500;
            (trigger.querySelector('button') ?? trigger).click();
          }
          return null;
        },
        run,
        15000,
      );
    }
    if (!dialog) return false;
    const file4x3 = cover4x3 ?? cover16x9;
    const file16x9 = cover16x9 ?? cover4x3;
    const hasDualCards = Boolean(findRatioTitle(dialog, '4:3') && findRatioTitle(dialog, '16:9'));
    if (hasDualCards) {
      if (file4x3) {
        await selectRatioCard(dialog, '4_3', run);
        await uploadCoverInDialog(dialog, file4x3, run, '4_3');
      }
      if (file16x9) {
        await selectRatioCard(dialog, '16_9', run);
        await uploadCoverInDialog(dialog, file16x9, run, '16_9');
      }
    } else if (file16x9 ?? file4x3) {
      await uploadCoverInDialog(dialog, file16x9 ?? file4x3, run);
    }
    let nextConfirm = 0;
    const closed = await waitFor(
      () => {
        if (!visible(dialog)) return true;
        if (Date.now() >= nextConfirm && confirmCoverDialog(dialog)) {
          nextConfirm = Date.now() + 1000;
        }
        return null;
      },
      run,
      15000,
    );
    return Boolean(closed);
  }

  function clipChars(text, limit) {
    const chars = Array.from(text);
    return chars.length > limit ? chars.slice(0, limit).join('') : text;
  }

  async function fillForm(info, run) {
    const pending = [];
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
        if (!target) throw new Error('未找到视频上传框。请打开 B 站「视频投稿」页面后重试。');
        selectFile(target, info.video);
        lastVideo = {
          name: info.video.name,
          size: info.video.size,
          document: target.ownerDocument,
        };
      }
    } else {
      pending.push('成片路径为空');
    }

    showStatus('正在填写标题和简介…');
    const [titleField, descField] = await Promise.all([
      info.title ? waitFor(titleInput, run, 20000) : null,
      info.description ? waitFor(descriptionInput, run, 20000) : null,
    ]);
    if (titleField) {
      const nextTitle = clipChars(info.title, MAX_TITLE_LENGTH);
      setText(titleField, nextTitle);
      if (nextTitle !== info.title) pending.push('标题超过 80 字已截断，请核对');
    } else if (info.title) {
      pending.push('未找到标题输入框');
    }

    if (descField) {
      const nextDescription = clipChars(info.description, MAX_DESCRIPTION_LENGTH);
      setText(descField, nextDescription);
      if (nextDescription !== info.description) pending.push('简介超过 2000 字已截断，请核对');
    } else if (info.description) {
      pending.push('未找到简介输入框');
    }

    if (info.tags.length) {
      showStatus('正在填写标签…');
      if (!(await fillTags(info.tags, run))) pending.push('未找到标签输入框，请手动补充标签');
    }

    if (info.cover || info.cover4x3) {
      showStatus('正在上传 4:3 和 16:9 封面…');
      if (!(await fillCover(info.cover, info.cover4x3, run)))
        pending.push('请在 B 站封面编辑器核对并确认封面');
    } else {
      pending.push('封面路径为空');
    }

    const summary = pending.length ? pending.join('；') + '。' : '';
    showStatus(
      summary + '请核对分区、标签、上传进度和封面裁切，再点 B 站的「立即投稿」。',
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
