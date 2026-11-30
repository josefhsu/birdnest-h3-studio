// 在私人 Google Apps Script 專案中執行 installGpuClock 一次，並允許排程與外部連線。
const H3_CLOCK_URL = __H3_CLOCK_URL__;
const H3_INSTALL_ID = __H3_INSTALL_ID__;
const H3_SETUP = __H3_SETUP__;

// 只將回應狀態寫入錯誤，避免憑證出現在執行記錄。
function callH3Clock(action, key, extra) {
  const response = UrlFetchApp.fetch(H3_CLOCK_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {'X-H3-Clock': key},
    payload: JSON.stringify(Object.assign({action: action}, extra)),
    followRedirects: false,
    muteHttpExceptions: true
  });
  const status = response.getResponseCode();
  if (status === 200 && JSON.parse(response.getContentText()).ok === true) return true;
  if (status === 401) return false;
  throw new Error('GPU 排程服務連線失敗（HTTP ' + status + '）。');
}

function installGpuClock() {
  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const props = PropertiesService.getScriptProperties();
    const sameSetup = props.getProperty('H3_CLOCK_INSTALL') === H3_INSTALL_ID;
    let key = sameSetup ? props.getProperty('H3_CLOCK_KEY') : null;
    if (!key || !callH3Clock('probe', key)) {
      const pendingName = 'H3_CLOCK_PENDING_' + H3_INSTALL_ID;
      key = props.getProperty(pendingName);
      if (!key) {
        key = 'h3c1.' + Utilities.getUuid() + '.' + Utilities.getUuid();
        props.setProperty(pendingName, key);
      }
      // 網路中斷後，可用同一把本機金鑰接續已送達的安裝要求。
      if (!callH3Clock('probe', key) && !callH3Clock('install', H3_SETUP, {key: key})) {
        throw new Error('安裝碼已到期或已經使用。請回到工作室重新產生安裝程式。');
      }
      if (!callH3Clock('probe', key)) throw new Error('GPU 排程驗證失敗。');
      props.setProperties({H3_CLOCK_KEY: key, H3_CLOCK_INSTALL: H3_INSTALL_ID});
      props.deleteProperty(pendingName);
    }
    const triggers = ScriptApp.getProjectTriggers().filter(function(trigger) {
      return trigger.getHandlerFunction() === 'tickGpuClock' &&
             trigger.getEventType() === ScriptApp.EventType.CLOCK;
    });
    if (!triggers.length) ScriptApp.newTrigger('tickGpuClock').timeBased().everyMinutes(1).create();
    triggers.slice(1).forEach(function(trigger) { ScriptApp.deleteTrigger(trigger); });
  } finally {
    lock.releaseLock();
  }
}

function tickGpuClock() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(500)) return;
  try {
    const key = PropertiesService.getScriptProperties().getProperty('H3_CLOCK_KEY');
    if (!key || !callH3Clock('tick', key)) {
      throw new Error('排程連線已失效。請至工作室重新安裝 Google 時鐘。');
    }
  } finally {
    lock.releaseLock();
  }
}
