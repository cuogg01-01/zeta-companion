const SCENES_KEY = 'zetaCompanionScenesV1';
const STATS_KEY = 'zetaCompanionStatsV1';
const TRACKER_STATUS_KEY = 'zetaCompanionTrackerStatusV1';
const HEARTBEAT_ALARM = 'zeta-companion-active-usage-heartbeat';
const IDLE_THRESHOLD_SECONDS = 120;
const MAX_CHECKPOINT_GAP_MS = 130 * 1000;
// 탭 전환이나 일시적인 브라우저 비활성은 같은 세션으로 보존합니다.
const MAX_RESUME_GAP_MS = 3 * 60 * 60 * 1000;

let syncQueue = Promise.resolve();

function enqueueSync(reason) {
  syncQueue = syncQueue
    .then(() => syncTracker(reason))
    .catch((error) => console.error('이용 시간 감지 오류:', error));
  return syncQueue;
}

function getLocalDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function addIntervalToDays(existingDays, startMs, endMs) {
  const byDate = new Map();
  for (const item of Array.isArray(existingDays) ? existingDays : []) {
    byDate.set(item.date, (byDate.get(item.date) || 0) + (Number(item.seconds) || 0));
  }

  let cursor = startMs;
  while (cursor < endMs) {
    const current = new Date(cursor);
    const nextMidnight = new Date(
      current.getFullYear(),
      current.getMonth(),
      current.getDate() + 1
    ).getTime();
    const segmentEnd = Math.min(endMs, nextMidnight);
    const seconds = Math.max(0, Math.round((segmentEnd - cursor) / 1000));
    if (seconds > 0) {
      const dateKey = getLocalDateKey(current);
      byDate.set(dateKey, (byDate.get(dateKey) || 0) + seconds);
    }
    cursor = segmentEnd;
  }

  return [...byDate.entries()]
    .map(([date, seconds]) => ({ date, seconds }))
    .sort((a, b) => a.date.localeCompare(b.date));
}

async function readStats() {
  const stored = await chrome.storage.local.get(STATS_KEY);
  const raw = stored[STATS_KEY];
  const stats = {
    sessions: Array.isArray(raw?.sessions) ? raw.sessions : [],
    activeSession: raw?.activeSession || null
  };

  // 이전 수동 타이머의 미완료 기록은 자동 측정 세션으로 오인하지 않도록 종료합니다.
  const active = stats.activeSession;
  if (active && (
    !Number.isFinite(Number(active.startedAt)) ||
    !Number.isFinite(Number(active.lastCheckpointAt)) ||
    !Number.isFinite(Number(active.durationSeconds)) ||
    !Array.isArray(active.days)
  )) {
    stats.activeSession = null;
    await chrome.storage.local.set({ [STATS_KEY]: stats });
  }

  return stats;
}

async function saveStats(stats) {
  await chrome.storage.local.set({ [STATS_KEY]: stats });
}

function checkpointActiveSession(active, now) {
  const previous = Number(active.lastCheckpointAt);
  const elapsed = now - previous;

  if (!Number.isFinite(previous) || elapsed <= 0) {
    active.lastCheckpointAt = now;
    return false;
  }

  // 기기 절전이나 서비스 워커 장시간 중단 중의 시간을 잘못 합산하지 않습니다.
  if (elapsed > MAX_CHECKPOINT_GAP_MS) {
    active.lastCheckpointAt = now;
    return false;
  }

  active.days = addIntervalToDays(active.days, previous, now);
  active.durationSeconds = (Number(active.durationSeconds) || 0) + Math.round(elapsed / 1000);
  active.lastCheckpointAt = now;
  return true;
}

function finishActiveSession(stats, now) {
  const active = stats.activeSession;
  if (!active) return false;

  // 일시 정지 상태라면 마지막 체크포인트 이후의 비활성 시간은 더하지 않습니다.
  if (!active.pausedAt) checkpointActiveSession(active, now);
  const endedAt = Number(active.pausedAt) || now;

  if ((Number(active.durationSeconds) || 0) > 0) {
    stats.sessions.push({
      id: active.id,
      startedAt: active.startedAt,
      endedAt,
      durationSeconds: active.durationSeconds,
      days: active.days,
      measurement: 'active-tab'
    });
  }
  stats.activeSession = null;
  return true;
}

function pauseActiveSession(active, now) {
  if (active.pausedAt) return false;
  checkpointActiveSession(active, now);
  active.pausedAt = now;
  return true;
}

function resumeActiveSession(active, now) {
  active.pausedAt = null;
  active.lastCheckpointAt = now;
}

function startActiveSession(stats, now) {
  stats.activeSession = {
    id: crypto.randomUUID(),
    startedAt: now,
    lastCheckpointAt: now,
    durationSeconds: 0,
    days: [],
    measurement: 'active-tab'
  };
}

async function getActivitySnapshot() {
  const values = await Promise.all([
    chrome.idle.queryState(IDLE_THRESHOLD_SECONDS),
    chrome.tabs.query({ active: true, lastFocusedWindow: true }),
    chrome.windows.getLastFocused({ populate: false })
  ]);

  const idleState = values[0];
  const activeTabs = values[1];
  const focusedWindow = values[2];
  const tab = activeTabs && activeTabs.length ? activeTabs[0] : null;
  const tabUrl = String(tab?.url || tab?.pendingUrl || '');
  const isZetaTab = /^https:\/\/zeta-ai\.io(?:\/|$)/i.test(tabUrl);
  const windowFocused = focusedWindow?.focused === true && focusedWindow?.state !== 'minimized';

  if (idleState === 'locked') {
    return { eligible: false, reason: 'locked' };
  }
  if (idleState !== 'active') {
    return { eligible: false, reason: 'idle' };
  }
  if (!windowFocused) {
    return { eligible: false, reason: 'window-unfocused' };
  }
  if (!tab) {
    return { eligible: false, reason: 'no-tab' };
  }
  if (!isZetaTab) {
    return { eligible: false, reason: 'other-tab' };
  }

  return { eligible: true, reason: 'tracking' };
}

async function saveTrackerStatus(reason, isTracking) {
  const stored = await chrome.storage.local.get(TRACKER_STATUS_KEY);
  const previous = stored[TRACKER_STATUS_KEY];
  if (previous?.reason === reason && previous?.isTracking === isTracking) return;

  await chrome.storage.local.set({
    [TRACKER_STATUS_KEY]: {
      reason,
      isTracking,
      updatedAt: Date.now(),
      idleThresholdSeconds: IDLE_THRESHOLD_SECONDS
    }
  });
}

async function syncTracker(_reason) {
  const now = Date.now();
  let snapshot;

  try {
    snapshot = await getActivitySnapshot();
  } catch (error) {
    console.warn('제타 탭 상태를 확인하지 못했습니다:', error);
    snapshot = { eligible: false, reason: 'unavailable' };
  }

  const stats = await readStats();
  const active = stats.activeSession;
  let statsChanged = false;
  let sessionEndedByTimeout = false;

  if (snapshot.eligible) {
    if (!active) {
      startActiveSession(stats, now);
      statsChanged = true;
    } else if (active.pausedAt) {
      const pausedFor = now - Number(active.pausedAt);
      if (!Number.isFinite(pausedFor) || pausedFor > MAX_RESUME_GAP_MS) {
        // 3시간 이상 중단되었으면 이전 세션을 마감하고 새 세션을 시작합니다.
        finishActiveSession(stats, Number(active.pausedAt));
        startActiveSession(stats, now);
        sessionEndedByTimeout = true;
      } else {
        // 짧은 탭 전환·창 전환은 같은 세션으로 이어 붙입니다.
        resumeActiveSession(active, now);
      }
      statsChanged = true;
    } else {
      const gap = now - Number(active.lastCheckpointAt);
      if (gap > MAX_RESUME_GAP_MS) {
        // 브라우저/컴퓨터가 장시간 꺼져 있었던 구간은 새 세션으로 분리합니다.
        finishActiveSession(stats, Number(active.lastCheckpointAt));
        startActiveSession(stats, now);
        statsChanged = true;
        sessionEndedByTimeout = true;
      } else if (gap > MAX_CHECKPOINT_GAP_MS) {
        // 짧은 서비스 워커 중단·절전 공백은 시간에 더하지 않고 같은 세션을 유지합니다.
        active.lastCheckpointAt = now;
        statsChanged = true;
      } else if (checkpointActiveSession(active, now)) {
        statsChanged = true;
      }
    }
  } else if (active && !active.pausedAt) {
    const gap = now - Number(active.lastCheckpointAt);
    if (gap > MAX_RESUME_GAP_MS) {
      // PC 절전·종료 등으로 3시간 넘게 측정이 끊겼다면 마지막 기록 지점에서 마감합니다.
      finishActiveSession(stats, Number(active.lastCheckpointAt));
      sessionEndedByTimeout = true;
    } else {
      // 다른 탭/프로그램/유휴 상태에서는 세션을 끝내지 않고 누적 시간을 보존합니다.
      pauseActiveSession(active, now);
    }
    statsChanged = true;
  } else if (active?.pausedAt && now - Number(active.pausedAt) > MAX_RESUME_GAP_MS) {
    // 이미 일시 정지된 상태로 3시간 이상 경과하면 기존 세션을 마감합니다.
    finishActiveSession(stats, Number(active.pausedAt));
    statsChanged = true;
    sessionEndedByTimeout = true;
  }

  if (statsChanged) await saveStats(stats);
  const statusReason = sessionEndedByTimeout && !snapshot.eligible ? 'session-ended' : snapshot.reason;
  await saveTrackerStatus(statusReason, snapshot.eligible && Boolean(stats.activeSession));
}

async function ensureHeartbeatAlarm() {
  const existing = await chrome.alarms.get(HEARTBEAT_ALARM);
  if (!existing) {
    await chrome.alarms.create(HEARTBEAT_ALARM, {
      delayInMinutes: 1,
      periodInMinutes: 1
    });
  }
}

async function initializeTracker() {
  chrome.idle.setDetectionInterval(IDLE_THRESHOLD_SECONDS);
  await ensureHeartbeatAlarm();
  await enqueueSync('service-worker-start');
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((error) => {
    console.warn('사이드 패널 동작 설정 실패:', error);
  });

  chrome.storage.local.get(SCENES_KEY).then((stored) => {
    if (!Array.isArray(stored[SCENES_KEY])) {
      return chrome.storage.local.set({ [SCENES_KEY]: [] });
    }
  }).catch((error) => console.error('장면 저장소 초기화 실패:', error));

  initializeTracker().catch((error) => console.error('이용 시간 감지 초기화 실패:', error));
});

async function handleBrowserStartup() {
  // Chrome을 완전히 종료했다가 다시 켠 경우, 이전 세션의 마지막 기록 지점에서 세션을 마감합니다.
  const stats = await readStats();
  const active = stats.activeSession;
  if (active) {
    const endAt = Number(active.pausedAt) || Number(active.lastCheckpointAt);
    finishActiveSession(stats, endAt);
    await saveStats(stats);
  }
  await initializeTracker();
}

chrome.runtime.onStartup.addListener(() =>
  handleBrowserStartup().catch((error) => console.error('브라우저 재시작 처리 실패:', error))
);

chrome.tabs.onActivated.addListener(() => enqueueSync('tab-activated'));
chrome.tabs.onUpdated.addListener((_tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') enqueueSync('tab-updated');
});
chrome.tabs.onRemoved.addListener(() => enqueueSync('tab-removed'));
chrome.tabs.onReplaced.addListener(() => enqueueSync('tab-replaced'));
chrome.windows.onFocusChanged.addListener(() => enqueueSync('window-focus-changed'));
chrome.idle.onStateChanged.addListener(() => enqueueSync('idle-state-changed'));

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) return enqueueSync('heartbeat');
  return undefined;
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

// 설치/브라우저 시작 시 초기화하고, 이후에는 탭·유휴·알람 이벤트로 상태를 갱신합니다.
// 서비스 워커가 단순히 다시 깨어난 상황에서는 브라우저 재시작으로 오인하지 않습니다.
