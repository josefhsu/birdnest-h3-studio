(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const panel = $('gpu-schedule');
  if (!panel) return;
  const form = $('gpu-schedule-form');
  const fields = $('schedule-fields');
  const toggle = $('schedule-enabled');
  const start = $('schedule-start');
  const stop = $('schedule-stop');
  const save = $('schedule-save');
  const apply = $('schedule-use-settings');
  const message = $('schedule-message');
  const clockSetup = $('schedule-clock-setup');
  const generate = $('schedule-clock-generate');
  const code = $('schedule-clock-script');
  const clockMessage = $('schedule-clock-message');
  let installerRequest = 0;
  const clock = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  let saved, chosenSettings, timer;
  let saving = false;
  let requestId = 0;
  const enabled = () => toggle.getAttribute('aria-checked') === 'true';

  function clockSources() {
    return [
      { label: 'Google（每分鐘檢查）', at: saved?.clock?.googleLastSeenAt, maxAge: 5 },
      { label: 'GitHub（每 5 分鐘檢查）', at: saved?.clock?.githubLastSeenAt, maxAge: 20 },
    ].filter(source => Number.isFinite(source.at)).map(source => ({
      ...source, healthy: Date.now() - source.at <= source.maxAge * 60000,
    }));
  }

  function clockHealthy() {
    return clockSources().some(source => source.healthy);
  }

  function presentClock() {
    const sources = clockSources();
    const status = $('schedule-clock-health');
    status.dataset.health = sources.some(source => source.healthy) ? 'healthy' : sources.length ? 'late' : 'missing';
    status.textContent = {
      healthy: '已連線，關閉網頁後仍會檢查排程。',
      late: '回報延遲，可能錯過開關機時間。請檢查時鐘連線。',
      missing: saved.enabled ? '尚未收到時鐘回報，排程可能錯過開關機時間。' : '尚未連線。請先設定背景時鐘，再啟用排程。',
    }[status.dataset.health];
    $('schedule-clock-sources').textContent = sources.map(source => source.label + ' 最後回報 '
      + clock.format(source.at) + (source.healthy ? '' : '（延遲）')).join(' · ');
  }

  function settingsKey(settings) {
    if (!settings) return '';
    return JSON.stringify([settings.gpu, settings.gpu === 'A100' && !!settings.highMemory,
      !!settings.pictures, settings.cache, Number(settings.idle), Number(settings.runtimeMinutes)]);
  }

  function settingsForSave() {
    return chosenSettings || saved?.settings || window.songyinSettings.get();
  }

  function dirty() {
    return saved && (enabled() !== saved.enabled || start.value !== saved.startTime
      || stop.value !== saved.stopTime || !!chosenSettings && settingsKey(chosenSettings) !== settingsKey(saved.settings));
  }

  function presentForm() {
    if (!saved) return;
    const settings = settingsForSave();
    fields.disabled = saving;
    save.disabled = saving || (!dirty() && !!saved.settings) || (enabled() && !saved.enabled && !clockHealthy());
    stop.setCustomValidity(start.value && start.value === stop.value ? '開機與關機時間須不同。' : '');
    $('schedule-overnight').hidden = !start.value || !stop.value || stop.value >= start.value;
    $('schedule-profile').textContent = [
      settings.gpu + (settings.gpu === 'A100' && settings.highMemory ? ' 高 RAM' : ''),
      settings.cache === 'drive-first' ? '優先 Drive' : '優先原始來源',
      settings.pictures ? '含圖片模型' : '未啟用圖片模型',
      +settings.idle ? '閒置 ' + settings.idle + ' 分鐘' : '閒置即釋放',
      +settings.runtimeMinutes ? '運行上限 ' + settings.runtimeMinutes + ' 分鐘' : '運行上限依 Colab 預設',
    ].join(' · ');
    apply.disabled = saving || settingsKey(settings) === settingsKey(window.songyinSettings.get());
  }

  function render(snapshot, resetForm) {
    saved = snapshot;
    if (resetForm) {
      toggle.setAttribute('aria-checked', String(saved.enabled));
      start.value = saved.startTime;
      stop.value = saved.stopTime;
      chosenSettings = null;
    }
    const state = $('schedule-state');
    state.dataset.enabled = String(saved.enabled);
    state.textContent = saved.enabled ? '已啟用' : '已停用';
    const next = [[saved.nextStartAt, '開機'], [saved.nextStopAt, '關機']]
      .filter(([time]) => Number.isFinite(time)).sort((a, b) => a[0] - b[0])[0];
    $('schedule-next').textContent = saved.enabled && next ? clock.format(next[0]) + '　' + next[1] : '尚無排程';
    const action = saved.lastAction === 'start' ? '開機' : '關機';
    $('schedule-last').textContent = saved.lastRunAt && saved.lastAction
      ? [clock.format(saved.lastRunAt), action, saved.lastMessage].filter(Boolean).join(' · ')
      : '尚無執行紀錄';
    presentClock();
    presentForm();
  }

  async function request(body) {
    const response = await fetch('/api/colab/schedule', body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : { cache: 'no-store' });
    const data = await response.json().catch(() => null);
    if (!data || !response.ok) throw new Error(data?.error || '無法連線至排程服務，請稍後再試。');
    return data;
  }

  function tell(text, error = false) {
    message.textContent = text;
    message.classList.toggle('error', error);
  }

  function pollingAllowed() {
    return !panel.hidden && !document.hidden && !saving;
  }

  async function refresh() {
    clearTimeout(timer);
    const id = ++requestId;
    if (!pollingAllowed()) return;
    try {
      const snapshot = await request();
      if (id !== requestId) return;
      render(snapshot, !dirty());
      if (message.dataset.syncError) {
        delete message.dataset.syncError;
        tell('');
      }
    } catch (error) {
      if (id === requestId) {
        tell(error.message, true);
        message.dataset.syncError = 'true';
      }
    } finally {
      if (id === requestId && pollingAllowed()) timer = setTimeout(refresh, 30000);
    }
  }

  function edited() {
    tell('');
    presentForm();
  }
  function guideToClock() {
    clockSetup.open = true;
    tell('請先完成背景時鐘連線。仍可先儲存時間及運算設定。', true);
    clockSetup.querySelector('summary').focus();
  }

  toggle.addEventListener('click', () => {
    if (!enabled() && !saved.enabled && !clockHealthy()) {
      guideToClock();
      return;
    }
    toggle.setAttribute('aria-checked', String(!enabled()));
    edited();
  });
  start.addEventListener('input', edited);
  stop.addEventListener('input', edited);
  apply.addEventListener('click', () => {
    chosenSettings = window.songyinSettings.get();
    edited();
  });
  document.addEventListener('studio-compute-settings', presentForm);

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!saved || saving || (!dirty() && saved.settings)) return;
    if (enabled() && !saved.enabled && !clockHealthy()) {
      guideToClock();
      return;
    }
    const turningOff = saved.enabled && !enabled();
    if (!turningOff && !form.reportValidity()) return;
    const validTimes = start.value && stop.value && start.value !== stop.value;
    const body = {
      enabled: enabled(), startTime: validTimes ? start.value : saved.startTime,
      stopTime: validTimes ? stop.value : saved.stopTime, settings: settingsForSave(),
    };
    saving = true;
    ++requestId;
    clearTimeout(timer);
    presentForm();
    delete message.dataset.syncError;
    tell('正在儲存排程……');
    try {
      const result = await request(body);
      render(result, true);
      if (result.enabled && !clockHealthy()) tell('排程已儲存。背景時鐘尚未恢復，可能錯過執行時間。', true);
      else tell(result.enabled ? '已儲存，將依下方時間執行。' : '已儲存，排程已停用。');
    } catch (error) {
      tell(error.message, true);
    } finally {
      saving = false;
      presentForm();
      if (pollingAllowed()) timer = setTimeout(refresh, 30000);
    }
  });

  function clearInstaller() {
    ++installerRequest;
    code.value = '';
    $('schedule-clock-installer').hidden = true;
    clockMessage.textContent = '';
    generate.disabled = false;
  }

  generate.addEventListener('click', async () => {
    clearInstaller();
    const id = installerRequest;
    generate.disabled = true;
    clockMessage.textContent = '正在取得安裝程式碼……';
    try {
      const response = await fetch('/api/colab/schedule-clock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      const data = await response.json().catch(() => null);
      if (!response.ok || !data?.script) throw new Error(data?.error || '無法取得安裝程式碼，請再試一次。');
      if (installerRequest !== id) return;
      code.value = data.script;
      $('schedule-clock-installer').hidden = false;
      clockMessage.textContent = '請於台北時間 ' + clock.format(data.expiresAt) + ' 前完成安裝。';
    } catch (error) {
      if (installerRequest === id) clockMessage.textContent = error.message;
    } finally {
      if (installerRequest === id) generate.disabled = false;
    }
  });
  $('schedule-clock-copy').addEventListener('click', async () => {
    if (!code.value) return;
    const id = installerRequest;
    try {
      await navigator.clipboard.writeText(code.value);
      if (id === installerRequest) clockMessage.textContent = '已複製。請貼到 Apps Script 專案並完成安裝。';
    } catch {
      if (id !== installerRequest) return;
      code.focus();
      code.select();
      clockMessage.textContent = '程式碼已選取。請使用系統的複製指令。';
    }
  });
  clockSetup.addEventListener('toggle', () => {
    if (!clockSetup.open) clearInstaller();
  });
  document.addEventListener('studio-sectionchange', () => {
    if (panel.hidden) { clearInstaller(); clockSetup.open = false; }
    void refresh();
  });
  document.addEventListener('visibilitychange', refresh);
  void refresh();
})();
