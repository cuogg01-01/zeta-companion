const STORAGE_KEYS = {
  stats: 'zetaCompanionStatsV1',
  phrases: 'zetaCompanionPhrasesV1',
  scenes: 'zetaCompanionScenesV1',
  tracker: 'zetaCompanionTrackerStatusV1'
};

const CATEGORIES = ['전체', '감정 표현', '행동 묘사', '상황 설명', '스토리 진행', '역할극 규칙', '기타'];
const $ = (id) => document.getElementById(id);

let stats = { sessions: [], activeSession: null };
let trackerStatus = { isTracking: false, reason: 'checking' };
let phrases = [];
let scenes = [];
let selectedCategory = '전체';
let editingPhraseId = null;
let toastTimer = null;

function localDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function currentMonthKey() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

function formatDuration(seconds) {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatShortDuration(seconds) {
  const safe = Math.max(0, Math.round(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  if (hours > 0) return `${hours}시간 ${minutes}분`;
  return `${minutes}분`;
}

function notify(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2500);
}

function seedPhrases() {
  const now = new Date().toISOString();
  return [
    {
      id: crypto.randomUUID(), title: '내 캐릭터의 행동은 직접 작성', category: '역할극 규칙',
      text: '내 캐릭터의 대사와 행동은 내가 직접 작성할게. 다른 인물의 반응과 주변 상황을 중심으로 이어서 진행해 줘.',
      tags: ['역할극', '주도권'], createdAt: now, favorite: true, sample: true
    },
    {
      id: crypto.randomUUID(), title: '천천히 감정선 쌓기', category: '스토리 진행',
      text: '이번 장면은 너무 빠르게 결론 내리지 말고, 인물의 감정 변화와 행동을 세밀하게 묘사하면서 천천히 진행해 줘.',
      tags: ['전개', '감정선'], createdAt: now, favorite: false, sample: true
    },
    {
      id: crypto.randomUUID(), title: '이전 설정 유지하기', category: '역할극 규칙',
      text: '이전에 정해진 인물의 성격, 관계, 사건과 세계관 설정을 유지하면서 앞선 대화의 흐름에 맞게 이어서 진행해 줘.',
      tags: ['연속성', '설정'], createdAt: now, favorite: false, sample: true
    },
    {
      id: crypto.randomUUID(), title: '주변 상황 묘사 추가', category: '상황 설명',
      text: '대사만 주고받기보다 주변 환경, 표정, 시선, 작은 행동도 자연스럽게 묘사해 장면이 머릿속에 그려지도록 해 줘.',
      tags: ['묘사', '분위기'], createdAt: now, favorite: false, sample: true
    },
    {
      id: crypto.randomUUID(), title: '인물의 속마음 표현', category: '감정 표현',
      text: '겉으로 드러나는 말과 행동뿐 아니라 인물이 느끼는 감정과 망설임도 자연스럽게 드러나도록 표현해 줘.',
      tags: ['심리', '감정'], createdAt: now, favorite: false, sample: true
    },
    {
      id: crypto.randomUUID(), title: '장면의 행동을 구체화', category: '행동 묘사',
      text: '인물의 행동을 한꺼번에 요약하지 말고, 움직임과 반응을 순서대로 구체적으로 묘사해 줘.',
      tags: ['행동', '세부 묘사'], createdAt: now, favorite: false, sample: true
    }
  ];
}

async function loadData() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.stats,
    STORAGE_KEYS.phrases,
    STORAGE_KEYS.scenes,
    STORAGE_KEYS.tracker
  ]);
  stats = stored[STORAGE_KEYS.stats] && Array.isArray(stored[STORAGE_KEYS.stats].sessions)
    ? stored[STORAGE_KEYS.stats]
    : { sessions: [], activeSession: null };
  trackerStatus = stored[STORAGE_KEYS.tracker] || { isTracking: false, reason: 'checking' };
  phrases = Array.isArray(stored[STORAGE_KEYS.phrases]) ? stored[STORAGE_KEYS.phrases] : seedPhrases();
  scenes = Array.isArray(stored[STORAGE_KEYS.scenes]) ? stored[STORAGE_KEYS.scenes] : [];
  if (!Array.isArray(stored[STORAGE_KEYS.phrases])) {
    await chrome.storage.local.set({ [STORAGE_KEYS.phrases]: phrases });
  }
  $('monthPicker').value = currentMonthKey();
  renderAll();
}

async function saveStats() {
  await chrome.storage.local.set({ [STORAGE_KEYS.stats]: stats });
  renderReport();
}

async function savePhrases() {
  await chrome.storage.local.set({ [STORAGE_KEYS.phrases]: phrases });
  renderPhrases();
  renderReport();
}

function splitInterval(startMs, endMs) {
  const result = [];
  let cursor = startMs;
  while (cursor < endMs) {
    const current = new Date(cursor);
    const nextMidnight = new Date(current.getFullYear(), current.getMonth(), current.getDate() + 1).getTime();
    const segmentEnd = Math.min(endMs, nextMidnight);
    result.push({ date: localDateKey(current), seconds: Math.max(0, Math.round((segmentEnd - cursor) / 1000)) });
    cursor = segmentEnd;
  }
  return result;
}

function getSelectedMonth() {
  return $('monthPicker').value || currentMonthKey();
}

function getMonthlyStats(monthKey) {
  const [year, month] = monthKey.split('-').map(Number);
  const daysInMonth = new Date(year, month, 0).getDate();
  const daily = new Map();
  for (let day = 1; day <= daysInMonth; day += 1) {
    daily.set(`${monthKey}-${String(day).padStart(2, '0')}`, { seconds: 0, sessions: 0 });
  }

  let sessionCount = 0;
  for (const session of stats.sessions) {
    // 수동 타이머 버전의 기록은 자동 측정 통계에 섞지 않습니다.
    if (session.measurement !== 'active-tab') continue;
    const started = new Date(session.startedAt);
    if (`${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, '0')}` === monthKey) sessionCount += 1;
    for (const segment of (session.days || [])) {
      if (!segment.date.startsWith(`${monthKey}-`)) continue;
      const item = daily.get(segment.date);
      if (item) item.seconds += Number(segment.seconds) || 0;
    }
  }

  if (stats.activeSession?.startedAt) {
    const active = stats.activeSession;
    const started = new Date(active.startedAt);
    if (`${started.getFullYear()}-${String(started.getMonth() + 1).padStart(2, '0')}` === monthKey) sessionCount += 1;

    for (const segment of (active.days || [])) {
      if (!segment.date.startsWith(`${monthKey}-`)) continue;
      const item = daily.get(segment.date);
      if (item) item.seconds += Number(segment.seconds) || 0;
    }

    const uncheckpointedMs = Date.now() - Number(active.lastCheckpointAt);
    if (trackerStatus.isTracking && uncheckpointedMs > 0 && uncheckpointedMs <= 130000) {
      for (const segment of splitInterval(Number(active.lastCheckpointAt), Date.now())) {
        if (!segment.date.startsWith(`${monthKey}-`)) continue;
        const item = daily.get(segment.date);
        if (item) item.seconds += segment.seconds;
      }
    }
  }

  const dailyRows = [...daily.entries()].map(([date, value]) => ({ date, ...value }));
  const totalSeconds = dailyRows.reduce((sum, row) => sum + row.seconds, 0);
  const peak = dailyRows.reduce((best, row) => row.seconds > best.seconds ? row : best, { date: '', seconds: 0 });
  return { sessionCount, totalSeconds, dailyRows, peak, daysInMonth };
}

function getSceneCount(monthKey) {
  return scenes.filter((scene) => String(scene.createdAt || '').startsWith(`${monthKey}-`)).length;
}

function renderRecentScenes() {
  const container = $('recentScenesList');
  $('recentSceneCount').textContent = `${scenes.length}개`;
  container.replaceChildren();
  const recent = scenes.slice(0, 3);
  if (!recent.length) {
    const empty = document.createElement('p');
    empty.className = 'recent-scenes-empty';
    empty.textContent = '아직 저장한 장면이 없어요.';
    container.append(empty);
    return;
  }
  recent.forEach((scene) => {
    const item = document.createElement('article');
    item.className = 'recent-scene-item';
    const quote = document.createElement('p');
    quote.textContent = `“${scene.text || ''}”`;
    const meta = document.createElement('span');
    const date = new Date(scene.createdAt);
    meta.textContent = `${scene.pageTitle || '제타 대화'} · ${Number.isNaN(date.getTime()) ? '날짜 미상' : date.toLocaleDateString('ko-KR')}`;
    item.append(quote, meta);
    container.append(item);
  });
}

function renderDailyChart(monthly) {
  const chart = $('dailyChart');
  chart.replaceChildren();
  const peakSeconds = Math.max(60, ...monthly.dailyRows.map((row) => row.seconds));
  for (const row of monthly.dailyRows) {
    const column = document.createElement('div');
    column.className = 'bar-column';
    const barWrap = document.createElement('div');
    barWrap.className = 'bar-wrap';
    const bar = document.createElement('div');
    bar.className = 'bar';
    const height = row.seconds ? Math.max(3, Math.round((row.seconds / peakSeconds) * 64)) : 2;
    bar.style.height = `${height}px`;
    bar.title = `${row.date}: ${formatShortDuration(row.seconds)}`;
    if (row.seconds > 0) bar.classList.add('has-data');
    barWrap.append(bar);
    const label = document.createElement('span');
    const dayNumber = Number(row.date.slice(-2));
    label.className = 'day-label';
    label.textContent = (dayNumber === 1 || dayNumber % 5 === 0 || dayNumber === monthly.daysInMonth) ? String(dayNumber) : '';
    column.append(barWrap, label);
    chart.append(column);
  }
}

function renderReport() {
  const monthKey = getSelectedMonth();
  const monthly = getMonthlyStats(monthKey);
  const sceneCount = getSceneCount(monthKey);
  const minutes = Math.floor(monthly.totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;

  $('sessionCount').innerHTML = `${monthly.sessionCount}<span>회</span>`;
  $('playTime').innerHTML = `${hours}<span>시간</span>`;
  $('playTimeDetail').textContent = `${remainMinutes}분`;
  $('sceneCount').innerHTML = `${sceneCount}<span>개</span>`;
  $('phraseCount').innerHTML = `${phrases.length}<span>개</span>`;
  $('monthTotal').textContent = formatShortDuration(monthly.totalSeconds);
  renderDailyChart(monthly);

  if (monthly.peak.seconds > 0) {
    $('chartPeak').textContent = `${Number(monthly.peak.date.slice(-2))}일에 가장 오래 이용`;
    $('monthlyNote').textContent = `${monthly.sessionCount}개 이용 세션에서 총 ${formatShortDuration(monthly.totalSeconds)}을 기록했어요. 가장 오래 이용한 날은 ${monthly.peak.date.replace(`${monthKey}-`, '')}일(${formatShortDuration(monthly.peak.seconds)})입니다.`;
  } else {
    $('chartPeak').textContent = '아직 기록이 없어요';
    $('monthlyNote').textContent = '제타 탭을 활성화해 이용하면 이곳에 이번 달의 자동 측정 기록이 표시됩니다.';
  }

  const active = stats.activeSession;
  const isTracking = Boolean(trackerStatus.isTracking && active);
  const statusCopy = {
    tracking: {
      title: '제타 이용시간 자동 측정 중',
      hint: '제타 탭이 활성화되어 있고 최근 2분 내 사용자 입력이 감지됐어요.',
      badge: '자동 측정 중'
    },
    idle: {
      title: '사용자 입력 대기 · 일시 정지',
      hint: '2분 동안 입력이 없어 잠시 멈췄어요. 지금까지 누적한 시간은 보존되며 다시 활동하면 이어집니다.',
      badge: '일시 정지'
    },
    locked: {
      title: '화면 잠금 · 일시 정지',
      hint: '화면 잠금 중에는 측정하지 않습니다. 해제 후 제타를 이용하면 누적 시간에 이어 기록합니다.',
      badge: '일시 정지'
    },
    'window-unfocused': {
      title: '브라우저 창 전환 · 일시 정지',
      hint: '누적 시간은 보존됩니다. 3시간 이내에 제타로 돌아오면 같은 이용 세션으로 이어집니다.',
      badge: '일시 정지'
    },
    'other-tab': {
      title: '다른 탭으로 이동 · 일시 정지',
      hint: '누적 시간은 보존됩니다. 3시간 이내에 제타 탭으로 돌아오면 같은 세션에서 자동 재개됩니다.',
      badge: '일시 정지'
    },
    'no-tab': {
      title: '제타 탭을 찾을 수 없어요',
      hint: '누적 시간은 보존됩니다. 제타 탭을 다시 열고 활성화하면 측정이 재개됩니다.',
      badge: '일시 정지'
    },
    'session-ended': {
      title: '이전 이용 세션 종료',
      hint: '3시간 이상 이용이 중단되어 이전 세션을 마감했어요. 제타 탭에서 다시 활동하면 새 세션이 시작됩니다.',
      badge: '새 세션 대기'
    },
    unavailable: {
      title: '측정 상태 확인 중',
      hint: '브라우저 탭 상태를 확인하지 못했습니다. 잠시 후 다시 확인합니다.',
      badge: '확인 중'
    },
    checking: {
      title: '제타 이용 상태 확인 중',
      hint: '제타 탭이 활성화되면 자동으로 이용시간을 기록합니다.',
      badge: '자동 측정'
    }
  };
  const copy = statusCopy[trackerStatus.reason] || statusCopy.checking;
  $('timerDot').classList.toggle('running', isTracking);
  $('timerStatus').textContent = isTracking ? statusCopy.tracking.title : copy.title;
  $('trackingHint').textContent = isTracking ? statusCopy.tracking.hint : copy.hint;
  $('trackingBadge').textContent = isTracking ? statusCopy.tracking.badge : copy.badge;

  if (active) {
    const pendingMs = isTracking
      ? Math.min(130000, Math.max(0, Date.now() - Number(active.lastCheckpointAt)))
      : 0;
    // 잠시 멈춘 동안에도 이미 누적한 세션 시간은 그대로 보여줍니다.
    $('timerValue').textContent = formatDuration((Number(active.durationSeconds) || 0) + (pendingMs / 1000));
  } else {
    $('timerValue').textContent = '00:00:00';
  }
}

function renderAll() {
  renderReport();
  renderRecentScenes();
  renderCategoryFilters();
  renderPhrases();
}

function renderCategoryFilters() {
  const container = $('categoryFilters');
  container.replaceChildren();
  CATEGORIES.forEach((category) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `category-chip${selectedCategory === category ? ' active' : ''}`;
    button.textContent = category;
    button.addEventListener('click', () => {
      selectedCategory = category;
      renderCategoryFilters();
      renderPhrases();
    });
    container.append(button);
  });
}

function renderPhrases() {
  const container = $('phraseList');
  const search = $('phraseSearch').value.trim().toLocaleLowerCase();
  const filtered = phrases.filter((phrase) => {
    if (selectedCategory !== '전체' && phrase.category !== selectedCategory) return false;
    const haystack = [phrase.title, phrase.text, phrase.category, ...(phrase.tags || [])].join(' ').toLocaleLowerCase();
    return !search || haystack.includes(search);
  });
  container.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.innerHTML = '<div class="empty-mark">✧</div><h3>문장이 아직 없어요</h3><p>자주 사용하는 표현을 추가해 나만의 라이브러리를 만들어 보세요.</p>';
    container.append(empty);
    return;
  }
  filtered.forEach((phrase) => container.append(buildPhraseCard(phrase)));
}

function createButton(label, className, handler) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = className;
  button.textContent = label;
  button.addEventListener('click', handler);
  return button;
}

function buildPhraseCard(phrase) {
  const card = document.createElement('article');
  card.className = 'phrase-card';
  const header = document.createElement('div');
  header.className = 'phrase-card-header';
  const titleBlock = document.createElement('div');
  titleBlock.className = 'phrase-title-block';
  const title = document.createElement('h3');
  title.textContent = phrase.title || '제목 없는 문장';
  const category = document.createElement('span');
  category.className = 'phrase-category';
  category.textContent = phrase.category || '기타';
  titleBlock.append(title, category);
  const favorite = createButton(phrase.favorite ? '♥' : '♡', `phrase-favorite${phrase.favorite ? ' on' : ''}`, async () => {
    phrase.favorite = !phrase.favorite;
    await savePhrases();
  });
  favorite.setAttribute('aria-label', phrase.favorite ? '즐겨찾기 해제' : '즐겨찾기');
  header.append(titleBlock, favorite);

  const text = document.createElement('p');
  text.className = 'phrase-text';
  text.textContent = phrase.text;

  const tags = document.createElement('div');
  tags.className = 'phrase-tags';
  (phrase.tags || []).forEach((tag) => {
    const chip = document.createElement('span');
    chip.textContent = `#${tag}`;
    tags.append(chip);
  });
  if (phrase.sample) {
    const sample = document.createElement('span');
    sample.className = 'sample-tag';
    sample.textContent = '기본 예시';
    tags.append(sample);
  }

  const actions = document.createElement('div');
  actions.className = 'phrase-actions';
  actions.append(
    createButton('입력창에 넣기', 'insert-button', () => insertPhrase(phrase.text)),
    createButton('복사', 'mini-button', () => copyPhrase(phrase.text)),
    createButton('수정', 'mini-button', () => openPhraseDialog(phrase)),
    createButton('삭제', 'mini-button', async () => {
      if (!confirm('이 문장을 라이브러리에서 삭제할까요?')) return;
      phrases = phrases.filter((item) => item.id !== phrase.id);
      await savePhrases();
      notify('문장을 삭제했어요.');
    })
  );
  card.append(header, text, tags, actions);
  return card;
}

async function copyPhrase(text) {
  try {
    await navigator.clipboard.writeText(text);
    notify('문장을 복사했어요.');
  } catch (error) {
    notify('복사 권한을 사용할 수 없어요. Chrome 권한을 확인해 주세요.');
  }
}

async function insertPhrase(text) {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab?.id || !String(tab.url || '').startsWith('https://zeta-ai.io/')) {
    await copyPhrase(text);
    notify('제타 탭이 활성화되지 않아 문장을 복사했어요.');
    return;
  }
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      args: [text],
      func: (phraseText) => {
        const visible = (el) => {
          if (!(el instanceof HTMLElement)) return false;
          const r = el.getBoundingClientRect();
          const s = getComputedStyle(el);
          return r.width > 0 && r.height > 0 && s.display !== 'none' && s.visibility !== 'hidden';
        };
        const nodes = [...document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"], input[type="text"]')]
          .filter((el) => visible(el) && !el.disabled && !el.readOnly);
        const scored = nodes.map((el) => {
          const desc = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('name'), el.getAttribute('data-placeholder')].filter(Boolean).join(' ').toLowerCase();
          if (/검색|search|찾기|filter/.test(desc)) return { el, score: -100 };
          let score = el.matches('textarea') ? 4 : 0;
          if (el.getAttribute('contenteditable') === 'true') score += 4;
          if (el.getAttribute('role') === 'textbox') score += 2;
          if (/메시지|대화|채팅|답장|보내기|message|chat|reply/.test(desc)) score += 8;
          if (el.closest('form')) score += 1;
          if (el.closest('main')) score += 1;
          return { el, score };
        }).filter((x) => x.score >= 4).sort((a, b) => b.score - a.score);
        const el = scored[0]?.el;
        if (!el) return { ok: false };
        el.focus();
        if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
          const start = Number.isInteger(el.selectionStart) ? el.selectionStart : el.value.length;
          const end = Number.isInteger(el.selectionEnd) ? el.selectionEnd : el.value.length;
          const next = el.value.slice(0, start) + phraseText + el.value.slice(end);
          const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) setter.call(el, next); else el.value = next;
          const caret = start + phraseText.length;
          try { el.setSelectionRange(caret, caret); } catch (_) {}
          el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: phraseText }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
          return { ok: true };
        }
        const selection = window.getSelection();
        if (selection && selection.rangeCount && el.contains(selection.anchorNode)) {
          document.execCommand('insertText', false, phraseText);
        } else {
          const range = document.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          selection?.removeAllRanges();
          selection?.addRange(range);
          document.execCommand('insertText', false, phraseText);
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: phraseText }));
        return { ok: true };
      }
    });
    if (results.some((item) => item.result?.ok)) {
      notify('제타 입력창에 문장을 넣었어요. 전송 전 내용을 확인해 주세요.');
      return;
    }
  } catch (error) {
    console.warn('입력창 삽입 실패:', error);
  }
  await copyPhrase(text);
  notify('입력창을 찾지 못해 문장을 복사했어요. 직접 붙여넣어 주세요.');
}

function openPhraseDialog(phrase = null) {
  editingPhraseId = phrase?.id || null;
  $('dialogTitle').textContent = phrase ? '문장 수정' : '새 문장 추가';
  $('phraseTitle').value = phrase?.title || '';
  $('phraseCategory').value = phrase?.category || '감정 표현';
  $('phraseText').value = phrase?.text || '';
  $('phraseTags').value = (phrase?.tags || []).join(', ');
  $('phraseDialog').showModal();
  $('phraseText').focus();
}

async function savePhraseFromForm(event) {
  event.preventDefault();
  const text = $('phraseText').value.trim();
  if (!text) {
    notify('저장할 문장을 입력해 주세요.');
    return;
  }
  const next = {
    id: editingPhraseId || crypto.randomUUID(),
    title: $('phraseTitle').value.trim() || text.slice(0, 24),
    category: $('phraseCategory').value,
    text: text.slice(0, 2000),
    tags: $('phraseTags').value.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 10),
    createdAt: editingPhraseId ? (phrases.find((item) => item.id === editingPhraseId)?.createdAt || new Date().toISOString()) : new Date().toISOString(),
    favorite: phrases.find((item) => item.id === editingPhraseId)?.favorite || false,
    sample: false
  };
  if (editingPhraseId) phrases = phrases.map((item) => item.id === editingPhraseId ? next : item);
  else phrases.unshift(next);
  await savePhrases();
  $('phraseDialog').close();
  notify(editingPhraseId ? '문장을 수정했어요.' : '새 문장을 저장했어요.');
  editingPhraseId = null;
}

function setActiveTab(tabName) {
  document.querySelectorAll('.tab').forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === tabName));
  $('reportView').classList.toggle('active', tabName === 'report');
  $('phrasesView').classList.toggle('active', tabName === 'phrases');
}

document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => setActiveTab(tab.dataset.tab)));
$('monthPicker').addEventListener('change', renderReport);
$('phraseSearch').addEventListener('input', renderPhrases);
$('addPhraseButton').addEventListener('click', () => openPhraseDialog());
$('phraseForm').addEventListener('submit', savePhraseFromForm);
$('closeDialog').addEventListener('click', () => $('phraseDialog').close());
$('cancelPhrase').addEventListener('click', () => $('phraseDialog').close());

$('exportReport').addEventListener('click', () => {
  const monthKey = getSelectedMonth();
  const monthly = getMonthlyStats(monthKey);
  const perDaySceneCount = new Map();
  scenes.filter((scene) => String(scene.createdAt || '').startsWith(`${monthKey}-`)).forEach((scene) => {
    const day = String(scene.createdAt).slice(0, 10);
    perDaySceneCount.set(day, (perDaySceneCount.get(day) || 0) + 1);
  });
  const rows = [['날짜', '이용 세션 수(자동 측정)', '제타 활성 이용시간(초)', '저장 장면 수']];
  monthly.dailyRows.forEach((day) => {
    const startCount = stats.sessions.filter((session) =>
      session.measurement === 'active-tab' && localDateKey(new Date(session.startedAt)) === day.date
    ).length + (stats.activeSession && localDateKey(new Date(stats.activeSession.startedAt)) === day.date ? 1 : 0);
    rows.push([day.date, startCount, Math.round(day.seconds), perDaySceneCount.get(day.date) || 0]);
  });
  const csv = '\uFEFF' + rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `zeta-monthly-report-${monthKey}.csv`);
  notify('월간 리포트를 CSV로 내보냈어요.');
});

$('resetReport').addEventListener('click', async () => {
  if (!confirm('이전 플레이 기록을 삭제할까요? 현재 제타 이용시간 자동 측정은 계속되며, 저장한 장면과 문장은 삭제되지 않습니다.')) return;
  stats = { sessions: [], activeSession: stats.activeSession };
  await saveStats();
  notify('이전 플레이 기록을 초기화했어요. 현재 자동 측정은 계속됩니다.');
});

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'local') return;
  if (changes[STORAGE_KEYS.stats]) {
    stats = changes[STORAGE_KEYS.stats].newValue || { sessions: [], activeSession: null };
    renderReport();
  }
  if (changes[STORAGE_KEYS.phrases]) {
    phrases = Array.isArray(changes[STORAGE_KEYS.phrases].newValue) ? changes[STORAGE_KEYS.phrases].newValue : [];
    renderPhrases();
    renderReport();
  }
  if (changes[STORAGE_KEYS.scenes]) {
    scenes = Array.isArray(changes[STORAGE_KEYS.scenes].newValue) ? changes[STORAGE_KEYS.scenes].newValue : [];
    renderReport();
    renderRecentScenes();
  }
  if (changes[STORAGE_KEYS.tracker]) {
    trackerStatus = changes[STORAGE_KEYS.tracker].newValue || { isTracking: false, reason: 'checking' };
    renderReport();
  }
});

loadData().catch((error) => {
  console.error('초기 데이터 로드 실패:', error);
  notify('데이터를 불러오지 못했어요. 확장 프로그램을 새로고침해 주세요.');
});

// 사이드 패널이 열린 동안 현재 자동 측정 구간의 표시 시간을 갱신합니다.
setInterval(() => {
  if (stats.activeSession) renderReport();
}, 1000);
