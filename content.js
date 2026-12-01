// 제타 화면에서 사용자가 직접 선택한 문장만 장면으로 저장합니다.
(() => {
  if (window.__zetaCompanionSceneSaver) return;
  window.__zetaCompanionSceneSaver = true;

  const host = document.createElement('div');
  host.id = 'zeta-companion-save-host';
  host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;';
  document.documentElement.appendChild(host);
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    * { box-sizing: border-box; }
    button, div { font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif; }
    .save { position:fixed;display:none;pointer-events:auto;border:0;border-radius:999px;padding:9px 13px;color:#fff;background:#5c50bf;box-shadow:0 7px 22px #29204d42;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap; }
    .save:hover { background:#493ea3; }
    .save:disabled { opacity:.7;cursor:wait; }
    .toast { position:fixed;right:20px;bottom:20px;display:none;max-width:min(330px,calc(100vw - 30px));padding:10px 13px;border-radius:10px;color:#fff;background:#29263e;box-shadow:0 7px 22px #17142b45;font-size:12px;line-height:1.45; }
    .toast.show { display:block; }
  `;
  const button = document.createElement('button');
  button.className = 'save';
  button.type = 'button';
  button.textContent = '✦ 장면 저장';
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.setAttribute('role', 'status');
  shadow.append(style, button, toast);

  let selectedText = '';
  let toastTimer = null;

  function selectionText() {
    const selection = window.getSelection();
    return selection && !selection.isCollapsed ? selection.toString().replace(/\\u00a0/g, ' ').trim() : '';
  }

  function updateButton() {
    const text = selectionText();
    if (text.length < 8) {
      selectedText = '';
      button.style.display = 'none';
      return;
    }
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    const rect = range?.getBoundingClientRect();
    if (!rect || (!rect.width && !rect.height)) return;
    selectedText = text.slice(0, 6000);
    const left = Math.max(10, Math.min(window.innerWidth - 120, rect.left + rect.width / 2 - 60));
    const top = rect.top > 54 ? rect.top - 43 : Math.min(window.innerHeight - 45, rect.bottom + 8);
    button.style.left = `${left}px`;
    button.style.top = `${Math.max(6, top)}px`;
    button.style.display = 'block';
  }

  function showToast(message) {
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2300);
  }

  document.addEventListener('mouseup', () => requestAnimationFrame(updateButton), true);
  document.addEventListener('keyup', (event) => {
    if (['Shift', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) requestAnimationFrame(updateButton);
  }, true);
  document.addEventListener('mousedown', (event) => {
    if (event.composedPath().includes(host)) return;
    if (!selectionText()) button.style.display = 'none';
  }, true);
  button.addEventListener('pointerdown', (event) => event.preventDefault());
  button.addEventListener('click', async () => {
    if (!selectedText) return;
    button.disabled = true;
    button.textContent = '저장 중…';
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'ZETA_COMPANION_SAVE_SCENE',
        scene: { text: selectedText, pageTitle: document.title || '제타 대화', pageUrl: location.href }
      });
      if (!response?.ok) throw new Error(response?.error || '장면 저장에 실패했습니다.');
      showToast('장면을 저장했어요. 월간 리포트에서 개수를 확인할 수 있어요.');
      selectedText = '';
      button.style.display = 'none';
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      showToast(error instanceof Error ? error.message : '장면 저장에 실패했습니다.');
    } finally {
      button.disabled = false;
      button.textContent = '✦ 장면 저장';
    }
  });
})();