const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const nodeCrypto = require('node:crypto');

const root = path.join(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'background.js'), 'utf8');

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function makeEvent() {
  const listeners = [];
  return {
    addListener(callback) { listeners.push(callback); },
    async fire(...args) {
      await Promise.all(listeners.map((listener) => Promise.resolve(listener(...args))));
    }
  };
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function run() {
  let now = 1_800_000_000_000;
  let idleState = 'active';
  let activeTab = { id: 1, url: 'https://zeta-ai.io/ko' };
  let focusedWindow = { focused: true, state: 'normal' };
  const storage = {};
  const alarms = new Map();

  class FakeDate extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }

  const events = {
    installed: makeEvent(),
    startup: makeEvent(),
    tabActivated: makeEvent(),
    tabUpdated: makeEvent(),
    tabRemoved: makeEvent(),
    tabReplaced: makeEvent(),
    windowFocus: makeEvent(),
    idleState: makeEvent(),
    alarm: makeEvent(),
    message: makeEvent()
  };

  const chrome = {
    runtime: {
      onInstalled: events.installed,
      onStartup: events.startup,
      onMessage: events.message
    },
    storage: {
      local: {
        async get(keys) {
          if (typeof keys === 'string') return { [keys]: storage[keys] };
          if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, storage[key]]));
          if (keys && typeof keys === 'object') {
            return Object.fromEntries(Object.keys(keys).map((key) => [key, storage[key] ?? keys[key]]));
          }
          return { ...storage };
        },
        async set(values) { Object.assign(storage, values); }
      }
    },
    sidePanel: { async setPanelBehavior() {} },
    idle: {
      setDetectionInterval(seconds) { chrome.idle.detectionInterval = seconds; },
      async queryState() { return idleState; },
      onStateChanged: events.idleState
    },
    tabs: {
      async query() { return [activeTab]; },
      onActivated: events.tabActivated,
      onUpdated: events.tabUpdated,
      onRemoved: events.tabRemoved,
      onReplaced: events.tabReplaced
    },
    windows: {
      async getLastFocused() { return focusedWindow; },
      onFocusChanged: events.windowFocus
    },
    alarms: {
      async get(name) { return alarms.get(name) || null; },
      async create(name, options) { alarms.set(name, options); },
      onAlarm: events.alarm
    }
  };

  const context = {
    chrome, crypto: nodeCrypto, Date: FakeDate, Map, Promise, Math,
    Number, String, Array, Object, RegExp, console
  };
  vm.runInNewContext(source, context, { filename: 'background.js' });

  await events.installed.fire();
  await flush();

  let stats = storage.zetaCompanionStatsV1;
  assert(stats?.activeSession, '제타 탭 활성 상태에서 자동 측정이 시작되어야 합니다.');
  const originalSessionId = stats.activeSession.id;
  assert(storage.zetaCompanionTrackerStatusV1?.isTracking === true, '측정 상태가 활성으로 저장되어야 합니다.');
  assert(chrome.idle.detectionInterval === 120, '유휴 감지 기준은 120초여야 합니다.');
  assert(alarms.has('zeta-companion-active-usage-heartbeat'), '1분 주기 확인 알람이 생성되어야 합니다.');

  now += 60_000;
  await events.alarm.fire({ name: 'zeta-companion-active-usage-heartbeat' });
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession.durationSeconds >= 60, '활성 상태의 1분이 누적되어야 합니다.');

  // 다른 탭으로 이동해도 세션은 끝나지 않고 일시 정지되어야 합니다.
  activeTab = { id: 2, url: 'https://example.com/' };
  await events.tabActivated.fire({ tabId: 2, windowId: 1 });
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession, '탭 전환 후에도 현재 세션을 보존해야 합니다.');
  assert(stats.activeSession.pausedAt, '다른 탭으로 이동하면 세션이 일시 정지되어야 합니다.');
  assert(stats.activeSession.id === originalSessionId, '탭 전환으로 세션 ID가 바뀌면 안 됩니다.');
  assert(stats.sessions.length === 0, '짧은 탭 전환에서 세션을 종료하지 않아야 합니다.');
  assert(stats.activeSession.durationSeconds >= 60, '일시 정지 전 누적 시간이 보존되어야 합니다.');
  assert(storage.zetaCompanionTrackerStatusV1.reason === 'other-tab', '다른 탭 상태가 표시되어야 합니다.');

  // 짧은 시간 안에 제타로 돌아오면 같은 세션에서 계속 이어집니다.
  now += 30_000;
  activeTab = { id: 1, url: 'https://zeta-ai.io/ko' };
  await events.tabActivated.fire({ tabId: 1, windowId: 1 });
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession?.id === originalSessionId, '제타 복귀 시 같은 세션을 이어야 합니다.');
  assert(!stats.activeSession.pausedAt, '제타 복귀 시 일시 정지 상태를 해제해야 합니다.');
  assert(stats.sessions.length === 0, '짧은 탭 전환으로 세션 횟수가 증가하면 안 됩니다.');

  now += 60_000;
  await events.alarm.fire({ name: 'zeta-companion-active-usage-heartbeat' });
  idleState = 'idle';
  await events.idleState.fire('idle');
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession?.pausedAt, '유휴 상태에서도 세션을 보존하며 일시 정지해야 합니다.');
  const durationBeforeIdleResume = stats.activeSession.durationSeconds;

  idleState = 'active';
  now += 30_000;
  await events.idleState.fire('active');
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession?.id === originalSessionId, '유휴 후 복귀해도 같은 세션을 이어야 합니다.');
  assert(stats.activeSession.durationSeconds === durationBeforeIdleResume, '유휴 시간은 이용시간에 합산하지 않아야 합니다.');

  // 창을 벗어난 뒤 3시간 이내 복귀하면 같은 세션을 유지합니다.
  focusedWindow = { focused: false, state: 'normal' };
  await events.windowFocus.fire(-1);
  assert(storage.zetaCompanionStatsV1.activeSession?.pausedAt, '창 포커스 상실 시 세션을 일시 정지해야 합니다.');
  now += 2 * 60 * 60 * 1000;
  focusedWindow = { focused: true, state: 'normal' };
  await events.windowFocus.fire(1);
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession?.id === originalSessionId, '3시간 이내 복귀 시 기존 세션을 이어야 합니다.');

  // 3시간 넘게 중단되면 이전 세션을 마감하고 새 세션을 시작합니다.
  focusedWindow = { focused: false, state: 'normal' };
  await events.windowFocus.fire(-1);
  now += 3 * 60 * 60 * 1000 + 1;
  focusedWindow = { focused: true, state: 'normal' };
  await events.windowFocus.fire(1);
  stats = storage.zetaCompanionStatsV1;
  assert(stats.sessions.length === 1, '3시간 초과 중단 시 이전 세션을 마감해야 합니다.');
  assert(stats.sessions[0].id === originalSessionId, '마감한 이전 세션을 보존해야 합니다.');
  assert(stats.activeSession && stats.activeSession.id !== originalSessionId, '3시간 초과 후 새 세션을 시작해야 합니다.');
  assert(!stats.activeSession.pausedAt, '새 세션은 활성 측정 상태여야 합니다.');

  // Chrome을 완전히 종료하고 다시 시작하면 남아 있던 세션을 마감합니다.
  const beforeBrowserRestartId = stats.activeSession.id;
  now += 60_000;
  await events.alarm.fire({ name: 'zeta-companion-active-usage-heartbeat' });
  await events.startup.fire();
  await flush();
  stats = storage.zetaCompanionStatsV1;
  assert(stats.sessions.some((session) => session.id === beforeBrowserRestartId), '브라우저 재시작 전 세션이 마감되어야 합니다.');
  assert(stats.activeSession && stats.activeSession.id !== beforeBrowserRestartId, '브라우저 재시작 후 새로운 세션으로 시작해야 합니다.');

  console.log('PASS: 자동 시작, 탭 전환 일시 정지·복귀, 유휴 일시 정지·복귀, 3시간 초과 새 세션, 브라우저 재시작 새 세션');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
