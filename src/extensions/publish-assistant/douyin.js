// 浮动按钮只在抖音视频上传与发布页显示。上传后 SPA 跳转到发布详情页时保持运行。
(() => {
  const PUBLISH_PATH = /^\/creator-micro\/content\/(?:upload|post\/video|publish)$/;
  const isPublishPage = () => PUBLISH_PATH.test(location.pathname.replace(/\/$/, ''));
  const MAX_TITLE_LENGTH = 30;
  const MAX_DESCRIPTION_LENGTH = 1000;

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
      color: #161823;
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
      background: #161823;
      box-shadow: 0 2px 8px #0003;
      font: 600 14px system-ui, sans-serif;
      cursor: pointer;
    }
    button:focus-visible {
      outline: 3px solid #fe2c55;
      outline-offset: 2px;
    }
    button:disabled {
      opacity: 0.75;
      cursor: wait;
    }
    [role=status] {
      max-width: min(350px, 75vw);
      padding: 9px 12px;
      border: 1px solid #d7d9e0;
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
  button.title = '读取 Studio 剪贴板，填写抖音视频发布页';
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

  function videoInput() {
    const dragZone = document.querySelector('[class*="container-drag-"]');
    const inDrag = dragZone?.querySelector('input[type=file]');
    if (inDrag) return inDrag;
    const candidates = Array.from(document.querySelectorAll('input[type=file]'));
    return (
      candidates.find((input) => {
        if (input.closest('.semi-modal,[role=dialog]')) return false;
        const accept = (input.getAttribute('accept') ?? '').toLowerCase();
        return accept.includes('video') || accept.includes('.mp4') || !accept.includes('image');
      }) ?? null
    );
  }

  function titleInput() {
    return firstVisible(
      'input[placeholder*="填写作品标题"],input[placeholder*="作品标题"],input[placeholder*="好的标题"],input[placeholder*="标题"],input[maxlength="30"]',
    );
  }

  function descriptionInput() {
    return firstVisible(
      '.zone-container[contenteditable=true],[contenteditable=true][data-placeholder*="作品简介"],[contenteditable=true][data-placeholder*="添加作品简介"],[contenteditable=true][data-placeholder*="简介"],textarea[placeholder*="作品简介"],textarea[placeholder*="简介"]',
    );
  }

  function coverDialog() {
    return firstVisible(
      '.dy-creator-content-modal [role=dialog],.dy-creator-content-modal,.semi-modal,.semi-modal-content,[role=dialog]',
      (dialog) => {
        const text = dialog.textContent ?? '';
        return (
          text.includes('设置竖封面') ||
          text.includes('设置横封面') ||
          text.includes('上传封面') ||
          text.includes('竖封面预览')
        );
      },
    );
  }

  function findCoverCardTrigger(ratioKeyword) {
    const tips = Array.from(
      document.querySelectorAll('[class*="cover-tip-"],[class*="coverControl-"] div,span'),
    );
    const tip = tips.find(
      (element) =>
        visible(element) &&
        !element.closest('.dy-creator-content-modal,.semi-modal,[role=dialog]') &&
        element.childElementCount === 0 &&
        (element.textContent?.trim() ?? '').includes(ratioKeyword),
    );
    // 抖音真实 DOM 中 .cover-tip-* 外层还包了一层匿名 div，需向上找到 .coverControl-* 卡片根节点。
    const cardRoot = tip?.closest('[class*="coverControl-"]') ?? tip?.parentElement;
    if (!cardRoot) return null;
    const clickable =
      firstVisible(
        '[class*="cover-"]:not([class*="cover-tip-"]),[class*="filter-"],[class*="title-"]',
        (element) => element !== tip && !element.contains(tip),
        cardRoot,
      ) ??
      Array.from(cardRoot.children).find(
        (child) => child !== tip && !child.contains(tip) && visible(child),
      );
    return clickable ?? cardRoot;
  }

  function coverTrigger() {
    return (
      findCoverCardTrigger('竖封面') ??
      findCoverCardTrigger('横封面') ??
      firstVisible('[class*="coverControl-"] [class*="title-"]', (element) =>
        ['选择封面', '编辑封面', '更改封面'].includes(element.textContent?.trim() ?? ''),
      ) ??
      firstVisible('[class*="coverControl-"] [class*="cover-"]') ??
      firstVisible('button,div,span', (element) => {
        if (element.closest('.dy-creator-content-modal,.semi-modal,[role=dialog]')) return false;
        const text = element.textContent?.trim() ?? '';
        return ['选择封面', '编辑封面', '更改封面'].includes(text);
      })
    );
  }

  function coverUploadHost(dialog) {
    // 左侧「AI封面 → 生成参考图」也有图片上传框且排在 DOM 前面；
    // 必须从中间底部黑色「+ 上传封面」文字节点向上定位其专属上传容器。
    const label = Array.from(dialog.querySelectorAll('div,span')).find(
      (element) =>
        visible(element) &&
        element.childElementCount === 0 &&
        element.textContent?.trim() === '上传封面',
    );
    let node = label?.parentElement;
    for (let depth = 0; node && node !== dialog && depth < 5; depth++) {
      if (node.querySelector('input[type=file],.semi-upload-drag-area')) return node;
      node = node.parentElement;
    }
    // 兜底：取弹窗内最后一个 .semi-upload-drag-area 所在容器，避开左侧「生成参考图」。
    const dragAreas = Array.from(dialog.querySelectorAll('.semi-upload-drag-area'));
    const lastDrag = dragAreas.at(-1);
    return lastDrag?.closest('.semi-upload') ?? lastDrag?.parentElement ?? dialog;
  }

  function coverFileInput(dialog) {
    if (!dialog) return null;
    const uploadContainer = coverUploadHost(dialog);
    const inputs = Array.from(uploadContainer.querySelectorAll('input[type=file]'));
    return (
      inputs.find((input) => {
        const accept = (input.getAttribute('accept') ?? '').toLowerCase();
        return (
          input.classList.contains('semi-upload-hidden-input') ||
          accept.includes('image') ||
          accept.includes('.png') ||
          accept.includes('.jpg') ||
          accept.includes('.jpeg')
        );
      }) ??
      inputs[0] ??
      null
    );
  }

  function findConfirmButton(dialog) {
    return Array.from(dialog.querySelectorAll('button,[role=button]')).find(
      (control) =>
        visible(control) &&
        ['完成', '确定', '确认', '保存'].includes(control.textContent?.trim() ?? ''),
    );
  }

  function isModalBusy(dialog) {
    if (!dialog || !visible(dialog)) return false;
    // 只看「完成」按钮与裁剪画布是否初始化就绪，不监听左侧「AI封面 生成中」的 loading。
    // 注意：单独打开「竖封面3:4」时底部只有「取消」和「完成」，不能要求存在 2 个步骤按钮。
    const confirmButton = findConfirmButton(dialog);
    if (
      !confirmButton ||
      confirmButton.disabled ||
      confirmButton.classList.contains('semi-button-disabled')
    ) {
      return true;
    }
    const canvases = Array.from(dialog.querySelectorAll('canvas'));
    if (
      canvases.length > 0 &&
      !canvases.some((canvas) => canvas.width > 0 && canvas.height > 0 && visible(canvas))
    ) {
      return true;
    }
    return false;
  }

  async function waitModalReady(dialog, run, timeout = 12000) {
    await waitFor(() => (!isModalBusy(dialog) ? true : null), run, timeout);
  }

  function findCoverStepTab(dialog, label) {
    return Array.from(dialog.querySelectorAll('[class*="step-"],[role=tab]')).find(
      (element) => visible(element) && (element.textContent?.replace(/\s+/g, '') ?? '') === label,
    );
  }

  function isCoverStepActive(dialog, label) {
    const tab = findCoverStepTab(dialog, label);
    if (!tab) return false;
    if (Array.from(tab.classList).some((name) => name.includes('step-active'))) return true;
    const ratioHint = label.includes('竖') ? '3:4' : '4:3';
    const previewTip = dialog.querySelector('[class*="tip-"]');
    return Boolean(previewTip && (previewTip.textContent ?? '').includes(ratioHint));
  }

  async function selectCoverStep(dialog, label, run) {
    if (isCoverStepActive(dialog, label)) {
      await waitModalReady(dialog, run, 8000);
      return true;
    }
    // 优先点击底部同文案引导按钮（如「设置横封面」），其次点击顶部步骤标签。
    const target =
      firstVisible(
        'button',
        (control) =>
          !control.disabled &&
          !control.classList.contains('semi-button-disabled') &&
          control.textContent?.trim() === label,
        dialog,
      ) ?? findCoverStepTab(dialog, label);
    if (!target) return false;
    target.click();
    const switched = Boolean(
      await waitFor(() => (isCoverStepActive(dialog, label) ? true : null), run, 6000),
    );
    if (switched) await waitModalReady(dialog, run, 10000);
    return switched;
  }

  async function uploadCoverInDialog(dialog, file, run) {
    await waitModalReady(dialog, run, 12000);
    // 真实弹窗的裁剪画布在「完成」可用后仍需短暂挂载事件监听，留出稳定时间避免画布白屏。
    if (dialog.querySelector('canvas')) {
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
    const input = await waitFor(() => coverFileInput(dialog), run, 3000);
    if (input) {
      selectFile(input, file, true);
    } else {
      const host = coverUploadHost(dialog);
      const dropzone = host.querySelector('.semi-upload-drag-area') ?? host;
      dropFile(dropzone, file);
    }
    // 给抖音封面上传与画布解码留出稳定时间，并等待底部按钮恢复可用。
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await waitModalReady(dialog, run, 15000);
  }

  function confirmCoverDialog(dialog) {
    const confirmButton = findConfirmButton(dialog);
    if (
      !confirmButton ||
      confirmButton.disabled ||
      confirmButton.classList.contains('semi-button-disabled')
    ) {
      return false;
    }
    confirmButton.click();
    return true;
  }

  async function waitFor(locate, run, timeout = 15000) {
    const until = Date.now() + timeout;
    do {
      if (run !== generation || !isPublishPage()) throw new Error('已离开发布页。');
      const target = locate();
      if (target) return target;
      await new Promise((resolve) => setTimeout(resolve, 200));
    } while (Date.now() < until);
    return null;
  }

  function selectFile(input, file, force = false) {
    const current = input.files?.[0];
    if (!force && current?.name === file.name && current.size === file.size) return;
    if (force && input.files?.length) input.value = '';
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    // 重置 React 内部 _valueTracker，确保 Semi Design <Upload> 的合成 onChange 稳定触发。
    input._valueTracker?.setValue('');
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

  async function applySingleCoverCard(triggerLocate, stepLabel, file, run) {
    let dialog = coverDialog();
    if (!dialog) {
      let nextClick = 0;
      dialog = await waitFor(
        () => {
          const open = coverDialog();
          if (open) return open;
          const trigger = triggerLocate();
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
    await waitModalReady(dialog, run, 10000);
    if (stepLabel && findCoverStepTab(dialog, stepLabel)) {
      await selectCoverStep(dialog, stepLabel, run);
    }
    await uploadCoverInDialog(dialog, file, run);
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
    if (closed) await new Promise((resolve) => setTimeout(resolve, 500));
    return Boolean(closed);
  }

  async function fillCover(coverPortrait, coverLandscape, run) {
    const file3x4 = coverPortrait ?? coverLandscape;
    const file4x3 = coverLandscape ?? coverPortrait;
    const hasSeparateCards = Boolean(
      findCoverCardTrigger('横封面') && findCoverCardTrigger('竖封面'),
    );
    if (hasSeparateCards) {
      // 分别打开「横封面4:3」与「竖封面3:4」卡片并各自点击「完成」，避免弹窗内切 tab 时丢弃前一个比例的封面。
      let ok = true;
      if (file4x3) {
        ok =
          (await applySingleCoverCard(
            () => findCoverCardTrigger('横封面'),
            '设置横封面',
            file4x3,
            run,
          )) && ok;
      }
      if (file3x4) {
        ok =
          (await applySingleCoverCard(
            () => findCoverCardTrigger('竖封面'),
            '设置竖封面',
            file3x4,
            run,
          )) && ok;
      }
      return ok;
    }
    if (file3x4 ?? file4x3) {
      return applySingleCoverCard(coverTrigger, '设置竖封面', file3x4 ?? file4x3, run);
    }
    return false;
  }

  function isVideoUploading() {
    return Boolean(
      firstVisible('button,div,span', (element) => {
        if (element.closest('.dy-creator-content-modal,.semi-modal,[role=dialog]')) return false;
        if (element.childElementCount > 0) return false;
        const text = element.textContent?.trim() ?? '';
        return text === '取消上传' || text.includes('上传过程中');
      }),
    );
  }

  function isVideoReady() {
    return Boolean(
      firstVisible('button,div,span', (element) => {
        if (element.closest('.dy-creator-content-modal,.semi-modal,[role=dialog]')) return false;
        if (element.childElementCount > 0) return false;
        const text = element.textContent?.trim() ?? '';
        return text === '重新上传' || text === '预览视频';
      }),
    );
  }

  async function waitVideoUploadFinished(uploadedNow, run) {
    if (isVideoReady()) return;
    if (uploadedNow && !isVideoUploading()) {
      // 刚选择视频并进入发布表单时，给抖音上传进度条留出短暂渲染时间。
      await waitFor(() => (isVideoUploading() || isVideoReady() ? true : null), run, 1500);
    }
    if (!isVideoUploading()) return;
    showStatus('正在等待视频上传完成后再设置封面…');
    await waitFor(() => (!isVideoUploading() ? true : null), run, 180000);
    // 等待「重新上传 / 预览视频」就绪，避免视频刚到 100% 时立即保存封面触发「保存封面失败，请重试」。
    await waitFor(() => (isVideoReady() ? true : null), run, 10000);
    await new Promise((resolve) => setTimeout(resolve, 800));
  }

  async function fillForm(info, run) {
    const pending = [];
    const description = caption(info);
    let uploadedVideoNow = false;
    if (info.video) {
      // 已在发布详情页（如草稿页或刚上传完刷新）时跳过视频上传，避免误触「重新上传」重传整支视频。
      const alreadyOnDetails = Boolean(titleInput());
      const alreadySelected =
        alreadyOnDetails ||
        (lastVideo?.name === info.video.name && lastVideo?.size === info.video.size);
      if (!alreadySelected) {
        const dragZone = firstVisible('[class*="container-drag-"]');
        const target = videoInput() ?? (await waitFor(videoInput, run, 8000));
        if (target) {
          selectFile(target, info.video);
        } else if (dragZone) {
          dropFile(dragZone, info.video);
        } else {
          throw new Error('未找到视频上传框，请打开抖音「发布视频」上传页面后重试。');
        }
        lastVideo = { name: info.video.name, size: info.video.size };
        uploadedVideoNow = true;
      }
    } else {
      pending.push('成片路径为空');
    }

    showStatus('正在等待发布表单并填写标题与简介…');
    const [titleField, descField] = await Promise.all([
      info.title ? waitFor(titleInput, run, 25000) : null,
      description ? waitFor(descriptionInput, run, 25000) : null,
    ]);

    if (titleField) {
      const nextTitle = clipChars(info.title, MAX_TITLE_LENGTH);
      setText(titleField, nextTitle);
      if (nextTitle !== info.title) pending.push('标题超过 30 字已截断，请核对');
    } else if (info.title) {
      pending.push('未找到标题输入框');
    }

    if (descField) {
      const nextDescription = clipChars(description, MAX_DESCRIPTION_LENGTH);
      setText(descField, nextDescription);
      if (nextDescription !== description) pending.push('简介超过 1000 字已截断，请核对');
    } else if (description) {
      pending.push('未找到简介输入框');
    }

    if (info.cover || info.cover4x3) {
      await waitVideoUploadFinished(uploadedVideoNow, run);
      showStatus('正在上传竖封面（3:4）和横封面（4:3）…');
      if (!(await fillCover(info.cover, info.cover4x3, run)))
        pending.push('请在抖音封面编辑器核对并确认封面');
    } else {
      pending.push('封面路径为空');
    }

    const summary = pending.length ? pending.join('；') + '。' : '';
    showStatus(
      summary + '请核对标题、简介话题、封面效果和发布设置，再点抖音的「发布」。',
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
