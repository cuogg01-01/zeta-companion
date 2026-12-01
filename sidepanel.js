const STORAGE_KEYS = {
  stats: 'zetaCompanionStatsV1',
  tracker: 'zetaCompanionTrackerStatusV1'
};

const $ = (id) => document.getElementById(id);

let stats = { sessions: [], activeSession: null };
let trackerStatus = { isTracking: false, reason: 'checking' };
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

async function loadData() {
  const stored = await chrome.storage.local.get([
    STORAGE_KEYS.stats,
    STORAGE_KEYS.tracker
  ]);
  stats = stored[STORAGE_KEYS.stats] && Array.isArray(stored[STORAGE_KEYS.stats].sessions)
    ? stored[STORAGE_KEYS.stats]
    : { sessions: [], activeSession: null };
  trackerStatus = stored[STORAGE_KEYS.tracker] || { isTracking: false, reason: 'checking' };
  $('monthPicker').value = currentMonthKey();
  renderReport();
}

async function saveStats() {
  await chrome.storage.local.set({ [STORAGE_KEYS.stats]: stats });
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
    daily.set(`${monthKey}-${String(day).padStart(2, '0')}`, { seconds: 0 });
  }

  let sessionCount = 0;
  for (const session of stats.sessions) {
    // 이전 수동 타이머 기록은 자동 측정 통계에 섞지 않습니다.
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
  const minutes = Math.floor(monthly.totalSeconds / 60);
  const hours = Math.floor(minutes / 60);
  const remainMinutes = minutes % 60;

  $('sessionCount').innerHTML = `${monthly.sessionCount}<span>회</span>`;
  $('playTime').innerHTML = `${hours}<span>시간</span>`;
  $('playTimeDetail').textContent = `${remainMinutes}분`;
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
    $('timerValue').textContent = formatDuration((Number(active.durationSeconds) || 0) + (pendingMs / 1000));
  } else {
    $('timerValue').textContent = '00:00:00';
  }
}

$('monthPicker').addEventListener('change', renderReport);

$('exportReport').addEventListener('click', () => {
  const monthKey = getSelectedMonth();
  const monthly = getMonthlyStats(monthKey);
  const rows = [['날짜', '이용 세션 수(자동 측정)', '제타 활성 이용시간(초)']];
  monthly.dailyRows.forEach((day) => {
    const startCount = stats.sessions.filter((session) =>
      session.measurement === 'active-tab' && localDateKey(new Date(session.startedAt)) === day.date
    ).length + (stats.activeSession && localDateKey(new Date(stats.activeSession.startedAt)) === day.date ? 1 : 0);
    rows.push([day.date, startCount, Math.round(day.seconds)]);
  });
  const csv = '\uFEFF' + rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\r\n');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `zeta-monthly-report-${monthKey}.csv`);
  notify('월간 이용 리포트를 CSV로 내보냈어요.');
});

$('resetReport').addEventListener('click', async () => {
  if (!confirm('이전 이용시간 기록을 삭제할까요? 현재 자동 측정 중인 세션은 유지됩니다.')) return;
  stats = { sessions: [], activeSession: stats.activeSession };
  await saveStats();
  notify('이전 이용시간 기록을 초기화했어요. 현재 자동 측정은 계속됩니다.');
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
  if (changes[STORAGE_KEYS.tracker]) {
    trackerStatus = changes[STORAGE_KEYS.tracker].newValue || { isTracking: false, reason: 'checking' };
    renderReport();
  }
});

loadData().catch((error) => {
  console.error('초기 데이터 로드 실패:', error);
  notify('이용 기록을 불러오지 못했어요. 확장 프로그램을 새로고침해 주세요.');
});

// 사이드 패널이 열린 동안 현재 자동 측정 구간의 표시 시간을 갱신합니다.
setInterval(() => {
  if (stats.activeSession) renderReport();
}, 1000);
