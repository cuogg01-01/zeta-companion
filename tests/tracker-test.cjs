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
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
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
    chrome,
    crypto: nodeCrypto,
    Date: FakeDate,
    Map,
    Promise,
    Math,
    Number,
    String,
    Array,
    Object,
    RegExp,
    console
  };
  vm.runInNewContext(source, context, { filename: 'background.js' });
  await flush();

  let stats = storage.zetaCompanionStatsV1;
  assert(stats?.activeSession, '제타 탭 활성 상태에서 자동 측정이 시작되어야 합니다.');
  assert(storage.zetaCompanionTrackerStatusV1?.isTracking === true, '측정 상태가 활성으로 저장되어야 합니다.');
  assert(chrome.idle.detectionInterval === 120, '유휴 감지 기준은 120초여야 합니다.');
  assert(alarms.has('zeta-companion-active-usage-heartbeat'), '1분 주기 확인 알람이 생성되어야 합니다.');

  now += 60_000;
  await events.alarm.fire({ name: 'zeta-companion-active-usage-heartbeat' });
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession.durationSeconds >= 60, '활성 상태의 1분이 누적되어야 합니다.');

  activeTab = { id: 2, url: 'https://example.com/' };
  await events.tabActivated.fire({ tabId: 2, windowId: 1 });
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession === null, '다른 탭으로 이동하면 측정이 중지되어야 합니다.');
  assert(stats.sessions.length === 1, '종료한 활성 구간이 세션으로 저장되어야 합니다.');
  assert(stats.sessions[0].durationSeconds >= 60, '저장된 세션에 실제 활성 시간이 포함되어야 합니다.');
  assert(storage.zetaCompanionTrackerStatusV1.reason === 'other-tab', '다른 탭 상태가 표시되어야 합니다.');

  activeTab = { id: 1, url: 'https://zeta-ai.io/ko' };
  await events.tabActivated.fire({ tabId: 1, windowId: 1 });
  assert(storage.zetaCompanionStatsV1.activeSession, '제타 탭으로 돌아오면 자동 재개되어야 합니다.');

  now += 60_000;
  await events.alarm.fire({ name: 'zeta-companion-active-usage-heartbeat' });
  idleState = 'idle';
  await events.idleState.fire('idle');
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession === null, '2분 이상 입력이 없어 유휴 상태가 되면 측정이 중지되어야 합니다.');
  assert(storage.zetaCompanionTrackerStatusV1.reason === 'idle', '유휴 상태가 화면 상태로 저장되어야 합니다.');

  idleState = 'active';
  await events.idleState.fire('active');
  assert(storage.zetaCompanionStatsV1.activeSession, '사용자 입력이 다시 발생하면 측정이 재개되어야 합니다.');

  focusedWindow = { focused: false, state: 'normal' };
  await events.windowFocus.fire(-1);
  stats = storage.zetaCompanionStatsV1;
  assert(stats.activeSession === null, '브라우저 창 포커스를 잃으면 측정이 중지되어야 합니다.');
  assert(storage.zetaCompanionTrackerStatusV1.reason === 'window-unfocused', '브라우저 비활성 상태가 저장되어야 합니다.');

  console.log('PASS: 제타 탭 자동 시작, 분 단위 누적, 탭 전환 중지, 복귀 재개, 유휴 중지, 창 포커스 중지');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
