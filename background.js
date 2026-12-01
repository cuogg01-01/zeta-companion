const SCENES_KEY = 'zetaCompanionScenesV1';

chrome.runtime.onInstalled.addListener(async () => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => {
    console.warn('사이드 패널 동작 설정 실패:', error);
  });
  const stored = await chrome.storage.local.get(SCENES_KEY);
  if (!Array.isArray(stored[SCENES_KEY])) {
    await chrome.storage.local.set({ [SCENES_KEY]: [] });
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type !== 'ZETA_COMPANION_SAVE_SCENE') return false;
  (async () => {
    try {
      const text = String(message.scene?.text || '').trim();
      if (text.length < 8) throw new Error('8자 이상 선택해 주세요.');
      const stored = await chrome.storage.local.get(SCENES_KEY);
      const scenes = Array.isArray(stored[SCENES_KEY]) ? stored[SCENES_KEY] : [];
      const scene = {
        id: crypto.randomUUID(),
        text: text.slice(0, 6000),
        pageTitle: String(message.scene?.pageTitle || '제타 대화').slice(0, 180),
        pageUrl: String(message.scene?.pageUrl || 'https://zeta-ai.io/ko').slice(0, 1000),
        createdAt: new Date().toISOString()
      };
      scenes.unshift(scene);
      await chrome.storage.local.set({ [SCENES_KEY]: scenes });
      sendResponse({ ok: true, id: scene.id });
    } catch (error) {
      sendResponse({ ok: false, error: error instanceof Error ? error.message : '장면 저장에 실패했습니다.' });
    }
  })();
  return true;
});